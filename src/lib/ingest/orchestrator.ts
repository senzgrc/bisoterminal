import { createHash } from 'node:crypto';
import { loadSectorConfig } from '../config/sector-loader';
import { deleteOldConversations } from '../db/chat-history';
import { getDb } from '../db/client';
import {
  applyDarkCvePocs,
  ensureCurrentSectorScores,
  getAllFeedStatuses,
  getAllIntelItems,
  getMeta,
  nextEpssBatch,
  rescoreRecency,
  saveBrief,
  setMeta,
  updateEpssScores,
  upsertDarkSources,
  saveFeedNewest,
  upsertFeedStatus,
  upsertIntelItems,
} from '../db/repository';
import { cleanupCves, cleanupOldItems, withoutExpired } from '../db/retention';
import { getActiveRssFeeds, getRegulatoryFeeds } from '../sources/global-feeds';
import { listChanges, saveChanges } from '../db/regulatory';
import { parseRegulatory, REGULATORY_FETCH_OPTIONS } from './regulatory';
import { cleanIntervals, isDue, sourceIntervalMin, type SyncIntervals } from '../sources/schedule';
import { fetchCisaAdvisories, fetchGithubAdvisories } from './advisories';
import { fetchAilBridgeLeaks, getAilBridgeStatus } from './ail-bridge';
import { CISA_KEV_URL, KEV_FETCH_OPTIONS, parseCisaKevCatalog, type CisaKevCatalog } from './cisa-kev';
import { fetchIfChanged, type CheckMode } from './conditional';
import { refreshCveHistory, saveKevDaily, touchKevDaily } from './cve-history';
import { refreshLandscapeSnapshot } from './nvd-landscape';
import { fetchCveListChanges } from './cve-list';
import { DEEPDARK_CATALOGS, fetchDeepDarkCti } from './deepdark-cti';
import { fetchEpssBatch } from './epss';
import type { FetchResult } from './fetch-result';
import { withinLimits } from './http';
import { runNvdCheck } from './nvd-cve';
import { fetchRansomwareLeaks } from './ransomware-leaks';
import { parseRssOrAtomXml, RSS_FETCH_OPTIONS } from './rss';
import { generateDeterministicBrief } from '../brief/deterministic-brief';
import type { FeedDefinition, LoadedSectorConfig, RawIntelItem } from '../types';

export type SyncScope = 'all' | 'vuln' | 'rss' | 'dark';

export interface SyncSourceResult {
  source_id: string;
  source_name: string;
  ok: boolean;
  items: number;
  duration_ms: number;
  error?: string;
}

export interface SyncSummary {
  scope: SyncScope;
  started_at: string;
  finished_at: string;
  total_upserted: number;
  epss_enriched: number;
  sector_code: string;
  sources: SyncSourceResult[];
}

// Syncs run one after another; a scope already waiting or running is joined.
const pendingSyncs = new Map<string, Promise<SyncSummary>>();
let lastSync: Promise<unknown> = Promise.resolve();

export interface SyncOptions {
  /** Posted by the scheduler: skips sources that are not due and sends conditions. */
  scheduled?: boolean;
  intervals?: SyncIntervals;
}

const BATCH = 100;
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

async function runSourceTask(
  source_id: string,
  source_name: string,
  source_type: string,
  fetcher: (warn: (message: string) => void) => Promise<RawIntelItem[] | FetchResult>,
  onItems: (items: RawIntelItem[]) => Promise<number>
): Promise<SyncSourceResult> {
  const start = Date.now();
  const attemptIso = new Date().toISOString();

  try {
    // Set when only part of the source failed: its items are kept, its status is an error.
    const warnings: string[] = [];
    const fetched = await fetcher((message) => warnings.push(message));
    const result = Array.isArray(fetched) ? { items: fetched } : fetched;
    const warning = warnings.join('; ') || undefined;
    const written = await onItems(result.items);
    const upserted = result.unchanged
      ? (getAllFeedStatuses().find((f) => f.source_id === source_id)?.items_fetched ?? 0)
      : (result.stored ?? written);
    result.commit?.();
    const dates = result.items.filter((i) => !i.date_missing).map((i) => i.published_at);
    saveFeedNewest(source_id, result.newest ? [...dates, result.newest] : dates);
    const duration_ms = Date.now() - start;

    upsertFeedStatus({
      source_id,
      source_name,
      source_type,
      last_attempt_at: attemptIso,
      last_success_at: warning ? null : new Date().toISOString(),
      status: warning ? 'error' : 'ok',
      items_fetched: upserted,
      duration_ms,
      error_message: warning?.slice(0, 240) ?? null,
    });

    return { source_id, source_name, ok: !warning, items: upserted, duration_ms, error: warning };
  } catch (err) {
    const duration_ms = Date.now() - start;
    const message = err instanceof Error ? err.message : String(err);

    upsertFeedStatus({
      source_id,
      source_name,
      source_type,
      last_attempt_at: attemptIso,
      last_success_at: null,
      status: 'error',
      items_fetched: 0,
      duration_ms,
      error_message: message.slice(0, 240),
    });

    return { source_id, source_name, ok: false, items: 0, duration_ms, error: message };
  }
}

function briefIsOld(config: LoadedSectorConfig): boolean {
  const latest = getDb()
    .prepare(
      `SELECT MAX(generated_at) AS at FROM biso_briefs
       WHERE sector_code = ? AND sector_hash = ? AND provider = 'deterministic'`
    )
    .get(config.profile.short_code, config.configHash)?.at;
  return !(Date.now() - Date.parse(String(latest ?? '')) < 60 * 60 * 1000);
}

async function fetchKev(mode: CheckMode): Promise<FetchResult> {
  const res = await fetchIfChanged('cisa-kev', CISA_KEV_URL, mode, KEV_FETCH_OPTIONS);
  if (res.notModified) {
    touchKevDaily();
    return { items: [], unchanged: true };
  }
  const payload = JSON.parse(res.text) as CisaKevCatalog;
  const items = parseCisaKevCatalog(payload, 250);
  saveKevDaily(payload);
  return { items, commit: items.length > 0 ? res.commit : undefined };
}

async function fetchFeed(feed: FeedDefinition, mode: CheckMode): Promise<FetchResult> {
  const res = await fetchIfChanged(feed.id, feed.url, mode, RSS_FETCH_OPTIONS);
  if (res.notModified) return { items: [], unchanged: true };
  const items = parseRssOrAtomXml(res.text, feed, 25);
  return { items, commit: items.length > 0 ? res.commit : undefined };
}

/** Legal changes: all due sources at once. Their results stay out of the sync summary. */
async function refreshRegulatory(
  config: LoadedSectorConfig,
  force: boolean,
  due: (id: string, feed: FeedDefinition) => boolean,
  stats: { changed: number }
): Promise<void> {
  const rules = config.regulatory_watch;
  if (!rules) return;
  // Its own hash: the section is outside the config hash, and changed words need the full file.
  const configHash = createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16);
  await Promise.all(
    getRegulatoryFeeds(config)
      .filter((feed) => due(feed.id, feed))
      .map((feed) =>
        runSourceTask(
          feed.id,
          feed.name,
          feed.category,
          async () => {
            const res = await fetchIfChanged(feed.id, feed.url, { force, configHash }, REGULATORY_FETCH_OPTIONS);
            if (res.notModified) return { items: [], unchanged: true };
            return { items: parseRegulatory(res.text, feed, rules), commit: res.commit };
          },
          async (items) => saveChanges(items, getDb(), stats)
        )
      )
  );
}

async function runSyncInternal(scope: SyncScope, options: SyncOptions): Promise<SyncSummary> {
  try {
    deleteOldConversations();
  } catch (err) {
    console.error(`Chat history cleanup failed: ${err instanceof Error ? err.name : 'Error'}`);
  }

  const started_at = new Date().toISOString();
  const config = loadSectorConfig({ forceReload: true });
  let changed = ensureCurrentSectorScores(config);

  if (options.intervals) setMeta('sync_intervals', JSON.stringify(options.intervals));
  let intervals = cleanIntervals(null);
  try {
    intervals = cleanIntervals(JSON.parse(getMeta('sync_intervals') ?? 'null'));
  } catch {
    // unreadable: the defaults
  }
  const lastAttempts = new Map(getAllFeedStatuses().map((f) => [f.source_id, f.last_attempt_at]));
  const due = (id: string, feed?: FeedDefinition) =>
    !options.scheduled || isDue(lastAttempts.get(id), sourceIntervalMin(id, intervals, feed), Date.now());
  const mode: CheckMode = { force: !options.scheduled, configHash: config.configHash };

  const sources: SyncSourceResult[] = [];
  let total_upserted = 0;
  let epss_enriched = 0;
  const stats = { changed: 0 };

  // Small batches, so that the server keeps answering while a large result is stored.
  // Every source except the legal changes passes here, so the limits hold for a new one too.
  const persist = async (found: RawIntelItem[]) => {
    const items = withoutExpired(found.map(withinLimits));
    let n = 0;
    for (let i = 0; i < items.length; i += BATCH) {
      if (i > 0) await nextTurn();
      n += upsertIntelItems(items.slice(i, i + BATCH), config.profile, config.configHash, getDb(), stats);
    }
    total_upserted += n;
    return n;
  };

  const run = (
    id: string,
    name: string,
    type: string,
    fetcher: Parameters<typeof runSourceTask>[3]
  ) => (due(id) ? [runSourceTask(id, name, type, fetcher, persist)] : []);

  if (scope === 'all' || scope === 'vuln') {
    const nvdDue = due('nvd-cve');
    const vulnTasks = [
      ...run('cisa-kev', 'CISA KEV Catalog', 'kev', () => fetchKev(mode)),
      ...run('cve-list', 'CVE List (CVE Program)', 'cve', (warn) => fetchCveListChanges(mode, warn)),
      ...run('nvd-cve', 'NVD CVE API 2.0', 'cve', async (warn) => ({
        items: [],
        ...(await runNvdCheck(persist, warn)),
      })),
      ...run('cisa-advisories', 'CISA Advisories', 'advisory', () => fetchCisaAdvisories(60)),
      ...run('github-advisories', 'GitHub Advisories (GHSA)', 'advisory', () => fetchGithubAdvisories()),
    ];
    const vulnResults = await Promise.all(vulnTasks);
    sources.push(...vulnResults);
    // Runs on its own: the NVD pace makes it take minutes on the first run.
    if (nvdDue) {
      void refreshCveHistory();
      void refreshLandscapeSnapshot();
    }

    // Enrich stored CVEs & KEVs with FIRST EPSS probability scores
    if (due('first-epss')) {
      const result = await runSourceTask(
        'first-epss',
        'FIRST EPSS API',
        'enrichment',
        async () => {
          const { ids, cursor } = nextEpssBatch(intervals.vuln);
          const batch = await fetchEpssBatch(ids);
          if (batch.requests > 0 && batch.failed === batch.requests) {
            throw new Error(batch.error ?? 'EPSS requests failed');
          }
          const scores = Array.from(batch.scores);
          for (let i = 0; i < scores.length; i += BATCH) {
            if (i > 0) await nextTurn();
            epss_enriched += updateEpssScores(
              new Map(scores.slice(i, i + BATCH)),
              config.profile,
              config.configHash,
              getDb(),
              stats
            );
          }
          if (cursor) setMeta('epss_cursor', cursor);
          return { items: [], stored: epss_enriched, newest: batch.newest };
        },
        async () => 0
      );
      sources.push(result);
    }

    if ((await rescoreRecency(config.profile, config.configHash)) > 0) changed = true;
  }

  let regulatory = Promise.resolve();
  if (scope === 'all' || scope === 'rss') {
    regulatory = refreshRegulatory(config, !options.scheduled, due, stats);
    const feeds = getActiveRssFeeds(config.profile).filter((feed) => due(feed.id, feed));
    // Run RSS feeds in bounded batches of 5 for crisp latency & polite concurrency
    for (let i = 0; i < feeds.length; i += 5) {
      const batch = feeds.slice(i, i + 5);
      const batchResults = await Promise.all(
        batch.map((feed) =>
          runSourceTask(feed.id, feed.name, feed.category, () => fetchFeed(feed, mode), persist)
        )
      );
      sources.push(...batchResults);
    }
  }

  if (scope === 'all' || scope === 'dark') {
    // 1. fastfire/deepdarkCTI curated dark directory + CVE PoC cross-enrichment
    if (due('deepdark-cti')) {
      const ddStart = Date.now();
      const ddAttempt = new Date().toISOString();
      try {
        const { entries, cvePocs, catalogErrors } = await fetchDeepDarkCti();
        const failed = catalogErrors.length
          ? `${catalogErrors.length} of ${DEEPDARK_CATALOGS.length} catalogs failed: ${catalogErrors.join('; ')}`
          : undefined;
        const storedSources = upsertDarkSources(entries);
        applyDarkCvePocs(cvePocs, config.profile, config.configHash, getDb(), stats);
        const duration_ms = Date.now() - ddStart;
        upsertFeedStatus({
          source_id: 'deepdark-cti',
          source_name: 'deepdarkCTI Catalog',
          source_type: 'dark',
          last_attempt_at: ddAttempt,
          last_success_at: failed ? null : new Date().toISOString(),
          status: failed ? 'error' : 'ok',
          items_fetched: storedSources,
          duration_ms,
          error_message: failed?.slice(0, 240) ?? null,
        });
        sources.push({
          source_id: 'deepdark-cti',
          source_name: 'deepdarkCTI Catalog',
          ok: !failed,
          items: storedSources,
          duration_ms,
          error: failed,
        });
      } catch (err) {
        const duration_ms = Date.now() - ddStart;
        const message = err instanceof Error ? err.message : String(err);
        upsertFeedStatus({
          source_id: 'deepdark-cti',
          source_name: 'deepdarkCTI Catalog',
          source_type: 'dark',
          last_attempt_at: ddAttempt,
          last_success_at: null,
          status: 'error',
          items_fetched: 0,
          duration_ms,
          error_message: message.slice(0, 240),
        });
        sources.push({
          source_id: 'deepdark-cti',
          source_name: 'deepdarkCTI Catalog',
          ok: false,
          items: 0,
          duration_ms,
          error: message,
        });
      }
    }

    // 2. Live clearweb ransomware victim & leak monitors (ransomware.live + ransomlook.io)
    sources.push(
      ...(await Promise.all(
        run('ransomware-leaks', 'Ransomware Leaks (Live + Look)', 'dark', (warn) =>
          fetchRansomwareLeaks(config.profile, warn)
        )
      ))
    );

    // 3. Optional CIRCL AIL Framework REST API bridge (dormant unless configured)
    if (getAilBridgeStatus().configured) {
      sources.push(
        ...(await Promise.all(
          run('ail-bridge', 'CIRCL AIL Bridge', 'dark', () => fetchAilBridgeLeaks(config.profile))
        ))
      );
    }
  }

  if (scope === 'all' || scope === 'vuln') {
    const deleted = cleanupCves(config) + cleanupOldItems(config);
    if (deleted > 0) changed = true;
  }

  await regulatory;

  // Refresh the deterministic BISO brief for the active sector. A scheduled run does so
  // only when something changed or the brief's 24-hour counts have aged.
  if (!options.scheduled || changed || stats.changed > 0 || briefIsOld(config)) {
    saveBrief(generateDeterministicBrief(getAllIntelItems(), config, Date.now(), listChanges()));
  }

  const finished_at = new Date().toISOString();
  setMeta('last_sync_at', finished_at);
  setMeta('active_sector_hash', config.configHash);

  return {
    scope,
    started_at,
    finished_at,
    total_upserted,
    epss_enriched,
    sector_code: config.profile.short_code,
    sources,
  };
}

export async function runSync(scope: SyncScope = 'all', options: SyncOptions = {}): Promise<SyncSummary> {
  // A waiting or running 'all' covers every scope. A scheduled run may join a full one,
  // but not the other way around.
  // A run for another sector does not count: it reads that sector's sources.
  const sector = loadSectorConfig().activeSectorKey;
  const full = `${sector}:${scope}`;
  const key = options.scheduled ? `scheduled:${full}` : full;
  let run =
    pendingSyncs.get(key) ??
    (options.scheduled ? pendingSyncs.get(full) : undefined) ??
    pendingSyncs.get(`${sector}:all`);
  if (!run) {
    run = lastSync.then(() => runSyncInternal(scope, options)).finally(() => pendingSyncs.delete(key));
    pendingSyncs.set(key, run);
    lastSync = run.catch(() => {});
  }
  return run;
}
