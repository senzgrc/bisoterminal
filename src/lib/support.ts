/** Checks the terminal's own parts once a month: known vulnerabilities and end of support. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import lock from '../../package-lock.json';
import { getMeta, setMeta } from './db/repository';
import { readCapped } from './ingest/http';
import type { BriefActionItem } from './types';

const DAY_MS = 86_400_000;
const CHECK_DAYS = 30;
const RETRY_DAYS = 1;
const SILENT_DAYS = 45;
const WARN_DAYS = 183;
const URGENT_DAYS = 60;
const MAX_BYTES = 2_000_000;
const META_KEY = 'support_check';

const ADVISORIES_URL = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk';
const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'] as const;

const advisoriesSchema = z.record(z.string(), z.array(z.object({ severity: z.enum(SEVERITIES) })));
const releasesSchema = z.object({
  result: z.object({ releases: z.array(z.object({ name: z.string(), eolFrom: z.iso.date().nullish() })) }),
});
const storedSchema = z.object({
  versions: z.string(),
  attempt_at: z.number(),
  /** The last complete check, or the first attempt while there was none. */
  complete_at: z.number(),
  failed: z.boolean(),
  vulnerable: z.array(
    z.object({ name: z.string(), versions: z.string(), flaws: z.number(), severity: z.enum(SEVERITIES) })
  ),
  ends: z.array(z.object({ name: z.string(), version: z.string(), date: z.string() })),
});
type Stored = z.infer<typeof storedSchema>;

export interface Part {
  /** Name on endoflife.date. */
  id: string;
  name: string;
  version: string;
}

export interface Inventory {
  packages: Record<string, string[]>;
  parts: Part[];
}

function debianVersion(): string | null {
  try {
    const release = fs.readFileSync('/etc/os-release', 'utf8');
    return /^ID=debian$/m.test(release) ? (/^VERSION_ID="?(\d+)/m.exec(release)?.[1] ?? null) : null;
  } catch {
    return null;
  }
}

export function installedParts(): Inventory {
  const found = new Map<string, Set<string>>();
  for (const [key, entry] of Object.entries(lock.packages as Record<string, { version?: string }>)) {
    const name = key.split('node_modules/').at(-1);
    if (!name || !entry.version) continue;
    found.set(name, (found.get(name) ?? new Set()).add(entry.version));
  }
  const packages = Object.fromEntries([...found].map(([name, versions]) => [name, [...versions]]));
  const major = (name: string) => packages[name]?.[0].split('.')[0] ?? '';
  const debian = debianVersion();
  return {
    packages,
    parts: [
      { id: 'nextjs', name: 'Next.js', version: major('next') },
      { id: 'react', name: 'React', version: major('react') },
      { id: 'nodejs', name: 'Node.js', version: process.versions.node.split('.')[0] },
      ...(debian ? [{ id: 'debian', name: 'Debian', version: debian }] : []),
    ],
  };
}

const versionsKey = (inventory: Inventory) =>
  crypto.createHash('sha256').update(JSON.stringify(inventory)).digest('hex');

function readStored(): Stored | null {
  try {
    return storedSchema.parse(JSON.parse(getMeta(META_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

async function requestJson(url: string, body?: string): Promise<unknown> {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(await readCapped(res, MAX_BYTES));
}

async function findVulnerable({ packages }: Inventory): Promise<Stored['vulnerable']> {
  const advisories = advisoriesSchema.parse(await requestJson(ADVISORIES_URL, JSON.stringify(packages)));
  // Our own names only, so that no text of the answer is ever shown.
  return Object.keys(packages)
    .filter((name) => Object.hasOwn(advisories, name) && advisories[name].length > 0)
    .map((name) => ({
      name,
      versions: packages[name].join(' and '),
      flaws: advisories[name].length,
      severity: SEVERITIES[Math.max(...advisories[name].map((a) => SEVERITIES.indexOf(a.severity)))],
    }))
    .sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity));
}

async function findEnd({ id, name, version }: Part): Promise<Stored['ends']> {
  const { result } = releasesSchema.parse(await requestJson(`https://endoflife.date/api/v1/products/${id}`));
  const release = result.releases.find((r) => r.name === version);
  if (!release) throw new Error('Unknown version');
  return release.eolFrom ? [{ name, version, date: release.eolFrom }] : [];
}

function isDue(last: Stored | null, versions: string, nowMs: number): boolean {
  if (last?.versions !== versions || last.attempt_at > nowMs) return true;
  return nowMs - last.attempt_at >= (last.failed ? RETRY_DAYS : CHECK_DAYS) * DAY_MS;
}

async function check(inventory: Inventory): Promise<void> {
  const nowMs = Date.now();
  const versions = versionsKey(inventory);
  const last = readStored();
  if (!isDue(last, versions, nowMs)) return;

  const [vulnerable, ...ends] = await Promise.allSettled([
    findVulnerable(inventory),
    ...inventory.parts.map(findEnd),
  ]);
  const failed = [vulnerable, ...ends].some((r) => r.status === 'rejected');
  // What an earlier check found stays true only for the same versions.
  const earlier = last?.versions === versions ? last : null;
  const result: Stored = {
    versions,
    attempt_at: nowMs,
    complete_at: failed ? Math.min(last?.complete_at ?? nowMs, nowMs) : nowMs,
    failed,
    vulnerable: vulnerable.status === 'fulfilled' ? vulnerable.value : (earlier?.vulnerable ?? []),
    ends: ends.flatMap((r, i) =>
      r.status === 'fulfilled'
        ? r.value
        : (earlier?.ends.filter((e) => e.name === inventory.parts[i].name) ?? [])
    ),
  };
  setMeta(META_KEY, JSON.stringify(result));
}

let running: Promise<void> | null = null;

/** Never throws, and runs once at a time. Sends nothing while the last check is recent. */
export function checkSupport(inventory?: Inventory): Promise<void> {
  running ??= (async () => check(inventory ?? installedParts()))()
    .catch((err) => console.warn('[support] Check skipped:', err instanceof Error ? err.name : 'error'))
    .finally(() => (running = null));
  return running;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Warnings about the terminal itself, for SUGGESTED. A handled text never returns, so each text
 * holds what must bring it back: versions, number of flaws, and a code for packages not named.
 */
export function supportSuggestions(nowMs: number = Date.now()): BriefActionItem[] {
  const last = readStored();
  if (!last) return [];
  const item = (priority: 'P1' | 'P2', action: string, timeline: string): BriefActionItem => ({
    priority,
    action,
    owner: 'Terminal owner',
    timeline,
    related_ids: [],
  });
  const out: BriefActionItem[] = [];

  if (last.vulnerable.length > 0) {
    const worst = last.vulnerable[0].severity;
    const named = last.vulnerable.map(
      (v) => `${v.name} ${v.versions} (${v.flaws} ${v.flaws === 1 ? 'flaw' : 'flaws'}, ${v.severity})`
    );
    const rest = named.splice(8);
    const code = crypto.createHash('sha256').update(rest.join()).digest('hex').slice(0, 6);
    const urgent = worst === 'critical' || worst === 'high';
    out.push(
      item(
        urgent ? 'P1' : 'P2',
        `Update this terminal: known vulnerabilities in ${named.join(', ')}${rest.length > 0 ? ` and ${rest.length} more (list ${code})` : ''}`,
        urgent ? 'Within 7 days' : 'Within 30 days'
      )
    );
  }

  for (const { name, version, date } of last.ends) {
    const left = (Date.parse(date) - nowMs) / DAY_MS;
    if (!(left <= WARN_DAYS)) continue;
    const urgent = left <= URGENT_DAYS;
    out.push(
      item(
        urgent ? 'P1' : 'P2',
        `${urgent ? 'Upgrade now' : 'Plan the upgrade of this terminal'}: ${name} ${version} gets no security patches after ${date}`,
        `Due ${date}`
      )
    );
  }

  // Also when no check was tried at all, for example because the scheduled sync stopped.
  if (nowMs - last.complete_at >= SILENT_DAYS * DAY_MS) {
    out.push(
      item(
        'P2',
        `Check this terminal for updates by hand: its monthly support check has not worked since ${day(last.complete_at)}`,
        'Within 30 days'
      )
    );
  }
  return out;
}
