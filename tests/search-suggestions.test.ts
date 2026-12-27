/** Live results, opening a result, speed and security: AC1-AC4, AC14, AC15. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getDb } from '@/lib/db/client';
import { checkRequest } from '@/lib/security/request-guard';
import { CommandList } from '@/components/terminal/CommandList';
import { ACTORS, VENDORS, add, app, closeDb, openDb, post, tick, type Doc } from './search-suggestions.helpers';

vi.mock('react', async (importOriginal) =>
  (await import('./search-suggestions.react')).patchReact(await importOriginal())
);

const ENTER_LINE = 'Enter runs a command or filters the panes by the exact text.';
const found = async (q: string, scope = 'all'): Promise<string[]> => {
  const r = await post({ q, scope });
  expect(r.status).toBe(200);
  return (r.json.results as Doc[]).map((x) => x.id);
};
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000 - 60_000).toISOString();
const listHtml = (a: ReturnType<typeof app>) =>
  renderToStaticMarkup(React.createElement(CommandList, a.bar().find((e) => e.type === CommandList)!.props as never));

describe('live results', () => {
  beforeEach(() => void openDb());
  afterEach(closeDb);

  it('search-suggestions-AC1 groups under headings, at most 3 each, with what a row shows', async () => {
    for (let i = 0; i < 5; i++) {
      add({ id: `CVE-2026-100${i}`, cve_id: `CVE-2026-100${i}`, item_type: 'cve', title: `acme flaw ${i}`, is_kev: 1, cvss_score: 9.8, severity: 'CRITICAL', source_name: 'Nvd Src', published_at: daysAgo(3) });
      add({ title: `acme story ${i}` });
      add({ item_type: 'dark_leak', title: `acme victim ${i}`, dark_country: 'CA' });
    }
    add({ item_type: 'advisory', title: 'acme advisory' });
    const a = app();
    await a.search('acme');
    expect(a.headings()).toEqual(['VENDORS AND ACTORS', 'CVE', 'ADVISORIES', 'NEWS', 'LEAKS']);
    expect(a.model()!.groups.map((g: Doc) => g.rows.length)).toEqual([3, 3, 1, 3, 3]);
    const rows = listHtml(a).split('role="option"').slice(1);
    expect(rows[0]).toMatch(/VENDOR.*Acme Cloud/);
    expect(rows[2]).toMatch(/ACTOR.*Acme Spider/);
    for (const part of ['acme flaw', 'Nvd Src', 'CRITICAL', '>KEV<', 'CVE-2026-100', '3d']) expect(rows[3]).toContain(part);
    const leak = rows[rows.length - 1];
    expect(leak).toContain('>CA<');
    expect(leak).not.toContain('>KEV<');
    expect(rows[6]).not.toContain('>CA<');
  });

  it('search-suggestions-AC1 no empty heading, nothing for a leading slash, 2 characters start it', async () => {
    add({ title: 'ok story' });
    const a = app();
    await a.search('ok');
    expect(a.headings()).toEqual(['NEWS']);
    await a.search('/ok');
    expect(a.rows()).toHaveLength(0);
    expect(a.posted()).toHaveLength(1);
  });

  it.each([
    ['vendor', 'zentr', 'VENDOR:ZENTRIX'],
    ['actor', 'typhoon', 'ACTOR:VOLT TYPHOON'],
  ])('search-suggestions-AC1 choosing a %s opens the GRID with that filter', async (_kind, text, label) => {
    const a = app();
    a.windowKey('F3');
    await a.search(text);
    await a.click(0);
    expect([a.view(), a.filter(), a.listShown()]).toEqual(['GRID', label, false]);
    expect([...VENDORS, ...ACTORS].map((n) => n.toUpperCase())).toContain(label.split(':')[1]);
  });

  it('search-suggestions-AC2 finds matches that no pane has loaded among 10,000 items', async () => {
    getDb().exec('BEGIN');
    for (let i = 0; i < 10_000; i++) add({ biso_priority_score: 50 + (i % 40) });
    const hidden = add({ title: 'needle haystack', biso_priority_score: 0, published_at: '2001-01-01T00:00:00.000Z' });
    getDb().exec('COMMIT');
    const a = app();
    expect((a.wire()!.wire as Doc[]).map((i) => i.id)).not.toContain(hidden);
    await a.search('needle');
    expect(a.model()!.rows.map((r: Doc) => r.item.id)).toEqual([hidden]);
  });

  it.each([
    ['title', { title: 'has Zulu inside' }],
    ['summary', { summary: 'has Zulu inside' }],
    ['id', { id: 'x-zulu-1' }],
    ['CVE id', { cve_id: 'CVE-ZULU' }],
    ['source', { source_name: 'Zulu Times' }],
    ['vendors', { vendors_json: ['Zulu Corp'] }],
    ['matched vendors', { matched_vendors_json: ['Zulu Corp'] }],
    ['tags', { tags_json: ['ZULU'] }],
    ['actors', { matched_actors_json: ['Zulu Bear'] }],
    ['leak group', { item_type: 'dark_leak', dark_group: 'zulugang' }],
  ])('search-suggestions-AC2 searches the %s, ignoring A-Z case', async (_name, fields) => {
    const id = add(fields);
    add({});
    expect(await found('zULu')).toEqual([id]);
  });

  it('search-suggestions-AC2 every word must occur, in any order and in any field', async () => {
    const id = add({ title: 'alpha report', summary: 'about bravo', tags_json: ['charlie'] });
    add({ title: 'alpha bravo only' });
    add({ item_type: 'dark_leak', title: 'leak one', dark_country: 'NZ', id: 'leak-nz' });
    expect(await found('CHARLIE   bravo Alpha')).toEqual([id]);
    expect(await found('alpha delta')).toEqual([]);
    expect(await found('nz leak')).toEqual(['leak-nz']);
  });

  it('search-suggestions-AC2 exact id first, then title matches, then the rest, by priority then newest', async () => {
    const n = (id: string, biso_priority_score: number, day: number, extra: Doc) =>
      add({ id, biso_priority_score, published_at: `2026-11-0${day}T00:00:00.000Z`, ...extra });
    n('rest-high', 99, 9, { summary: 'kappa' });
    n('title-low', 1, 9, { title: 'kappa a' });
    n('title-old', 5, 1, { title: 'kappa b' });
    n('title-new', 5, 2, { title: 'kappa c' });
    expect(await found('kappa')).toEqual(['title-new', 'title-old', 'title-low']);
    getDb().exec("DELETE FROM intel_items WHERE id = 'title-old' OR id = 'title-new'");
    expect(await found('kappa')).toEqual(['title-low', 'rest-high']);
    n('kappa', 0, 1, {});
    expect(await found('KAPPA')).toEqual(['kappa', 'title-low', 'rest-high']);
    const cve = add({ item_type: 'cve', id: 'CVE-2026-7777', cve_id: 'CVE-2026-7777' });
    add({ item_type: 'cve', id: 'CVE-2026-77770', cve_id: 'CVE-2026-77770', title: 'CVE-2026-7777 again', biso_priority_score: 90 });
    expect((await found('cve-2026-7777'))[0]).toBe(cve);
  });

  it.each([
    ['100%', 'at 100% load', 'at 1000 load'],
    ['a_c', 'file a_c here', 'file abc here'],
    ['say"so', 'they say"so loud', 'they say so loud'],
    ["o'neil", "by o'neil today", 'by oneil today'],
    ['c:\\temp', 'path c:\\temp used', 'path c:temp used'],
    ['%%', 'odd %% sign', 'no sign'],
    ['__', 'odd __ sign', 'no sign'],
    ['\\\\', 'odd \\\\ sign', 'one \\ sign'],
    ['""', 'odd "" sign', 'one " sign'],
    ["x'; DROP TABLE intel_items;--", "x'; DROP TABLE intel_items;-- text", 'x drop table'],
  ])('search-suggestions-AC2 %s matches only itself', async (q, hit, miss) => {
    const id = add({ title: hit });
    add({ title: miss, vendors_json: ['Plain', 'List'], tags_json: ['ONE', 'TWO'] });
    expect(await found(q)).toEqual([id]);
  });

  it('search-suggestions-AC2 punctuation matches values in stored lists, not the storage format', async () => {
    const id = add({ vendors_json: ['Say "Hi" \\ Co'] });
    add({ vendors_json: ['One', 'Two'], tags_json: ['THREE'] });
    expect(await found('"hi"')).toEqual([id]);
    expect(await found('Two","')).toEqual([]);
    expect(await found('["')).toEqual([]);
  });

  it.each(['click or tap', 'Enter'])('search-suggestions-AC3 %s opens an unloaded item; text, view and filter stay', async (how) => {
    for (let i = 0; i < 600; i++) add({ biso_priority_score: 80 });
    const id = add({ title: 'omega buried story', biso_priority_score: 0, published_at: '2001-01-01T00:00:00.000Z' });
    const a = app();
    await a.enter('fortinet');
    a.windowKey('F3');
    await a.search('omega');
    const started = Date.now();
    if (how === 'Enter') {
      a.key('ArrowDown');
      await a.enter();
    } else await a.click(0);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(a.inspected()?.id).toBe(id);
    expect([a.listShown(), a.command(), a.view(), a.filter()]).toEqual([false, 'omega', 'WIRE', '"FORTINET"']);
    // /api/cve never answers in this test, so opening did not wait for it.
    expect(a.calls.filter((c) => c.url.startsWith('/api/cve'))).toHaveLength(0);
  });

  it('search-suggestions-AC3 a news row opens itself, not another item about the same CVE', async () => {
    add({ id: 'CVE-2026-5555', item_type: 'cve', cve_id: 'CVE-2026-5555', title: 'the record' });
    const news = add({ title: 'sigma article', cve_id: 'CVE-2026-5555' });
    const a = app();
    await a.search('sigma');
    await a.click(0);
    expect(a.inspected()?.id).toBe(news);
  });

  it('search-suggestions-AC3 an item that is gone is reported and nothing else changes', async () => {
    const id = add({ title: 'vanishing story' });
    const a = app();
    a.windowKey('F3');
    await a.search('vanishing');
    getDb().prepare('DELETE FROM intel_items WHERE id = ?').run(id);
    await a.click(0);
    expect(a.screen()).toMatch(/NO LONGER STORED/i);
    expect([a.inspected(), a.command(), a.view(), a.filter()]).toEqual([null, 'vanishing', 'WIRE', null]);
  });

  it('search-suggestions-AC4 empty bar, one character, too long', async () => {
    const a = app();
    a.type('');
    expect(a.listShown()).toBe(false);
    a.type('a');
    expect(a.notes()).toMatch(/Type 2 or more characters/);
    expect(a.notes()).toContain(ENTER_LINE);
    a.type('a '.repeat(60));
    expect(a.notes()).toMatch(/too long to search/);
    expect(a.notes()).toContain(ENTER_LINE);
    await a.answer(1000);
    expect(a.posted()).toHaveLength(0);
    a.type('x'.repeat(100));
    expect(a.notes()).not.toMatch(/too long/);
  });

  it('search-suggestions-AC4 searching, then nothing stored matches', async () => {
    const a = app();
    a.type('zzzz');
    expect(a.notes()).toMatch(/Searching/);
    expect(a.notes()).toContain(ENTER_LINE);
    await a.answer();
    expect(a.notes()).toMatch(/Nothing stored matches/);
    expect(a.notes()).toContain(ENTER_LINE);
  });

  it.each([
    ['a server error', () => Response.json({ error: 'x' }, { status: 500 })],
    ['a lost connection', () => Promise.reject(new Error('offline'))],
  ])('search-suggestions-AC4 %s says the search failed', async (_n, reply) => {
    const a = app();
    a.net.search = reply as () => Promise<Response>;
    await a.search('zzzz');
    expect(a.notes()).toMatch(/search failed/i);
    expect(a.notes()).toContain(ENTER_LINE);
  });

  it('search-suggestions-AC4 no answer for 5 seconds says the search failed', async () => {
    const a = app();
    a.net.search = () => new Promise<Response>(() => {});
    await a.search('zzzz');
    await a.answer(4900);
    expect(a.notes()).toMatch(/Searching/);
    await a.answer(200);
    expect(a.notes()).toMatch(/search failed/i);
  });

  it.each(['a', 'zz waiting', 'zz none', 'zz error', 'y'.repeat(150)])(
    'search-suggestions-AC4 Enter still filters the panes: %s',
    async (text) => {
      const a = app();
      if (text === 'zz waiting') a.net.search = () => new Promise<Response>(() => {});
      if (text === 'zz error') a.net.search = () => Response.json({}, { status: 500 });
      a.type(text);
      if (text !== 'zz waiting') await a.answer();
      await a.enter();
      expect(a.filter()).toBe(`"${text.toUpperCase()}"`);
      expect(a.listShown()).toBe(false);
    }
  );
});

// ---------------------------------------------------------------- AC14

describe('speed, 10,000 items', () => {
  const words = 'ab ac ad ae af ag ah ai aj ak al am an ao ap aq ar as at au av aw ax ay az ba bc bd be bf bg bh bi';
  beforeAll(() => {
    openDb();
    // Summaries hold every word of the hardest query, so that no row can be skipped early.
    const filler = `${words} acme gateway remote code execution. `.repeat(4);
    getDb().exec('BEGIN');
    for (let i = 0; i < 10_000; i++) {
      add({
        item_type: ['cve', 'advisory', 'news', 'dark_leak'][i % 4],
        title: `Acme gateway flaw ${i} 漏洞 ${'long '.repeat(40)}`,
        summary: filler,
        source_name: 'A Rather Long Source Name Weekly',
        cve_id: `CVE-2026-${10000 + i}`,
        vendors_json: ['Acme', 'Gadget'],
        matched_actors_json: ['LockBit'],
        tags_json: ['RANSOMWARE', 'KEV'],
        is_kev: 1,
        dark_country: 'CA',
        biso_priority_score: i % 100,
      });
    }
    getDb().exec('COMMIT');
  }, 60_000);
  afterAll(closeDb);

  it.each([
    ['common word', 'acme', 'all'],
    ['no match', 'qzxqzxqzx', 'all'],
    ['100 characters without a match', 'q'.repeat(100), 'all'],
    ['100 characters of many matching words', words.slice(0, 98).trim(), 'all'],
    ['punctuation', 'acme " \\ [', 'all'],
    ['country', 'canada', 'leaks'],
    // Measured again when the computer was busy with other tests; the limit stays.
  ])('search-suggestions-AC14 %s: median of 20 at most 150 ms and 10 KB', { retry: 3, timeout: 60_000 }, async (_n, q, scope) => {
    expect(q.length).toBeLessThanOrEqual(100);
    for (let i = 0; i < 3; i++) await post({ q, scope });
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t = performance.now();
      const r = await post({ q, scope });
      times.push(performance.now() - t);
      expect(r.status).toBe(200);
      expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(10 * 1024);
      // A slow case stops early, so that the suite stays quick.
      if (times.length >= 5 && times.every((x) => x > 600)) break;
    }
    times.sort((x, y) => x - y);
    const median = times[Math.floor(times.length / 2)];
    process.stdout.write(`AC14 ${_n}: ${Math.round(median)} ms\n`);
    expect(median).toBeLessThanOrEqual(150);
  });
});

describe('when the app asks', () => {
  beforeEach(() => void openDb());
  afterEach(closeDb);

  it('search-suggestions-AC14 only after 200 ms without typing, and once', async () => {
    const a = app();
    a.type('ab');
    await a.answer(150);
    a.type('abc');
    await a.answer(199);
    expect(a.posted()).toHaveLength(0);
    await a.answer(1);
    expect(a.posted().map((c) => c.body)).toEqual([{ q: 'abc', scope: 'all' }]);
    a.type('abc ');
    await a.answer(1000);
    a.key('Escape');
    a.key('ArrowDown');
    await a.answer(1000);
    expect(a.posted()).toHaveLength(1);
  });

  it.each(['', 'a', ' a ', '/', '/kev', '/cve', '/vendor Acme', '/actor LockBit', '/ask what now', '/note', '/help', '/zzz words'])(
    'search-suggestions-AC14 no request for "%s"',
    async (text) => {
      const a = app();
      a.type(text);
      await a.answer(1000);
      expect(a.posted()).toHaveLength(0);
    }
  );

  it('search-suggestions-AC14 no request for a closed list or during the 60-second refresh', async () => {
    const a = app();
    a.type('abc');
    a.key('Escape');
    await a.answer(1000);
    expect(a.posted()).toHaveLength(0);
    await a.search('abcd');
    await a.answer(61_000);
    await a.answer(61_000);
    expect(a.calls.some((c) => c.url === '/api/dashboard')).toBe(true);
    expect(a.posted()).toHaveLength(1);
  });

  it('search-suggestions-AC14 a new text cancels the old request; a late answer changes and opens nothing', async () => {
    const a = app();
    const release: Array<(r: Response) => void> = [];
    a.net.search = () => new Promise<Response>((r) => release.push(r));
    const reply = (title: string) =>
      Response.json({ results: [{ id: title, cve_id: null, item_type: 'news', title, source_name: 's', severity: null, is_kev: false, published_at: '2026-01-01T00:00:00Z', dark_country: null }] });
    await a.search('first');
    await a.search('second');
    expect(a.posted()[0].signal?.aborted).toBe(true);
    release[1](reply('NEWER'));
    await a.answer(1);
    release[0](reply('OLDER'));
    await a.answer(1);
    expect(a.rowTitles()).toContain('NEWER');
    expect(a.rowTitles()).not.toContain('OLDER');
    await a.search('third');
    a.key('Escape');
    release[2](reply('LATE'));
    await a.answer(1);
    expect(a.listShown()).toBe(false);
  });
});

// ---------------------------------------------------------------- AC15

describe('the route and what it may touch', () => {
  beforeEach(() => void openDb());
  afterEach(closeDb);

  const changes = () => Number(getDb().prepare('SELECT total_changes() AS n').get()!.n);

  it('search-suggestions-AC15 reads only: no write, rescore, outside request or log; row fields only', async () => {
    const id = add({ title: 'secretword story', summary: 'private summary', sector_hash: 'old-settings' });
    const outside = vi.fn();
    vi.stubGlobal('fetch', outside);
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const before = changes();
    const r = await post({ q: 'secretword', scope: 'all' });
    expect((await post({ id })).json.item.id).toBe(id);
    expect((await post({ id: 'nope' })).json.item).toBeNull();
    expect(changes()).toBe(before);
    expect(outside).not.toHaveBeenCalled();
    for (const l of logs) expect(JSON.stringify(l.mock.calls)).not.toContain('secretword');
    expect(Object.keys(r.json.results[0]).sort()).toEqual(
      ['cve_id', 'dark_country', 'id', 'is_kev', 'item_type', 'published_at', 'severity', 'source_name', 'title']
    );
    expect(r.text).not.toContain('private summary');
  });

  it('search-suggestions-AC15 cuts titles to 160 characters and leaves other item types out', async () => {
    add({ title: `wide ${'x'.repeat(400)}` });
    add({ item_type: 'memo', title: 'wide memo' });
    const rows = (await post({ q: 'wide', scope: 'all' })).json.results as Doc[];
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toHaveLength(160);
  });

  it.each([
    ['101 characters', { q: 'a'.repeat(101), scope: 'all' }],
    ['one character', { q: 'a', scope: 'all' }],
    ['unknown field', { q: 'abc', scope: 'all', extra: 1 }],
    ['unknown scope', { q: 'abc', scope: 'notes' }],
    ['number as text', { q: 12, scope: 'all' }],
    ['array as text', { q: ['abc'], scope: 'all' }],
    ['number as id', { id: 5 }],
    ['id with search', { id: 'x', q: 'abc', scope: 'all' }],
    ['null', null],
    ['array', []],
  ])('search-suggestions-AC15 refuses %s', async (_n, body) => {
    const r = await post(body);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });

  it('search-suggestions-AC15 refuses a body that is not JSON; accepts 100 characters', async () => {
    expect((await post('q=abc', true)).status).toBe(400);
    expect((await post({ q: 'a'.repeat(100), scope: 'all' })).status).toBe(200);
  });

  it('search-suggestions-AC15 Host, Origin and content type are checked', () => {
    const check = (h: Record<string, string>, p = '/api/search') => checkRequest('POST', p, new Headers(h))?.status;
    const ok = { host: 'localhost:3000', 'content-type': 'application/json' };
    expect(check(ok)).toBeUndefined();
    expect(check({ ...ok, host: 'evil.test' })).toBe(403);
    expect(check({ ...ok, origin: 'http://evil.test' })).toBe(403);
    expect(check({ ...ok, 'sec-fetch-site': 'cross-site' })).toBe(403);
    for (const p of ['/api/search', '/api/%73earch', '/api/search/']) {
      expect(check({ ...ok, 'content-type': 'text/plain' }, p)).toBe(415);
    }
  });

  it('search-suggestions-AC15 a server error gives a fixed text without details or words', async () => {
    getDb().exec('DROP TABLE intel_items');
    const a = await post({ q: 'secretword', scope: 'all' });
    const b = await post({ q: 'other words', scope: 'kev' });
    expect(a.status).toBe(500);
    expect(a.text).toBe(b.text);
    expect(a.text).not.toMatch(/secretword|intel_items|SQL|table/i);
  });

  it('search-suggestions-AC15 words appear in no address or browser storage, only in the POST body', async () => {
    const stored = vi.fn();
    const storage = { setItem: stored, getItem: () => null, removeItem: stored };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('history', { pushState: stored, replaceState: stored });
    const a = app();
    await a.search('secretword');
    await a.enter();
    await tick();
    expect(a.posted()[0]).toMatchObject({ url: '/api/search', method: 'POST' });
    expect(a.calls.map((c) => c.url).join()).not.toContain('secretword');
    expect(stored).not.toHaveBeenCalled();
  });

  it('search-suggestions-AC15 markup in a title shows as plain characters, and rows hold no links', async () => {
    add({ title: 'evil <script>alert(1)</script>', url: 'https://evil.test/a' });
    add({ title: 'evil <img src=x onerror=alert(1)> http://evil.test', url: 'https://evil.test/b' });
    const a = app();
    await a.search('evil');
    const html = listHtml(a);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img');
    expect(html).not.toMatch(/<script|<img|<a[\s>]|href=/);
    expect(html).not.toContain('https://evil.test/');
  });
});
