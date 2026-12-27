/** A daily copy of the database, outside the Docker volume. Restored by `scripts/restore-backup.mjs`. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
// The build follows file calls whose path it cannot know and would then collect the whole project folder,
// private files included. `turbopackIgnore` stops that; every file call and every joined path here needs it.
import type { BackupHealth } from '../types';
import { getDb, openReadOnly, resolveDbPath, type SQLiteDatabase } from './client';
import { getMeta, setMeta } from './repository';

const HOUR_MS = 3_600_000;
const EVERY_MS = 24 * HOUR_MS;
const RETRY_MS = HOUR_MS;
const LATE_MS = 48 * HOUR_MS;
const KEEP = 14;
const FAILED_KEY = 'backup_failed_at';
/** Tells the restore whether a backup belongs to the current database or to one that was lost. */
const ID_KEY = 'database_id';
/** UTC. Only names of this form are ever deleted. */
const DAILY_NAME = /^threatintel-\d{4}-\d{2}-\d{2}-\d{4}\.db$/;

/** `BACKUP_DIR` is set in the container; elsewhere the copies are kept beside the database. */
export const backupDir = () => process.env.BACKUP_DIR || path.join(/* turbopackIgnore: true */ path.dirname(resolveDbPath()), 'backups');

/** The time of the newest backup, from its name. The files count, not a stored value: they can be deleted or restored. */
function newestBackup(nowMs: number): number | null {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ backupDir());
  } catch {
    return null;
  }
  const times = names
    .filter((name) => DAILY_NAME.test(name))
    .map((name) => Date.parse(name.replace(/^threatintel-(.{10})-(\d\d)(\d\d)\.db$/, '$1T$2:$3:00Z')))
    // A name from the future comes from a clock that was wrong.
    .filter((time) => time <= nowMs);
  return times.length > 0 ? Math.max(...times) : null;
}

/** When the last attempt failed, or null after a good one. */
function failedAt(): number | null {
  const time = Date.parse(getMeta(FAILED_KEY) ?? '');
  return Number.isFinite(time) ? time : null;
}

/** A restart often removes the cause, such as a missing folder, so the first attempt after it does not wait. */
let triedSinceStart = false;

function isDue(nowMs: number): boolean {
  const newest = newestBackup(nowMs);
  if (newest !== null && nowMs - newest < EVERY_MS) return false;
  const failed = failedAt();
  return !triedSinceStart || failed === null || failed > nowMs || nowMs - failed >= RETRY_MS;
}

function rowCounts(db: SQLiteDatabase): string {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  return JSON.stringify(
    tables.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${String(name)}"`).get()?.n])
  );
}

function verify(file: string, expected: string): void {
  const copy = openReadOnly(file);
  try {
    if (copy.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('Damaged copy');
    if (rowCounts(copy) !== expected) throw new Error('Incomplete copy');
  } finally {
    copy.close();
  }
}

function writeBackup(dir: string, nowMs: number): void {
  fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
  const stamp = new Date(nowMs).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const partial = path.join(/* turbopackIgnore: true */ dir, 'unfinished-backup.tmp');
  fs.rmSync(/* turbopackIgnore: true */ partial, { force: true });
  try {
    const db = getDb();
    if (!getMeta(ID_KEY)) setMeta(ID_KEY, randomUUID());
    // Created first, so that the private content is never readable by others.
    fs.writeFileSync(/* turbopackIgnore: true */ partial, '', { mode: 0o600 });
    db.prepare('VACUUM INTO ?').run(partial);
    verify(partial, rowCounts(db));
    fs.renameSync(/* turbopackIgnore: true */ partial, /* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, `threatintel-${stamp}.db`));
  } finally {
    fs.rmSync(/* turbopackIgnore: true */ partial, { force: true });
  }
}

function deleteOld(dir: string): void {
  const daily = fs.readdirSync(/* turbopackIgnore: true */ dir).filter((name) => DAILY_NAME.test(name)).sort();
  for (const name of daily.slice(0, -KEEP)) fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, name), { force: true });
}

/** Runs at most once a day. Never throws; a failure is stored for the warning and tried again after an hour or a restart. */
export function backupWhenDue(nowMs: number = Date.now()): void {
  try {
    if (!isDue(nowMs)) return;
    triedSinceStart = true;
    const dir = backupDir();
    writeBackup(dir, nowMs);
    setMeta(FAILED_KEY, '');
    deleteOld(dir);
  } catch (err) {
    // Only the code: a message could hold stored text.
    console.warn('[backup] Failed:', (err as { code?: string })?.code ?? 'error');
    try {
      setMeta(FAILED_KEY, new Date(nowMs).toISOString());
    } catch {
      // The database itself cannot be written; the sync reports that.
    }
  }
}

/** Whether a backup of the last 24 hours exists. */
export function hasRecentBackup(nowMs: number): boolean {
  const newest = newestBackup(nowMs);
  return newest !== null && nowMs - newest <= 24 * 60 * 60 * 1000;
}

/** `null` while no backup was ever tried. */
export function backupHealth(nowMs: number = Date.now()): BackupHealth | null {
  const newest = newestBackup(nowMs);
  const failed = failedAt();
  if (newest === null) return failed === null ? null : { last_at: null, failing: true };
  return {
    last_at: new Date(newest).toISOString(),
    failing: (failed !== null && failed > newest + 60_000) || nowMs - newest > LATE_MS,
  };
}
