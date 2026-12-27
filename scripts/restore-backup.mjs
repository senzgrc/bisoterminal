/**
 * Puts a backup back in place of the database. The terminal must be stopped.
 * Without a name it lists the backups. The money spent on Claude and the stop state stay as they are.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ID_KEY = 'database_id';
const BUDGET_KEYS = ['chat_spent_micros', 'chat_state', ID_KEY];
const SQLITE_BUSY = 5;
const TABLES = ['intel_items', 'tasks', 'notes', 'app_meta'];

export function folders(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  return { dataDir, backupDir: path.resolve(env.BACKUP_DIR || path.join(dataDir, 'backups')) };
}

export function listBackups(backupDir) {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((name) => name.endsWith('.db'))
    .sort()
    .reverse()
    .map((name) => ({ name, megabytes: (statSync(path.join(backupDir, name)).size / 1e6).toFixed(1) }));
}

function isSound(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') return false;
    const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    return TABLES.every((t) => names.has(t));
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/** The budget rows, or null when they cannot be read. */
function readBudget(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT key, value FROM app_meta WHERE key IN (?, ?, ?)').all(...BUDGET_KEYS);
    return new Map(rows.map((r) => [String(r.key), String(r.value)]));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Keeps the current state. A database that SQLite cannot copy is kept file by file. */
function saveCurrent(file, target) {
  let db;
  try {
    db = new DatabaseSync(file);
    // SQLite allows this change only while no other program has the database open. The app changes it back.
    db.exec('PRAGMA journal_mode = DELETE');
    db.prepare('VACUUM INTO ?').run(target);
    return;
  } catch (err) {
    rmSync(target, { force: true });
    if (err.errcode === SQLITE_BUSY) throw new Error('The database is still in use; stop the terminal first');
  } finally {
    db?.close();
  }
  for (const end of ['', '-wal', '-shm']) {
    if (!existsSync(file + end)) continue;
    copyFileSync(file + end, target + end);
    chmodSync(target + end, 0o600);
  }
}

/**
 * The higher amount counts, and the current state stays. When the backup belongs to another database, the
 * current one was created after a loss: what was spent in between is unknown, so the API is stopped.
 * Returns whether that happened.
 */
function setBudget(file, current) {
  const backup = readBudget(file) ?? new Map();
  const id = backup.get(ID_KEY);
  const sameDatabase = Boolean(id) && current?.get(ID_KEY) === id;
  const db = new DatabaseSync(file);
  try {
    const set = (key, value) => db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(key, value);
    const spent = current?.get('chat_spent_micros');
    // An amount that cannot be read stays as it is: the app then refuses to spend.
    if (spent !== undefined && (!/^\d+$/.test(spent) || Number(spent) >= Number(backup.get('chat_spent_micros') ?? 0))) {
      set('chat_spent_micros', spent);
    }
    const state = current?.get('chat_state') ?? backup.get('chat_state');
    if (!sameDatabase && !state?.startsWith('stopped:')) set('chat_state', 'stopped:user');
    else if (state) set('chat_state', state);
    return !sameDatabase;
  } finally {
    db.close();
  }
}

/**
 * `saved` is the name of the copy of the earlier state, or null when there was none. `apiStopped` is true when
 * the spend is not known for certain. Throws before it changes anything.
 */
export function restoreBackup(name, { dataDir, backupDir }, now = new Date()) {
  if (!listBackups(backupDir).some((b) => b.name === name)) throw new Error('There is no backup with that name');
  const source = path.join(backupDir, name);
  if (!isSound(source)) throw new Error('That backup is damaged or is not a backup of this terminal');

  process.umask(0o077);
  mkdirSync(dataDir, { recursive: true });
  const live = path.join(dataDir, 'threatintel.db');
  const prepared = `${live}.restore`;
  rmSync(prepared, { force: true });

  let saved = null;
  let budget = null;
  let apiStopped;
  if (existsSync(live)) {
    saved = `before-restore-${now.toISOString().replace(/[:.]/g, '-')}.db`;
    saveCurrent(live, path.join(backupDir, saved));
    budget = readBudget(live);
  }

  try {
    copyFileSync(source, prepared);
    apiStopped = setBudget(prepared, budget);
    if (!isSound(prepared)) throw new Error('The copy failed; nothing was changed');
  } catch (err) {
    rmSync(prepared, { force: true });
    throw err;
  }
  // Leftovers of the old database would be read into the new one.
  for (const end of ['-wal', '-shm']) rmSync(live + end, { force: true });
  renameSync(prepared, live);
  return { saved, apiStopped };
}

/** Codes of a request that found nobody. Any other failure, also no answer in time, counts as running. */
const NOBODY = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'];

export async function isRunning(urls = ['http://threatintel-web:3000', 'http://127.0.0.1:3000']) {
  const answers = await Promise.all(
    urls.map((url) =>
      fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) }).then(
        () => true,
        (err) => !NOBODY.includes(err.cause?.code)
      )
    )
  );
  return answers.includes(true);
}

async function main(name) {
  const where = folders();
  if (!name) {
    const backups = listBackups(where.backupDir);
    console.log(backups.length ? 'Backups, newest first (times are UTC):' : 'There are no backups yet.');
    for (const b of backups) console.log(`  ${b.name}  ${b.megabytes} MB`);
    return 0;
  }
  if (await isRunning()) {
    console.error('Nothing was changed: the terminal is still running. Stop it first with: docker compose stop');
    return 1;
  }
  try {
    const { saved, apiStopped } = restoreBackup(name, where);
    console.log(`Restored ${name}.`);
    if (saved) console.log(`The state from before is kept as ${saved}.`);
    if (apiStopped) console.log('The backup is from another database, so what was spent on Claude since then is unknown. The API is stopped until you resume it.');
    return 0;
  } catch (err) {
    console.error(`Not restored: ${err.message}`);
    return 1;
  }
}

// Start only when run directly, so importing has no side effects.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv[2]));
}
