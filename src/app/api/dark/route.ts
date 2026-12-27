import { NextRequest, NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import {
  computeDarkStats,
  ensureCurrentSectorScores,
  getAllFeedStatuses,
  getAllIntelItems,
  getRecentDarkTriageScans,
  queryDarkSources,
} from '@/lib/db/repository';
import { ALL_AIL_DETECTORS } from '@/lib/dark/ail-analyzer';
import { canadianLeaks } from '@/lib/regulatory';
import { defangUrl } from '@/lib/dark/defang';
import { getAilBridgeStatus } from '@/lib/ingest/ail-bridge';
import type { DarkDeskPayload, DarkSourceCategory } from '@/lib/types';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const VALID_CATEGORIES = new Set<DarkSourceCategory>([
  'ransomware_gang',
  'cve_poc',
  'telegram_actor',
  'telegram_infostealer',
  'forum',
  'market',
  'exploit',
  'maas',
]);

/** Catalog text can hold a half-written Markdown link or a live address: keep the label, defang the rest. */
function safeText(text: string): string {
  return text
    .replace(/^\[([^\]]{1,200})\]\(\S*$/, '$1')
    .replace(/https?:\/\/\S+/gi, (url) => defangUrl(url));
}

export async function GET(req: NextRequest) {
  try {
    const config = loadSectorConfig();
    ensureCurrentSectorScores(config);

    const sp = req.nextUrl.searchParams;
    const rawCat = sp.get('category') as DarkSourceCategory | null;
    const category = rawCat && VALID_CATEGORIES.has(rawCat) ? rawCat : 'all';
    const activeOnly = sp.get('activeOnly') === '1' || sp.get('activeOnly') === 'true';
    const q = sp.get('q') || undefined;

    const allItems = getAllIntelItems();
    const leaks = allItems
      .filter((i) => i.item_type === 'dark_leak')
      .sort((a, b) => b.biso_priority_score - a.biso_priority_score || b.published_at.localeCompare(a.published_at))
      .slice(0, 160);

    // No row limit: a limit would empty the last category tabs and give wrong counts.
    const allSources = queryDarkSources({ limit: Infinity });
    // Raw underground addresses stay on the server; the screen uses the defanged ones.
    const sources = (
      category === 'all' && !activeOnly && !q
        ? allSources
        : queryDarkSources({ category, activeOnly, q, limit: Infinity })
    ).map((s) => ({
      ...s,
      url_raw: '',
      name: safeText(s.name),
      actor_name: s.actor_name && safeText(s.actor_name),
      description: safeText(s.description),
    }));

    const feeds = getAllFeedStatuses();
    const ailFeed = feeds.find((f) => f.source_id === 'ail-bridge');
    const ail_bridge_status = getAilBridgeStatus(ailFeed?.status === 'error' ? ailFeed.error_message : null);

    const lw = config.profile.dark_intel?.leak_watch;
    const payload: DarkDeskPayload = {
      sector_code: config.profile.short_code,
      sector_name: config.profile.name,
      leaks,
      ...canadianLeaks(allItems),
      sources,
      recent_scans: getRecentDarkTriageScans(20),
      stats: computeDarkStats(allItems, allSources),
      ail_bridge_status,
      leak_watch_summary: {
        org_count: lw?.org_names.length ?? 0,
        domain_count: lw?.domains.length ?? 0,
        third_party_count: lw?.third_party_watch.length ?? 0,
        regex_count: lw?.custom_regex.length ?? 0,
        enabled_detectors: lw?.enabled_detectors ?? [...ALL_AIL_DETECTORS],
      },
    };

    return NextResponse.json(payload);
  } catch (err) {
    return serverError('GET /api/dark', err);
  }
}
