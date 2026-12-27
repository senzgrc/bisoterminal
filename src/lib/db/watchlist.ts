import { randomUUID } from 'node:crypto';
import type { IntelItem, WatchlistEntry } from '../types';
import { matchesTerm } from '../scoring/sector-scorer';
import { getDb, type SQLiteDatabase } from './client';
import { getAllIntelItems } from './repository';

export const WATCHLIST_LIMIT = 100;

export type AddResult = 'added' | 'duplicate' | 'limit' | 'not_found';

export function normalizeTerm(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/** One statement, so the limit and uniqueness also hold across simultaneous requests. */
function insertEntry(
  db: SQLiteDatabase,
  kind: 'item' | 'term',
  itemId: string | null,
  title: string | null,
  term: string | null,
  key: string
): AddResult {
  const { changes } = db
    .prepare(
      `INSERT INTO watchlist_entries (id, kind, item_id, title, term, dedupe_key, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM watchlist_entries) < ?
       ON CONFLICT(dedupe_key) DO NOTHING`
    )
    .run(randomUUID(), kind, itemId, title, term, key, new Date().toISOString(), WATCHLIST_LIMIT);
  if (Number(changes) > 0) return 'added';
  const existing = db.prepare('SELECT 1 FROM watchlist_entries WHERE dedupe_key = ?').get(key);
  return existing ? 'duplicate' : 'limit';
}

export function addWatchItem(itemId: string, db: SQLiteDatabase = getDb()): AddResult {
  const item = db.prepare('SELECT id, title FROM intel_items WHERE id = ?').get(itemId);
  if (!item) return 'not_found';
  const id = String(item.id);
  return insertEntry(db, 'item', id, String(item.title), null, `item:${id}`);
}

export function addWatchTerm(term: string, db: SQLiteDatabase = getDb()): AddResult {
  return insertEntry(db, 'term', null, null, term, `term:${term.toLowerCase()}`);
}

export function removeWatchEntry(id: string, db: SQLiteDatabase = getDb()): void {
  db.prepare('DELETE FROM watchlist_entries WHERE id = ?').run(id);
}

/** Newest publication first, each with the text a term is matched against. */
function searchable(items: IntelItem[]) {
  const time = (i: IntelItem) => Date.parse(i.published_at) || 0;
  return [...items]
    .sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id))
    .map(({ id, cve_id, title, summary, vendors, products }) => {
      // A newline between fields, so that a term cannot match across two of them.
      const text = [id, cve_id ?? '', title, summary, ...vendors, ...products]
        .map((part) => part.replace(/\s+/g, ' '))
        .join('\n');
      return { id, title, text, upper: text.toUpperCase() };
    });
}

export function listWatchlist(db: SQLiteDatabase = getDb(), items?: IntelItem[]): WatchlistEntry[] {
  const rows = db
    .prepare(
      `SELECT id, kind, item_id, title, term, created_at,
         EXISTS (SELECT 1 FROM intel_items i WHERE i.id = w.item_id) AS available
       FROM watchlist_entries w ORDER BY rowid DESC`
    )
    .all();
  const texts = rows.some((r) => r.kind === 'term') ? searchable(items ?? getAllIntelItems(db)) : [];

  return rows.map((r): WatchlistEntry => {
    const base = { id: String(r.id), created_at: String(r.created_at) };
    if (r.kind === 'item') {
      return {
        ...base,
        kind: 'item',
        item_id: String(r.item_id),
        title: String(r.title),
        available: Boolean(r.available),
      };
    }
    const term = String(r.term);
    // The plain substring test is much cheaper and rules out most items.
    const upper = term.toUpperCase();
    const hits = texts.filter((i) => i.upper.includes(upper) && matchesTerm(i.text, term));
    return {
      ...base,
      kind: 'term',
      term,
      match_count: hits.length,
      matches: hits.slice(0, 3).map(({ id, title }) => ({ id, title })),
    };
  });
}
