/** fresh-data AC7-AC10: the NVD checks and the daily cleanup. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { getDb } from '@/lib/db/client';
import { getItemById, getLatestBrief, saveBrief, upsertIntelItems } from '@/lib/db/repository';
import { cleanupCves } from '@/lib/db/retention';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { parseCisaKevCatalog } from '@/lib/ingest/cisa-kev';
import { parseNvdResponse } from '@/lib/ingest/nvd-cve';
import { runSync } from '@/lib/ingest/orchestrator';
import {
  DAY, DELTA, MIN, ago, calls, cveIds, feed, ids, isNvdCheck, kevEntry, nvd, page, setRoute, setUp, settle, tearDown,
} from './fresh-data.helpers';

beforeEach(() => setUp());
afterEach(tearDown);

const config = () => loadSectorConfig();
const store = (...list: ReturnType<typeof nvd>[]) =>
  upsertIntelItems(parseNvdResponse({ vulnerabilities: list }), config().profile, config().configHash);
const checks = () => calls.filter((c) => isNvdCheck(c.url)).map((c) => ({ at: c.at, q: new URL(c.url).searchParams }));
const utc = (v: string | null) => Date.parse(`${v}Z`);
const id = (n: number) => `CVE-2026-${10000 + n}`;
/** Serves `list` in pages of 2000, whatever the range. */
const pages = (list: unknown[], total = list.length) => (url: string) => {
  if (!isNvdCheck(url)) return undefined;
  const q = new URL(url).searchParams;
  const from = Number(q.get('startIndex'));
  return page(total, list.slice(from, from + Number(q.get('resultsPerPage'))));
};
const sync = async () => {
  calls.length = 0;
  await settle(runSync('vuln'));
};

describe('NVD', () => {
  it.each(['an empty database', 'a database filled by the old version'])(
    'fresh-data-AC7 the first check of %s stores all 3,900 CVEs of 7 days, within the pace',
    async (kind) => {
      // The old version stored the oldest 160 of the week.
      const list = Array.from({ length: 3900 }, (_, i) => nvd(id(i), ago(7 * DAY - (i + 1) * 2 * MIN)));
      if (kind !== 'an empty database') store(...list.slice(0, 160));
      list.push(nvd('CVE-2026-99999', ago(MIN), undefined, { vulnStatus: 'Rejected' }));
      setRoute(pages(list));
      await sync();
      // Lets the yearly figures make their requests too.
      for (let i = 0; i < 100; i++) await vi.advanceTimersByTimeAsync(5000);
      expect(cveIds().filter((i) => /-1\d{4}$/.test(i))).toHaveLength(3900);
      expect(cveIds()).toContain(id(3899));
      expect(cveIds()).not.toContain('CVE-2026-99999');
      const q = checks()[0].q;
      expect(utc(q.get('pubEndDate')) - utc(q.get('pubStartDate'))).toBe(7 * DAY);
      expect(checks().map((c) => c.q.get('startIndex'))).toEqual(['0', '2000']);
      const all = calls.filter((c) => c.url.includes('nvd.nist')).map((c) => c.at);
      expect(all.length).toBeGreaterThan(20);
      for (const at of all) expect(all.filter((o) => o >= at && o < at + 30_000).length).toBeLessThanOrEqual(5);
      expect(feed('nvd-cve')!.status).toBe('ok');
    },
    60_000
  );

  it('fresh-data-AC8 the next check asks for changes since the last start, with an hour of overlap', async () => {
    store(nvd('CVE-2026-1001', ago(40 * DAY)));
    const started = Date.now();
    await sync();
    await vi.advanceTimersByTimeAsync(3 * 60 * MIN);
    setRoute(
      pages([
        nvd('CVE-2026-1001', ago(40 * DAY), 9.1),
        nvd('CVE-2026-1002', ago(29 * DAY), 9.5), // scored so that the cleanup keeps it
        nvd('CVE-2026-1003', ago(31 * DAY), 9.9),
      ])
    );
    await sync();
    const q = checks()[0].q;
    expect(Math.abs(utc(q.get('lastModStartDate')) - (started - 60 * MIN))).toBeLessThan(MIN);
    expect(Math.abs(utc(q.get('lastModEndDate')) - checks()[0].at)).toBeLessThan(MIN);
    expect(q.get('pubStartDate')).toBeNull();
    expect(getItemById('CVE-2026-1001')!.cvss_score).toBe(9.1);
    expect(cveIds()).toContain('CVE-2026-1002');
    expect(cveIds()).not.toContain('CVE-2026-1003');
  });

  it('fresh-data-AC8 after a long stop it goes back at most 30 days', async () => {
    await sync();
    await vi.advanceTimersByTimeAsync(MIN);
    vi.setSystemTime(Date.now() + 45 * DAY);
    await sync();
    const q = checks()[0].q;
    expect(utc(q.get('lastModEndDate')) - utc(q.get('lastModStartDate'))).toBeLessThanOrEqual(30 * DAY);
  });

  const list = () => Array.from({ length: 3000 }, (_, i) => nvd(id(i), ago(DAY + i * MIN)));
  const incomplete = () => {
    expect(feed('nvd-cve')!.status).toBe('error');
    expect(feed('nvd-cve')!.error_message).toMatch(/incomplete/i);
  };

  it.each([
    [
      'fails on page 2',
      () => (url: string) =>
        isNvdCheck(url) && url.includes('startIndex=2000') ? new Response('busy', { status: 503 }) : pages(list())(url),
      2000,
    ],
    ['receives fewer than the reported total', () => pages(list().slice(0, 2500), 3000), 2500],
    ['reaches its page limit', () => (url: string) => {
      if (!isNvdCheck(url)) return undefined;
      const from = Number(new URL(url).searchParams.get('startIndex'));
      return page(3000, list().slice(from, from + 100));
    }, 1000],
  ])('fresh-data-AC9 a check that %s keeps what it got, says so, and is repeated', async (_n, broken, kept) => {
    setRoute(broken());
    await sync();
    const first = checks()[0].q;
    expect(cveIds().filter((i) => /-1\d{4}$/.test(i))).toHaveLength(kept);
    incomplete();
    await vi.advanceTimersByTimeAsync(30 * MIN);
    setRoute(pages(list()));
    await sync();
    // The same range again, so the missing part is covered.
    expect(checks()[0].q.get('pubStartDate')).toBe(first.get('pubStartDate'));
    expect(cveIds().filter((i) => /-1\d{4}$/.test(i))).toHaveLength(3000);
    expect(feed('nvd-cve')!.status).toBe('ok');
    expect(feed('nvd-cve')!.error_message).toBeNull();
  }, 30_000);

  it.each([
    ['invalid JSON', '<html>'],
    ['no total', '{"vulnerabilities":[]}'],
  ])('fresh-data-AC9 a modified-since check with %s does not move the position', async (_n, body) => {
    await sync();
    const done = checks()[0].at;
    await vi.advanceTimersByTimeAsync(30 * MIN);
    setRoute((url) => (isNvdCheck(url) ? body : undefined));
    await sync();
    incomplete();
    await vi.advanceTimersByTimeAsync(30 * MIN);
    setRoute(() => undefined);
    await sync();
    expect(utc(checks()[0].q.get('lastModStartDate'))).toBeLessThanOrEqual(done - 60 * MIN + 1000);
    expect(feed('nvd-cve')!.status).toBe('ok');
  });
});

describe('cleanup', () => {
  const clean = () => cleanupCves(config(), Date.now(), getDb());
  const brief = (text = 'Nothing named.') => {
    const made = generateDeterministicBrief([], config());
    saveBrief({ ...made, executive_summary: text });
  };
  const old = (n: string, ageMs: number, score?: number) => store(nvd(`CVE-2026-${n}`, ago(ageMs), score));
  const set = (column: string, value: number, n: string) =>
    getDb().prepare(`UPDATE intel_items SET ${column} = ? WHERE id = ?`).run(value, `CVE-2026-${n}`);

  it('fresh-data-AC10 keeps every CVE for 7 days and those that matter for 90', () => {
    brief();
    const H = 60 * MIN;
    old('1001', 7 * DAY - H); // recent
    old('1002', 7 * DAY + H); // does not matter
    for (const [n, age] of [['20', 7 * DAY + H], ['30', 90 * DAY - H], ['40', 90 * DAY + H]] as const) {
      old(`${n}01`, age);
      old(`${n}02`, age, 9.0);
      old(`${n}03`, age);
      old(`${n}04`, age);
      old(`${n}05`, age);
      set('sector_fit_score', 20, `${n}01`);
      set('epss_score', 0.5, `${n}03`);
      set('has_dark_poc', 1, `${n}04`);
      set('sector_fit_score', 19.9, `${n}05`);
      set('epss_score', 0.49, `${n}05`);
      set('cvss_score', 8.9, `${n}05`);
    }
    clean();
    expect(cveIds()).toEqual(
      ['1001', '2001', '2002', '2003', '2004', '3001', '3002', '3003', '3004'].map((n) => `CVE-2026-${n}`)
    );
  });

  it('fresh-data-AC10 never deletes KEV entries, linked CVEs or other items, however old', () => {
    const year = 400 * DAY;
    const links = ['1101', '1102', '1103', '1104', '1105', '1106', '1107', '1108', '1109', '1110', '1111', '1112', '1113'];
    for (const n of [...links, '1199']) old(n, year);
    const cve = (n: string) => `CVE-2026-${n}`;
    upsertIntelItems(
      parseCisaKevCatalog({ vulnerabilities: [kevEntry(cve('1200'), '2024-01-01')] }),
      config().profile,
      config().configHash
    );
    upsertIntelItems(
      [{ id: 'WIRE-OLD', item_type: 'news', source_id: 'x', source_name: 'x', title: 'Old', summary: '', url: '', published_at: ago(year), updated_at: ago(year), severity: 'INFO', vendors: [], products: [], is_kev: false }],
      config().profile,
      config().configHash
    );
    const at = ago(0);
    const run = (sql: string, ...p: unknown[]) => getDb().prepare(sql).run(...p);
    const pin = (key: string, kind: string, item: string | null, term: string | null) =>
      run('INSERT INTO watchlist_entries (id, kind, item_id, term, dedupe_key, created_at) VALUES (?,?,?,?,?,?)', key, kind, item, term, key, at);
    pin('p1', 'item', cve('1101'), null);
    pin('p2', 'term', null, cve('1102').toLowerCase());
    run('INSERT INTO notes (id, body, item_id, change_seq, created_at, updated_at) VALUES (?,?,?,1,?,?)', 'n1', 'check it', cve('1103'), at, at);
    run('INSERT INTO notes (id, body, change_seq, created_at, updated_at) VALUES (?,?,2,?,?)', 'n2', `see ${cve('1104')}.`, at, at);
    const task = (key: string, status: string, related: string | null, text: string) =>
      run('INSERT INTO tasks (id, status, related_ids_json, text, created_at) VALUES (?,?,?,?,?)', key, status, related, text, at);
    task('t1', 'open', JSON.stringify([cve('1105')]), 'patch');
    task('t2', 'done', JSON.stringify([cve('1106')]), 'patch');
    task('t3', 'hidden', JSON.stringify([cve('1107')]), 'patch');
    task('t4', 'open', null, `patch ${cve('1108')}`);
    task('t5', 'open', `["${cve('1109')}"`, 'damaged JSON');
    const made = generateDeterministicBrief([], config());
    saveBrief({
      ...made,
      provider: 'manual-import',
      id: 'manual-1',
      headline: `About ${cve('1110')}`,
      top_actions: [{ priority: 'P0', action: 'x', owner: 'x', timeline: 'x', related_ids: [cve('1111')] }],
      watch_items: [{ id: cve('1112'), title: 'x', why_it_matters: 'x' }],
    });
    run("UPDATE biso_briefs SET regulatory_alerts_json = ? WHERE id = 'manual-1'", `[{"trigger":"${cve('1113')}" oops`);
    expect(getLatestBrief(config().profile.short_code, config().configHash)!.id).toBe('manual-1');

    clean();
    expect(ids()).toEqual([...links.map(cve), cve('1200'), 'WIRE-OLD']);
    for (const n of links) expect(getItemById(cve(n))).not.toBeNull(); // notes, tasks and pins open
  });

  it.each(['watchlist_entries', 'notes', 'tasks', 'biso_briefs'])(
    'fresh-data-AC10 deletes nothing when reading %s fails, and cleans once it works',
    (table) => {
      brief();
      old('1001', 100 * DAY);
      getDb().exec(`ALTER TABLE ${table} RENAME TO broken`);
      expect(() => clean()).not.toThrow();
      expect(cveIds()).toEqual(['CVE-2026-1001']);
      getDb().exec(`ALTER TABLE broken RENAME TO ${table}`);
      clean();
      expect(cveIds()).toEqual([]);
    }
  );

  it('fresh-data-AC10 runs with the sync, once a day', async () => {
    brief();
    old('1001', 10 * DAY);
    await sync();
    expect(cveIds()).not.toContain('CVE-2026-1001');
    old('1002', 10 * DAY);
    await sync();
    expect(cveIds()).toContain('CVE-2026-1002');
    vi.setSystemTime(Date.now() + DAY + MIN);
    setRoute((url) => (url === DELTA ? { new: [], updated: [] } : undefined));
    await sync();
    expect(cveIds()).not.toContain('CVE-2026-1002');
  });
});
