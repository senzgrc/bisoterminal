import type { SQLiteDatabase } from './client';
import { getDb } from './client';
import { scoreIntelItem } from '../scoring/sector-scorer';
import { researchFeed, researchRank } from '../sources/global-feeds';
import { pastDate, safeHttpUrl } from '../ingest/text';
import { isStoredLeakWatchHit } from '../dark/ail-analyzer';
import { clickableDarkUrl } from '../dark/defang';
import { AIL_ERROR } from '../ingest/ail-bridge';
import type {
  ActorMention,
  AilArtifact,
  BisoBrief,
  DarkSourceCategory,
  DarkSourceEntry,
  DarkSourceStatus,
  DarkStats,
  DarkTriageScanRecord,
  FeedStatus,
  IntelItem,
  ItemType,
  LoadedSectorConfig,
  RawIntelItem,
  RegulatorTrigger,
  SectorProfile,
  Severity,
  VendorExposure,
} from '../types';

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  if (raw === '[]') return [] as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToIntelItem(row: Record<string, unknown>): IntelItem {
  return {
    id: String(row.id),
    item_type: row.item_type as ItemType,
    source_id: String(row.source_id),
    source_name: String(row.source_name),
    title: String(row.title),
    summary: String(row.summary ?? ''),
    // Rows stored before links were checked: dark leaks may only link to trusted hosts.
    url:
      row.item_type === 'dark_leak'
        ? clickableDarkUrl(String(row.url ?? ''), 'ransomware_gang')
        : safeHttpUrl(row.url),
    published_at: String(row.published_at),
    updated_at: String(row.updated_at),
    ingested_at: String(row.ingested_at),
    cve_id: row.cve_id ? String(row.cve_id) : null,
    cvss_score: typeof row.cvss_score === 'number' ? row.cvss_score : null,
    cvss_vector: row.cvss_vector ? String(row.cvss_vector) : null,
    severity: (row.severity as Severity) ?? 'INFO',
    epss_score: typeof row.epss_score === 'number' ? row.epss_score : null,
    epss_percentile: typeof row.epss_percentile === 'number' ? row.epss_percentile : null,
    cwe_ids: safeJsonParse<string[]>(row.cwe_ids_json, []),
    vendors: safeJsonParse<string[]>(row.vendors_json, []),
    products: safeJsonParse<string[]>(row.products_json, []),
    is_kev: Number(row.is_kev) === 1,
    kev_date_added: row.kev_date_added ? String(row.kev_date_added) : null,
    kev_due_date: row.kev_due_date ? String(row.kev_due_date) : null,
    kev_ransomware_use: row.kev_ransomware_use ? String(row.kev_ransomware_use) : null,
    kev_required_action: row.kev_required_action ? String(row.kev_required_action) : null,
    sector_hash: String(row.sector_hash ?? ''),
    sector_fit_score: Number(row.sector_fit_score ?? 0),
    biso_priority_score: Number(row.biso_priority_score ?? 0),
    matched_vendors: safeJsonParse<string[]>(row.matched_vendors_json, []),
    matched_regulations: safeJsonParse<string[]>(row.matched_regulations_json, []),
    matched_actors: safeJsonParse<string[]>(row.matched_actors_json, []),
    matched_keywords: safeJsonParse<string[]>(row.matched_keywords_json, []),
    tags: safeJsonParse<string[]>(row.tags_json, []),
    has_dark_poc: Number(row.has_dark_poc ?? 0) === 1,
    poc_urls: safeJsonParse<string[]>(row.poc_urls_json, [])
      .map((u) => clickableDarkUrl(String(u), 'cve_poc'))
      .filter(Boolean),
    leak_watch_hit: Number(row.leak_watch_hit ?? 0) === 1,
    dark_group: row.dark_group ? String(row.dark_group) : null,
    dark_sector: row.dark_sector ? String(row.dark_sector) : null,
    dark_country: row.dark_country ? String(row.dark_country) : null,
    artifacts: safeJsonParse<AilArtifact[]>(row.artifacts_json, []),
  };
}

function unionStrings(a: string[], b: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of [...a, ...b]) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function getMeta(key: string, db: SQLiteDatabase = getDb()): string | null {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  return row ? String(row.value) : null;
}

export function setMeta(key: string, value: string, db: SQLiteDatabase = getDb()): void {
  db.prepare(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

const CVE_SOURCE_RANK: Record<string, number> = { 'nvd-cve': 3, 'cve-list': 2, 'cisa-kev': 1 };

/** Several feeds can belong to one publisher. Sources without a known publisher stand for themselves. */
function publisherOf(sourceId: string): string {
  return researchFeed(sourceId)?.publisher ?? sourceId;
}

function cveSourceRank(sourceId: string): number {
  return CVE_SOURCE_RANK[sourceId] ?? 0;
}

/** The order of the values in the upsert. */
const ITEM_COLUMNS = [
  'id', 'item_type', 'source_id', 'source_name', 'title', 'summary', 'url',
  'published_at', 'updated_at', 'ingested_at',
  'cve_id', 'cvss_score', 'cvss_vector', 'severity', 'epss_score', 'epss_percentile',
  'cwe_ids_json', 'vendors_json', 'products_json',
  'is_kev', 'kev_date_added', 'kev_due_date', 'kev_ransomware_use', 'kev_required_action',
  'raw_json',
  'sector_hash', 'sector_fit_score', 'biso_priority_score',
  'matched_vendors_json', 'matched_regulations_json', 'matched_actors_json', 'matched_keywords_json', 'tags_json',
  'has_dark_poc', 'poc_urls_json', 'leak_watch_hit', 'dark_group', 'dark_sector', 'dark_country', 'artifacts_json',
] as const;

function sameRow(row: Record<string, unknown>, values: unknown[]): boolean {
  return ITEM_COLUMNS.every((col, i) => col === 'ingested_at' || (row[col] ?? null) === (values[i] ?? null));
}

/**
 * Smart merge upsert: preserves KEV flags when NVD updates a CVE and preserves
 * CVSS/EPSS scores when CISA KEV updates an already-ingested NVD CVE.
 */
export function upsertIntelItems(
  items: RawIntelItem[],
  profile: SectorProfile,
  configHash: string,
  db: SQLiteDatabase = getDb(),
  stats?: { changed: number }
): number {
  if (items.length === 0) return 0;

  const selectExisting = db.prepare('SELECT * FROM intel_items WHERE id = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO intel_items (
      id, item_type, source_id, source_name, title, summary, url,
      published_at, updated_at, ingested_at,
      cve_id, cvss_score, cvss_vector, severity, epss_score, epss_percentile,
      cwe_ids_json, vendors_json, products_json,
      is_kev, kev_date_added, kev_due_date, kev_ransomware_use, kev_required_action,
      raw_json,
      sector_hash, sector_fit_score, biso_priority_score,
      matched_vendors_json, matched_regulations_json, matched_actors_json, matched_keywords_json, tags_json,
      has_dark_poc, poc_urls_json, leak_watch_hit, dark_group, dark_sector, dark_country, artifacts_json
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(id) DO UPDATE SET
      source_id = excluded.source_id,
      source_name = excluded.source_name,
      title = excluded.title,
      summary = excluded.summary,
      url = excluded.url,
      published_at = excluded.published_at,
      updated_at = excluded.updated_at,
      ingested_at = excluded.ingested_at,
      cve_id = excluded.cve_id,
      cvss_score = excluded.cvss_score,
      cvss_vector = excluded.cvss_vector,
      severity = excluded.severity,
      epss_score = excluded.epss_score,
      epss_percentile = excluded.epss_percentile,
      cwe_ids_json = excluded.cwe_ids_json,
      vendors_json = excluded.vendors_json,
      products_json = excluded.products_json,
      is_kev = excluded.is_kev,
      kev_date_added = excluded.kev_date_added,
      kev_due_date = excluded.kev_due_date,
      kev_ransomware_use = excluded.kev_ransomware_use,
      kev_required_action = excluded.kev_required_action,
      raw_json = excluded.raw_json,
      sector_hash = excluded.sector_hash,
      sector_fit_score = excluded.sector_fit_score,
      biso_priority_score = excluded.biso_priority_score,
      matched_vendors_json = excluded.matched_vendors_json,
      matched_regulations_json = excluded.matched_regulations_json,
      matched_actors_json = excluded.matched_actors_json,
      matched_keywords_json = excluded.matched_keywords_json,
      tags_json = excluded.tags_json,
      has_dark_poc = excluded.has_dark_poc,
      poc_urls_json = excluded.poc_urls_json,
      leak_watch_hit = excluded.leak_watch_hit,
      dark_group = excluded.dark_group,
      dark_sector = excluded.dark_sector,
      dark_country = excluded.dark_country,
      artifacts_json = excluded.artifacts_json
  `);

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  let count = 0;

  db.exec('BEGIN');
  try {
    for (const incoming of items) {
      const existingRow = selectExisting.get(incoming.id);
      const existing = existingRow ? rowToIntelItem(existingRow) : null;

      const mergedIsKev = Boolean(incoming.is_kev || existing?.is_kev);
      const mergedEpss = incoming.epss_score ?? existing?.epss_score ?? null;
      const mergedEpssPct = incoming.epss_percentile ?? existing?.epss_percentile ?? null;
      const mergedCwes = unionStrings(existing?.cwe_ids ?? [], incoming.cwe_ids ?? []);
      const mergedVendors = unionStrings(existing?.vendors ?? [], incoming.vendors ?? []);
      const mergedProducts = unionStrings(existing?.products ?? [], incoming.products ?? []);

      // CVE sources arrive in any order: the higher ranked one decides, not the latest.
      const isCve = incoming.item_type === 'cve';
      const incomingRank = cveSourceRank(incoming.source_id);
      const existingRank = existing ? cveSourceRank(existing.source_id) : 0;
      const outranked = isCve && existing !== null && existingRank > incomingRank;
      const winner = outranked ? existing : incoming;
      const undated = existing !== null && Boolean(incoming.date_missing);

      // The score has its own source: the CVE list may fill one in where the NVD has none yet.
      const oldRaw = isCve ? safeJsonParse<Record<string, unknown>>(existingRow?.raw_json, {}) : {};
      const oldScoreSource = String(oldRaw.score_source ?? existing?.source_id ?? '');
      const keepScore =
        isCve &&
        existing !== null &&
        (incoming.cvss_score == null ||
          (existing.cvss_score !== null && cveSourceRank(oldScoreSource) > incomingRank));
      const scoreFrom = keepScore ? existing : incoming;
      const mergedRaw = isCve
        ? { ...(incoming.raw_json ?? oldRaw), score_source: keepScore ? oldScoreSource : incoming.source_id }
        : incoming.raw_json;

      // Keep the more descriptive title/summary if merging KEV & NVD
      // An article in several feeds stays with the research feed that ranks highest. Its text stays
      // too: otherwise any feed could put its own words under that publisher's name.
      const oldRank = existing ? researchRank(existing.source_id) : 0;
      const newRank = researchRank(incoming.source_id);
      const keepSource = existing && oldRank > newRank ? existing : null;
      const bothResearch = oldRank > 0 && newRank > 0;
      const mergedTitle = isCve
        ? incoming.is_kev
          ? incoming.title
          : existing?.is_kev
            ? existing.title
            : winner.title
        : (keepSource ?? incoming).title;

      // A dark leak takes the new summary, so an older, less masked one does not stay.
      // A text never moves to another publisher's name.
      const newPublisher =
        !isCve && existing !== null && publisherOf(existing.source_id) !== publisherOf(incoming.source_id);
      const mergedSummary = keepSource
        ? keepSource.summary || (newPublisher ? '' : incoming.summary)
        : newPublisher
        ? incoming.summary
        : bothResearch || incoming.item_type === 'dark_leak'
        ? incoming.summary || (existing?.summary ?? '')
        : existing && existing.summary.length > incoming.summary.length
          ? existing.summary
          : existing && outranked && existing.summary.length === incoming.summary.length
            ? existing.summary
            : incoming.summary;

      const mergedSourceName = isCve
        ? mergedIsKev && winner.source_id === 'nvd-cve'
          ? 'CISA KEV + NVD'
          : mergedIsKev && winner.source_id === 'cve-list'
            ? 'CISA KEV + CVE List'
            : winner.source_name
        : incoming.source_name;

      // A report keeps its earliest date, so a changed feed date cannot make it new again.
      const keepsDate =
        undated || keepSource || (oldRank > 0 && !newPublisher && existing!.published_at < incoming.published_at);
      const mergedPublished =
        existing && keepsDate && pastDate(existing.published_at)
          ? existing.published_at
          : winner.published_at;

      const mergedHasDarkPoc = Boolean(incoming.has_dark_poc || existing?.has_dark_poc);
      const mergedPocUrls = unionStrings(existing?.poc_urls ?? [], incoming.poc_urls ?? []);
      // A leak is scanned again with the current watch lists, so a removed term stops counting.
      const mergedLeakHit = Boolean(
        incoming.item_type === 'dark_leak'
          ? incoming.leak_watch_hit
          : incoming.leak_watch_hit || existing?.leak_watch_hit
      );
      const mergedDarkGroup = incoming.dark_group ?? existing?.dark_group ?? null;
      const mergedDarkSector = incoming.dark_sector ?? existing?.dark_sector ?? null;
      const mergedDarkCountry = incoming.dark_country ?? existing?.dark_country ?? null;
      const mergedArtifacts =
        incoming.artifacts && incoming.artifacts.length > 0
          ? incoming.artifacts
          : existing?.artifacts ?? [];

      const mergedCvss = scoreFrom.cvss_score ?? existing?.cvss_score ?? null;
      const mergedCvssVector = scoreFrom.cvss_vector ?? existing?.cvss_vector ?? null;

      const score = scoreIntelItem(
        {
          item_type: incoming.item_type,
          title: mergedTitle,
          summary: mergedSummary,
          published_at: mergedPublished,
          cvss_score: mergedCvss,
          severity: scoreFrom.severity ?? existing?.severity ?? incoming.severity ?? null,
          epss_score: mergedEpss,
          cwe_ids: mergedCwes,
          vendors: mergedVendors,
          products: mergedProducts,
          is_kev: mergedIsKev,
          kev_ransomware_use: incoming.kev_ransomware_use ?? existing?.kev_ransomware_use ?? null,
          has_dark_poc: mergedHasDarkPoc,
          leak_watch_hit: mergedLeakHit,
          dark_group: mergedDarkGroup,
          dark_sector: mergedDarkSector,
          artifacts: mergedArtifacts,
        },
        profile,
        nowMs
      );

      const values = [
        incoming.id,
        incoming.item_type,
        keepSource?.source_id ?? (isCve ? winner.source_id : incoming.source_id),
        keepSource?.source_name ?? mergedSourceName,
        mergedTitle,
        mergedSummary,
        safeHttpUrl(incoming.url) || safeHttpUrl(existing?.url),
        mergedPublished,
        existing && (undated || keepSource || (isCve && existing.updated_at > incoming.updated_at))
          ? existing.updated_at
          : incoming.updated_at || nowIso,
        nowIso,
        keepSource ? keepSource.cve_id : (incoming.cve_id ?? (newPublisher ? null : existing?.cve_id) ?? null),
        mergedCvss,
        mergedCvssVector,
        score.severity,
        mergedEpss,
        mergedEpssPct,
        JSON.stringify(mergedCwes),
        JSON.stringify(mergedVendors),
        JSON.stringify(mergedProducts),
        mergedIsKev ? 1 : 0,
        incoming.kev_date_added ?? existing?.kev_date_added ?? null,
        incoming.kev_due_date ?? existing?.kev_due_date ?? null,
        incoming.kev_ransomware_use ?? existing?.kev_ransomware_use ?? null,
        incoming.kev_required_action ?? existing?.kev_required_action ?? null,
        mergedRaw ? JSON.stringify(mergedRaw) : existingRow?.raw_json ?? null,
        configHash,
        score.sector_fit_score,
        score.biso_priority_score,
        JSON.stringify(score.matched_vendors),
        JSON.stringify(score.matched_regulations),
        JSON.stringify(score.matched_actors),
        JSON.stringify(score.matched_keywords),
        JSON.stringify(score.tags),
        mergedHasDarkPoc ? 1 : 0,
        JSON.stringify(mergedPocUrls),
        mergedLeakHit ? 1 : 0,
        mergedDarkGroup,
        mergedDarkSector,
        mergedDarkCountry,
        JSON.stringify(mergedArtifacts),
      ];
      count++;
      // An unchanged item is not written again.
      if (existingRow && sameRow(existingRow, values)) continue;
      upsertStmt.run(...values);
      if (stats) stats.changed++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return count;
}

export function updateEpssScores(
  epssMap: Map<string, { epss: number; percentile: number }>,
  profile: SectorProfile,
  configHash: string,
  db: SQLiteDatabase = getDb(),
  stats?: { changed: number }
): number {
  if (epssMap.size === 0) return 0;

  const selectByCve = db.prepare('SELECT * FROM intel_items WHERE cve_id = ?');
  const updateStmt = db.prepare(`
    UPDATE intel_items SET
      epss_score = ?,
      epss_percentile = ?,
      severity = ?,
      sector_hash = ?,
      sector_fit_score = ?,
      biso_priority_score = ?,
      matched_vendors_json = ?,
      matched_regulations_json = ?,
      matched_actors_json = ?,
      matched_keywords_json = ?,
      tags_json = ?
    WHERE id = ?
  `);

  const nowMs = Date.now();
  let updated = 0;

  db.exec('BEGIN');
  try {
    for (const [cveId, entry] of epssMap.entries()) {
      const rows = selectByCve.all(cveId);
      for (const row of rows) {
        const item = rowToIntelItem(row);
        const score = scoreIntelItem(
          {
            ...item,
            epss_score: entry.epss,
          },
          profile,
          nowMs
        );
        updated++;
        if (
          row.epss_score === entry.epss &&
          row.epss_percentile === entry.percentile &&
          row.severity === score.severity &&
          row.biso_priority_score === score.biso_priority_score &&
          row.sector_hash === configHash
        ) {
          continue;
        }
        if (stats) stats.changed++;
        updateStmt.run(
          entry.epss,
          entry.percentile,
          score.severity,
          configHash,
          score.sector_fit_score,
          score.biso_priority_score,
          JSON.stringify(score.matched_vendors),
          JSON.stringify(score.matched_regulations),
          JSON.stringify(score.matched_actors),
          JSON.stringify(score.matched_keywords),
          JSON.stringify(score.tags),
          item.id
        );
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return updated;
}

/** Scores stored rows again and writes those that changed. The caller holds the transaction. */
function rescoreRows(
  rows: Array<Record<string, unknown>>,
  profile: SectorProfile,
  configHash: string,
  db: SQLiteDatabase
): number {
  const updateStmt = db.prepare(`
    UPDATE intel_items SET
      severity = ?,
      sector_hash = ?,
      sector_fit_score = ?,
      biso_priority_score = ?,
      matched_vendors_json = ?,
      matched_regulations_json = ?,
      matched_actors_json = ?,
      matched_keywords_json = ?,
      tags_json = ?,
      leak_watch_hit = ?
    WHERE id = ?
  `);

  const nowMs = Date.now();
  let changed = 0;
  for (const row of rows) {
    const item = rowToIntelItem(row);
    if (item.item_type === 'dark_leak') {
      const stored = safeJsonParse<{ watch_text?: string; watch_hits?: string[] }>(row.raw_json, {});
      item.leak_watch_hit = isStoredLeakWatchHit(
        [item.title, item.summary, item.dark_group, item.dark_sector, stored.watch_text].join('\n'),
        stored.watch_hits ?? [],
        profile.dark_intel?.leak_watch
      );
    }
    const score = scoreIntelItem(item, profile, nowMs);
    if (
      row.severity === score.severity &&
      row.sector_hash === configHash &&
      row.biso_priority_score === score.biso_priority_score &&
      row.sector_fit_score === score.sector_fit_score &&
      row.tags_json === JSON.stringify(score.tags) &&
      Number(row.leak_watch_hit) === (item.leak_watch_hit ? 1 : 0) &&
      row.matched_vendors_json === JSON.stringify(score.matched_vendors) &&
      row.matched_regulations_json === JSON.stringify(score.matched_regulations) &&
      row.matched_actors_json === JSON.stringify(score.matched_actors) &&
      row.matched_keywords_json === JSON.stringify(score.matched_keywords)
    ) {
      continue;
    }
    changed++;
    updateStmt.run(
      score.severity,
      configHash,
      score.sector_fit_score,
      score.biso_priority_score,
      JSON.stringify(score.matched_vendors),
      JSON.stringify(score.matched_regulations),
      JSON.stringify(score.matched_actors),
      JSON.stringify(score.matched_keywords),
      JSON.stringify(score.tags),
      item.leak_watch_hit ? 1 : 0,
      item.id
    );
  }
  return changed;
}

/**
 * Re-scores every stored item in SQLite whenever sector.config.yaml changes.
 */
export function rescoreAllItems(
  profile: SectorProfile,
  configHash: string,
  db: SQLiteDatabase = getDb()
): number {
  const rows = db.prepare(`SELECT * FROM intel_items WHERE item_type <> 'regulation'`).all();
  db.exec('BEGIN');
  try {
    rescoreRows(rows, profile, configHash, db);
    setMeta('active_sector_hash', configHash, db);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return rows.length;
}

/**
 * Takes the recency points from CVEs that passed 24 or 72 hours since the last run,
 * also when no source sends them again. Returns the number of changed rows.
 */
export async function rescoreRecency(
  profile: SectorProfile,
  configHash: string,
  db: SQLiteDatabase = getDb()
): Promise<number> {
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  const since = Date.parse(getMeta('recency_scored_at', db) ?? '') - hour;
  const iso = (ms: number) => new Date(ms).toISOString();

  // A boundary is an age at which the recency points change; -24 is a date in the future.
  const ranges = Number.isFinite(since)
    ? [-24, 24, 72].flatMap((h) => [iso(since - h * hour), iso(now - h * hour)])
    : [];
  const crossed = ranges.length
    ? `AND (${new Array(3).fill('julianday(published_at) BETWEEN julianday(?) AND julianday(?)').join(' OR ')})`
    : '';
  const ids = db
    .prepare(`SELECT id FROM intel_items WHERE item_type = 'cve' ${crossed}`)
    .all(...ranges)
    .map((r) => String(r.id));

  const select = db.prepare('SELECT * FROM intel_items WHERE id = ?');
  let changed = 0;
  for (let i = 0; i < ids.length; i += 100) {
    if (i > 0) await new Promise((resolve) => setImmediate(resolve));
    db.exec('BEGIN');
    try {
      const rows = ids.slice(i, i + 100).flatMap((id) => {
        const row = select.get(id);
        return row ? [row] : [];
      });
      changed += rescoreRows(rows, profile, configHash, db);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  setMeta('recency_scored_at', iso(now), db);
  return changed;
}

export function ensureCurrentSectorScores(
  config: LoadedSectorConfig,
  db: SQLiteDatabase = getDb()
): boolean {
  const storedHash = getMeta('active_sector_hash', db);
  if (storedHash !== config.configHash) {
    rescoreAllItems(config.profile, config.configHash, db);
    return true;
  }
  return false;
}

export interface ItemQueryFilters {
  type?: ItemType | 'all';
  kevOnly?: boolean;
  sectorOnly?: boolean;
  ransomwareOnly?: boolean;
  vendor?: string;
  regulation?: string;
  actor?: string;
  minCvss?: number;
  minEpss?: number;
  q?: string;
  sort?: 'priority' | 'newest' | 'cvss' | 'epss' | 'fit';
  limit?: number;
  offset?: number;
}

export function queryIntelItems(
  filters: ItemQueryFilters = {},
  db: SQLiteDatabase = getDb()
): IntelItem[] {
  // Regulatory changes are read only through db/regulatory.
  const where: string[] = ["item_type <> 'regulation'"];
  const params: unknown[] = [];

  if (filters.type && filters.type !== 'all') {
    where.push('item_type = ?');
    params.push(filters.type);
  }
  if (filters.kevOnly) {
    where.push('is_kev = 1');
  }
  if (filters.sectorOnly) {
    where.push('sector_fit_score >= 15');
  }
  if (filters.ransomwareOnly) {
    where.push("(tags_json LIKE '%\"RANSOMWARE\"%' OR LOWER(COALESCE(kev_ransomware_use, '')) = 'known')");
  }
  if (filters.vendor) {
    const v = `%${filters.vendor.toLowerCase()}%`;
    where.push('(LOWER(matched_vendors_json) LIKE ? OR LOWER(vendors_json) LIKE ? OR LOWER(title) LIKE ?)');
    params.push(v, v, v);
  }
  if (filters.regulation) {
    where.push('LOWER(matched_regulations_json) LIKE ?');
    params.push(`%"${filters.regulation.toLowerCase()}"%`);
  }
  if (filters.actor) {
    where.push('LOWER(matched_actors_json) LIKE ?');
    params.push(`%${filters.actor.toLowerCase()}%`);
  }
  if (typeof filters.minCvss === 'number' && Number.isFinite(filters.minCvss)) {
    where.push('cvss_score >= ?');
    params.push(filters.minCvss);
  }
  if (typeof filters.minEpss === 'number' && Number.isFinite(filters.minEpss)) {
    where.push('epss_score >= ?');
    params.push(filters.minEpss);
  }
  if (filters.q?.trim()) {
    const like = `%${filters.q.trim().toLowerCase()}%`;
    where.push(
      '(LOWER(id) LIKE ? OR LOWER(COALESCE(cve_id, \'\')) LIKE ? OR LOWER(title) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(vendors_json) LIKE ? OR LOWER(source_name) LIKE ? OR LOWER(tags_json) LIKE ?)'
    );
    params.push(like, like, like, like, like, like, like);
  }

  let orderBy = 'biso_priority_score DESC, published_at DESC';
  switch (filters.sort) {
    case 'newest':
      orderBy = 'published_at DESC, biso_priority_score DESC';
      break;
    case 'cvss':
      orderBy = 'COALESCE(cvss_score, -1) DESC, biso_priority_score DESC';
      break;
    case 'epss':
      orderBy = 'COALESCE(epss_score, -1) DESC, biso_priority_score DESC';
      break;
    case 'fit':
      orderBy = 'sector_fit_score DESC, biso_priority_score DESC';
      break;
  }

  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
  const offset = Math.max(filters.offset ?? 0, 0);

  const sql = `
    SELECT * FROM intel_items
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `;

  const rows = db.prepare(sql).all(...params, limit, offset);
  return rows.map(rowToIntelItem);
}

export function getAllIntelItems(db: SQLiteDatabase = getDb()): IntelItem[] {
  // Without raw_json: nothing reads it from here, and it is the largest column.
  const columns = ITEM_COLUMNS.filter((c) => c !== 'raw_json').join(', ');
  const rows = db.prepare(`SELECT ${columns} FROM intel_items WHERE item_type <> 'regulation' ORDER BY biso_priority_score DESC, published_at DESC`).all();
  return rows.map(rowToIntelItem);
}

export function getItemById(id: string, db: SQLiteDatabase = getDb()): IntelItem | null {
  const row = db.prepare('SELECT * FROM intel_items WHERE id = ? OR cve_id = ? ORDER BY id = ? DESC LIMIT 1').get(id, id, id);
  return row ? rowToIntelItem(row) : null;
}

/**
 * The CVE ids to ask EPSS for: the newest without a score, then the next ones in id order,
 * so that every id gets its turn and old scores are refreshed. `cursor` is the place reached.
 */
export function nextEpssBatch(
  vulnIntervalMin: number,
  db: SQLiteDatabase = getDb()
): { ids: string[]; cursor: string | null } {
  const read = (sql: string, ...params: unknown[]) =>
    db.prepare(sql).all(...params).map((r) => String(r.cve_id));
  const total = Number(
    db.prepare("SELECT COUNT(DISTINCT cve_id) AS n FROM intel_items WHERE cve_id LIKE 'CVE-%'").get()?.n ?? 0
  );
  // A full round in about 12 hours.
  const limit = Math.min(4000, Math.max(240, Math.ceil((total * vulnIntervalMin) / 720)));

  const newest = read(
    `SELECT cve_id FROM intel_items WHERE cve_id LIKE 'CVE-%' AND epss_score IS NULL
     GROUP BY cve_id ORDER BY MAX(published_at) DESC LIMIT 80`
  );
  const after = getMeta('epss_cursor', db) ?? '';
  const size = limit - newest.length;
  const select = "SELECT DISTINCT cve_id FROM intel_items WHERE cve_id LIKE 'CVE-%'";
  const next = read(`${select} AND cve_id > ? ORDER BY cve_id LIMIT ?`, after, size);
  if (next.length < size) {
    next.push(...read(`${select} AND cve_id <= ? ORDER BY cve_id LIMIT ?`, after, size - next.length));
  }
  return { ids: Array.from(new Set([...newest, ...next])), cursor: next.at(-1) ?? null };
}

export function readFeedNewest(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(getMeta('feed_newest') ?? '{}');
    return value && typeof value === 'object' ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Keeps the newest of the dates that the source itself gave. It never moves back, and a future date does not count. */
export function saveFeedNewest(sourceId: string, dates: string[]): void {
  const now = new Date().toISOString();
  const all = readFeedNewest();
  const newest = dates.filter((d) => d <= now).reduce((a, b) => (b > a ? b : a), all[sourceId] ?? '');
  if (newest && newest !== all[sourceId]) {
    setMeta('feed_newest', JSON.stringify({ ...all, [sourceId]: newest }));
  }
}

export const failingSinceKey = (sourceId: string) => `feed_failing_since:${sourceId}`;

export function upsertFeedStatus(status: FeedStatus, db: SQLiteDatabase = getDb()): void {
  db.prepare(`
    INSERT INTO feed_status (
      source_id, source_name, source_type, last_attempt_at, last_success_at,
      status, items_fetched, duration_ms, error_message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_id) DO UPDATE SET
      source_name = excluded.source_name,
      source_type = excluded.source_type,
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = COALESCE(excluded.last_success_at, feed_status.last_success_at),
      status = excluded.status,
      items_fetched = excluded.items_fetched,
      duration_ms = excluded.duration_ms,
      error_message = excluded.error_message
  `).run(
    status.source_id,
    status.source_name,
    status.source_type,
    status.last_attempt_at,
    status.last_success_at,
    status.status,
    status.items_fetched,
    status.duration_ms,
    status.error_message
  );
  // `feed_status` does not keep when a source that never worked was first tried.
  const key = failingSinceKey(status.source_id);
  if (status.last_success_at) db.prepare('DELETE FROM app_meta WHERE key = ?').run(key);
  else if (status.status === 'error') {
    db.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run(key, status.last_attempt_at ?? new Date().toISOString());
  }
}

export function getAllFeedStatuses(db: SQLiteDatabase = getDb()): FeedStatus[] {
  const rows = db.prepare('SELECT * FROM feed_status ORDER BY source_type ASC, source_name ASC').all();
  return rows.map((r) => ({
    source_id: String(r.source_id),
    source_name: String(r.source_name),
    source_type: String(r.source_type),
    last_attempt_at: r.last_attempt_at ? String(r.last_attempt_at) : null,
    last_success_at: r.last_success_at ? String(r.last_success_at) : null,
    status: (r.status as FeedStatus['status']) ?? 'pending',
    items_fetched: Number(r.items_fetched ?? 0),
    duration_ms: Number(r.duration_ms ?? 0),
    error_message: r.error_message
      ? r.source_id === 'ail-bridge'
        ? AIL_ERROR // rows stored with the bridge address
        : String(r.error_message)
      : null,
  }));
}

export function saveBrief(brief: BisoBrief, db: SQLiteDatabase = getDb()): void {
  db.prepare(`
    INSERT INTO biso_briefs (
      id, sector_code, sector_hash, provider, model_label, generated_at,
      headline, threat_level, executive_summary,
      top_actions_json, board_talking_points_json, regulatory_alerts_json, watch_items_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      provider = excluded.provider,
      model_label = excluded.model_label,
      generated_at = excluded.generated_at,
      headline = excluded.headline,
      threat_level = excluded.threat_level,
      executive_summary = excluded.executive_summary,
      top_actions_json = excluded.top_actions_json,
      board_talking_points_json = excluded.board_talking_points_json,
      regulatory_alerts_json = excluded.regulatory_alerts_json,
      watch_items_json = excluded.watch_items_json
  `).run(
    brief.id,
    brief.sector_code,
    brief.sector_hash,
    brief.provider,
    brief.model_label,
    brief.generated_at,
    brief.headline,
    brief.threat_level,
    brief.executive_summary,
    JSON.stringify(brief.top_actions),
    JSON.stringify(brief.board_talking_points),
    JSON.stringify(brief.regulatory_alerts),
    JSON.stringify(brief.watch_items)
  );
}

const AI_BRIEF_MS = 24 * 60 * 60 * 1000;

/** An AI or imported brief goes first for 24 hours; after that it would hide newer threats. */
export function getLatestBrief(
  sectorCode: string,
  sectorHash: string,
  db: SQLiteDatabase = getDb()
): BisoBrief | null {
  const row = db
    .prepare(
      `SELECT * FROM biso_briefs
       WHERE sector_code = ? AND sector_hash = ? AND (provider = 'deterministic' OR generated_at >= ?)
       ORDER BY (provider != 'deterministic') DESC, generated_at DESC
       LIMIT 1`
    )
    .get(sectorCode, sectorHash, new Date(Date.now() - AI_BRIEF_MS).toISOString());

  if (!row) return null;
  return {
    id: String(row.id),
    sector_code: String(row.sector_code),
    sector_hash: String(row.sector_hash),
    provider: row.provider as BisoBrief['provider'],
    model_label: String(row.model_label),
    generated_at: String(row.generated_at),
    headline: String(row.headline),
    threat_level: row.threat_level as BisoBrief['threat_level'],
    executive_summary: String(row.executive_summary),
    top_actions: safeJsonParse(row.top_actions_json, []),
    board_talking_points: safeJsonParse(row.board_talking_points_json, []),
    regulatory_alerts: safeJsonParse(row.regulatory_alerts_json, []),
    watch_items: safeJsonParse(row.watch_items_json, []),
  };
}

export function computeSectorAggregates(
  items: IntelItem[],
  profile: SectorProfile,
  nowMs: number = Date.now()
): {
  vendors: VendorExposure[];
  regulators: RegulatorTrigger[];
  actors: ActorMention[];
} {
  const dayMs = 24 * 60 * 60 * 1000;
  const weekMs = 7 * dayMs;

  // 1. Vendor exposure matrix
  const vendorMap = new Map<string, VendorExposure>();
  for (const v of profile.vendors_and_tech.critical) {
    vendorMap.set(v.toLowerCase(), {
      vendor: v,
      tier: 'critical',
      kev_count: 0,
      critical_cve_count: 0,
      wire_count: 0,
      total_count: 0,
      max_priority: 0,
    });
  }
  for (const v of profile.vendors_and_tech.high) {
    if (!vendorMap.has(v.toLowerCase())) {
      vendorMap.set(v.toLowerCase(), {
        vendor: v,
        tier: 'high',
        kev_count: 0,
        critical_cve_count: 0,
        wire_count: 0,
        total_count: 0,
        max_priority: 0,
      });
    }
  }

  // 2. Regulator trigger matrix
  const regMap = new Map<string, RegulatorTrigger>();
  for (const r of profile.regulations) {
    regMap.set(r.code, {
      code: r.code,
      name: r.name,
      reporting_window: r.reporting_window,
      description: r.description ?? '',
      match_count: 0,
      kev_count: 0,
      recent_24h: 0,
    });
  }

  // 3. Threat Actor mentions
  const actorMap = new Map<string, ActorMention>();
  for (const a of profile.threat_actors) {
    actorMap.set(a.toLowerCase(), {
      actor: a,
      count: 0,
      recent_7d: 0,
      latest_at: null,
    });
  }

  for (const item of items) {
    const pubMs = Date.parse(item.published_at);
    const ageMs = Number.isFinite(pubMs) ? nowMs - pubMs : Infinity;

    for (const v of item.matched_vendors) {
      const entry = vendorMap.get(v.toLowerCase());
      if (!entry) continue;
      entry.total_count++;
      if (item.is_kev) entry.kev_count++;
      if (item.item_type === 'cve' && item.severity === 'CRITICAL') entry.critical_cve_count++;
      if (item.item_type === 'news' || item.item_type === 'advisory') entry.wire_count++;
      if (item.biso_priority_score > entry.max_priority) entry.max_priority = item.biso_priority_score;
    }

    for (const code of item.matched_regulations) {
      const reg = regMap.get(code);
      if (!reg) continue;
      reg.match_count++;
      if (item.is_kev) reg.kev_count++;
      if (ageMs <= dayMs) reg.recent_24h++;
    }

    for (const actor of item.matched_actors) {
      const a = actorMap.get(actor.toLowerCase());
      if (!a) continue;
      a.count++;
      if (ageMs <= weekMs) a.recent_7d++;
      if (!a.latest_at || item.published_at > a.latest_at) {
        a.latest_at = item.published_at;
      }
    }
  }

  const vendors = Array.from(vendorMap.values()).sort(
    (a, b) =>
      b.kev_count - a.kev_count ||
      b.total_count - a.total_count ||
      (a.tier === 'critical' ? -1 : 1) - (b.tier === 'critical' ? -1 : 1)
  );

  const regulators = Array.from(regMap.values()).sort(
    (a, b) => b.recent_24h - a.recent_24h || b.kev_count - a.kev_count || b.match_count - a.match_count
  );

  const actors = Array.from(actorMap.values()).sort(
    (a, b) => b.recent_7d - a.recent_7d || b.count - a.count
  );

  return { vendors, regulators, actors };
}

export function enrichActorsWithDarkIntel(
  actors: ActorMention[],
  items: IntelItem[],
  sources: DarkSourceEntry[],
  nowMs: number = Date.now()
): ActorMention[] {
  const monthMs = 30 * 24 * 60 * 60 * 1000;
  const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  // Once per source and leak, not again for every actor.
  const named = sources.map((s) => ({ s, sActor: plain(s.actor_name || s.name) }));
  const claims = items
    .filter((i) => i.item_type === 'dark_leak' && i.dark_group)
    .map((item) => ({ item, gKey: plain(item.dark_group!) }));
  return actors.map((a) => {
    const key = plain(a.actor);
    if (!key) return a;

    let dls_status: 'ONLINE' | 'OFFLINE' | 'UNKNOWN' = 'UNKNOWN';
    let telegram_active = 0;

    for (const { s, sActor } of named) {
      if (!sActor || (!sActor.includes(key) && !key.includes(sActor))) continue;
      if (s.category === 'ransomware_gang') {
        if (s.status === 'ONLINE' || s.status === 'VALID') dls_status = 'ONLINE';
        else if (s.status === 'OFFLINE' && dls_status === 'UNKNOWN') dls_status = 'OFFLINE';
      } else if (
        (s.category === 'telegram_actor' || s.category === 'telegram_infostealer') &&
        (s.status === 'ONLINE' || s.status === 'VALID')
      ) {
        telegram_active++;
      }
    }

    let victims_30d = 0;
    for (const { item, gKey } of claims) {
      if (gKey && (gKey.includes(key) || key.includes(gKey))) {
        const pubMs = Date.parse(item.published_at);
        if (Number.isFinite(pubMs) && nowMs - pubMs <= monthMs) {
          victims_30d++;
        }
      }
    }

    return { ...a, dls_status, telegram_active, victims_30d };
  });
}

export function upsertDarkSources(
  entries: DarkSourceEntry[],
  db: SQLiteDatabase = getDb()
): number {
  if (entries.length === 0) return 0;
  const stmt = db.prepare(`
    INSERT INTO dark_sources (
      id, category, name, status, url_raw, url_defanged, clickable_url,
      is_onion, actor_name, attack_type, cve_id, vendor, description, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      category = excluded.category,
      name = excluded.name,
      status = excluded.status,
      url_raw = excluded.url_raw,
      url_defanged = excluded.url_defanged,
      clickable_url = excluded.clickable_url,
      is_onion = excluded.is_onion,
      actor_name = excluded.actor_name,
      attack_type = excluded.attack_type,
      cve_id = excluded.cve_id,
      vendor = excluded.vendor,
      description = excluded.description,
      updated_at = excluded.updated_at
  `);

  db.exec('BEGIN');
  try {
    for (const e of entries) {
      stmt.run(
        e.id,
        e.category,
        e.name,
        e.status,
        e.url_raw,
        e.url_defanged,
        e.clickable_url,
        e.is_onion ? 1 : 0,
        e.actor_name,
        e.attack_type,
        e.cve_id,
        e.vendor,
        e.description,
        e.updated_at
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return entries.length;
}

export function queryDarkSources(
  filters: { category?: DarkSourceCategory | 'all'; activeOnly?: boolean; q?: string; limit?: number } = {},
  db: SQLiteDatabase = getDb()
): DarkSourceEntry[] {
  const where: string[] = [];
  const params: unknown[] = [];

  if (filters.category && filters.category !== 'all') {
    where.push('category = ?');
    params.push(filters.category);
  }
  if (filters.activeOnly) {
    where.push("status IN ('ONLINE', 'VALID')");
  }
  if (filters.q?.trim()) {
    const like = `%${filters.q.trim().toLowerCase()}%`;
    where.push(
      '(LOWER(name) LIKE ? OR LOWER(COALESCE(actor_name, \'\')) LIKE ? OR LOWER(COALESCE(cve_id, \'\')) LIKE ? OR LOWER(COALESCE(vendor, \'\')) LIKE ? OR LOWER(description) LIKE ?)'
    );
    params.push(like, like, like, like, like);
  }

  // -1 is "no limit" in SQLite.
  const limit = filters.limit === Infinity ? -1 : Math.min(Math.max(filters.limit ?? 500, 1), 2000);
  const rows = db
    .prepare(
      `SELECT * FROM dark_sources
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY (status IN ('ONLINE', 'VALID')) DESC, category ASC, name ASC
       LIMIT ?`
    )
    .all(...params, limit);

  return rows.map((r) => ({
    id: String(r.id),
    category: r.category as DarkSourceCategory,
    name: String(r.name),
    status: (r.status as DarkSourceStatus) ?? 'UNKNOWN',
    url_raw: String(r.url_raw ?? ''),
    url_defanged: String(r.url_defanged ?? ''),
    clickable_url: clickableDarkUrl(String(r.clickable_url ?? ''), r.category as DarkSourceCategory),
    is_onion: Number(r.is_onion ?? 0) === 1,
    actor_name: r.actor_name ? String(r.actor_name) : null,
    attack_type: r.attack_type ? String(r.attack_type) : null,
    cve_id: r.cve_id ? String(r.cve_id) : null,
    vendor: r.vendor ? String(r.vendor) : null,
    description: String(r.description ?? ''),
    updated_at: String(r.updated_at ?? ''),
  }));
}

export function applyDarkCvePocs(
  cvePocs: Map<string, string[]>,
  profile: SectorProfile,
  configHash: string,
  db: SQLiteDatabase = getDb(),
  stats?: { changed: number }
): number {
  if (cvePocs.size === 0) return 0;

  const selectByCve = db.prepare('SELECT * FROM intel_items WHERE cve_id = ?');
  const updateStmt = db.prepare(`
    UPDATE intel_items SET
      has_dark_poc = 1,
      poc_urls_json = ?,
      severity = ?,
      sector_hash = ?,
      sector_fit_score = ?,
      biso_priority_score = ?,
      matched_vendors_json = ?,
      matched_regulations_json = ?,
      matched_actors_json = ?,
      matched_keywords_json = ?,
      tags_json = ?
    WHERE id = ?
  `);

  const nowMs = Date.now();
  let updated = 0;

  db.exec('BEGIN');
  try {
    for (const [cveId, urls] of cvePocs.entries()) {
      const validUrls = urls.map((u) => clickableDarkUrl(u, 'cve_poc')).filter(Boolean);
      if (validUrls.length === 0) continue;
      const rows = selectByCve.all(cveId.toUpperCase());
      for (const row of rows) {
        const item = rowToIntelItem(row);
        const mergedUrls = unionStrings(item.poc_urls ?? [], validUrls);
        const score = scoreIntelItem(
          {
            ...item,
            has_dark_poc: true,
          },
          profile,
          nowMs
        );
        updated++;
        if (
          Number(row.has_dark_poc) === 1 &&
          row.poc_urls_json === JSON.stringify(mergedUrls) &&
          row.severity === score.severity &&
          row.biso_priority_score === score.biso_priority_score &&
          row.sector_hash === configHash
        ) {
          continue;
        }
        if (stats) stats.changed++;
        updateStmt.run(
          JSON.stringify(mergedUrls),
          score.severity,
          configHash,
          score.sector_fit_score,
          score.biso_priority_score,
          JSON.stringify(score.matched_vendors),
          JSON.stringify(score.matched_regulations),
          JSON.stringify(score.matched_actors),
          JSON.stringify(score.matched_keywords),
          JSON.stringify(score.tags),
          item.id
        );
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return updated;
}

export function saveDarkTriageScan(
  scan: DarkTriageScanRecord,
  db: SQLiteDatabase = getDb()
): void {
  db.prepare(`
    INSERT INTO dark_triage_scans (
      id, label, scanned_at, char_count, risk_level,
      artifacts_json, leak_watch_hits_json, matched_regulations_json, redacted_excerpt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      scanned_at = excluded.scanned_at,
      char_count = excluded.char_count,
      risk_level = excluded.risk_level,
      artifacts_json = excluded.artifacts_json,
      leak_watch_hits_json = excluded.leak_watch_hits_json,
      matched_regulations_json = excluded.matched_regulations_json,
      redacted_excerpt = excluded.redacted_excerpt
  `).run(
    scan.id,
    scan.label,
    scan.scanned_at,
    scan.char_count,
    scan.risk_level,
    JSON.stringify(scan.artifacts),
    JSON.stringify(scan.leak_watch_hits),
    JSON.stringify(scan.matched_regulations),
    scan.redacted_excerpt
  );

  // Keep at most 100 recent masked scans
  db.prepare(`
    DELETE FROM dark_triage_scans
    WHERE id NOT IN (SELECT id FROM dark_triage_scans ORDER BY scanned_at DESC LIMIT 100)
  `).run();
}

export function getRecentDarkTriageScans(
  limit = 20,
  db: SQLiteDatabase = getDb()
): DarkTriageScanRecord[] {
  const rows = db
    .prepare('SELECT * FROM dark_triage_scans ORDER BY scanned_at DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 100));

  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label),
    scanned_at: String(r.scanned_at),
    char_count: Number(r.char_count ?? 0),
    risk_level: (r.risk_level as DarkTriageScanRecord['risk_level']) ?? 'LOW',
    artifacts: safeJsonParse<AilArtifact[]>(r.artifacts_json, []),
    leak_watch_hits: safeJsonParse<string[]>(r.leak_watch_hits_json, []),
    matched_regulations: safeJsonParse<string[]>(r.matched_regulations_json, []),
    redacted_excerpt: String(r.redacted_excerpt ?? ''),
  }));
}

export function computeDarkStats(
  items: IntelItem[],
  sources: DarkSourceEntry[],
  nowMs: number = Date.now()
): DarkStats {
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  let dark_leaks_7d = 0;
  let sector_victims_7d = 0;
  let dark_poc_cves = 0;
  let leak_watch_hits = 0;

  for (const item of items) {
    if (item.has_dark_poc) dark_poc_cves++;
    if (item.leak_watch_hit) leak_watch_hits++;
    if (item.item_type === 'dark_leak') {
      const pubMs = Date.parse(item.published_at);
      if (Number.isFinite(pubMs) && nowMs - pubMs <= weekMs) {
        dark_leaks_7d++;
        if (item.sector_fit_score >= 20) sector_victims_7d++;
      }
    }
  }

  const online_gangs = sources.filter(
    (s) => s.category === 'ransomware_gang' && (s.status === 'ONLINE' || s.status === 'VALID')
  ).length;

  return {
    dark_leaks_7d,
    sector_victims_7d,
    dark_poc_cves,
    leak_watch_hits,
    online_gangs,
    total_sources: sources.length,
  };
}
