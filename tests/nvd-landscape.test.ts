import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as landscapeGet } from '@/app/api/charts/landscape/route';
import { GET as dashboardGet } from '@/app/api/dashboard/route';
import { GlobalLandscapeSection } from '@/components/terminal/charts/LandscapeCharts';
import { setMeta, upsertFeedStatus } from '@/lib/db/repository';
import { readCves, refreshLandscapeSnapshot, resetLandscapeStateForTests } from '@/lib/ingest/nvd-landscape';
import type { LandscapeApiResponse } from '@/lib/landscape';
import type { DashboardPayload } from '@/lib/types';
import * as fresh from './fresh-data.helpers';
import { cpe, cve, metric, nvdFetch, type FakeNvd } from './nvd-files.helpers';
import { codeOnly } from './source-without-comments';

const { NOW, DAY, MIN } = fresh;
const HOUR = 60 * MIN;
const END = '2026-12-26T03:00:00-05:00';

let urls: string[] = [];
let nvd: FakeNvd | null;
let breakFile: (body: Buffer, year: number) => Buffer;
beforeEach(() => {
  fresh.setUp();
  resetLandscapeStateForTests();
  urls = [];
  nvd = { modified: END, files: {} };
  breakFile = (b) => b;
  vi.stubGlobal('fetch', nvdFetch(() => nvd, (url) => urls.push(url), (b, y) => breakFile(b, y)));
});
afterEach(() => {
  resetLandscapeStateForTests();
  return fresh.tearDown();
});

const fakeGzip = (content: unknown) => gzipSync(typeof content === 'string' ? content : JSON.stringify(content));
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** The years of the requested files of one kind. */
const asked = (kind: 'meta' | 'json.gz') => urls.filter((u) => u.endsWith(kind)).map((u) => Number(/(\d{4})\.(?:meta|json)/.exec(u)![1]));
const count = async (files: FakeNvd['files']) => {
  nvd = { modified: END, files };
  const { ok, snapshot, error } = await refreshLandscapeSnapshot({ force: true });
  expect([ok, error]).toEqual([true, undefined]);
  return snapshot!;
};
const yearOf = (snap: Awaited<ReturnType<typeof count>>, year: number) => snap.years.find((y) => y.year === year)!;

describe('counting', () => {
  it('nvd-landscape-AC1 counts every CVE once, by its date of publication', async () => {
    const snap = await count({
      2026: [cve('2026-03-31T23:59:59.999'), cve('2026-04-01'), cve('2026-04-02', { vulnStatus: 'Rejected', cisaExploitAdd: '2026-04-03' })],
      // An older id, published this year; and one from before the charts start.
      2019: [cve('2026-04-05'), cve('2019-12-31T23:59:00', { cisaExploitAdd: '2022-01-01' })],
    });
    expect(snap.total_cves).toBe(3);
    expect(yearOf(snap, 2026).total).toBe(3);
    expect(snap.monthly.all['2026'].slice(10, 20)).toEqual([0, 1, 0, 0, 0, 0, 2, 0, 0, 0]);
    expect(snap.years.map((y) => y.year)).toEqual([2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    // The whole KEV list, also from before 2020, but without rejected ones.
    expect(snap.catalog_kev).toBe(1);
  });

  it('nvd-landscape-AC1 reads severity, impact, reach, weakness and KEV', async () => {
    const snap = await count({
      2026: [
        cve('2026-05-01', { cisaExploitAdd: '2026-05-02', weaknesses: [{ description: [{ value: 'CWE-79' }, { value: 'CWE-79' }] }, { description: [{ value: 'NVD-CWE-noinfo' }] }] }),
        cve('2026-05-02', { metrics: metric('cvssMetricV31', 'LOW', 'Primary', 'CVSS:3.1/AV:L/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:H') }),
        cve('2026-05-03', { metrics: metric('cvssMetricV2', 'MEDIUM') }),
        cve('2026-05-04', { metrics: {} }),
      ],
    });
    const year = yearOf(snap, 2026);
    expect(year.severity).toEqual({ Critical: 0, High: 1, Medium: 1, Low: 1, Unknown: 1 });
    expect([year.kev, year.kevSeverity.High]).toEqual([1, 1]);
    const i = year.insights!;
    expect(i.causes).toEqual({ 'CWE-79': [0, 1, 0, 0, 0, 0, 1, 0, 0, 0] });
    expect(i.causeKnown).toEqual([0, 1, 0, 0, 0, 0, 1, 0, 0, 0]);
    expect(i.impactKnown).toEqual([0, 1, 1, 1, 0, 0, 1, 0, 0, 0]);
    expect(i.impacts.confidentiality).toEqual([0, 1, 1, 0, 0, 0, 1, 0, 0, 0]);
    expect(i.impacts.integrity).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect(i.impacts.availability).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect(i.remoteUnauthenticated).toEqual([0, 1, 1, 0, 0, 0, 1, 0, 0, 0]);
    expect(snap.weakness_labels['CWE-79']).toContain('Cross-site Scripting');
  });

  it('nvd-landscape-AC1 counts product types and vendors, each once per CVE', async () => {
    const snap = await count({
      2026: [
        cve('2026-05-01', cpe('a:microsoft', 'o:microsoft', 'o:linux')),
        cve('2026-05-01', { affected: [{ affectedData: [{ vendor: 'Red Hat', cpes: ['cpe:/h:redhat:box'] }, { vendor: 'n/a' }] }] }),
        cve('2026-05-01', { affected: [{ affectedData: [{ vendor: '__proto__' }] }] }),
      ],
    });
    const types = Object.fromEntries(Object.entries(yearOf(snap, 2026).categories).map(([k, v]) => [k, v.total]));
    expect(types).toEqual({ OS: 1, Application: 1, Hardware: 1, Unknown: 1 });
    expect(Object.keys(snap.monthly.publishers).sort()).toEqual(['linux', 'microsoft', 'red hat']);
    expect(snap.monthly.publishers.microsoft['2026'][21]).toBe(1);
    expect(snap.monthly.categories.OS['2026'][21]).toBe(1);
  });

  // The totals were compared with CVETOWER's on the real files; see docs/changelog.md.
  it('nvd-landscape-AC2 uses the rules that matched: newest CVSS, NVD first, same moment every year', async () => {
    const both = { ...metric('cvssMetricV31', 'CRITICAL'), ...metric('cvssMetricV40', 'MEDIUM', 'Secondary') };
    const cna = metric('cvssMetricV31', 'LOW', 'Secondary').cvssMetricV31[0];
    const own = metric('cvssMetricV31', 'HIGH').cvssMetricV31[0];
    const snap = await count({
      2026: [cve('2026-01-01', { metrics: both }), cve('2026-01-01', { metrics: { cvssMetricV31: [cna, own] } }), cve('2026-12-26T08:00:01'), cve('2026-12-26T08:01:00')],
      2025: [cve('2025-12-26T07:59:00'), cve('2025-12-26T08:01:00')],
    });
    // The CVE from a minute after the file was made waits for the next one.
    expect(yearOf(snap, 2026).severity).toMatchObject({ Critical: 0, Medium: 1, High: 2 });
    expect([yearOf(snap, 2025).total, yearOf(snap, 2025).through!.total]).toEqual([2, 1]);
    expect(snap.coverage.end).toBe('2026-12-26T08:00:00.000Z');
    expect(snap.comparison_window).toMatchObject({ partial_year: 2026, end_month_day: '12-26' });
  });

  it('nvd-landscape-AC3 takes a missing type from the vendor, when it is clear', async () => {
    const known = (vendor: string, ...parts: string[]) => parts.map((p) => cve('2025-02-01', cpe(`${p}:${vendor}`)));
    const unknown = (vendor: string) => cve('2026-02-01', { affected: [{ affectedData: [{ vendor }] }] });
    const snap = await count({
      2025: [...known('acme', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'o', 'o', 'o'), ...known('mixed', 'a', 'a', 'o'), ...known('box', 'h')],
      2026: [unknown('Acme, Inc.'), unknown('mixed'), unknown('BOX'), unknown('never seen')],
    });
    const types = Object.fromEntries(Object.entries(yearOf(snap, 2026).categories).map(([k, v]) => [k, v.total]));
    expect(types).toEqual({ OS: 0, Application: 1, Hardware: 1, Unknown: 2 });
  });
});

describe('downloading', () => {
  it('nvd-landscape-AC4 downloads only what changed, and asks for old files once a week', async () => {
    await count({ 2026: [cve('2026-01-01')], 2010: [cve('2026-01-01')] });
    expect(asked('meta')).toHaveLength(25);
    expect(asked('json.gz')).toHaveLength(25);

    urls = [];
    later(5 * HOUR);
    await refreshLandscapeSnapshot();
    later(4 * MIN);
    expect(urls).toEqual([]);
    later(HOUR);
    await refreshLandscapeSnapshot();
    expect([asked('meta'), asked('json.gz')]).toEqual([[2026, 2025], []]);

    urls = [];
    later(DAY);
    const snap = await count({ 2026: [cve('2026-01-01'), cve('2026-01-02')], 2010: [cve('2026-01-01')] });
    expect([asked('meta'), asked('json.gz')]).toEqual([[2026, 2025], [2026]]);
    expect(snap.total_cves).toBe(3);

    urls = [];
    later(7 * DAY);
    nvd!.files[2010] = [];
    // The year has changed: its file does not exist in the first days.
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (u: string) => (u.includes('-2027.') ? (urls.push(u), new Response('', { status: 404 })) : answer(u)));
    const january = await refreshLandscapeSnapshot();
    expect(january.ok).toBe(true);
    expect(asked('meta')).toHaveLength(26);
    expect(asked('json.gz')).toEqual([2010]);
    expect(january.snapshot!.total_cves).toBe(2);
  });

  it('nvd-landscape-AC4 waits 5 minutes after an error, also after a restart', async () => {
    nvd = null;
    expect((await refreshLandscapeSnapshot()).ok).toBe(false);
    expect(urls).toHaveLength(1);
    resetLandscapeStateForTests();
    later(4 * MIN);
    await refreshLandscapeSnapshot({ force: true });
    expect(urls).toHaveLength(1);
    later(MIN);
    await refreshLandscapeSnapshot({ force: true });
    expect(urls).toHaveLength(2);
  });

  it('nvd-landscape-AC4 waits 5 minutes from the end of a slow failure, and after a restart during a check', async () => {
    const wait = () => refreshLandscapeSnapshot({ force: true });
    // The answer fails after 10 minutes.
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(u);
      later(10 * MIN);
      throw new Error('too slow');
    });
    await wait();
    later(4 * MIN);
    await wait();
    expect(urls).toHaveLength(1);
    later(MIN);

    // The process ends during the check: nothing after the start is saved.
    vi.stubGlobal('fetch', (u: string) => {
      urls.push(u);
      return new Promise(() => {});
    });
    void wait();
    expect(urls).toHaveLength(2);
    resetLandscapeStateForTests();
    await wait();
    expect(urls).toHaveLength(2);
  });

  it('nvd-landscape-AC5 shows no path of the server when the files cannot be saved', async () => {
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw Object.assign(new Error("EACCES: open '/app/data/x'"), { path: '/app/data/x' });
    });
    expect((await refreshLandscapeSnapshot()).error).toBe('Could not save the files');
  });

  it('nvd-landscape-AC5 refuses a bad file, keeps the numbers and does not start over', async () => {
    const files = { 2026: [cve('2026-01-01')], 2015: [cve('2026-01-01')] };
    nvd = { modified: END, files };
    const bad: Array<[string, (b: Buffer) => Buffer]> = [
      ['cut off', (b) => b.subarray(0, b.length - 20)],
      ['not packed', () => Buffer.from('<html>')],
      ['another file', () => fakeGzip({ vulnerabilities: [{ cve: cve('2026-01-01') }] })],
      ['not closed', () => fakeGzip('{"vulnerabilities":[{"cve":{}}')],
      ['no JSON', () => fakeGzip('{"vulnerabilities":[{oops}]}')],
    ];
    for (const [name, change] of bad) {
      breakFile = (b, year) => (year === 2015 ? change(b) : b);
      const { ok, snapshot } = await refreshLandscapeSnapshot();
      expect([ok, snapshot], name).toEqual([false, null]);
      later(6 * MIN);
    }
    // The newer files were kept from the first try.
    expect(asked('json.gz').filter((y) => y === 2026)).toHaveLength(1);
    breakFile = (b) => b;
    const good = await refreshLandscapeSnapshot();
    expect(good.snapshot!.total_cves).toBe(2);

    later(7 * HOUR);
    files[2026].push(cve('2026-01-02'));
    breakFile = () => Buffer.from('x');
    expect(await refreshLandscapeSnapshot()).toMatchObject({ ok: false, snapshot: { total_cves: 2 } });
    // One old file that fails does not stop the new numbers.
    later(8 * DAY);
    nvd.modified = new Date(Date.now() - HOUR).toISOString();
    files[2015].push(cve('2026-01-03'));
    breakFile = (b, year) => (year === 2015 ? Buffer.from('x') : b);
    expect((await refreshLandscapeSnapshot({ force: true })).snapshot!.total_cves).toBe(3);
  });

  it('nvd-landscape-AC5 refuses one entry without an end, and reads an entry in pieces', async () => {
    const endless = async function* () {
      yield Buffer.from('{"vulnerabilities":[{"cve":{"id":"');
      while (true) yield Buffer.alloc(5_000_000, 65);
    };
    await expect(readCves(endless(), () => {})).rejects.toThrow('too large');

    const text = JSON.stringify({ vulnerabilities: [{ cve: { id: 'é "}{ \\' } }, { cve: { id: 'second' } }] });
    const bytes = async function* () {
      for (const byte of Buffer.from(text)) yield Buffer.from([byte]);
    };
    const ids: unknown[] = [];
    await readCves(bytes(), (c) => ids.push(c.id));
    expect(ids).toEqual(['é "}{ \\', 'second']);
  });
});

describe('on the page', () => {
  const get = async () => (await (await landscapeGet(new NextRequest('http://localhost:3000/api/charts/landscape'))).json()) as LandscapeApiResponse;

  it('nvd-landscape-AC6 says that it is counting and then has the numbers', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (u: string) => {
      await gate;
      return answer(u);
    });
    nvd!.files[2026] = [cve('2026-01-01')];
    const waiting = get();
    await vi.advanceTimersByTimeAsync(1000);
    const first = await waiting;
    expect(first).toMatchObject({ available: false, status: 'loading' });
    const html = renderToStaticMarkup(
      React.createElement(GlobalLandscapeSection, {
        response: first, loading: false, refreshing: false, state: {} as never,
        onStateChange: () => {}, onRefresh: () => {}, onEnlarge: () => {}, onFilterQuery: () => {},
      })
    );
    expect(html).toContain('Counting all CVEs of the NVD');
    release();
    await refreshLandscapeSnapshot();
    expect(await get()).toMatchObject({ available: true, status: 'ready', snapshot: { total_cves: 1 } });
    expect(codeOnly('src/components/terminal/ChartsObservatoryView.tsx')).toMatch(/prev \? \{ \.\.\.prev \}[\s\S]*status !== 'loading'[\s\S]*setTimeout/);
  });

  it('nvd-landscape-AC7 asks only the NVD, and FEEDS shows it in place of the old source', async () => {
    await count({ 2026: [cve('2026-01-01')] });
    expect(urls.every((u) => u.startsWith('https://nvd.nist.gov/'))).toBe(true);
    const sources = fs.readdirSync('src', { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f));
    for (const file of sources) expect(fs.readFileSync(path.join('src', file), 'utf8'), file).not.toMatch(/cvetower\.com|cvetower-/i);

    upsertFeedStatus({
      source_id: 'cvetower', source_name: 'CVETOWER (landscape charts)', source_type: 'charts', status: 'error', items_fetched: 0, duration_ms: 1,
      error_message: 'x', last_attempt_at: new Date(NOW - 40 * DAY).toISOString(), last_success_at: null,
    });
    const dashboard = async () => (await (await dashboardGet()).json()) as DashboardPayload;
    const { feeds, health } = await dashboard();
    expect(feeds.map((f) => f.source_id)).not.toContain('cvetower');
    expect(health!.stopped_feeds).toEqual([]);
    expect(feeds.find((f) => f.source_id === 'nvd-landscape')).toMatchObject({ newest_at: '2026-12-26T08:00:00.000Z', warning: null });
    setMeta('feed_newest', JSON.stringify({ 'nvd-landscape': new Date(NOW - 3 * DAY - MIN).toISOString() }));
    expect((await dashboard()).health!.stopped_feeds).toEqual(['NVD yearly files (landscape charts)']);
  });

  it('nvd-landscape-AC8 other work goes on during the count', async () => {
    // The most entries that are read before another request gets its turn.
    let inOneGo = 0;
    let most = 0;
    const parse = JSON.parse;
    vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (String(text).startsWith('{"cve"')) most = Math.max(most, ++inOneGo);
      return parse(text, reviver);
    });
    const tick = () => {
      inOneGo = 0;
      timer = setImmediate(tick);
    };
    let timer = setImmediate(tick);
    await count({ 2026: Array.from({ length: 20_000 }, () => cve('2026-01-01')) });
    clearImmediate(timer);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThan(5000);
  });
});
