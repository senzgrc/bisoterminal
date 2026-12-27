import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as dashboardGet } from '@/app/api/dashboard/route';
import { POST as syncPost } from '@/app/api/sync/route';
import { HealthAlert } from '@/components/terminal/HealthAlert';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { viewForRadarTab } from '@/components/terminal/TerminalWorkspace';
import { backupHealth, backupWhenDue } from '@/lib/db/backup';
import { getDb, openReadOnly, resetSingletonDbForTests, resolveDbPath, type SQLiteDatabase } from '@/lib/db/client';
import { getMeta, setMeta, upsertFeedStatus } from '@/lib/db/repository';
import { addManualTask, listTasks } from '@/lib/db/tasks';
import type { DashboardPayload, TerminalHealth } from '@/lib/types';
import { isRunning, listBackups, restoreBackup } from '../scripts/restore-backup.mjs';
import * as fresh from './fresh-data.helpers';

const { NOW, DAY, MIN } = fresh;
const HOUR = 60 * MIN;
const DAILY = /^threatintel-\d{4}-\d{2}-\d{2}-\d{4}\.db$/;

let backups = '';
let dataDir = '';
beforeEach(() => {
  fresh.setUp();
  dataDir = path.dirname(resolveDbPath());
  backups = path.join(dataDir, 'copies');
  vi.stubEnv('BACKUP_DIR', backups);
});
afterEach(() => {
  fs.chmodSync(dataDir, 0o700);
  return fresh.tearDown();
});

const names = () => (fs.existsSync(backups) ? fs.readdirSync(backups).sort() : []);
const daily = () => names().filter((n) => DAILY.test(n));
const addTask = (text: string) => addManualTask({ text, owner: null, timeline: null } as never);
const tasks = () => listTasks([]).tasks.map((t) => t.text).sort();
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const post = (body: unknown) =>
  syncPost(new NextRequest('http://localhost:3000/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

describe('daily backup', () => {
  it('daily-safety-AC1 a scheduled sync makes one a day; a manual sync makes none', async () => {
    await fresh.settle(post({ scope: 'dark' }));
    expect(daily()).toHaveLength(0);
    await fresh.settle(post({ scope: 'dark', scheduled: true }));
    expect(daily()).toEqual(['threatintel-2026-12-26-1200.db']);
    vi.setSystemTime(NOW + 23 * HOUR);
    backupWhenDue();
    expect(daily()).toHaveLength(1);
    vi.setSystemTime(NOW + 25 * HOUR);
    backupWhenDue();
    expect(daily()).toHaveLength(2);
  });

  it('daily-safety-AC1 a failure is tried again after an hour and does not stop the sync', async () => {
    fs.writeFileSync(backups, 'a file where the folder should be');
    const res = await fresh.settle(post({ scope: 'dark', scheduled: true }));
    expect(res.status).toBe(200);
    expect(backupHealth()).toEqual({ last_at: null, failing: true });
    fs.rmSync(backups);
    const tried = Date.parse(getMeta('backup_failed_at')!);
    vi.setSystemTime(tried + 59 * MIN);
    backupWhenDue();
    expect(daily()).toHaveLength(0);
    vi.setSystemTime(tried + HOUR);
    backupWhenDue();
    expect(daily()).toHaveLength(1);
    expect(backupHealth()).toMatchObject({ failing: false });
  });

  it('daily-safety-AC2 the copy is complete, private, and includes what is not yet in the main file', () => {
    addTask('written just now');
    backupWhenDue();
    const file = path.join(backups, daily()[0]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(names()).toEqual(daily());
    vi.stubEnv('DATA_DIR', path.join(dataDir, 'other'));
    fs.mkdirSync(path.join(dataDir, 'other'));
    fs.copyFileSync(file, resolveDbPath());
    resetSingletonDbForTests();
    expect(tasks()).toEqual(['written just now']);
  });

  it('daily-safety-AC2 a copy with missing rows never gets the name of a backup', () => {
    addTask('one');
    const db = getDb() as SQLiteDatabase;
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith('VACUUM INTO')) return statement;
      return {
        ...statement,
        run: (...args: unknown[]) => {
          const result = statement.run(...args);
          addTask('came in between');
          return result;
        },
      } as never;
    });
    backupWhenDue();
    expect(names()).toEqual([]);
    expect(backupHealth()).toMatchObject({ failing: true });
  });

  it('daily-safety-AC2 a copy that fails the integrity check never gets the name of a backup', () => {
    const db = getDb() as SQLiteDatabase;
    db.exec('CREATE TABLE probe (a, b); CREATE INDEX probe_a ON probe (a); INSERT INTO probe VALUES (1, 2), (3, 4)');
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith('VACUUM INTO')) return statement;
      return {
        run: (file: string) => {
          const result = statement.run(file);
          // Damages an entry of the index only, so that every row count is still right.
          const copy = openReadOnly(file);
          const root = Number(copy.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'probe_a'").get()!.rootpage);
          const size = Number(copy.prepare('PRAGMA page_size').get()!.page_size);
          copy.close();
          const bytes = fs.readFileSync(file);
          bytes[root * size - 1] ^= 1;
          bytes[root * size - 2] ^= 1;
          fs.writeFileSync(file, bytes);
          return result;
        },
      } as never;
    });
    backupWhenDue();
    expect(names()).toEqual([]);
    expect(backupHealth()).toMatchObject({ failing: true });
  });

  it('daily-safety-AC3 a result that cannot be stored does not cause a copy at every sync', () => {
    getDb().exec("CREATE TRIGGER no_meta BEFORE INSERT ON app_meta WHEN NEW.key = 'backup_failed_at' BEGIN SELECT RAISE(ABORT, 'no'); END");
    for (let i = 0; i < 5; i++) {
      backupWhenDue();
      later(5 * MIN);
    }
    expect(daily()).toHaveLength(1);
  });

  it('daily-safety-AC3 keeps 14 daily backups and every other file, and deletes nothing after a failure', () => {
    fs.mkdirSync(backups);
    const others = ['before-restore-2020.db', 'my own copy.db', 'threatintel-2020-01-01-before-x.db', '.gitkeep'];
    for (const n of others) fs.writeFileSync(path.join(backups, n), 'x');
    for (let i = 0; i < 16; i++) {
      backupWhenDue();
      later(DAY);
    }
    expect(daily()).toHaveLength(14);
    expect(daily()[0]).toBe('threatintel-2026-12-28-1200.db');
    expect(names()).toEqual(expect.arrayContaining(others));
    fs.writeFileSync(path.join(backups, 'threatintel-2020-01-01-0000.db'), 'x');
    const before = names();
    fs.mkdirSync(path.join(backups, 'unfinished-backup.tmp'));
    backupWhenDue();
    expect(backupHealth()).toMatchObject({ failing: true });
    expect(names()).toEqual(expect.arrayContaining(before));
  });

  it('daily-safety-AC4 the folder is outside the volume, and out of Git and the image', () => {
    const read = (f: string) => fs.readFileSync(f, 'utf8');
    expect(read('docker-compose.yml')).toContain('- ./backups:/app/backups');
    expect(read('Dockerfile')).toContain('ENV BACKUP_DIR=/app/backups');
    expect(read('.dockerignore').split('\n')).toContain('backups');
    expect(read('.gitignore')).toContain('backups/*\n!backups/.gitkeep');
    expect(fs.existsSync('backups/.gitkeep')).toBe(true);
  });
});

describe('restore', () => {
  const where = () => ({ dataDir, backupDir: backups });
  /** A backup with the task "old"; the live database then has "new". */
  function prepare() {
    addTask('old');
    setMeta('chat_spent_micros', '1000');
    setMeta('chat_state', 'active');
    backupWhenDue();
    addTask('new');
    return daily()[0];
  }
  const restore = (name: string) => {
    resetSingletonDbForTests();
    return restoreBackup(name, where());
  };

  it('daily-safety-AC5 brings the backup back, keeps the state from before, and can be undone', () => {
    const name = prepare();
    const saved = restore(name).saved!;
    expect(tasks()).toEqual(['old']);
    expect(saved).toMatch(/^before-restore-/);
    expect(fs.statSync(path.join(backups, saved)).mode & 0o077).toBe(0);
    later(1000);
    restore(saved);
    expect(tasks()).toEqual(['new', 'old']);
  });

  it('daily-safety-AC5 works without a database and with a damaged one, which is kept', () => {
    const name = prepare();
    resetSingletonDbForTests();
    for (const end of ['', '-wal', '-shm']) fs.rmSync(resolveDbPath() + end, { force: true });
    expect(restoreBackup(name, where())).toEqual({ saved: null, apiStopped: true });
    expect(tasks()).toEqual(['old']);
    expect(getMeta('chat_state')).toBe('stopped:user');
    resetSingletonDbForTests();
    fs.rmSync(`${resolveDbPath()}-wal`, { force: true });
    fs.writeFileSync(resolveDbPath(), 'damaged content');
    fs.chmodSync(resolveDbPath(), 0o644);
    const saved = restoreBackup(name, where()).saved!;
    expect(fs.statSync(path.join(backups, saved)).mode & 0o077).toBe(0);
    expect(fs.readFileSync(path.join(backups, saved), 'utf8')).toBe('damaged content');
    expect(tasks()).toEqual(['old']);
    expect(getMeta('chat_state')).toBe('stopped:user');
    expect(getMeta('chat_spent_micros')).toBe('1000');
  });

  it('daily-safety-AC5 changes nothing when the state from before cannot be saved', () => {
    const name = prepare();
    resetSingletonDbForTests();
    fs.chmodSync(backups, 0o500);
    try {
      expect(() => restoreBackup(name, where())).toThrow();
    } finally {
      fs.chmodSync(backups, 0o700);
    }
    expect(tasks()).toEqual(['new', 'old']);
  });

  it.each([
    // [spent now, state now, spent after, state after]
    ['4000', 'stopped:cap', '4000', 'stopped:cap'],
    ['4000', 'active', '4000', 'active'],
    ['garbage', 'active', 'garbage', 'active'],
    ['10', 'active', '1000', 'active'],
  ])('daily-safety-AC6 a restore keeps spend %s and state %s', (spent, state, spentAfter, stateAfter) => {
    const name = prepare();
    setMeta('chat_spent_micros', spent);
    setMeta('chat_state', state);
    restore(name);
    expect([getMeta('chat_spent_micros'), getMeta('chat_state')]).toEqual([spentAfter, stateAfter]);
  });

  it('daily-safety-AC6 a normal restore leaves an API that was never used as it is', () => {
    backupWhenDue();
    expect(restore(daily()[0]).apiStopped).toBe(false);
    expect([getMeta('chat_spent_micros'), getMeta('chat_state')]).toEqual([null, null]);
  });

  it.each([
    ['20', '1000'],
    ['5000', '5000'],
  ])('daily-safety-AC6 a new database in which %s was spent still stops the API', (spent, after) => {
    const name = prepare();
    resetSingletonDbForTests();
    for (const end of ['', '-wal', '-shm']) fs.rmSync(resolveDbPath() + end, { force: true });
    getDb();
    setMeta('chat_spent_micros', spent);
    setMeta('chat_state', 'active');
    later(2 * DAY);
    backupWhenDue();
    restore(name);
    expect([getMeta('chat_spent_micros'), getMeta('chat_state')]).toEqual([after, 'stopped:user']);
  });

  it('daily-safety-AC6 a new, empty database stops the API, because later spend is unknown', () => {
    const name = prepare();
    resetSingletonDbForTests();
    for (const end of ['', '-wal', '-shm']) fs.rmSync(resolveDbPath() + end, { force: true });
    getDb();
    restore(name);
    expect([getMeta('chat_spent_micros'), getMeta('chat_state')]).toEqual(['1000', 'stopped:user']);
  });

  it('daily-safety-AC6 a new, empty database does not give budget back or lift a stop', () => {
    addTask('old');
    setMeta('chat_spent_micros', '4900000');
    setMeta('chat_state', 'stopped:budget');
    backupWhenDue();
    resetSingletonDbForTests();
    for (const end of ['', '-wal', '-shm']) fs.rmSync(resolveDbPath() + end, { force: true });
    getDb();
    restore(daily()[0]);
    expect([getMeta('chat_spent_micros'), getMeta('chat_state')]).toEqual(['4900000', 'stopped:budget']);
  });

  it('daily-safety-AC7 refuses unknown names, other folders and damaged files, and changes nothing', () => {
    prepare();
    fs.writeFileSync(path.join(backups, 'damaged.db'), 'x'.repeat(5000));
    fs.writeFileSync(path.join(dataDir, 'outside.db'), '');
    const before = names();
    for (const name of ['none.db', '../outside.db', path.join(dataDir, 'outside.db'), '.gitkeep', '']) {
      expect(() => restore(name), name).toThrow('no backup with that name');
    }
    expect(() => restore('damaged.db')).toThrow('damaged');
    expect(names()).toEqual(before);
    expect(tasks()).toEqual(['new', 'old']);
  });

  it('daily-safety-AC7 refuses while a program has the database open', () => {
    const name = prepare();
    const before = names();
    expect(() => restoreBackup(name, where())).toThrow('still in use');
    expect(names()).toEqual(before);
    expect(tasks()).toEqual(['new', 'old']);
  });

  it('daily-safety-AC7 sees a running terminal, and lists the backups without a name', async () => {
    fresh.setRoute((url) => (url.startsWith('http://web/') ? { ok: true } : Promise.reject(url.startsWith('http://slow/') ? new Error('timeout') : Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }))));
    expect(await isRunning(['http://slow'])).toBe(true);
    expect(await isRunning(['http://web'])).toBe(true);
    expect(await isRunning(['http://gone'])).toBe(false);
    const name = prepare();
    expect(listBackups(backups).map((b: { name: string }) => b.name)).toEqual([name]);
    const run = spawnSync(process.execPath, ['scripts/restore-backup.mjs'], { encoding: 'utf8', env: { ...process.env, DATA_DIR: dataDir, BACKUP_DIR: backups } });
    expect([run.status, run.stdout]).toEqual([0, expect.stringContaining(name)]);
  });
});

describe('warnings in the header', () => {
  const feed = (id: string, ok: number | null, attempt = 0, status: 'ok' | 'error' = 'ok') =>
    upsertFeedStatus({
      source_id: id,
      source_name: `Name of ${id}`,
      source_type: 'x',
      last_attempt_at: new Date(NOW - attempt).toISOString(),
      last_success_at: ok === null ? null : new Date(NOW - ok).toISOString(),
      status,
      items_fetched: 1,
      duration_ms: 1,
      error_message: status === 'error' ? 'HTTP 500' : null,
    });
  const payload = async () => (await (await dashboardGet()).json()) as DashboardPayload;
  const show = (health: TerminalHealth | undefined) => renderToStaticMarkup(React.createElement(HealthAlert, { health, onOpen: () => {} }));
  const header = async () => show((await payload()).health).replace(/<[^>]*>/g, '');

  it('daily-safety-AC8 counts a feed after an hour or three intervals, not after one failure', async () => {
    feed('cisa-kev', 59 * MIN, 0, 'error');
    feed('nvd-cve', 94 * MIN, 0, 'error');
    expect(await header()).toBe('');
    feed('cisa-kev', 61 * MIN, 0, 'error');
    expect(await header()).toBe('1 FEED STOPPED');
    feed('nvd-cve', 96 * MIN, 0, 'error');
    expect(await header()).toBe('2 FEEDS STOPPED');
    feed('github-advisories', null, 5 * MIN, 'error');
    expect(await header()).toBe('2 FEEDS STOPPED');
    later(2 * HOUR);
    feed('cisa-kev', 61 * MIN, 0, 'error');
    feed('github-advisories', null, -2 * HOUR, 'error');
    expect((await payload()).health!.stopped_feeds).toEqual(expect.arrayContaining(['Name of cisa-kev', 'Name of nvd-cve', 'Name of github-advisories']));
    feed('a-source-that-was-removed', 90 * DAY, 0, 'error');
    expect(await header()).toBe('3 FEEDS STOPPED');
  });

  it('daily-safety-AC8 counts a feed that answers but has only old items', async () => {
    feed('bleepingcomputer', 0);
    setMeta('feed_newest', JSON.stringify({ bleepingcomputer: new Date(NOW - 5 * DAY).toISOString() }));
    expect(await header()).toBe('1 FEED STOPPED');
  });

  it('daily-safety-AC8 the button is not hidden at any width and opens FEEDS', () => {
    const onOpen = vi.fn();
    const health = { sync_stopped_since: null, stopped_feeds: ['A'], backup: null };
    let button!: React.ReactElement<{ onClick: () => void; className: string }>;
    // Called while React draws, because the button reads the language.
    const Probe = () => (button = HealthAlert({ health, onOpen }) as typeof button);
    renderToStaticMarkup(React.createElement(Probe));
    button.props.onClick();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(button.props.className).not.toContain('hidden');
    const bar = fs.readFileSync('src/components/terminal/TopCommandBar.tsx', 'utf8');
    expect(bar).toMatch(/<\/div>\s*<HealthAlert health=\{data\.health\} onOpen=\{\(\) => onSelectRadarSubTab\('FEEDS'\)\} \/>/);
  });

  it('daily-safety-AC8 a click shows FEEDS also where the panes are stacked and pane 04 is out of view', () => {
    expect(viewForRadarTab('FEEDS', 'GRID', false)).toBe('RADAR');
    expect(viewForRadarTab('FEEDS', 'BRIEF', false)).toBe('RADAR');
    expect(viewForRadarTab('FEEDS', 'GRID', true)).toBe('GRID');
    expect(viewForRadarTab('FEEDS', 'BRIEF', true)).toBe('GRID');
    expect(viewForRadarTab('FEEDS', 'RADAR', true)).toBe('RADAR');
    // The other buttons are as before.
    expect(viewForRadarTab('VENDORS', 'BRIEF', false)).toBe('GRID');
  });

  const feedsTab = async () => {
    const props = { data: await payload(), activeTab: 'FEEDS', onTabChange: () => {}, onSelectTab: () => {} } as never;
    return renderToStaticMarkup(React.createElement(SectorRadarPane, props));
  };

  it('daily-safety-AC8 FEEDS names the stopped feeds first, and says why', async () => {
    feed('cisa-kev', 5 * HOUR, 0, 'error');
    feed('nvd-cve', 0);
    const html = await feedsTab();
    expect(html).toContain('Stopped: Name of cisa-kev. The reason');
    expect(html).toContain('Failing: HTTP 500');
  });

  it('daily-safety-AC9 a stopped sync is named instead of all feeds', async () => {
    feed('cisa-kev', 29 * MIN, 29 * MIN);
    expect(await header()).toBe('');
    feed('cisa-kev', 3 * HOUR, 3 * HOUR);
    feed('nvd-cve', 4 * HOUR, 4 * HOUR);
    expect(await header()).toBe('SYNC STOPPED 3h');
    const html = await feedsTab();
    expect(html).toContain('No source was checked for 3h');
    expect(html).not.toContain('Stopped: Name');
  });

  it('daily-safety-AC10 a failed or late backup shows in the header, and FEEDS shows the last good one', async () => {
    backupWhenDue();
    feed('cisa-kev', 0);
    expect(await header()).toBe('');
    later(HOUR);
    setMeta('backup_failed_at', new Date().toISOString());
    feed('cisa-kev', 0, -HOUR);
    expect(await header()).toBe('BACKUP FAILING');
    setMeta('backup_failed_at', '');
    later(48 * HOUR);
    feed('cisa-kev', -49 * HOUR, -49 * HOUR);
    expect(await header()).toBe('BACKUP FAILING');
    expect(await feedsTab()).toContain('Last good backup: 2d ago. Backups are failing');
  });

  it('daily-safety-AC11 shows nothing while everything works', async () => {
    expect(show(undefined)).toBe('');
    expect(await header()).toBe('');
    feed('cisa-kev', 5 * MIN);
    backupWhenDue();
    expect(await header()).toBe('');
  });
});
