/** Legal changes in `intel_items`. Kept apart from the shared upsert: here the newest text wins. */
import { inFeed, type ChangeMeta, type RegulatoryChange } from '../regulatory';
import type { RawIntelItem } from '../types';
import { getDb, type SQLiteDatabase } from './client';

type Row = Record<string, unknown>;

function readMeta(raw: unknown): ChangeMeta | null {
  try {
    const value = JSON.parse(String(raw)) as ChangeMeta;
    return Array.isArray(value?.jurisdictions) ? value : null;
  } catch {
    return null;
  }
}

/** Stores each change once. Returns the number of entries the source has. */
export function saveChanges(
  items: RawIntelItem[],
  db: SQLiteDatabase = getDb(),
  stats?: { changed: number },
  nowIso: string = new Date().toISOString()
): number {
  const select = db.prepare('SELECT title, summary, url, published_at, raw_json FROM intel_items WHERE id = ?');
  const write = db.prepare(`
    INSERT INTO intel_items (id, item_type, source_id, source_name, title, summary, url, published_at, updated_at, ingested_at, raw_json)
    VALUES (?, 'regulation', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source_id = excluded.source_id, source_name = excluded.source_name, title = excluded.title,
      summary = excluded.summary, url = excluded.url, published_at = excluded.published_at,
      updated_at = excluded.updated_at, ingested_at = excluded.ingested_at, raw_json = excluded.raw_json
  `);

  db.exec('BEGIN');
  try {
    for (const item of items) {
      const row = select.get(item.id) as Row | undefined;
      const old = row ? readMeta(row.raw_json) : null;
      const next = item.raw_json as unknown as ChangeMeta;
      const typeChanged = old !== null && old.type !== next.type;
      const deadlineChanged = old !== null && old.deadline !== next.deadline;
      const renewed = !old || typeChanged || deadlineChanged;
      const changed =
        old && (typeChanged || deadlineChanged || row!.published_at !== item.published_at)
          ? {
              at: nowIso,
              ...(typeChanged ? { type: { from: old.type, to: next.type } } : {}),
              ...(deadlineChanged ? { deadline: { from: old.deadline, to: next.deadline } } : {}),
            }
          : old?.changed;
      const meta: ChangeMeta = {
        ...next,
        first_seen: renewed ? nowIso : old.first_seen,
        action_title: renewed ? item.title.slice(0, 200) : old.action_title,
        ...(changed ? { changed } : {}),
      };
      const raw = JSON.stringify(meta);
      if (
        row &&
        row.raw_json === raw &&
        row.title === item.title &&
        row.summary === item.summary &&
        row.url === item.url &&
        row.published_at === item.published_at
      ) {
        continue;
      }
      write.run(
        item.id,
        item.source_id,
        item.source_name,
        item.title,
        item.summary,
        item.url,
        item.published_at,
        item.published_at,
        nowIso,
        raw
      );
      if (stats) stats.changed++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return items.length;
}

function toChange(row: Row): RegulatoryChange[] {
  const meta = readMeta(row.raw_json);
  if (!meta) return [];
  return [
    {
      ...meta,
      id: String(row.id),
      title: String(row.title),
      summary: String(row.summary),
      url: String(row.url),
      source_id: String(row.source_id),
      source_name: String(row.source_name),
      published_at: String(row.published_at),
    },
  ];
}

const COLUMNS = 'id, title, summary, url, source_id, source_name, published_at, raw_json';

/** The changes of the feed, newest first. */
export function listChanges(nowMs: number = Date.now(), db: SQLiteDatabase = getDb()): RegulatoryChange[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM intel_items WHERE item_type = 'regulation' ORDER BY published_at DESC, id`)
    .all()
    .flatMap(toChange)
    .filter((c) => inFeed(c, nowMs));
}

export function getChange(id: string, db: SQLiteDatabase = getDb()): RegulatoryChange | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM intel_items WHERE id = ? AND item_type = 'regulation'`).get(id);
  return row ? (toChange(row as Row)[0] ?? null) : null;
}
