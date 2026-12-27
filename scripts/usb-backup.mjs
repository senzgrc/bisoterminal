/**
 * Puts an encrypted copy of the newest daily backup on a USB stick. Runs on the computer itself, not in Docker.
 * Only the public key is needed here, so it runs without a password and cannot read the copies it made.
 *
 * The web container writes in the folder with the daily backups, so nothing in there is trusted: links are refused,
 * and the key, the work folder and the log are kept elsewhere.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, rmSync, statfsSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP = 14;
const DAY_MS = 86_400_000;
const SQLITE_START = 'SQLite format 3\0';
const DAILY_NAME = /^threatintel-\d{4}-\d{2}-\d{2}-\d{4}\.db$/;
/** Only files of this form are ever deleted on the stick. */
const COPY_NAME = /^threatintel-\d{4}-\d{2}-\d{2}-\d{4}\.db\.gpg$/;
const PARTIAL = 'unfinished-copy.tmp';

export function settings(env = process.env) {
  const ownDir = path.join(env.HOME || homedir(), '.config', 'threatintel-usb');
  return {
    backupDir: path.resolve(env.BACKUP_DIR || './backups'),
    // Drive E: of Windows, as WSL shows it.
    target: path.resolve(env.USB_BACKUP_DIR || '/mnt/e/threatintel-backups'),
    ownDir,
    keyFile: path.join(ownDir, 'public-key.asc'),
  };
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Backups have their UTC time in the name. One from the future is not ours, and would hide the real ones. */
function newestBackup(backupDir, now) {
  const limit = `threatintel-${new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10)}-9999.db`;
  const names = existsSync(backupDir) ? readdirSync(backupDir).filter((n) => DAILY_NAME.test(n) && n <= limit) : [];
  const newest = names.sort().at(-1);
  if (!newest) throw new Error(`There is no daily backup in ${backupDir}`);
  return newest;
}

function readBackup(file) {
  let handle;
  try {
    // Not through a link, and without waiting for a pipe.
    handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(handle).isFile()) throw new Error('not a file');
    const content = readFileSync(handle);
    if (content.subarray(0, SQLITE_START.length).toString('latin1') !== SQLITE_START) throw new Error('not a database');
    return content;
  } catch {
    throw new Error('The newest daily backup is not a readable database file');
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

function checkKey(keyFile) {
  if (!existsSync(keyFile)) throw new Error(`There is no public key at ${keyFile}. docs/GUIDE.md says how to make one`);
  if (readFileSync(keyFile, 'utf-8').includes('PRIVATE KEY')) {
    throw new Error('The key file holds a private key. Put only the public key there');
  }
}

/** The folder of a drive that is not connected still exists, but it is on a disk of this computer. */
function checkStick({ target, backupDir, ownDir }) {
  const drive = path.dirname(target);
  try {
    const own = ['/', backupDir, ownDir].map((dir) => statSync(dir).dev);
    if (!statSync(drive).isDirectory() || own.includes(statSync(drive).dev)) throw new Error('not a stick');
    readdirSync(drive);
  } catch {
    throw new Error(`The stick is not there (${drive})`);
  }
  const folder = lstatSync(target, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) {
    throw new Error(`${target} is not a normal folder`);
  }
}

function encrypt(content, output, keyFile) {
  const { status, error } = spawnSync(
    // A fixed path: a program named gpg elsewhere on the PATH must not get the backup.
    '/usr/bin/gpg',
    ['--batch', '--yes', '--no-tty', '--quiet', '--recipient-file', keyFile, '--output', output, '--encrypt'],
    { input: content, stdio: ['pipe', 'ignore', 'ignore'], timeout: 300_000 }
  );
  if (error?.code === 'ENOENT') throw new Error('gpg is not installed (/usr/bin/gpg)');
  if (status !== 0 || !existsSync(output) || statSync(output).size === 0) {
    throw new Error('gpg could not encrypt the backup. Is the public key valid?');
  }
}

function freeBytesOn(drive) {
  const { bavail, bsize } = statfsSync(drive);
  return bavail * bsize;
}

/** `made` is false when the newest backup was already on the stick. */
export function copyToStick(where, { freeBytes = freeBytesOn, now = new Date() } = {}) {
  const { backupDir, target, ownDir, keyFile } = where;
  process.umask(0o077);
  const newest = newestBackup(backupDir, now);
  checkKey(keyFile);
  checkStick(where);

  const name = `${newest}.gpg`;
  const copy = path.join(target, name);
  if (existsSync(copy)) return { name, made: false };

  // Encrypted here first: the stick never holds readable content, not even for a moment.
  const work = mkdtempSync(path.join(ownDir, 'work-'));
  const partial = path.join(target, PARTIAL);
  try {
    const encrypted = path.join(work, name);
    encrypt(readBackup(path.join(backupDir, newest)), encrypted, keyFile);
    if (freeBytes(path.dirname(target)) < statSync(encrypted).size + 1_000_000) {
      throw new Error('The stick is full. Nothing was deleted');
    }

    mkdirSync(target, { recursive: true });
    // Removed first, and never written through: it could be a link to another file.
    rmSync(partial, { force: true });
    copyFileSync(encrypted, partial, constants.COPYFILE_EXCL);
    const handle = openSync(partial, 'r+');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    if (sha256(partial) !== sha256(encrypted)) throw new Error('The copy on the stick differs from the original');
    renameSync(partial, copy);
  } finally {
    rmSync(work, { recursive: true, force: true });
    try {
      rmSync(partial, { force: true });
    } catch {
      // The stick was removed.
    }
  }

  const others = readdirSync(target).filter((n) => COPY_NAME.test(n) && n !== name).sort();
  for (const old of others.slice(0, Math.max(0, others.length - (KEEP - 1)))) rmSync(path.join(target, old), { force: true });
  return { name, made: true };
}

function main() {
  const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
  try {
    const where = settings();
    const { name, made } = copyToStick(where);
    console.log(`${now} UTC: ${name} ${made ? 'was copied to' : 'is already in'} ${where.target}`);
  } catch (err) {
    console.error(`${now} UTC: no copy made. ${err instanceof Error ? err.message : 'Unknown error'}.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
