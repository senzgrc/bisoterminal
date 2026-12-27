import { z } from 'zod';
import type { Conversation, ConversationSummary, StoredTurn } from '../chat/types';
import { getDb, type SQLiteDatabase } from './client';

export const CONVERSATION_LIMIT = 500;
export const TURN_LIMIT = 100;
export const SIZE_LIMIT = 500_000;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** A row without a turn belongs to a first question that is on its way or has failed. */
const EMPTY_KEEP_MS = 60 * 60 * 1000;

const EngineSchema = z.enum(['LOCAL', 'API']);
const TurnsSchema = z
  .array(
    z.object({
      engine: EngineSchema,
      question: z.string(),
      answer: z.object({
        engine: EngineSchema,
        text: z.string(),
        ids: z.array(z.string()),
        model: z.string().optional(),
        cost_usd: z.number().optional(),
        cached_tokens: z.number().optional(),
        incomplete: z.string().optional(),
      }),
    })
  )
  .min(1);

const cutoff = (nowMs: number, age: number = KEEP_MS) => new Date(nowMs - age).toISOString();

export function deleteOldConversations(nowMs: number = Date.now(), db: SQLiteDatabase = getDb()): void {
  db.prepare(
    'DELETE FROM chat_conversations WHERE updated_at < ? OR (turn_count = 0 AND updated_at < ?)'
  ).run(cutoff(nowMs), cutoff(nowMs, EMPTY_KEEP_MS));
}

/** For reads and deletes, which must also work when the cleanup cannot. */
function tryCleanup(db: SQLiteDatabase): void {
  try {
    deleteOldConversations(Date.now(), db);
  } catch {
    // Expired rows are filtered out by date and deleted later.
  }
}

/** Asking again after a failed first question starts its hour again. */
export function startConversation(
  id: string,
  engine: StoredTurn['engine'],
  db: SQLiteDatabase = getDb()
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO chat_conversations
       (id, first_question, engine, turn_count, analysis_locked, created_at, updated_at, turns_json)
     VALUES (?, '', ?, 0, 0, ?, ?, '[]')
     ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at WHERE turn_count = 0`
  ).run(id, engine, now, now);
}

/** Appends to an existing conversation only, so that a deleted one is not created again. */
export function saveTurn(
  id: string,
  turn: StoredTurn,
  analysisUsed: boolean,
  db: SQLiteDatabase = getDb()
): { ok: true; position: number } | { ok: false; reason: 'GONE' | 'FULL' } {
  const json = JSON.stringify(turn);
  db.exec('BEGIN IMMEDIATE');
  try {
    deleteOldConversations(Date.now(), db);
    const { changes } = db
      .prepare(
        `UPDATE chat_conversations SET
           first_question = CASE WHEN turn_count = 0 THEN ? ELSE first_question END,
           engine = CASE WHEN turn_count = 0 OR engine = ? THEN ? ELSE 'BOTH' END,
           analysis_locked = MAX(analysis_locked, ?),
           turns_json = json_insert(turns_json, '$[#]', json(?)),
           turn_count = turn_count + 1,
           updated_at = ?
         WHERE id = ? AND turn_count < ? AND length(json_insert(turns_json, '$[#]', json(?))) <= ?`
      )
      .run(
        turn.question.replace(/[\0\p{Cs}]/gu, ''),
        turn.engine,
        turn.engine,
        analysisUsed ? 1 : 0,
        json,
        new Date().toISOString(),
        id,
        TURN_LIMIT,
        json,
        SIZE_LIMIT
      );
    const row = db.prepare('SELECT turn_count FROM chat_conversations WHERE id = ?').get(id);
    const saved = Number(changes) > 0;
    if (saved) {
      db.prepare(
        `DELETE FROM chat_conversations WHERE turn_count > 0 AND id <> ? AND id NOT IN (
           SELECT id FROM chat_conversations WHERE turn_count > 0 AND id <> ?
           ORDER BY updated_at DESC, rowid DESC LIMIT ?)`
      ).run(id, id, CONVERSATION_LIMIT - 1);
    }
    db.exec('COMMIT');
    if (saved) return { ok: true, position: Number(row!.turn_count) };
    return { ok: false, reason: row ? 'FULL' : 'GONE' };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Newest activity first. Never loads the turns. */
export function listConversations(db: SQLiteDatabase = getDb()): ConversationSummary[] {
  tryCleanup(db);
  return db
    .prepare(
      `SELECT id, first_question, engine, turn_count, updated_at FROM chat_conversations
       WHERE turn_count > 0 AND updated_at >= ? ORDER BY updated_at DESC, rowid DESC`
    )
    .all(cutoff(Date.now()))
    .map((r) => ({
      id: String(r.id),
      first_question: String(r.first_question),
      engine: String(r.engine) as ConversationSummary['engine'],
      turn_count: Number(r.turn_count),
      updated_at: String(r.updated_at),
    }));
}

/** `null` when there is none to open. Throws when the stored turns are damaged. */
export function openConversation(id: string, db: SQLiteDatabase = getDb()): Conversation | null {
  tryCleanup(db);
  const row = db
    .prepare(
      `SELECT analysis_locked, turns_json FROM chat_conversations
       WHERE id = ? AND turn_count > 0 AND updated_at >= ?`
    )
    .get(id, cutoff(Date.now()));
  if (!row) return null;
  return {
    id,
    analysis_locked: Boolean(row.analysis_locked),
    turns: TurnsSchema.parse(JSON.parse(String(row.turns_json))),
  };
}

export function deleteConversation(id: string, db: SQLiteDatabase = getDb()): void {
  tryCleanup(db);
  db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(id);
}

export function deleteAllConversations(db: SQLiteDatabase = getDb()): void {
  db.prepare('DELETE FROM chat_conversations').run();
}
