import { randomUUID } from 'node:crypto';
import type { BriefActionItem, Task, TaskList } from '../types';
import { getDb, type SQLiteDatabase } from './client';

export const OPEN_TASK_LIMIT = 200;
/** Finished tasks that stay in the archive; older ones go. */
export const ARCHIVE_LIMIT = 50;

export type TaskResult = 'ok' | 'duplicate' | 'limit' | 'not_found';

const OPEN_COUNT = "(SELECT COUNT(*) FROM tasks WHERE status = 'open')";

/** NUL and lone surrogates would not come back from SQLite unchanged. */
const clean = (s: string) => s.replace(/[\0\p{Cs}]/gu, '\uFFFD');

/** Equal keys mean "the same" suggestion. */
export function suggestionKey(text: string): string {
  return clean(text).trim().replace(/\s+/g, ' ').toLowerCase();
}

function toTask(r: Record<string, unknown>): Task {
  const text = (v: unknown) => (v === null ? null : String(v));
  return {
    id: String(r.id),
    text: String(r.text),
    priority: text(r.priority) as Task['priority'],
    owner: text(r.owner),
    timeline: text(r.timeline),
    related_ids: r.related_ids_json === null ? null : (JSON.parse(String(r.related_ids_json)) as string[]),
    done: r.status === 'done',
    created_at: String(r.created_at),
    done_at: text(r.done_at),
  };
}

/** The keys of the suggestions that were accepted or dismissed. */
export function handledKeys(db: SQLiteDatabase = getDb()): Set<string> {
  return new Set(
    db
      .prepare('SELECT suggestion_key FROM tasks WHERE suggestion_key IS NOT NULL')
      .all()
      .map((r) => String(r.suggestion_key))
  );
}

export function listTasks(actions: BriefActionItem[], db: SQLiteDatabase = getDb()): TaskList {
  const tasks = db
    .prepare("SELECT * FROM tasks WHERE status <> 'hidden' ORDER BY status = 'done', done_at DESC, rowid DESC")
    .all()
    .map(toTask);
  const taken = handledKeys(db);
  const suggestions = actions.filter((a) => {
    const key = suggestionKey(a.action);
    if (taken.has(key)) return false;
    taken.add(key);
    return true;
  });
  return { tasks, suggestions };
}

interface NewTask {
  key: string | null;
  text: string;
  priority: string | null;
  owner: string | null;
  timeline: string | null;
  related: string[] | null;
}

/** One statement, so the limit and uniqueness also hold across simultaneous requests. */
function insert(db: SQLiteDatabase, status: 'open' | 'hidden', t: NewTask): number {
  const { changes } = db
    .prepare(
      `INSERT INTO tasks (id, status, suggestion_key, text, priority, owner, timeline, related_ids_json, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ? = 'hidden' OR ${OPEN_COUNT} < ?
       ON CONFLICT(suggestion_key) DO NOTHING`
    )
    .run(
      randomUUID(),
      status,
      t.key,
      t.text,
      t.priority,
      t.owner,
      t.timeline,
      t.related && JSON.stringify(t.related),
      new Date().toISOString(),
      status,
      OPEN_TASK_LIMIT
    );
  return Number(changes);
}

const fromAction = (a: BriefActionItem): NewTask => ({
  key: suggestionKey(a.action),
  text: clean(a.action),
  priority: a.priority,
  owner: clean(a.owner),
  timeline: clean(a.timeline),
  related: a.related_ids.slice(0, 20).map(clean),
});

export function addManualTask(
  input: { text: string; owner?: string | null; timeline?: string | null },
  db: SQLiteDatabase = getDb()
): TaskResult {
  const added = insert(db, 'open', {
    key: null,
    text: input.text,
    priority: null,
    owner: input.owner ?? null,
    timeline: input.timeline ?? null,
    related: null,
  });
  return added ? 'ok' : 'limit';
}

export function acceptAction(action: BriefActionItem, db: SQLiteDatabase = getDb()): TaskResult {
  const task = fromAction(action);
  if (insert(db, 'open', task)) return 'ok';
  const existing = db.prepare('SELECT 1 FROM tasks WHERE suggestion_key = ?').get(task.key);
  return existing ? 'duplicate' : 'limit';
}

export function dismissAction(action: BriefActionItem, db: SQLiteDatabase = getDb()): void {
  insert(db, 'hidden', fromAction(action));
}

export function setTaskDone(id: string, done: boolean, db: SQLiteDatabase = getDb()): TaskResult {
  const { changes } = done
    ? db
        .prepare("UPDATE tasks SET status = 'done', done_at = ? WHERE id = ? AND status = 'open'")
        .run(new Date().toISOString(), id)
    : db
        .prepare(
          `UPDATE tasks SET status = 'open', done_at = NULL
           WHERE id = ? AND status = 'done' AND ${OPEN_COUNT} < ?`
        )
        .run(id, OPEN_TASK_LIMIT);
  if (Number(changes) > 0) {
    if (done) trimArchive(db);
    return 'ok';
  }
  const row = db.prepare('SELECT status FROM tasks WHERE id = ?').get(id);
  if (!row || row.status === 'hidden') return 'not_found';
  return row.status === (done ? 'done' : 'open') ? 'ok' : 'limit';
}

function trimArchive(db: SQLiteDatabase): void {
  const old = db
    .prepare("SELECT id FROM tasks WHERE status = 'done' ORDER BY done_at DESC, rowid DESC LIMIT -1 OFFSET ?")
    .all(ARCHIVE_LIMIT);
  for (const row of old) deleteTask(String(row.id), db);
}

/** A task from a suggestion stays as a hidden row, so it is not suggested again. */
export function deleteTask(id: string, db: SQLiteDatabase = getDb()): void {
  db.prepare('DELETE FROM tasks WHERE id = ? AND suggestion_key IS NULL').run(id);
  db.prepare("UPDATE tasks SET status = 'hidden' WHERE id = ?").run(id);
}
