import { getDb, type SQLiteDatabase } from '../db/client';
import { getMeta, setMeta } from '../db/repository';
import { capText, fetchTextWithTimeout, parseIsoDate } from './http';
import { parseFeedDate } from './feed-text';
import type { RawIntelItem, Severity } from '../types';

export const NVD_API_BASE = 'https://services.nvd.nist.gov/rest/json/cves/2.0';

interface NvdMetricData {
  cvssData?: {
    baseScore?: number;
    baseSeverity?: string;
    vectorString?: string;
  };
  baseSeverity?: string;
}

export interface NvdCveWrapper {
  cve?: {
    id?: string;
    published?: string;
    lastModified?: string;
    vulnStatus?: string;
    descriptions?: Array<{ lang?: string; value?: string }>;
    metrics?: {
      cvssMetricV40?: NvdMetricData[];
      cvssMetricV31?: NvdMetricData[];
      cvssMetricV30?: NvdMetricData[];
      cvssMetricV2?: NvdMetricData[];
    };
    weaknesses?: Array<{
      description?: Array<{ lang?: string; value?: string }>;
    }>;
    configurations?: Array<{
      nodes?: Array<{
        cpeMatch?: Array<{ criteria?: string }>;
      }>;
    }>;
  };
}

interface NvdApiResponse {
  totalResults?: number;
  vulnerabilities?: NvdCveWrapper[];
}

// A little over the NVD's 30-second window, for margin.
const NVD_WINDOW_MS = 31_000;
// Without a key the NVD allows 5 requests per window. Background fetches leave one for the sync.
const NVD_SYNC_LIMIT = 5;
const NVD_BACKGROUND_LIMIT = 4;

/**
 * Records a request start if fewer than `limit` started within the window, and returns 0.
 * Otherwise returns the milliseconds to wait. Stored, so the pace holds across processes.
 */
export function takeNvdSlot(nowMs: number, limit: number, db: SQLiteDatabase = getDb()): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    let stored: unknown;
    try {
      stored = JSON.parse(getMeta('nvd_request_starts', db) ?? '[]');
    } catch {
      stored = [];
    }
    const starts = (Array.isArray(stored) ? stored : [])
      .filter((t): t is number => typeof t === 'number' && Math.abs(nowMs - t) < NVD_WINDOW_MS)
      .sort((a, b) => a - b);

    let wait = 0;
    if (starts.length >= limit) {
      wait = Math.max(1, starts[starts.length - limit] + NVD_WINDOW_MS - nowMs);
    } else {
      setMeta('nvd_request_starts', JSON.stringify([...starts, nowMs]), db);
    }
    db.exec('COMMIT');
    return wait;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** The only door to the NVD API: waits for a free slot, then requests. */
export async function nvdRequest(
  query: string,
  options: { background?: boolean; timeoutMs?: number } = {}
): Promise<string> {
  const limit = options.background ? NVD_BACKGROUND_LIMIT : NVD_SYNC_LIMIT;
  let wait = takeNvdSlot(Date.now(), limit);
  while (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait = takeNvdSlot(Date.now(), limit);
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (process.env.NVD_API_KEY?.trim()) {
    headers.apiKey = process.env.NVD_API_KEY.trim();
  }
  return fetchTextWithTimeout(`${NVD_API_BASE}?${query}`, {
    timeoutMs: options.timeoutMs ?? 25000,
    headers,
    maxBytes: 30_000_000,
    // fetch would send the key along to another host.
    redirect: 'error',
  });
}

function primaryMetric(
  metrics?: NonNullable<NvdCveWrapper['cve']>['metrics']
): NvdMetricData | undefined {
  return (
    metrics?.cvssMetricV40?.[0] ??
    metrics?.cvssMetricV31?.[0] ??
    metrics?.cvssMetricV30?.[0] ??
    metrics?.cvssMetricV2?.[0]
  );
}

export function validScore(score: unknown): number | null {
  return typeof score === 'number' && score >= 0 && score <= 10 ? score : null;
}

export function nvdCvssScore(metrics?: NonNullable<NvdCveWrapper['cve']>['metrics']): number | null {
  const score = primaryMetric(metrics)?.cvssData?.baseScore;
  return validScore(score);
}

export function mapSeverity(raw?: string | null, score?: number | null): Severity {
  const upper = (raw ?? '').toUpperCase();
  if (upper === 'CRITICAL' || upper === 'HIGH' || upper === 'MEDIUM' || upper === 'LOW') {
    return upper;
  }
  if (typeof score === 'number') {
    if (score >= 9.0) return 'CRITICAL';
    if (score >= 7.0) return 'HIGH';
    if (score >= 4.0) return 'MEDIUM';
    return 'LOW';
  }
  return 'INFO';
}

function extractVendorsProductsFromCpe(
  configs?: NvdCveWrapper['cve'] extends infer C ? (C extends { configurations?: infer F } ? F : never) : never
): { vendors: string[]; products: string[] } {
  const vendors = new Set<string>();
  const products = new Set<string>();
  for (const cfg of configs ?? []) {
    for (const node of cfg.nodes ?? []) {
      for (const match of node.cpeMatch ?? []) {
        const criteria = match.criteria ?? '';
        // cpe:2.3:a:vendor:product:version:...
        const parts = criteria.split(':');
        if (parts.length >= 5) {
          const vendor = parts[3]?.replaceAll('_', ' ').trim();
          const product = parts[4]?.replaceAll('_', ' ').trim();
          if (vendor && vendor !== '*') vendors.add(vendor);
          if (product && product !== '*') products.add(product);
        }
      }
    }
  }
  return {
    vendors: Array.from(vendors).slice(0, 8),
    products: Array.from(products).slice(0, 8),
  };
}

export function parseNvdResponse(payload: NvdApiResponse): RawIntelItem[] {
  const list = Array.isArray(payload.vulnerabilities) ? payload.vulnerabilities : [];
  const items: RawIntelItem[] = [];

  for (const wrapper of list) {
    const cve = wrapper.cve;
    if (!cve?.id) continue;
    if (cve.vulnStatus === 'Rejected') continue;

    const cveId = cve.id.toUpperCase();
    const enDesc = capText(
      cve.descriptions?.find((d) => d.lang === 'en')?.value?.trim() ||
        cve.descriptions?.[0]?.value?.trim() ||
        'No description provided.',
      4000
    );
    const published = parseFeedDate(cve.published ?? '');

    const metric = primaryMetric(cve.metrics);
    const cvssScore = nvdCvssScore(cve.metrics);
    const cvssVector = metric?.cvssData?.vectorString ?? null;
    const severity = mapSeverity(metric?.cvssData?.baseSeverity ?? metric?.baseSeverity, cvssScore);

    const cweSet = new Set<string>();
    for (const w of cve.weaknesses ?? []) {
      for (const d of w.description ?? []) {
        if (d.value && /^CWE-\d+$/i.test(d.value.trim())) {
          cweSet.add(d.value.trim().toUpperCase());
        }
      }
    }

    const { vendors, products } = extractVendorsProductsFromCpe(cve.configurations);
    const labelPrefix =
      vendors.length > 0 && products.length > 0
        ? `${vendors[0]} ${products[0]}`
        : vendors[0] || cveId;

    const shortSnippet = enDesc.length > 110 ? `${enDesc.slice(0, 107).trim()}...` : enDesc;
    const title = `${labelPrefix}: ${shortSnippet}`;

    items.push({
      id: cveId,
      item_type: 'cve',
      source_id: 'nvd-cve',
      source_name: 'NVD CVE 2.0',
      title,
      summary: enDesc,
      url: `https://nvd.nist.gov/vuln/detail/${cveId}`,
      published_at: published ?? new Date().toISOString(),
      updated_at: parseFeedDate(cve.lastModified ?? cve.published ?? '') ?? new Date().toISOString(),
      ...(published ? {} : { date_missing: true }),
      cve_id: cveId,
      cvss_score: cvssScore,
      cvss_vector: cvssVector,
      severity,
      cwe_ids: Array.from(cweSet),
      vendors,
      products,
      is_kev: false,
    });
  }

  return items;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PAGE_SIZE = 2000;
const MAX_PAGES = 10;
// A long check keeps the next news check waiting.
const MAX_CHECK_MS = 4 * 60 * 1000;

interface NvdWindow {
  kind: 'pub' | 'mod';
  start: string;
  end: string;
  index: number;
  total?: number;
}

function readNvdState(): { done_to: string | null; resume: NvdWindow | null } {
  try {
    const raw = JSON.parse(getMeta('nvd_check') ?? '{}') as { done_to?: unknown; resume?: NvdWindow | null };
    const r = raw.resume;
    const resume =
      r &&
      (r.kind === 'pub' || r.kind === 'mod') &&
      parseIsoDate(r.start) &&
      parseIsoDate(r.end) &&
      Number.isInteger(r.index) &&
      r.index >= 0
        ? r
        : null;
    return { done_to: parseIsoDate(raw.done_to), resume };
  } catch {
    return { done_to: null, resume: null };
  }
}

/**
 * Fetches every CVE published in the last 7 days the first time, and afterwards every
 * CVE modified since the last complete check. Each page is stored before the next one.
 * The position moves on only after a complete check.
 */
export async function runNvdCheck(
  store: (items: RawIntelItem[]) => Promise<number>,
  warn: (message: string) => void
): Promise<{ stored: number; newest: string | null }> {
  const started = Date.now();
  const state = readNvdState();
  const nowIso = new Date(started).toISOString();
  const window: NvdWindow = state.resume ?? {
    kind: state.done_to ? 'mod' : 'pub',
    start: new Date(
      state.done_to
        ? Math.max(Date.parse(state.done_to) - HOUR_MS, started - 30 * DAY_MS)
        : started - 7 * DAY_MS
    ).toISOString(),
    end: nowIso,
    index: 0,
  };
  const fmt = (iso: string) => encodeURIComponent(iso.replace(/\.\d{3}Z$/, '.000'));
  const prefix = window.kind === 'pub' ? 'pub' : 'lastMod';
  const range = `${prefix}StartDate=${fmt(window.start)}&${prefix}EndDate=${fmt(window.end)}`;
  const exists = getDb().prepare('SELECT 1 FROM intel_items WHERE id = ?');

  let { index, total } = window;
  let stored = 0;
  let newest: string | null = null;
  let complete = false;
  let failure = '';

  try {
    for (let page = 0; page < MAX_PAGES && !complete && Date.now() - started < MAX_CHECK_MS; page++) {
      const payload = JSON.parse(
        await nvdRequest(`${range}&resultsPerPage=${PAGE_SIZE}&startIndex=${index}`, { timeoutMs: 60000 })
      ) as NvdApiResponse;
      const reported = payload.totalResults;
      if (typeof reported !== 'number' || !Number.isInteger(reported) || reported < 0) {
        throw new Error('NVD answer without a total');
      }
      // Entries that left the range moved the later ones forward: read that stretch again.
      if (total !== undefined && reported < total && index > 0) {
        index = Math.max(0, index - (total - reported));
        total = reported;
        continue;
      }
      total = reported;
      const received = Array.isArray(payload.vulnerabilities) ? payload.vulnerabilities.length : 0;
      const oldest = new Date(started - 30 * DAY_MS).toISOString();
      const items = parseNvdResponse(payload).filter(
        (i) => i.published_at >= oldest || exists.get(i.id)
      );
      stored += await store(items);
      for (const i of items) {
        if (!i.date_missing && i.published_at <= nowIso && (!newest || i.published_at > newest)) {
          newest = i.published_at;
        }
      }
      index += received;
      complete = index >= total;
      if (!complete && received === 0) {
        index = 0;
        failure = 'empty page';
        break;
      }
    }
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }

  if (complete) {
    setMeta('nvd_check', JSON.stringify({ done_to: window.end, resume: null }));
  } else {
    setMeta('nvd_check', JSON.stringify({ done_to: state.done_to, resume: { ...window, index, total } }));
    const progress = total === undefined ? '' : `${index} of ${total}`;
    warn(`Check incomplete: ${[progress, failure].filter(Boolean).join(' - ')}`);
  }
  return { stored, newest };
}
