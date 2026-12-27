import { LANDSCAPE_SOURCE_ID } from './sources/schedule';
import type { FeedStatus } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How old the newest item of a source may be. Sources without a limit show the age only. */
const NEWEST_LIMIT_MS: Record<string, number> = {
  'cve-list': DAY_MS,
  'nvd-cve': DAY_MS,
  'github-advisories': 4 * DAY_MS,
  bleepingcomputer: 4 * DAY_MS,
  thehackernews: 4 * DAY_MS,
  securityweek: 4 * DAY_MS,
  darkreading: 4 * DAY_MS,
  therecord: 4 * DAY_MS,
  'ransomware-leaks': 4 * DAY_MS,
  'cisa-kev': 21 * DAY_MS,
  'cisa-advisories': 21 * DAY_MS,
  // New every night.
  [LANDSCAPE_SOURCE_ID]: 3 * DAY_MS,
};

function span(ms: number): string {
  if (ms < HOUR_MS) return `${Math.round(ms / 60_000)}m`;
  return ms < 2 * DAY_MS ? `${Math.round(ms / HOUR_MS)}h` : `${Math.round(ms / DAY_MS)}d`;
}

interface FeedTimes {
  intervalMin: number;
  newestAt: string | null;
  /** False for a source no longer checked. */
  active: boolean;
  /** The first failure of a source that never worked. */
  failingSince?: string | null;
  nowMs: number;
}

const tooOld = (status: FeedStatus, { newestAt, nowMs }: FeedTimes) =>
  nowMs - Date.parse(newestAt ?? '') > (NEWEST_LIMIT_MS[status.source_id] ?? Infinity);

/** True once a source is silent for longer than a short outage. */
export function feedStopped(status: FeedStatus, times: FeedTimes): boolean {
  if (!times.active) return false;
  const limitMs = Math.max((3 * times.intervalMin + 5) * 60_000, HOUR_MS);
  // A source that never worked counts from its first failure on.
  const since = status.last_success_at ?? times.failingSince ?? '';
  return times.nowMs - Date.parse(since) > limitMs || tooOld(status, times);
}

const SYNC_LIMIT_MS = HOUR_MS / 2;

/** The last check of any source when that is over 30 minutes ago, otherwise null. */
export function syncStoppedSince(statuses: FeedStatus[], nowMs: number): string | null {
  // Opening the charts also downloads the landscape data, so it says nothing about the sync.
  const synced = statuses.filter((s) => s.source_id !== LANDSCAPE_SOURCE_ID);
  const last = synced.map((s) => s.last_attempt_at ?? '').sort().at(-1);
  return last && nowMs - Date.parse(last) > SYNC_LIMIT_MS ? last : null;
}

/** Why a source counts as failing or behind, or null. */
export function feedWarning(status: FeedStatus, options: FeedTimes): string | null {
  if (status.status === 'error') return `Failing: ${status.error_message ?? 'last check failed'}`;
  if (!options.active) return null;

  const sinceSuccess = options.nowMs - Date.parse(status.last_success_at ?? '');
  if (sinceSuccess > (3 * options.intervalMin + 5) * 60_000) {
    return `No successful check for ${span(sinceSuccess)}`;
  }
  if (tooOld(status, options)) {
    return `Newest item is ${span(options.nowMs - Date.parse(options.newestAt ?? ''))} old`;
  }
  return null;
}
