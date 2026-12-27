import type { Note } from '../types';
import { getDb, type SQLiteDatabase } from './client';

export const NOTE_LIMIT = 500;

export type NoteResult =
  | { status: 'ok' | 'conflict'; note: Note }
  | { status: 'not_found' | 'limit' };

const SELECT = `SELECT n.id, n.body, n.revision, n.created_at, n.updated_at, n.item_id, n.item_title,
  EXISTS (SELECT 1 FROM intel_items i WHERE i.id = n.item_id) AS available
  FROM notes n`;

/** Gives an exact "last changed first" order, also when timestamps tie. */
const NEXT_SEQ = '(SELECT COALESCE(MAX(change_seq), 0) + 1 FROM notes)';

function toNote(r: Record<string, unknown>): Note {
  const itemId = r.item_id === null ? null : String(r.item_id);
  return {
    id: String(r.id),
    body: String(r.body),
    revision: Number(r.revision),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    item_id: itemId,
    item_title: itemId === null ? null : String(r.item_title),
    available: itemId === null ? null : Boolean(r.available),
  };
}

function getNote(db: SQLiteDatabase, id: string): Note | null {
  const row = db.prepare(`${SELECT} WHERE n.id = ?`).get(id);
  return row ? toNote(row) : null;
}

const compare = (note: Note, body: string): NoteResult => ({
  status: note.body === body ? 'ok' : 'conflict',
  note,
});

export function listNotes(db: SQLiteDatabase = getDb()): Note[] {
  return db.prepare(`${SELECT} ORDER BY n.change_seq DESC`).all().map(toNote);
}

export function createNote(
  input: { id: string; body: string; item_id?: string },
  db: SQLiteDatabase = getDb()
): NoteResult {
  // Checked first, so a retry still succeeds at the limit or after the item is gone.
  const existing = getNote(db, input.id);
  if (existing) return compare(existing, input.body);

  let itemId: string | null = null;
  let itemTitle: string | null = null;
  if (input.item_id !== undefined) {
    const item = db.prepare('SELECT id, title FROM intel_items WHERE id = ?').get(input.item_id);
    if (!item) return { status: 'not_found' };
    itemId = String(item.id);
    itemTitle = String(item.title);
  }

  const now = new Date().toISOString();
  // One statement, so the limit and uniqueness also hold across simultaneous requests.
  const { changes } = db
    .prepare(
      `INSERT INTO notes (id, body, revision, item_id, item_title, change_seq, created_at, updated_at)
       SELECT ?, ?, 1, ?, ?, ${NEXT_SEQ}, ?, ?
       WHERE (SELECT COUNT(*) FROM notes) < ?
       ON CONFLICT(id) DO NOTHING`
    )
    .run(input.id, input.body, itemId, itemTitle, now, now, NOTE_LIMIT);
  const note = getNote(db, input.id);
  if (!note) return { status: 'limit' };
  return Number(changes) > 0 ? { status: 'ok', note } : compare(note, input.body);
}

export function updateNote(
  id: string,
  body: string,
  revision: number,
  db: SQLiteDatabase = getDb()
): NoteResult {
  const { changes } = db
    .prepare(
      `UPDATE notes SET body = ?, revision = revision + 1, updated_at = ?, change_seq = ${NEXT_SEQ}
       WHERE id = ? AND revision = ? AND body <> ?`
    )
    .run(body, new Date().toISOString(), id, revision, body);
  const note = getNote(db, id);
  if (!note) return { status: 'not_found' };
  return Number(changes) > 0 ? { status: 'ok', note } : compare(note, body);
}

export function deleteNote(id: string, db: SQLiteDatabase = getDb()): void {
  db.prepare('DELETE FROM notes WHERE id = ?').run(id);
}
