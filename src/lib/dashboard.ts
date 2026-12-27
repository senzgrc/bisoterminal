import { loadSectorConfig } from './config/sector-loader';
import { buildAiRadar } from './ai-radar';
import {
  computeDarkStats,
  computeSectorAggregates,
  enrichActorsWithDarkIntel,
  ensureCurrentSectorScores,
  getAllFeedStatuses,
  getAllIntelItems,
  getLatestBrief,
  failingSinceKey,
  getMeta,
  queryDarkSources,
  queryIntelItems,
  saveBrief,
} from './db/repository';
import { getAilBridgeStatus } from './ingest/ail-bridge';
import { backupHealth } from './db/backup';
import { feedStopped, feedWarning, syncStoppedSince } from './feed-health';
import { getActiveRssFeeds, getRegulatoryFeeds } from './sources/global-feeds';
import { listChanges } from './db/regulatory';
import { canadianLeaks, FEED_LIMIT, viewChange, type RegulatoryView } from './regulatory';
import { cleanIntervals, LANDSCAPE_SOURCE_ID, sourceIntervalMin } from './sources/schedule';
import { listWatchlist } from './db/watchlist';
import { computeThreatIndex } from './scoring/sector-scorer';
import { generateDeterministicBrief } from './brief/deterministic-brief';
import { selectMustRead } from './brief/must-read';
import { buildTerminalCharts } from './charts';
import { readCveHistory, readKevDaily, readKevFacts } from './ingest/cve-history';
import { buildResearchList } from './research';
import type { BisoBrief, DashboardPayload, FeedStatus, IntelItem, LoadedSectorConfig } from './types';

/** The brief that pane 01 displays. */
export function loadCurrentBrief(
  config: LoadedSectorConfig,
  items: IntelItem[],
  rescored: boolean
): BisoBrief {
  let brief = getLatestBrief(config.profile.short_code, config.configHash);
  if (!brief || (rescored && brief.provider === 'deterministic')) {
    brief = generateDeterministicBrief(items, config, Date.now(), listChanges());
    saveBrief(brief);
  }
  return brief;
}

const FIXED_SOURCES = [
  'cve-list',
  'cisa-kev',
  'nvd-cve',
  'cisa-advisories',
  'github-advisories',
  'first-epss',
  'deepdark-cti',
  'ransomware-leaks',
  LANDSCAPE_SOURCE_ID,
];

function readMeta(key: string): unknown {
  try {
    return JSON.parse(getMeta(key) ?? 'null');
  } catch {
    return null;
  }
}

function feedsWithHealth(
  config: LoadedSectorConfig,
  statuses: FeedStatus[]
): { feeds: FeedStatus[]; stopped: string[] } {
  const intervals = cleanIntervals(readMeta('sync_intervals'));
  const newest = (readMeta('feed_newest') ?? {}) as Record<string, string>;
  const rss = new Map(
    [...getActiveRssFeeds(config.profile), ...getRegulatoryFeeds(config)].map((f) => [f.id, f])
  );
  const active = new Set([...FIXED_SOURCES, ...rss.keys()]);
  if (getAilBridgeStatus().configured) active.add('ail-bridge');
  const nowMs = Date.now();

  const stopped: string[] = [];
  // CVETOWER was replaced by the NVD files; an older database still has its last status.
  const feeds = statuses.filter((s) => s.source_id !== 'cvetower').map((status) => {
    const newestAt = newest[status.source_id] ?? null;
    const times = {
      intervalMin: sourceIntervalMin(status.source_id, intervals, rss.get(status.source_id)),
      newestAt,
      active: active.has(status.source_id),
      failingSince: status.last_success_at ? null : getMeta(failingSinceKey(status.source_id)),
      nowMs,
    };
    if (feedStopped(status, times)) stopped.push(status.source_name);
    return { ...status, newest_at: newestAt, warning: feedWarning(status, times) };
  });
  return { feeds, stopped };
}

function regulatoryView(config: LoadedSectorConfig, statuses: FeedStatus[]): RegulatoryView | undefined {
  const rules = config.regulatory_watch;
  if (!rules) return undefined;
  const ids = new Set(getRegulatoryFeeds(config).map((f) => f.id));
  const own = statuses.filter((s) => ids.has(s.source_id));
  const nowMs = Date.now();
  return {
    changes: listChanges(nowMs)
      .slice(0, FEED_LIMIT)
      .map((c) => viewChange(c, nowMs)),
    rules: rules.rules,
    pending: rules.pending,
    card_jurisdictions: rules.card_jurisdictions,
    failing: own.filter((s) => s.status === 'error').length,
    synced: own.length > 0,
  };
}

export function buildDashboardPayload(options?: { forceReloadSector?: boolean }): DashboardPayload {
  const config = loadSectorConfig({ forceReload: options?.forceReloadSector });
  const rescored = ensureCurrentSectorScores(config);

  const allItems = getAllIntelItems();
  const darkSources = queryDarkSources({ limit: Infinity });
  const threat_index = computeThreatIndex(allItems);
  const { vendors, regulators, actors: baseActors } = computeSectorAggregates(allItems, config.profile);
  const actors = enrichActorsWithDarkIntel(baseActors, allItems, darkSources);
  const { feeds, stopped } = feedsWithHealth(config, getAllFeedStatuses());
  const dark_stats = computeDarkStats(allItems, darkSources);
  const ailFeed = feeds.find((f) => f.source_id === 'ail-bridge');
  const ail_bridge_status = getAilBridgeStatus(ailFeed?.status === 'error' ? ailFeed.error_message : null);

  const brief = loadCurrentBrief(config, allItems, rescored);

  // Ticker tape: highest-urgency blend of KEVs, critical CVEs, dark leaks, and sector wire items
  const ticker = allItems
    .filter((i) => i.is_kev || i.leak_watch_hit || i.biso_priority_score >= 52 || i.sector_fit_score >= 30)
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score)
    .slice(0, 24);

  const dark_leaks = allItems
    .filter((i) => i.item_type === 'dark_leak')
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score || b.published_at.localeCompare(a.published_at))
    .slice(0, 120);

  const wire = allItems
    .filter((i) => i.item_type === 'news')
    .sort((a, b) => b.published_at.localeCompare(a.published_at))
    .slice(0, 120);

  const research = buildResearchList(allItems, Date.now());
  const wireIds = new Set(wire.map((i) => i.id));

  const vulns = allItems
    .filter((i) => i.item_type === 'cve')
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score)
    .slice(0, 160);

  const advisories = allItems
    .filter((i) => i.item_type === 'advisory')
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score)
    .slice(0, 80);

  return {
    sector: {
      key: config.activeSectorKey,
      name: config.profile.name,
      short_code: config.profile.short_code,
      accent_color: config.profile.accent_color,
      biso_persona: config.profile.biso_persona,
      config_hash: config.configHash,
      sla_targets: config.profile.sla_targets,
      available_sectors: config.availableSectors,
    },
    threat_index,
    brief,
    must_read: selectMustRead(allItems, Date.now()),
    ticker,
    wire,
    research,
    vulns,
    vulns_newest: queryIntelItems({ type: 'cve', sort: 'newest', limit: 60 }),
    advisories,
    vendors,
    regulators,
    actors,
    feeds,
    watchlist: listWatchlist(undefined, allItems),
    // Reports outside the wire need their AI ids too, for the AI command.
    ai_radar: buildAiRadar(
      allItems,
      [...wire, ...research.filter((r) => !wireIds.has(r.id))],
      config.ai_radar,
      Date.now()
    ),
    charts: buildTerminalCharts(allItems, Date.now(), {
      history: readCveHistory(),
      kevDaily: readKevDaily(),
      kevFacts: readKevFacts(),
    }),
    dark_leaks,
    dark_stats,
    ail_bridge_status,
    regulatory: regulatoryView(config, feeds),
    ...canadianLeaks(allItems),
    last_sync_at: getMeta('last_sync_at'),
    health: {
      sync_stopped_since: syncStoppedSince(feeds, Date.now()),
      stopped_feeds: stopped,
      backup: backupHealth(),
    },
  };
}
