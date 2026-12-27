import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollWhileVisible } from '@/components/terminal/pollWhileVisible';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { backupDir } from '@/lib/db/backup';
import { getDb } from '@/lib/db/client';
import { saveBrief, upsertIntelItems } from '@/lib/db/repository';
import { cleanupOldItems, withoutExpired } from '@/lib/db/retention';
import { runSync } from '@/lib/ingest/orchestrator';
import type { RawIntelItem } from '@/lib/types';
import { ago, DAY, kevEntry, MIN, rss, setRoute, settle, setUp, tearDown } from './fresh-data.helpers';

const config = () => loadSectorConfig();
const ids = () =>
  getDb().prepare('SELECT id FROM intel_items ORDER BY id').all().map((r) => String(r.id));
const add = (id: string, ageMs: number, over: Partial<RawIntelItem> = {}) =>
  upsertIntelItems(
    [{ id, item_type: 'news', source_id: 'x', source_name: 'x', title: id, summary: '', url: '', published_at: ago(ageMs), updated_at: ago(ageMs), severity: 'INFO', vendors: [], products: [], is_kev: false, ...over }],
    config().profile,
    config().configHash
  );
const run = (sql: string, ...p: unknown[]) => getDb().prepare(sql).run(...p);
const brief = (over = {}) => saveBrief({ ...generateDeterministicBrief([], config()), ...over });
const clean = () => cleanupOldItems(config());
const OLD = 91 * DAY;

beforeEach(() => setUp());
afterEach(tearDown);

describe('retention-and-polling: cleanup', () => {
  it.each(['news', 'advisory', 'dark_leak'] as const)('retention-and-polling-AC1 deletes %s older than 90 days only', (item_type) => {
    brief();
    add('EDGE-OLD', 90 * DAY + MIN, { item_type });
    add('EDGE-NEW', 90 * DAY - MIN, { item_type });
    expect(clean()).toBe(1);
    expect(ids()).toEqual(['EDGE-NEW']);
  });

  it('retention-and-polling-AC1 runs once a day', () => {
    brief();
    clean();
    add('LATER', OLD);
    expect(clean()).toBe(0);
    vi.setSystemTime(Date.now() + DAY + MIN);
    brief();
    expect(clean()).toBe(1);
  });

  it('retention-and-polling-AC2 keeps items named by a pin, note, task or the current brief', () => {
    const names = ['WIRE-PIN', 'WIRE-NOTE', 'WIRE-TEXT', 'WIRE-TASK', 'WIRE-DONE', 'WIRE-BRIEF', 'WIRE-FREE'];
    for (const id of names) add(id, OLD);
    const at = ago(0);
    run("INSERT INTO watchlist_entries (id, kind, item_id, dedupe_key, created_at) VALUES ('p','item','WIRE-PIN','p',?)", at);
    run("INSERT INTO notes (id, body, item_id, change_seq, created_at, updated_at) VALUES ('n1','x','WIRE-NOTE',1,?,?)", at, at);
    run("INSERT INTO notes (id, body, change_seq, created_at, updated_at) VALUES ('n2','see wire-text.',2,?,?)", at, at);
    run("INSERT INTO tasks (id, status, related_ids_json, text, created_at) VALUES ('t1','open','[\"WIRE-TASK\"]','x',?)", at);
    run("INSERT INTO tasks (id, status, related_ids_json, text, created_at) VALUES ('t2','done','[\"WIRE-DONE\"]','x',?)", at);
    brief({ watch_items: [{ id: 'WIRE-BRIEF', title: 'x', why_it_matters: 'x' }] });
    clean();
    expect(ids()).toEqual(names.filter((n) => n !== 'WIRE-FREE').sort());
  });

  it('retention-and-polling-AC4 leaves KEV entries, CVEs and legal changes alone', () => {
    brief();
    add('CVE-2020-1000', OLD, { item_type: 'cve' });
    add('CVE-2020-2000', OLD, { item_type: 'cve', is_kev: true });
    add('KEV-NEWS', OLD, { is_kev: true });
    add('REG-1', OLD, { item_type: 'regulation' });
    expect(clean()).toBe(0);
    expect(ids()).toHaveLength(4);
  });

  it.each(['watchlist_entries', 'notes', 'tasks', 'biso_briefs'])(
    'retention-and-polling-AC5 deletes nothing when reading %s fails, and cleans once it works',
    (table) => {
      brief();
      add('WIRE-AAAA', OLD);
      getDb().exec(`ALTER TABLE ${table} RENAME TO broken`);
      expect(clean()).toBe(0);
      expect(ids()).toEqual(['WIRE-AAAA']);
      getDb().exec(`ALTER TABLE broken RENAME TO ${table}`);
      expect(clean()).toBe(1);
    }
  );

  it('retention-and-polling-AC5 undoes a cleanup that fails halfway', () => {
    brief();
    add('WIRE-AAAA', OLD);
    add('WIRE-BBBB', OLD);
    getDb().exec("CREATE TRIGGER stop BEFORE DELETE ON intel_items WHEN OLD.id = 'WIRE-BBBB' BEGIN SELECT RAISE(ABORT, 'no'); END");
    expect(clean()).toBe(0);
    expect(ids()).toEqual(['WIRE-AAAA', 'WIRE-BBBB']);
    getDb().exec('DROP TRIGGER stop');
    expect(clean()).toBe(2);
  });

  it('retention-and-polling makes a backup before the first cleanup, and waits when it cannot', () => {
    brief();
    add('WIRE-AAAA', OLD);
    const file = path.join(process.env.DATA_DIR!, 'not-a-folder');
    fs.writeFileSync(file, '');
    vi.stubEnv('BACKUP_DIR', file);
    expect(clean()).toBe(0);
    expect(ids()).toEqual(['WIRE-AAAA']);
    vi.stubEnv('BACKUP_DIR', '');
    vi.setSystemTime(Date.now() + 2 * 60 * MIN);
    expect(clean()).toBe(1);
    expect(fs.readdirSync(backupDir()).filter((n) => n.endsWith('.db'))).toHaveLength(1);
  });
});

describe('retention-and-polling: feeds that still list old items', () => {
  const sync = () => settle(runSync('all'));
  const count = (title: string) => getDb().prepare('SELECT count(*) AS n FROM intel_items WHERE title = ?').get(title)!.n;

  it('retention-and-polling-AC3 does not store an old item, dated or not, again', async () => {
    let date = new Date(Date.now() - 100 * DAY).toUTCString();
    setRoute((url) => (url.includes('krebsonsecurity') ? rss('Zzz old story', date) : undefined));
    await sync();
    expect(count('Zzz old story')).toBe(0);

    // Without a date the first sight counts, and it must not start over after the cleanup.
    date = '';
    await sync();
    expect(count('Zzz old story')).toBe(1);
    vi.setSystemTime(Date.now() + 92 * DAY);
    await sync();
    expect(count('Zzz old story')).toBe(0);
    vi.setSystemTime(Date.now() + DAY + MIN);
    await sync();
    expect(count('Zzz old story')).toBe(0);
  }, 30_000);

  it('retention-and-polling-AC3 still updates an old item that is pinned', async () => {
    setRoute((url) => (url.includes('krebsonsecurity') ? rss('Zzz pinned', new Date(Date.now() - 80 * DAY).toUTCString()) : undefined));
    await sync();
    const id = String(getDb().prepare("SELECT id FROM intel_items WHERE title = 'Zzz pinned'").get()!.id);
    run("INSERT INTO watchlist_entries (id, kind, item_id, dedupe_key, created_at) VALUES ('p','item',?,'p',?)", id, ago(0));
    vi.setSystemTime(Date.now() + 20 * DAY);
    await sync();
    expect(ids()).toContain(id);
  }, 30_000);

  it.each([
    ['ransomware.live', { victim: 'Acme', group: 'g', attackdate: ago(200 * DAY), discovered: ago(DAY) }],
    ['ransomlook', { post_title: 'Acme', group_name: 'g', discovered: ago(DAY) }],
  ])('retention-and-polling-AC3 stores a leak revealed now about an old attack (%s)', async (host, victim) => {
    // The other monitor only knows the old attack.
    const other = host === 'ransomlook' ? [{ victim: 'Acme', group: 'g', attackdate: ago(200 * DAY) }] : [];
    setRoute((url) => (url.includes(host) ? [victim] : /ransomware\.live|ransomlook/.test(url) ? other : undefined));
    await sync();
    expect(getDb().prepare("SELECT count(*) AS n FROM intel_items WHERE item_type = 'dark_leak'").get()!.n).toBe(1);
    expect(ids().some((id) => id.startsWith('DARK-'))).toBe(true);
  }, 30_000);

  it('retention-and-polling-AC3 a feed cannot make the stored item of another feed old', () => {
    add('WIRE-SHARED', DAY);
    const [row] = getDb().prepare('SELECT published_at FROM intel_items').all();
    const backdated = { id: 'WIRE-SHARED', item_type: 'news', published_at: ago(200 * DAY), is_kev: false } as RawIntelItem;
    expect(withoutExpired([backdated])).toEqual([]);
    expect(row.published_at).toBe(ago(DAY));
  });

  it('retention-and-polling-AC4 still stores an old KEV entry', async () => {
    setRoute((url) => (url.includes('known_exploited') ? { vulnerabilities: [kevEntry('CVE-2021-9000', '2022-01-01')] } : undefined));
    await sync();
    expect(ids()).toContain('CVE-2021-9000');
  }, 30_000);
});

describe('retention-and-polling: hidden tab', () => {
  it('retention-and-polling-AC6 pauses while hidden and loads at once when shown', () => {
    const tab = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', tab);
    vi.useFakeTimers();
    const load = vi.fn(async () => {});
    const show = (hidden: boolean) => {
      tab.hidden = hidden;
      tab.dispatchEvent(new Event('visibilitychange'));
    };
    const stop = pollWhileVisible(load, 60_000);
    vi.advanceTimersByTime(60_000);
    expect(load).toHaveBeenCalledTimes(1);
    show(true);
    vi.advanceTimersByTime(600_000);
    expect(load).toHaveBeenCalledTimes(1);
    show(false);
    expect(load).toHaveBeenCalledTimes(2);
    stop();
    show(false);
    vi.advanceTimersByTime(120_000);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
