import crypto from 'node:crypto';
import { MAX_DARK_FEED_BYTES, capText, fetchJsonWithTimeout, pastDate, parseIsoDate, safeHttpUrl, stripHtml } from './http';
import { analyzeLeakText, leakRegulations, leakWatchKeys } from '../dark/ail-analyzer';
import type { AilBridgeStatus, RawIntelItem, SectorProfile } from '../types';

// Shown on screen, so it must not carry the bridge address or response text.
export const AIL_ERROR = 'AIL bridge request failed';

function readAilConfig(): { url: string; apiKey: string } | null {
  const rawUrl = process.env.AIL_API_URL?.trim();
  const apiKey = process.env.AIL_API_KEY?.trim();
  if (!rawUrl || !apiKey) return null;
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return null;
  return { url: safe.replace(/\/+$/, ''), apiKey };
}

export function getAilBridgeStatus(lastError?: string | null): AilBridgeStatus {
  const cfg = readAilConfig();
  if (!cfg) {
    return { configured: false, status: 'unconfigured', last_error: null };
  }
  if (lastError) {
    return { configured: true, status: 'error', last_error: AIL_ERROR };
  }
  return { configured: true, status: 'connected', last_error: null };
}

interface AilApiItem {
  id?: string;
  item_id?: string;
  title?: string;
  content?: string;
  data?: string;
  source?: string;
  date?: string;
  tags?: string[];
}

/**
 * Optional CIRCL AIL Framework REST API pull.
 * Dormant (returns []) when AIL_API_URL / AIL_API_KEY are not configured.
 */
export async function fetchAilBridgeLeaks(profile: SectorProfile): Promise<RawIntelItem[]> {
  const cfg = readAilConfig();
  if (!cfg) return [];

  const payload = await fetchJsonWithTimeout<AilApiItem[] | { items?: AilApiItem[] }>(
    `${cfg.url}/api/v1/get/items/recent`,
    {
      timeoutMs: 15000,
      headers: {
        Authorization: cfg.apiKey,
        'X-AIL-AUTH': cfg.apiKey,
      },
      redirect: 'error',
      maxBytes: MAX_DARK_FEED_BYTES,
    }
  ).catch(() => {
    throw new Error(AIL_ERROR);
  });

  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];

  return list.slice(0, 60).map((entry, idx) => {
    const rawId = entry.id || entry.item_id || `ail-${idx}`;
    const hash = crypto.createHash('sha1').update(String(rawId)).digest('hex').slice(0, 14).toUpperCase();
    const rawContent = stripHtml(capText(entry.content || entry.data, 120_000));
    const scan = analyzeLeakText(rawContent, {
      leakWatch: profile.dark_intel?.leak_watch,
      regulations: leakRegulations(profile),
      maxArtifacts: 15,
      excerptChars: 20_000,
    });
    const title = analyzeLeakText(stripHtml(capText(entry.title || `AIL Leak Item ${hash}`, 2000)))
      .redacted_excerpt.slice(0, 180);
    const source = analyzeLeakText(stripHtml(capText(entry.source, 500))).redacted_excerpt.slice(0, 80);

    const known = pastDate(parseIsoDate(entry.date));
    return {
      id: `AIL-${hash}`,
      item_type: 'dark_leak',
      source_id: 'ail-bridge',
      source_name: `AIL (${source || 'Bridge'})`,
      title,
      summary: scan.redacted_excerpt.slice(0, 600).trim() || 'Leak artifact ingested from connected AIL Framework instance.',
      url: '',
      published_at: known ?? new Date().toISOString(),
      updated_at: known ?? new Date().toISOString(),
      ...(known ? {} : { date_missing: true }),
      severity: scan.risk_level === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
      vendors: [],
      products: [],
      is_kev: false,
      dark_group: source || 'AIL Framework',
      dark_sector: null,
      dark_country: null,
      leak_watch_hit: scan.leak_watch_hits.length > 0,
      artifacts: scan.artifacts,
      raw_json: {
        watch_text: scan.redacted_excerpt,
        watch_hits: leakWatchKeys(scan.leak_watch_hits, profile.dark_intel?.leak_watch),
      },
    } satisfies RawIntelItem;
  });
}

/**
 * Pushes active sector leak_watch trackers & threat actors to an optional external
 * CIRCL AIL server via POST /api/v1/add/tracker.
 * Never logs or returns raw configured tracker terms in error messages.
 */
export async function pushSectorTrackersToAil(
  profile: SectorProfile
): Promise<{ pushed: number; failed: number }> {
  const cfg = readAilConfig();
  if (!cfg) {
    throw new Error('External AIL bridge is not configured');
  }

  const lw = profile.dark_intel?.leak_watch;
  const trackers: Array<{ term: string; type: 'word' | 'regex' }> = [];

  for (const term of [
    ...(lw?.org_names ?? []),
    ...(lw?.domains ?? []),
    ...(lw?.third_party_watch ?? []),
    ...profile.threat_actors.slice(0, 15),
  ]) {
    const clean = term.trim();
    if (clean) trackers.push({ term: clean, type: 'word' });
  }
  for (const pattern of lw?.custom_regex ?? []) {
    const clean = pattern.trim();
    if (clean) trackers.push({ term: clean, type: 'regex' });
  }

  let pushed = 0;
  let failed = 0;
  for (const t of trackers) {
    try {
      const res = await fetch(`${cfg.url}/api/v1/add/tracker`, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: cfg.apiKey,
          'X-AIL-AUTH': cfg.apiKey,
        },
        body: JSON.stringify({
          term: t.term,
          type: t.type,
          tags: [profile.short_code, 'biso-terminal'],
        }),
      });
      if (res.ok) pushed++;
      else failed++;
    } catch {
      failed++;
    }
  }

  return { pushed, failed };
}
