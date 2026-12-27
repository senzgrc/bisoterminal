import type { SQLiteDatabase } from '../db/client';
import { getDb } from '../db/client';
import { getMeta, setMeta } from '../db/repository';

/**
 * Stored spend and stop state in `app_meta`. Amounts are millionths of a dollar.
 * A reservation is added to the spent amount, so a crash during a call keeps it.
 */
const SPENT_KEY = 'chat_spent_micros';
const STATE_KEY = 'chat_state';

const STOP_REASONS = ['user', 'budget', 'cap', 'no_credit'] as const;
export type StopReason = (typeof STOP_REASONS)[number] | 'unreadable';

/** `null` when the stored value cannot be read as an amount. It is never treated as zero. */
export function readSpentMicros(db: SQLiteDatabase = getDb()): number | null {
  const raw = getMeta(SPENT_KEY, db);
  if (raw === null) return 0;
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(value) ? value : null;
}

/** `null` while the API is active. */
export function readStop(db: SQLiteDatabase = getDb()): StopReason | null {
  const raw = getMeta(STATE_KEY, db);
  if (raw === null || raw === 'active') return null;
  return STOP_REASONS.find((r) => raw === `stopped:${r}`) ?? 'unreadable';
}

function atomically<T>(db: SQLiteDatabase, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** An existing stop keeps its reason, except that "no credit" replaces it. */
export function stopApi(reason: Exclude<StopReason, 'unreadable'>, db: SQLiteDatabase = getDb()): void {
  if (reason === 'no_credit' || readStop(db) === null) setMeta(STATE_KEY, `stopped:${reason}`, db);
}

export function reserve(
  amount: number,
  capMicros: number,
  db: SQLiteDatabase = getDb()
): { ok: true } | { ok: false; reason: StopReason } {
  return atomically(db, () => {
    const stopped = readStop(db);
    if (stopped) return { ok: false, reason: stopped };
    const spent = readSpentMicros(db);
    if (spent === null) return { ok: false, reason: 'unreadable' };
    if (spent + amount > capMicros) {
      const reason = spent >= capMicros ? 'cap' : 'budget';
      stopApi(reason, db);
      return { ok: false, reason };
    }
    setMeta(SPENT_KEY, String(spent + amount), db);
    return { ok: true };
  });
}

/** Replaces a reservation with the actual cost (0 releases it). Never clears a stop. */
export function settle(
  reserved: number,
  actual: number,
  capMicros: number,
  db: SQLiteDatabase = getDb()
): void {
  atomically(db, () => {
    const spent = readSpentMicros(db);
    if (spent === null) return;
    const next = Math.max(spent - reserved + actual, 0);
    setMeta(SPENT_KEY, String(next), db);
    if (next >= capMicros) stopApi('cap', db);
  });
}

/** Becomes active only when the remaining budget covers `neededMicros`. */
export function resumeApi(
  capMicros: number,
  neededMicros: number,
  db: SQLiteDatabase = getDb()
): boolean {
  return atomically(db, () => {
    const spent = readSpentMicros(db);
    if (spent === null || capMicros - spent < neededMicros) return false;
    setMeta(STATE_KEY, 'active', db);
    return true;
  });
}
