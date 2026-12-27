import type { FeedDefinition } from '../types';

export interface SyncIntervals {
  rss: number;
  vuln: number;
}

export const DEFAULT_INTERVALS: SyncIntervals = { rss: 15, vuln: 30 };
const FAST_MIN = 5;
/** The data of the global landscape charts. */
export const LANDSCAPE_SOURCE_ID = 'nvd-landscape';
export const LANDSCAPE_INTERVAL_MIN = 360;
const FAST_SOURCES = new Set(['cve-list', 'cisa-kev']);

/** The given intervals within their limits; a missing one gets its default. */
export function cleanIntervals(raw: unknown): SyncIntervals {
  const value = (raw ?? {}) as { rss?: unknown; vuln?: unknown };
  const pick = (n: unknown, min: number, fallback: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.min(1440, Math.max(min, n)) : fallback;
  return { rss: pick(value.rss, 5, DEFAULT_INTERVALS.rss), vuln: pick(value.vuln, 10, DEFAULT_INTERVALS.vuln) };
}

/** Minutes between scheduled checks. Fast sources have a fixed pace, the settings rule the rest. */
export function sourceIntervalMin(id: string, intervals: SyncIntervals, feed?: FeedDefinition): number {
  if (feed?.interval_minutes) return feed.interval_minutes;
  if (FAST_SOURCES.has(id)) return FAST_MIN;
  if (id === LANDSCAPE_SOURCE_ID) return Math.max(LANDSCAPE_INTERVAL_MIN, intervals.vuln);
  if (!feed || feed.category === 'advisory') return intervals.vuln;
  return feed.category === 'research' ? intervals.rss : FAST_MIN;
}

/** Counted from the last attempt, so that a failing slow source is not asked more often. */
export function isDue(lastAttemptAt: string | null | undefined, intervalMin: number, nowMs: number): boolean {
  const last = Date.parse(lastAttemptAt ?? '');
  // Half a fast interval of slack, for timers that fire a little early.
  return !Number.isFinite(last) || nowMs - last >= (intervalMin - FAST_MIN / 2) * 60_000;
}
