import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import { CWE_NAMES } from '../cwe-names';
import { resolveDbPath } from '../db/client';
import { getMeta, saveFeedNewest, setMeta, upsertFeedStatus } from '../db/repository';
import {
  LANDSCAPE_CATEGORIES,
  type LandscapeInsights,
  type LandscapeSeverityCounts,
  type LandscapeSnapshot,
  type LandscapeYearSlice,
} from '../landscape';
import { LANDSCAPE_INTERVAL_MIN, LANDSCAPE_SOURCE_ID } from '../sources/schedule';
import { fetchTextWithTimeout } from './http';

/** One complete file per year of the CVE id, renewed by the NVD every night. No key needed. */
const FILE_BASE = 'https://nvd.nist.gov/feeds/json/cve/2.0/nvdcve-2.0-';
const FIRST_FILE = 2002;
/** The first year in the charts. Older files still count: some of their CVEs were published later. */
const FIRST_YEAR = 2020;

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;
const FRESH_MS = LANDSCAPE_INTERVAL_MIN * MIN_MS;
/** Whoever asks, the NVD is not asked more often than this. */
const MIN_PAUSE_MS = 5 * MIN_MS;
const OLD_FILE_PAUSE_MS = 7 * DAY_MS;
const FILE_TIMEOUT_MS = 10 * MIN_MS;

// The largest file today: 59 MB, 706 MB unpacked.
const MAX_FILE_BYTES = 300_000_000;
const MAX_UNPACKED_BYTES = 3_000_000_000;
const MAX_CVE_BYTES = 30_000_000;

const MAX_PUBLISHERS = 250;
const MAX_VENDORS_PER_CVE = 50;
const MAX_WEAKNESSES = 15;
/** Share of a vendor's known CVEs that must have one product type before it is used for its other CVEs. */
const TYPE_SHARE = 0.7;

const count = z.number().int().min(0);

// ---------------------------------------------------------------- one CVE

const KEV = 1;
const IMPACT_KNOWN = 2;
const CONFIDENTIALITY = 4;
const INTEGRITY = 8;
const AVAILABILITY = 16;
const REACH_KNOWN = 32;
const REMOTE = 64;

/** Bits in the order of LANDSCAPE_CATEGORIES; none means unknown. */
const TYPE_BITS: Record<string, number> = { o: 1, a: 2, h: 4 };
const SEVERITY_INDEX: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const UNKNOWN_SEVERITY = 4;

/** [minute of publication, severity, flags, product types, vendors, weaknesses]; the last two are positions in the file's lists. */
const rowSchema = z.tuple([z.number().int(), count.max(4), count.max(127), count.max(7), z.array(count), z.array(count)]);
type Row = z.infer<typeof rowSchema>;

const fileSchema = z.object({
  version: z.literal(1),
  modified: z.string(),
  sha256: z.string(),
  checked_at: z.string(),
  read_at: z.string(),
  kev: count,
  vendors: z.array(z.string()),
  weaknesses: z.array(z.string()),
  rows: z.array(rowSchema),
});
export type NvdYear = z.infer<typeof fileSchema>;

interface Metric {
  type?: string;
  baseSeverity?: string;
  cvssData?: { baseScore?: number; baseSeverity?: string; vectorString?: string };
}
interface NvdFileCve {
  id?: string;
  published?: string;
  vulnStatus?: string;
  cisaExploitAdd?: string;
  metrics?: Partial<Record<'cvssMetricV40' | 'cvssMetricV31' | 'cvssMetricV30' | 'cvssMetricV2', Metric[]>>;
  weaknesses?: Array<{ description?: Array<{ value?: string }> }>;
  configurations?: Array<{ nodes?: Array<{ cpeMatch?: Array<{ vulnerable?: boolean; criteria?: string }> }> }>;
  affected?: Array<{ affectedData?: Array<{ vendor?: string; cpes?: string[] }> }>;
}

/** Both spellings: `cpe:2.3:o:...` and `cpe:/o:...`. */
const CPE_PART = /^cpe:(?:2\.3:|\/)([aoh]):/;
const NO_VENDOR = new Set(['', 'n/a', 'na', '-', '*', 'unknown', 'unspecified', '__proto__']);

/** The newest CVSS version wins, and within it the NVD's own score. */
function mainMetric(metrics: NvdFileCve['metrics']): Metric | undefined {
  for (const key of ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2'] as const) {
    const scored = (metrics?.[key] ?? []).filter((m) => typeof m.cvssData?.baseScore === 'number');
    const main = scored.find((m) => m.type === 'Primary') ?? scored[0];
    if (main) return main;
  }
  return undefined;
}

function vectorFlags(vector: string | undefined): number {
  const parts = new Map((vector ?? '').split('/').map((p) => p.split(':', 2) as [string, string]));
  const attack = parts.get('AV');
  if (!attack) return 0;
  const hit = (v4: string, older: string) => (parts.get(v4) ?? parts.get(older) ?? 'N') !== 'N';
  let flags = IMPACT_KNOWN;
  if (hit('VC', 'C')) flags |= CONFIDENTIALITY;
  if (hit('VI', 'I')) flags |= INTEGRITY;
  if (hit('VA', 'A')) flags |= AVAILABILITY;
  // CVSS 2 calls it authentication.
  const privileges = parts.get('PR') ?? parts.get('Au');
  if (privileges) flags |= REACH_KNOWN;
  if (attack === 'N' && privileges === 'N') flags |= REMOTE;
  return flags;
}

function productsOf(cve: NvdFileCve): { types: number; vendors: string[] } {
  let types = 0;
  const vendors = new Set<string>();
  for (const config of cve.configurations ?? [])
    for (const node of config.nodes ?? [])
      for (const match of node.cpeMatch ?? []) {
        if (!match.vulnerable) continue;
        const [, , part, vendor] = (match.criteria ?? '').split(':', 4);
        types |= TYPE_BITS[part] ?? 0;
        if (vendor) vendors.add(vendor);
      }
  const affected = (cve.affected ?? []).flatMap((a) => a.affectedData ?? []);
  if (types === 0) {
    for (const entry of affected) for (const cpe of entry.cpes ?? []) types |= TYPE_BITS[CPE_PART.exec(cpe)?.[1] ?? ''] ?? 0;
  }
  if (vendors.size === 0) for (const entry of affected) vendors.add(String(entry.vendor ?? ''));
  const clean = new Set([...vendors].map((v) => v.toLowerCase().trim().slice(0, 120)));
  return { types, vendors: [...clean].filter((v) => !NO_VENDOR.has(v)).slice(0, MAX_VENDORS_PER_CVE) };
}

/** Gives every text a number, so that a row stays short. */
function numbering() {
  const list: string[] = [];
  const known = new Map<string, number>();
  const numberOf = (text: string) => {
    let n = known.get(text);
    if (n === undefined) {
      n = list.push(text) - 1;
      known.set(text, n);
    }
    return n;
  };
  return { list, numberOf };
}

/** Collects the CVEs of one file. */
export function yearCollector() {
  const vendors = numbering();
  const weaknesses = numbering();
  const rows: Row[] = [];
  let kev = 0;
  const add = (cve: NvdFileCve) => {
    if (cve.vulnStatus === 'Rejected') return;
    if (cve.cisaExploitAdd) kev++;
    const published = Date.parse(`${cve.published ?? ''}Z`);
    if (!(published >= Date.UTC(FIRST_YEAR, 0, 1))) return;
    const metric = mainMetric(cve.metrics);
    const severity = metric?.cvssData?.baseSeverity ?? metric?.baseSeverity ?? '';
    const products = productsOf(cve);
    const cwes = new Set((cve.weaknesses ?? []).flatMap((w) => (w.description ?? []).map((d) => d.value ?? '')));
    rows.push([
      Math.floor(published / MIN_MS),
      SEVERITY_INDEX[severity.toUpperCase()] ?? UNKNOWN_SEVERITY,
      vectorFlags(metric?.cvssData?.vectorString) | (cve.cisaExploitAdd ? KEV : 0),
      products.types,
      products.vendors.map(vendors.numberOf),
      [...cwes].filter((id) => /^CWE-\d{1,5}$/.test(id)).map(weaknesses.numberOf),
    ]);
  };
  return { add, result: () => ({ kev, vendors: vendors.list, weaknesses: weaknesses.list, rows }) };
}

// ---------------------------------------------------------------- one file

/**
 * Reads the `{"cve": ...}` objects of a file one by one. A file is larger than the longest text
 * that JavaScript can hold, so it cannot be parsed as a whole.
 */
export async function readCves(chunks: AsyncIterable<Buffer>, onCve: (cve: NvdFileCve) => void): Promise<void> {
  const [QUOTE, BACKSLASH, OPEN, CLOSE] = [0x22, 0x5c, 0x7b, 0x7d];
  let depth = 0;
  let inText = false;
  let escaped = false;
  let parts: Buffer[] | null = null;
  let size = 0;
  for await (const chunk of chunks) {
    let from = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (inText) {
        if (escaped) escaped = false;
        else if (c === BACKSLASH) escaped = true;
        else if (c === QUOTE) inText = false;
      } else if (c === QUOTE) inText = true;
      else if (c === OPEN && ++depth === 2) {
        parts = [];
        size = 0;
        from = i;
      } else if (c === CLOSE && depth-- === 2 && parts) {
        parts.push(chunk.subarray(from, i + 1));
        const { cve } = JSON.parse(Buffer.concat(parts).toString('utf8')) as { cve?: NvdFileCve };
        if (cve) onCve(cve);
        parts = null;
      }
    }
    if (parts) {
      parts.push(chunk.subarray(from));
      size += chunk.length - from;
      if (size > MAX_CVE_BYTES) throw new Error('NVD file: one entry is too large');
    }
  }
  if (depth !== 0 || inText) throw new Error('NVD file: cut off');
}

interface FileInfo {
  modified: string;
  sha256: string;
}

async function fileInfo(year: number): Promise<FileInfo> {
  const text = await fetchTextWithTimeout(`${FILE_BASE}${year}.meta`, { timeoutMs: 20_000, maxBytes: 5000, redirect: 'error' });
  const modified = Date.parse(/^lastModifiedDate:(\S+)/m.exec(text)?.[1] ?? '');
  const sha256 = /^sha256:([0-9A-F]{64})\s*$/im.exec(text)?.[1];
  if (!Number.isFinite(modified) || modified > Date.now() + DAY_MS || !sha256) throw new Error(`NVD file ${year}: unreadable description`);
  return { modified: new Date(modified).toISOString(), sha256: sha256.toUpperCase() };
}

/** Passes a stream on until it is longer than allowed. */
export function limited(maxBytes: number, onChunk?: (chunk: Buffer) => void) {
  return async function* (source: AsyncIterable<Buffer>) {
    let total = 0;
    for await (const chunk of source) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('NVD file: too large');
      onChunk?.(chunk);
      yield chunk;
    }
  };
}

async function downloadYear(year: number, info: FileInfo): Promise<NvdYear> {
  const signal = AbortSignal.timeout(FILE_TIMEOUT_MS);
  const res = await fetch(`${FILE_BASE}${year}.json.gz`, { signal, redirect: 'error', cache: 'no-store', credentials: 'omit' });
  if (!res.ok || !res.body) throw new Error(`NVD file ${year}: HTTP ${res.status}`);
  const hash = crypto.createHash('sha256');
  const collector = yearCollector();
  await pipeline(
    Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
    limited(MAX_FILE_BYTES),
    createGunzip({ chunkSize: 1 << 17 }),
    limited(MAX_UNPACKED_BYTES, (chunk) => hash.update(chunk)),
    (source: AsyncIterable<Buffer>) => readCves(source, collector.add),
    { signal }
  );
  if (hash.digest('hex').toUpperCase() !== info.sha256) throw new Error(`NVD file ${year}: wrong checksum`);
  const now = new Date().toISOString();
  return { version: 1, ...info, checked_at: now, read_at: now, ...collector.result() };
}

// ---------------------------------------------------------------- files on disk

function dataPath(...names: string[]): string {
  return path.join(/* turbopackIgnore: true */ path.dirname(resolveDbPath()), ...names);
}
const snapshotPath = () => dataPath('nvd-landscape.json');
const yearPath = (year: number) => dataPath('nvd-landscape', `${year}.json.gz`);

/** A crash in the middle leaves the old file as it was. */
function writeWhole(target: string, content: string | Buffer): void {
  fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  fs.writeFileSync(/* turbopackIgnore: true */ tmp, content);
  fs.renameSync(/* turbopackIgnore: true */ tmp, /* turbopackIgnore: true */ target);
}

function readYear(year: number): NvdYear | null {
  try {
    const raw = gunzipSync(fs.readFileSync(/* turbopackIgnore: true */ yearPath(year))).toString('utf8');
    const parsed = fileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const writeYear = (year: number, data: NvdYear) => writeWhole(yearPath(year), gzipSync(JSON.stringify(data)));

const bins = z.array(count).length(10);
const severitySchema = z.object({ Critical: count, High: count, Medium: count, Low: count, Unknown: count });
const categorySchema = z.object({ total: count, critical: count, kev: count, severity: severitySchema, kevSeverity: severitySchema });
const sliceSchema = categorySchema.extend({
  categories: z.record(z.string(), categorySchema),
  insights: z
    .object({
      causes: z.record(z.string(), bins),
      causeKnown: bins,
      impactKnown: bins,
      impacts: z.object({ confidentiality: bins, integrity: bins, availability: bins }),
      remoteUnauthenticated: bins,
      reachKnown: bins,
    })
    .optional(),
});
const monthsSchema = z.record(z.string(), z.array(count).length(60));
const snapshotSchema = z.object({
  schema_version: z.literal(1),
  fetched_at: z.string().min(1),
  generated_at: z.string().min(1),
  coverage: z.object({ start: z.string(), end: z.string(), nvd_last_sync: z.string(), kev_last_sync: z.string() }),
  comparison_window: z.object({ partial_year: count, end_month_day: z.string(), end_time: z.string() }).nullable(),
  total_cves: count,
  catalog_kev: count,
  weakness_labels: z.record(z.string(), z.string()),
  years: z.array(sliceSchema.extend({ year: count, through: sliceSchema.optional() })).min(1),
  monthly: z.object({
    all: monthsSchema,
    categories: z.record(z.string(), monthsSchema),
    publishers: z.record(z.string(), monthsSchema),
  }),
});

export function readLandscapeSnapshot(): LandscapeSnapshot | null {
  try {
    const raw = fs.readFileSync(/* turbopackIgnore: true */ snapshotPath(), 'utf8');
    const parsed = snapshotSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const writeLandscapeSnapshot = (snapshot: LandscapeSnapshot) => writeWhole(snapshotPath(), JSON.stringify(snapshot));

// ---------------------------------------------------------------- counting

const severityCounts = (): LandscapeSeverityCounts => ({ Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 });
const SEVERITIES = Object.keys(severityCounts()) as Array<keyof LandscapeSeverityCounts>;
const tenZeros = () => new Array<number>(10).fill(0);
const categorySlice = () => ({ total: 0, critical: 0, kev: 0, severity: severityCounts(), kevSeverity: severityCounts() });

type FullSlice = LandscapeYearSlice & { insights: LandscapeInsights };
const yearSlice = (): FullSlice => ({
  ...categorySlice(),
  categories: Object.fromEntries(LANDSCAPE_CATEGORIES.map((c) => [c, categorySlice()])),
  insights: {
    causes: {},
    causeKnown: tenZeros(),
    impactKnown: tenZeros(),
    impacts: { confidentiality: tenZeros(), integrity: tenZeros(), availability: tenZeros() },
    remoteUnauthenticated: tenZeros(),
    reachKnown: tenZeros(),
  },
});

function countInto(slice: ReturnType<typeof categorySlice>, severity: number, kev: boolean): void {
  slice.total++;
  slice.severity[SEVERITIES[severity]]++;
  if (severity === 0) slice.critical++;
  if (!kev) return;
  slice.kev++;
  slice.kevSeverity[SEVERITIES[severity]]++;
}

const LEGAL_WORDS = /\b(?:inc|corporation|corp|ltd|llc|foundation|software|gmbh|co|ag|se)\b/g;
/** "Red Hat, Inc." and "redhat" are one vendor when looking for its product type. */
const vendorKey = (name: string) => name.replace(LEGAL_WORDS, '').replace(/[^a-z0-9]/g, '');

const typesOf = (bits: number) => LANDSCAPE_CATEGORIES.filter((_, i) => bits & (1 << i));

/** The product type that most known CVEs of a vendor have. */
function vendorTypes(files: NvdYear[]): Map<string, number> {
  const seen = new Map<string, number[]>();
  for (const file of files) {
    const keys = file.vendors.map(vendorKey);
    for (const [, , , types, vendors] of file.rows) {
      if (types === 0) continue;
      for (const key of new Set(vendors.map((v) => keys[v]))) {
        const counts = seen.get(key) ?? [0, 0, 0, 0];
        counts[3]++;
        for (let i = 0; i < 3; i++) if (types & (1 << i)) counts[i]++;
        seen.set(key, counts);
      }
    }
  }
  const out = new Map<string, number>();
  for (const [key, counts] of seen) {
    const best = counts.indexOf(Math.max(...counts.slice(0, 3)));
    if (key && counts[best] / counts[3] >= TYPE_SHARE) out.set(key, 1 << best);
  }
  return out;
}

const addMonth = (map: Map<string, Map<number, number[]>>, name: string, year: number, bin: number) => {
  let years = map.get(name);
  if (!years) map.set(name, (years = new Map()));
  let months = years.get(year);
  if (!months) years.set(year, (months = new Array<number>(60).fill(0)));
  months[bin]++;
};
const plain = (years: Map<number, number[]> | undefined) => Object.fromEntries(years ?? []);

function trimCauses(slice: FullSlice, labels: Record<string, string>): void {
  const total = (list: number[]) => list.slice(0, 5).reduce((a, b) => a + b, 0);
  const top = Object.entries(slice.insights.causes)
    .sort(([a, x], [b, y]) => total(y) - total(x) || a.localeCompare(b))
    .slice(0, MAX_WEAKNESSES);
  slice.insights.causes = Object.fromEntries(top);
  for (const [id] of top) if (CWE_NAMES[id]) labels[id] = CWE_NAMES[id];
}

/** Counts all CVEs published up to `end`, the moment the newest file was made. */
export function buildLandscapeSnapshot(files: NvdYear[], end: string, fetchedAt: string): LandscapeSnapshot {
  const endMinute = Date.parse(end) / MIN_MS;
  const lastYear = new Date(end).getUTCFullYear();
  const years = new Map<number, { full: FullSlice; through: FullSlice; from: number; cut: number }>();
  for (let year = FIRST_YEAR; year <= lastYear; year++) {
    const from = Date.UTC(year, 0, 1) / MIN_MS;
    // The same date and time of day in every year.
    const cut = Date.parse(`${year}${end.slice(4)}`) / MIN_MS;
    years.set(year, { full: yearSlice(), through: yearSlice(), from, cut: Number.isFinite(cut) ? cut : Date.UTC(year, 2, 1) / MIN_MS });
  }
  const types = vendorTypes(files);
  const months = new Map<string, Map<number, number[]>>();
  const categoryMonths = new Map<string, Map<number, number[]>>();
  const publisherMonths = new Map<string, Map<number, number[]>>();
  const publisherTotals = new Map<string, number>();
  let total = 0;

  for (const file of files) {
    const fileTypes = file.vendors.map((v) => types.get(vendorKey(v)) ?? 0);
    for (const [minute, severity, flags, known, vendors, weaknesses] of file.rows) {
      const published = new Date(minute * MIN_MS);
      const year = published.getUTCFullYear();
      const entry = years.get(year);
      if (!entry || minute > endMinute) continue;
      total++;
      const kev = (flags & KEV) !== 0;
      const categories = typesOf(known || vendors.reduce((bits, v) => bits | fileTypes[v], 0));
      if (categories.length === 0) categories.push('Unknown');

      const bin = published.getUTCMonth() * 5 + severity;
      addMonth(months, 'all', year, bin);
      for (const category of categories) addMonth(categoryMonths, category, year, bin);
      for (const v of vendors) {
        addMonth(publisherMonths, file.vendors[v], year, bin);
        publisherTotals.set(file.vendors[v], (publisherTotals.get(file.vendors[v]) ?? 0) + 1);
      }

      for (const slice of minute <= entry.cut ? [entry.full, entry.through] : [entry.full]) {
        countInto(slice, severity, kev);
        for (const category of categories) countInto(slice.categories[category], severity, kev);
        // The first five places count all CVEs by severity, the last five those in CISA KEV.
        const places = kev ? [severity, severity + 5] : [severity];
        const { insights } = slice;
        for (const place of places) {
          if (flags & IMPACT_KNOWN) insights.impactKnown[place]++;
          if (flags & CONFIDENTIALITY) insights.impacts.confidentiality[place]++;
          if (flags & INTEGRITY) insights.impacts.integrity[place]++;
          if (flags & AVAILABILITY) insights.impacts.availability[place]++;
          if (flags & REACH_KNOWN) insights.reachKnown[place]++;
          if (flags & REMOTE) insights.remoteUnauthenticated[place]++;
          if (weaknesses.length > 0) insights.causeKnown[place]++;
          for (const w of weaknesses) (insights.causes[file.weaknesses[w]] ??= tenZeros())[place]++;
        }
      }
    }
  }

  const weakness_labels: Record<string, string> = {};
  for (const { full, through } of years.values()) {
    trimCauses(full, weakness_labels);
    trimCauses(through, weakness_labels);
  }
  const publishers = [...publisherTotals].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, MAX_PUBLISHERS);
  return {
    schema_version: 1,
    fetched_at: fetchedAt,
    generated_at: end,
    coverage: { start: `${FIRST_YEAR}-01-01T00:00:00.000Z`, end, nvd_last_sync: end, kev_last_sync: end },
    comparison_window: { partial_year: lastYear, end_month_day: end.slice(5, 10), end_time: end.slice(11) },
    total_cves: total,
    catalog_kev: files.reduce((sum, f) => sum + f.kev, 0),
    weakness_labels,
    years: [...years].map(([year, { full, through }]) => ({ year, ...full, through })),
    monthly: {
      all: plain(months.get('all')),
      categories: Object.fromEntries(LANDSCAPE_CATEGORIES.map((c) => [c, plain(categoryMonths.get(c))])),
      publishers: Object.fromEntries(publishers.map(([name]) => [name, plain(publisherMonths.get(name))])),
    },
  };
}

// ---------------------------------------------------------------- refresh

export interface LandscapeRefreshResult {
  ok: boolean;
  snapshot: LandscapeSnapshot | null;
  error?: string;
}

let lastErrorAt: string | null = null;
let lastAttemptMs = 0;
let inflight: Promise<LandscapeRefreshResult> | null = null;

export const getLandscapeLastErrorAt = () => lastErrorAt;
export const isLandscapeRefreshing = () => inflight !== null;

export function resetLandscapeStateForTests(): void {
  lastErrorAt = null;
  lastAttemptMs = 0;
  inflight = null;
}

export function isLandscapeStale(snapshot: LandscapeSnapshot | null, nowMs: number = Date.now()): boolean {
  return !(nowMs - Date.parse(snapshot?.fetched_at ?? '') < FRESH_MS);
}

/** Shows the files in FEEDS like any other source. A failure here must not fail the refresh. */
function recordStatus(startMs: number, snapshot: LandscapeSnapshot | null, error: string | null): void {
  try {
    if (snapshot) saveFeedNewest(LANDSCAPE_SOURCE_ID, [snapshot.generated_at]);
    upsertFeedStatus({
      source_id: LANDSCAPE_SOURCE_ID,
      source_name: 'NVD yearly files (landscape charts)',
      source_type: 'charts',
      last_attempt_at: new Date(startMs).toISOString(),
      last_success_at: snapshot ? new Date().toISOString() : null,
      status: snapshot ? 'ok' : 'error',
      items_fetched: snapshot?.total_cves ?? 0,
      duration_ms: Date.now() - startMs,
      error_message: error?.slice(0, 240) ?? null,
    });
  } catch {
    // The charts work without it.
  }
}

const ATTEMPT_KEY = 'nvd_landscape_attempt';

/** Saved at the start and at the end: a restart in between, or a slow failure, must not skip the pause. */
function saveAttempt(): void {
  lastAttemptMs = Date.now();
  try {
    setMeta(ATTEMPT_KEY, new Date(lastAttemptMs).toISOString());
  } catch {
    // The time in memory is enough until a restart.
  }
}

/** The last known attempt, also from before a restart. Times in the future come from a clock that was wrong. */
function lastAttempt(existing: LandscapeSnapshot | null, nowMs: number): number {
  let stored: string | null | undefined;
  try {
    stored = getMeta(ATTEMPT_KEY);
  } catch {
    // The other two times are enough.
  }
  const times = [lastAttemptMs, Date.parse(existing?.fetched_at ?? ''), Date.parse(stored ?? '')];
  return Math.max(0, ...times.filter((t) => t <= nowMs));
}

async function updateYear(year: number, currentYear: number): Promise<NvdYear> {
  const stored = readYear(year);
  if (stored && year < currentYear - 1 && Date.now() - Date.parse(stored.checked_at) < OLD_FILE_PAUSE_MS) {
    return stored;
  }
  try {
    const info = await fileInfo(year);
    const data =
      stored?.sha256 === info.sha256
        ? { ...stored, checked_at: new Date().toISOString() }
        : await downloadYear(year, info);
    writeYear(year, data);
    return data;
  } catch (err) {
    // One older file that fails for a day changes little. The newest files decide the date of the data.
    if (!stored || year >= currentYear - 1) throw err;
    console.warn('[nvd-landscape] kept the last version of', year, err instanceof Error ? err.message : err);
    return stored;
  }
}

async function runRefresh(force: boolean): Promise<LandscapeRefreshResult> {
  const nowMs = Date.now();
  const existing = readLandscapeSnapshot();
  if (!force && existing && !isLandscapeStale(existing, nowMs)) return { ok: true, snapshot: existing };
  if (nowMs - lastAttempt(existing, nowMs) < MIN_PAUSE_MS) {
    return { ok: existing !== null, snapshot: existing, ...(existing ? {} : { error: 'Tried less than 5 minutes ago' }) };
  }
  saveAttempt();

  try {
    const currentYear = new Date(nowMs).getUTCFullYear();
    const files: NvdYear[] = [];
    // The newest first: when it fails, nothing else is downloaded.
    for (let year = currentYear; year >= FIRST_FILE; year--) {
      try {
        files.push(await updateYear(year, currentYear));
        // Lets waiting requests go first.
        await new Promise((resolve) => setImmediate(resolve));
      } catch (err) {
        // In the first days of January the file of the new year does not exist yet.
        const missing = year === currentYear && new Date(nowMs).getUTCMonth() === 0 && /HTTP 40[34]/.test(String(err));
        if (!missing) throw err;
      }
    }
    const fetchedAt = new Date().toISOString();
    // Also counts files that an earlier run read before it failed.
    const unchanged = existing && files.every((f) => f.read_at <= existing.fetched_at);
    const snapshot = unchanged
      ? { ...existing, fetched_at: fetchedAt }
      : buildLandscapeSnapshot(files, files[0].modified, fetchedAt);
    writeLandscapeSnapshot(snapshot);
    lastErrorAt = null;
    recordStatus(nowMs, snapshot, null);
    return { ok: true, snapshot };
  } catch (err) {
    lastErrorAt = new Date(nowMs).toISOString();
    const detail = err instanceof Error ? err.message : String(err);
    console.warn('[nvd-landscape] refresh failed:', detail);
    // The text of a file error holds a path of the server, and FEEDS shows this message.
    const message = err instanceof Error && 'path' in err ? 'Could not save the files' : detail;
    recordStatus(nowMs, null, message);
    return { ok: false, snapshot: existing, error: message };
  } finally {
    saveAttempt();
  }
}

/** Checks the files and counts again when one has changed. Only one run at a time; never rejects. */
export function refreshLandscapeSnapshot(options?: { force?: boolean }): Promise<LandscapeRefreshResult> {
  inflight ??= runRefresh(options?.force ?? false).finally(() => {
    inflight = null;
  });
  return inflight;
}
