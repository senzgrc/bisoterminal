import crypto from 'node:crypto';
import { MAX_DARK_FEED_BYTES, capText, fetchJsonWithTimeout, pastDate, parseIsoDate, stripHtml } from './http';
import { analyzeLeakText, leakRegulations, leakWatchKeys } from '../dark/ail-analyzer';
import { clickableDarkUrl } from '../dark/defang';
import type { RawIntelItem, SectorProfile } from '../types';

export const RANSOMWARE_LIVE_RECENT_URL = 'https://api.ransomware.live/v2/recentvictims';
export const RANSOMLOOK_RECENT_URL = 'https://www.ransomlook.io/api/recent/80';

export interface RansomwareLiveVictim {
  victim?: string;
  post_title?: string;
  group?: string;
  group_name?: string;
  activity?: string;
  country?: string;
  attackdate?: string;
  discovered?: string;
  published?: string;
  description?: string;
  website?: string;
  claim_url?: string;
  permalink?: string;
  data_size?: string | null;
}

export interface RansomLookVictim {
  post_title?: string;
  group_name?: string;
  discovered?: string;
  description?: string;
  link?: string;
  website?: string;
}

interface NormalizedVictim {
  key: string;
  victim: string;
  group: string;
  sector: string | null;
  country: string | null;
  published_at: string;
  date_missing: boolean;
  description: string;
  url: string;
  source_name: string;
  data_size: string | null;
}

const MAX_NAME_CHARS = 500;
const MAX_DESCRIPTION_CHARS = 20_000;

function normName(name: string): string {
  const lower = name.toLowerCase();
  const latin = lower.replace(/[^a-z0-9]/g, '');
  // Latin names keep the ids they already have; other scripts would all become ''.
  if (latin && !/[^\P{L}\p{Script=Latin}]/u.test(lower)) return latin;
  return lower.replace(/[^\p{L}\p{M}\p{N}]/gu, '') || lower;
}

function normKey(group: string, victim: string): string {
  const g = normName(group);
  const v = normName(victim).slice(0, 48);
  return `${g}::${v}`;
}

/** The latest date: a leak is often revealed long after the attack, and its age counts from there. */
function latestDate(...values: Array<string | null | undefined>): string | null {
  let latest: string | null = null;
  for (const value of values) {
    const date = pastDate(parseIsoDate(value));
    // ISO dates: the later one is also the greater text.
    if (date !== null && (latest === null || date > latest)) latest = date;
  }
  return latest;
}

/** One broken entry must not stop the others. */
function records<T>(list: T[]): T[] {
  return Array.isArray(list) ? list.filter((row) => row !== null && typeof row === 'object') : [];
}

export function mergeAndNormalizeRansomwareVictims(
  liveList: RansomwareLiveVictim[],
  lookList: RansomLookVictim[],
  profile: SectorProfile,
  maxItems = 120
): RawIntelItem[] {
  const merged = new Map<string, NormalizedVictim>();

  for (const row of records(liveList)) {
    const victim = stripHtml(capText(row.victim ?? row.post_title, MAX_NAME_CHARS)).trim();
    const group = stripHtml(capText(row.group ?? row.group_name, MAX_NAME_CHARS)).trim();
    if (!victim || !group) continue;

    const key = normKey(group, victim);
    const sector = row.activity ? stripHtml(capText(row.activity, MAX_NAME_CHARS)).trim() : null;
    const country = row.country ? String(row.country).trim().toUpperCase().slice(0, 4) : null;
    const known = latestDate(row.attackdate, row.published, row.discovered);
    const published_at = known ?? new Date().toISOString();
    const description = stripHtml(capText(row.description, MAX_DESCRIPTION_CHARS));
    // claim_url is controlled by the gang, so it is never used as a link.
    const url =
      clickableDarkUrl(row.permalink ?? '', 'ransomware_gang') ||
      `https://www.ransomware.live/group/${encodeURIComponent(group.toLowerCase())}`;

    merged.set(key, {
      key,
      victim,
      group,
      sector: sector && sector.toLowerCase() !== 'not found' ? sector : null,
      country,
      published_at,
      date_missing: !known,
      description,
      url,
      source_name: 'Ransomware.live',
      data_size: row.data_size ? capText(row.data_size, MAX_NAME_CHARS) : null,
    });
  }

  for (const row of records(lookList)) {
    const victim = stripHtml(capText(row.post_title, MAX_NAME_CHARS)).trim();
    const group = stripHtml(capText(row.group_name, MAX_NAME_CHARS)).trim();
    if (!victim || !group) continue;

    const key = normKey(group, victim);
    const description = stripHtml(capText(row.description, MAX_DESCRIPTION_CHARS));
    const known = latestDate(row.discovered);
    const published_at = known ?? new Date().toISOString();
    const existing = merged.get(key);

    if (existing) {
      if (description.length > existing.description.length) {
        existing.description = description;
      }
      existing.source_name = 'Ransomware.live + RansomLook';
      if (known && (existing.date_missing || known > existing.published_at)) {
        existing.published_at = known;
        existing.date_missing = false;
      }
    } else {
      merged.set(key, {
        key,
        victim,
        group,
        sector: null,
        country: null,
        published_at,
        date_missing: !known,
        description,
        url: `https://www.ransomlook.io/group/${encodeURIComponent(group)}`,
        source_name: 'RansomLook',
        data_size: null,
      });
    }
  }

  const sorted = Array.from(merged.values())
    .sort((a, b) => b.published_at.localeCompare(a.published_at))
    .slice(0, maxItems);

  // The gang writes these fields, so they can hold personal data too.
  const masked = (value: string) => analyzeLeakText(value).redacted_excerpt;
  return sorted.map((v) => {
    const idHash = crypto.createHash('sha1').update(v.key).digest('hex').slice(0, 14).toUpperCase();
    const scanText = [v.victim, v.group, v.sector ?? '', v.description].join('\n');
    const scan = analyzeLeakText(scanText, {
      leakWatch: profile.dark_intel?.leak_watch,
      regulations: leakRegulations(profile),
      maxArtifacts: 15,
      excerptChars: MAX_DESCRIPTION_CHARS,
    });

    const metaParts = [
      `Group: ${masked(v.group)}`,
      v.sector ? `Sector: ${masked(v.sector)}` : null,
      v.country ? `Country: ${masked(v.country)}` : null,
      v.data_size ? `Data: ${masked(v.data_size)}` : null,
    ].filter(Boolean);

    const summaryBody = scan.redacted_excerpt || 'Ransomware extortion leak claim observed.';
    const summary = `${metaParts.join(' · ')}${summaryBody ? ` — ${summaryBody.slice(0, 480)}` : ''}`;

    return {
      id: `DARK-${idHash}`,
      item_type: 'dark_leak',
      source_id: 'ransomware-leaks',
      source_name: v.source_name,
      title: analyzeLeakText(`${v.victim} [${v.group.toUpperCase()}]${v.sector ? ` (${v.sector})` : ''}`)
        .redacted_excerpt,
      summary,
      // The link holds the group name.
      url: masked(v.group) === v.group.replace(/\s+/g, ' ').trim() ? v.url : '',
      published_at: v.published_at,
      updated_at: v.published_at,
      ...(v.date_missing ? { date_missing: true } : {}),
      severity: scan.leak_watch_hits.length > 0 ? 'CRITICAL' : 'HIGH',
      vendors: [],
      products: [],
      is_kev: false,
      dark_group: masked(v.group),
      dark_sector: v.sector && masked(v.sector),
      dark_country: v.country && masked(v.country),
      leak_watch_hit: scan.leak_watch_hits.length > 0,
      artifacts: scan.artifacts,
      // Masked, kept so changed watch lists can be checked after the feed drops the leak.
      raw_json: {
        watch_text: scan.redacted_excerpt,
        watch_hits: leakWatchKeys(scan.leak_watch_hits, profile.dark_intel?.leak_watch),
      },
    } satisfies RawIntelItem;
  });
}

export async function fetchRansomwareLeaks(
  profile: SectorProfile,
  onPartialFailure?: (message: string) => void
): Promise<RawIntelItem[]> {
  const [liveRes, lookRes] = await Promise.allSettled([
    fetchJsonWithTimeout<RansomwareLiveVictim[]>(RANSOMWARE_LIVE_RECENT_URL, {
      timeoutMs: 18000,
      maxBytes: MAX_DARK_FEED_BYTES,
    }),
    fetchJsonWithTimeout<RansomLookVictim[]>(RANSOMLOOK_RECENT_URL, {
      timeoutMs: 18000,
      maxBytes: MAX_DARK_FEED_BYTES,
    }),
  ]);

  const liveList = liveRes.status === 'fulfilled' && Array.isArray(liveRes.value) ? liveRes.value : [];
  const lookList = lookRes.status === 'fulfilled' && Array.isArray(lookRes.value) ? lookRes.value : [];

  if (liveRes.status === 'rejected' && lookRes.status === 'rejected') {
    throw new Error(
      `Both ransomware leak monitors failed: ${
        liveRes.reason instanceof Error ? liveRes.reason.message : String(liveRes.reason)
      }`
    );
  }

  for (const [name, res] of [['Ransomware.live', liveRes], ['RansomLook', lookRes]] as const) {
    if (res.status === 'rejected') {
      onPartialFailure?.(
        `${name} failed: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`
      );
    }
  }

  return mergeAndNormalizeRansomwareVictims(liveList, lookList, profile);
}
