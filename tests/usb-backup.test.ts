import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { copyToStick, settings } from '../scripts/usb-backup.mjs';
import { restoreBackup } from '../scripts/restore-backup.mjs';
import { createDatabase } from '@/lib/db/client';

const NAME = 'threatintel-2026-12-26-2015.db';
const SECRET = 'PRIVATENOTETEXT';
let root = '';
let publicKey = '';
let work = '';
/** In memory, so on another disk than the backups, as a real stick is. */
let stick = '';
let where: ReturnType<typeof settings>;

const gpg = (...args: string[]) =>
  execFileSync('gpg', ['--homedir', path.join(root, 'owner'), '--batch', '--quiet', ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
const onStick = () => (fs.existsSync(where.target) ? fs.readdirSync(where.target).sort() : []);

beforeAll(() => {
  // The owner's private key lives in its own folder, which the script does not know.
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-'));
  fs.mkdirSync(path.join(root, 'owner'), { mode: 0o700 });
  gpg('--passphrase', '', '--quick-generate-key', 'Test Backup', 'default', 'default', 'never');
  publicKey = gpg('--armor', '--export').toString();
}, 60_000);
afterAll(() => {
  spawnSync('gpgconf', ['--homedir', path.join(root, 'owner'), '--kill', 'all']);
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  work = fs.mkdtempSync(path.join(root, 'case-'));
  stick = fs.mkdtempSync('/dev/shm/usb-stick-');
  where = settings({ HOME: work, BACKUP_DIR: path.join(work, 'backups'), USB_BACKUP_DIR: path.join(stick, 'threatintel-backups') } as never);
  fs.mkdirSync(where.backupDir);
  fs.mkdirSync(where.ownDir, { recursive: true });
  fs.writeFileSync(where.keyFile, publicKey);
  const file = path.join(where.backupDir, NAME);
  const db = createDatabase(file);
  db.prepare("INSERT INTO notes (id, body, change_seq, created_at, updated_at) VALUES ('n', ?, 1, 'x', 'x')").run(SECRET);
  db.exec('PRAGMA journal_mode = DELETE');
  db.close();
});
afterEach(() => {
  for (const dir of [work, stick]) fs.rmSync(dir, { recursive: true, force: true });
});

describe('usb-backup', () => {
  it('usb-backup-AC1 copies the newest daily backup once', () => {
    fs.writeFileSync(path.join(where.backupDir, 'threatintel-2026-12-25-2015.db'), 'older');
    fs.writeFileSync(path.join(where.backupDir, 'before-restore-2027.db'), 'other');
    expect(copyToStick(where)).toEqual({ name: `${NAME}.gpg`, made: true });
    expect(onStick()).toEqual([`${NAME}.gpg`]);
    expect(copyToStick(where)).toEqual({ name: `${NAME}.gpg`, made: false });
    expect(fs.readdirSync(where.ownDir)).toEqual(['public-key.asc']);
  });

  it('usb-backup-AC2 nothing on the stick can be read without the private key', () => {
    copyToStick(where);
    for (const name of onStick()) {
      const content = fs.readFileSync(path.join(where.target, name));
      expect(content.includes(SECRET)).toBe(false);
      expect(content.includes('SQLite format')).toBe(false);
    }
    const stranger = path.join(work, 'stranger');
    fs.mkdirSync(stranger, { mode: 0o700 });
    const opened = spawnSync('gpg', ['--homedir', stranger, '--batch', '--decrypt', path.join(where.target, `${NAME}.gpg`)]);
    spawnSync('gpgconf', ['--homedir', stranger, '--kill', 'all']);
    expect(opened.status).not.toBe(0);
    expect(opened.stdout).toHaveLength(0);
  });

  it('usb-backup-AC3 keeps 14 of its own copies and every other file', () => {
    fs.mkdirSync(where.target);
    const old = Array.from({ length: 16 }, (_, i) => `threatintel-2026-11-${String(i + 1).padStart(2, '0')}-0000.db.gpg`);
    const others = ['threatintel-2020-01-01-0000.db', 'photo.jpg', 'threatintel-old.db.gpg'];
    for (const name of [...old, ...others]) fs.writeFileSync(path.join(where.target, name), 'x');
    fs.writeFileSync(path.join(path.dirname(where.target), 'mine.txt'), 'x');
    copyToStick(where);
    expect(onStick()).toEqual([...old.slice(-13), `${NAME}.gpg`, ...others].sort());
    expect(fs.existsSync(path.join(path.dirname(where.target), 'mine.txt'))).toBe(true);
  });

  it.each([
    ['no stick', () => fs.rmSync(path.dirname(where.target), { recursive: true }), /stick is not there/],
    ['no key', () => fs.rmSync(where.keyFile), /no public key/],
    ['a private key', () => fs.writeFileSync(where.keyFile, '-----BEGIN PGP PRIVATE KEY BLOCK-----'), /private key/],
    ['a broken key', () => fs.writeFileSync(where.keyFile, 'nonsense'), /could not encrypt/],
    ['no backup', () => fs.rmSync(path.join(where.backupDir, NAME)), /no daily backup/],
  ])('usb-backup-AC4 says so with %s and leaves earlier copies', (_name, breakIt, message) => {
    const earlier = 'threatintel-2026-11-01-0000.db.gpg';
    fs.mkdirSync(where.target);
    fs.writeFileSync(path.join(where.target, earlier), 'x');
    breakIt();
    expect(() => copyToStick(where)).toThrow(message);
    if (fs.existsSync(path.dirname(where.target))) expect(onStick()).toEqual([earlier]);
    const run = spawnSync(process.execPath, ['scripts/usb-backup.mjs'], {
      env: { ...process.env, HOME: work, BACKUP_DIR: where.backupDir, USB_BACKUP_DIR: where.target },
      encoding: 'utf-8',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(message);
  });

  it('usb-backup-AC4 a full stick keeps its earlier copies', () => {
    fs.mkdirSync(where.target);
    const old = Array.from({ length: 15 }, (_, i) => `threatintel-2026-11-${String(i + 1).padStart(2, '0')}-0000.db.gpg`);
    for (const name of old) fs.writeFileSync(path.join(where.target, name), 'x');
    expect(() => copyToStick(where, { freeBytes: () => 500 })).toThrow(/stick is full/);
    expect(onStick()).toEqual(old);
    expect(fs.readdirSync(where.ownDir)).toEqual(['public-key.asc']);
  });

  it('usb-backup-AC4 usb-backup-AC7 the folder of a drive that is not connected is not a stick', () => {
    const unconnected = path.join(work, 'mnt', 'f');
    fs.mkdirSync(unconnected, { recursive: true });
    expect(() => copyToStick({ ...where, target: path.join(unconnected, 'threatintel-backups') })).toThrow(/stick is not there/);
    expect(fs.readdirSync(unconnected)).toEqual([]);
  });

  it('usb-backup-AC2 a link in the backup folder is never followed', () => {
    const own = path.join(work, 'private.txt');
    fs.copyFileSync(path.join(where.backupDir, NAME), own);
    fs.rmSync(path.join(where.backupDir, NAME));
    fs.symlinkSync(own, path.join(where.backupDir, NAME));
    expect(() => copyToStick(where)).toThrow(/not a readable database/);
    expect(onStick()).toEqual([]);
    fs.rmSync(path.join(where.backupDir, NAME));
    fs.writeFileSync(path.join(where.backupDir, NAME), 'not a database');
    expect(() => copyToStick(where)).toThrow(/not a readable database/);
  });

  it('usb-backup-AC2 keeps the key, the work folder and the log out of the backup folder', () => {
    expect(path.relative(where.backupDir, where.ownDir).startsWith('..')).toBe(true);
    expect(path.dirname(where.keyFile)).toBe(where.ownDir);
    const readme = fs.readFileSync('docs/GUIDE.md', 'utf-8');
    expect(readme).not.toMatch(/backups\/usb-/);
    expect(readme).toContain('~/.config/threatintel-usb/public-key.asc');
  });

  it('usb-backup-AC3 a link on the stick does not lead to another file', () => {
    const mine = path.join(stick, 'mine.txt');
    fs.writeFileSync(mine, 'mine');
    fs.mkdirSync(where.target);
    fs.symlinkSync(mine, path.join(where.target, 'unfinished-copy.tmp'));
    expect(copyToStick(where).made).toBe(true);
    expect(fs.readFileSync(mine, 'utf-8')).toBe('mine');
    fs.rmSync(where.target, { recursive: true });
    fs.mkdirSync(path.join(stick, 'other'));
    fs.symlinkSync(path.join(stick, 'other'), where.target);
    expect(() => copyToStick(where)).toThrow(/not a normal folder/);
  });

  it('usb-backup-AC3 names from the future neither replace the newest backup nor delete the new copy', () => {
    fs.writeFileSync(path.join(where.backupDir, 'threatintel-9999-12-31-2359.db'), 'x');
    fs.mkdirSync(where.target);
    for (let i = 10; i < 26; i++) fs.writeFileSync(path.join(where.target, `threatintel-9999-01-${i}-0000.db.gpg`), 'x');
    expect(copyToStick(where)).toEqual({ name: `${NAME}.gpg`, made: true });
    expect(onStick()).toContain(`${NAME}.gpg`);
    expect(onStick()).toHaveLength(14);
  });

  it('usb-backup-AC5 a copy is decrypted and restored', () => {
    copyToStick(where);
    fs.rmSync(path.join(where.backupDir, NAME));
    gpg('--output', path.join(where.backupDir, NAME), '--decrypt', path.join(where.target, `${NAME}.gpg`));
    const dataDir = path.join(work, 'data');
    restoreBackup(NAME, { dataDir, backupDir: where.backupDir });
    const db = new DatabaseSync(path.join(dataDir, 'threatintel.db'), { readOnly: true });
    expect(db.prepare('SELECT body FROM notes').get()).toEqual({ body: SECRET });
    db.close();
  });

  it('usb-backup-AC6 runs from any place without a password or terminal', () => {
    const run = spawnSync('npm', ['run', '-s', 'backup:usb'], {
      env: { PATH: process.env.PATH, HOME: path.join(work), BACKUP_DIR: where.backupDir, USB_BACKUP_DIR: where.target } as never,
      input: '',
      encoding: 'utf-8',
    });
    expect(run.stdout).toContain('was copied to');
    expect(run.status).toBe(0);
  });

  it('usb-backup-AC6 runs with the few settings that cron gives', () => {
    const run = spawnSync(process.execPath, ['scripts/usb-backup.mjs'], {
      env: { PATH: '/usr/bin:/bin', HOME: work, BACKUP_DIR: where.backupDir, USB_BACKUP_DIR: where.target } as never,
      input: '',
      encoding: 'utf-8',
    });
    expect(run.stdout).toContain('was copied to');
    expect(run.status).toBe(0);
  });

  it('usb-backup-AC7 uses E: unless another folder is set', () => {
    expect(settings({} as never).target).toBe('/mnt/e/threatintel-backups');
    expect(settings({ USB_BACKUP_DIR: '/media/stick/x' } as never).target).toBe('/media/stick/x');
  });
});
