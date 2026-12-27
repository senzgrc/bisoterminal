import { backupWhenDue, hasRecentBackup } from './backup';
import { getLatestBrief } from './repository';
import { getDb, type SQLiteDatabase } from './client';
import type { LoadedSectorConfig, RawIntelItem } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every CVE id the user's records or the shown brief name. This is the only list of links
 * that protect a CVE: a new table that names CVEs belongs here, except chat history,
 * which protects none. Reads the raw text, so that damaged JSON still protects. Returns null without a brief.
 */
export function linkedCveIds(db: SQLiteDatabase, config: LoadedSectorConfig): string[] | null {
  const brief = getLatestBrief(config.profile.short_code, config.configHash, db);
  if (!brief) return null;
  const queries: Array<[string, ...unknown[]]> = [
    ['SELECT item_id, term FROM watchlist_entries'],
    ['SELECT item_id, body FROM notes'],
    ['SELECT related_ids_json, text FROM tasks'],
    ['SELECT * FROM biso_briefs WHERE id = ?', brief.id],
  ];
  const ids = new Set<string>();
  for (const [sql, ...params] of queries) {
    for (const row of db.prepare(sql).all(...params)) {
      for (const value of Object.values(row)) {
        for (const match of String(value ?? '').match(/CVE-\d{4}-\d{4,7}/gi) ?? []) {
          ids.add(match.toUpperCase());
        }
      }
    }
  }
  return Array.from(ids);
}

/**
 * Once a day: keeps every CVE for 7 days and those that matter for 90, and deletes the
 * rest. KEV entries, linked CVEs and other items stay. Returns the number deleted.
 */
export function cleanupCves(
  config: LoadedSectorConfig,
  nowMs: number = Date.now(),
  db: SQLiteDatabase = getDb()
): number {
  const last = Date.parse(
    String(db.prepare("SELECT value FROM app_meta WHERE key = 'cve_cleanup_at'").get()?.value ?? '')
  );
  if (nowMs - last < DAY_MS) return 0;

  try {
    db.exec('BEGIN IMMEDIATE');
    const linked = linkedCveIds(db, config);
    if (!linked) {
      db.exec('ROLLBACK');
      return 0;
    }
    const { changes } = db
      .prepare(
        `DELETE FROM intel_items WHERE item_type = 'cve' AND is_kev = 0
           AND julianday(published_at) < julianday(:d7)
           AND (julianday(published_at) < julianday(:d90) OR NOT (sector_fit_score >= 20
             OR COALESCE(cvss_score, 0) >= 9 OR COALESCE(epss_score, 0) >= 0.5 OR has_dark_poc = 1))
           AND UPPER(id) NOT IN (SELECT value FROM json_each(:linked))`
      )
      .run({
        d7: new Date(nowMs - 7 * DAY_MS).toISOString(),
        d90: new Date(nowMs - 90 * DAY_MS).toISOString(),
        linked: JSON.stringify(linked),
      });
    db.prepare(
      "INSERT INTO app_meta (key, value) VALUES ('cve_cleanup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(new Date(nowMs).toISOString());
    db.exec('COMMIT');
    return Number(changes);
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // no transaction was open
    }
    // The message could quote a note, so only the kind of error is logged.
    console.warn('[retention] CVE cleanup skipped:', err instanceof Error ? err.name : 'error');
    return 0;
  }
}

/** Leak victims, news and advisories older than this are deleted, and not stored again. */
const KEEP_DAYS = 90;
const EXPIRING = new Set(['dark_leak', 'news', 'advisory']);
const LAST_RUN = 'old_items_cleanup_at';
/** The ids of deleted items: a feed that gives no date would otherwise bring them back as new. */
const DELETED = 'deleted_item_ids';
const MAX_DELETED = 20_000;

const oldest = (nowMs: number) => new Date(nowMs - KEEP_DAYS * DAY_MS).toISOString();

const readMeta = (db: SQLiteDatabase, key: string) =>
  String(db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)?.value ?? '');

function writeMeta(db: SQLiteDatabase, key: string, value: string): void {
  db.prepare(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

function deletedIds(db: SQLiteDatabase): string[] {
  try {
    const ids: unknown = JSON.parse(readMeta(db, DELETED));
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

/** Everything the user wrote or pinned and the shown brief, as one text to look for ids in. */
function linkedText(db: SQLiteDatabase, briefId: string): string {
  const queries: Array<[string, ...unknown[]]> = [
    ['SELECT item_id, term FROM watchlist_entries'],
    ['SELECT item_id, body FROM notes'],
    ['SELECT related_ids_json, text FROM tasks'],
    ['SELECT * FROM biso_briefs WHERE id = ?', briefId],
  ];
  return queries
    .flatMap(([sql, ...params]) => db.prepare(sql).all(...params).flatMap((row) => Object.values(row)))
    .join('\n')
    .toUpperCase();
}

/**
 * Once a day: deletes leaks, news and advisories older than 90 days, except those that a pin,
 * note, task or the current brief names. Returns the number deleted.
 */
export function cleanupOldItems(
  config: LoadedSectorConfig,
  nowMs: number = Date.now(),
  db: SQLiteDatabase = getDb()
): number {
  try {
    const last = Date.parse(readMeta(db, LAST_RUN));
    if (nowMs - last < DAY_MS) return 0;
    // The first run can delete a lot, so it waits for a copy of the day.
    if (Number.isNaN(last)) {
      backupWhenDue(nowMs);
      if (!hasRecentBackup(nowMs)) return 0;
    }

    db.exec('BEGIN IMMEDIATE');
    const brief = getLatestBrief(config.profile.short_code, config.configHash, db);
    if (!brief) {
      db.exec('ROLLBACK');
      return 0;
    }
    const linked = linkedText(db, brief.id);
    const old = db
      .prepare(
        `SELECT id FROM intel_items WHERE item_type IN ('dark_leak', 'news', 'advisory') AND is_kev = 0
           AND julianday(published_at) < julianday(?)`
      )
      .all(oldest(nowMs))
      .map((row) => String(row.id))
      .filter((id) => !linked.includes(id.toUpperCase()));
    const remove = db.prepare('DELETE FROM intel_items WHERE id = ?');
    for (const id of old) remove.run(id);
    if (old.length > 0) {
      writeMeta(db, DELETED, JSON.stringify([...new Set([...deletedIds(db), ...old])].slice(-MAX_DELETED)));
    }
    writeMeta(db, LAST_RUN, new Date(nowMs).toISOString());
    db.exec('COMMIT');
    return old.length;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // no transaction was open
    }
    // The message could quote a note, so only the kind of error is logged.
    console.warn('[retention] Cleanup of old items skipped:', err instanceof Error ? err.name : 'error');
    return 0;
  }
}

/**
 * Leaves out what the cleanup would delete or has deleted. A stored item that is as old, so one that is
 * linked, is still updated. A newer one is not: else a feed could make another feed's item look old.
 */
export function withoutExpired(
  items: RawIntelItem[],
  nowMs: number = Date.now(),
  db: SQLiteDatabase = getDb()
): RawIntelItem[] {
  const isOld = (date: unknown) => Date.parse(String(date)) < nowMs - KEEP_DAYS * DAY_MS;
  const stored = db.prepare('SELECT published_at FROM intel_items WHERE id = ?');
  let deleted: Set<string> | undefined;
  return items.filter((item) => {
    if (!EXPIRING.has(item.item_type) || item.is_kev) return true;
    if (item.date_missing) {
      return !(deleted ??= new Set(deletedIds(db))).has(item.id) || stored.get(item.id) !== undefined;
    }
    return !isOld(item.published_at) || isOld(stored.get(item.id)?.published_at);
  });
}
