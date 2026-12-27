/** fresh-data AC1-AC6: the pace, conditional requests and the CVE list. */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectiveIntervals } from '../scripts/sync-daemon.mjs';
import { POST } from '@/app/api/sync/route';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { getDb } from '@/lib/db/client';
import { getItemById, upsertIntelItems } from '@/lib/db/repository';
import { runSync } from '@/lib/ingest/orchestrator';
import { parseNvdResponse } from '@/lib/ingest/nvd-cve';
import { getActiveRssFeeds } from '@/lib/sources/global-feeds';
import {
  REAL_RECORD,
  DELTA, MIN, NOW, ago, calls, change, cveIds, feed, isNvdCheck, kevEntry, nvd, page, record, rss, setRoute, setUp,
  settle, tearDown, type Doc,
} from './fresh-data.helpers';

beforeEach(() => setUp());
afterEach(tearDown);

const config = () => loadSectorConfig();
const feeds = () => getActiveRssFeeds(config().profile);
const post = async (body: Doc) =>
  settle(POST(new NextRequest('http://localhost/api/sync', { method: 'POST', body: JSON.stringify(body) })));
const times = (match: (url: string) => boolean) => calls.filter((c) => match(c.url)).map((c) => c.at);
const is = (part: string) => (url: string) => url.includes(part);
const store = (...list: ReturnType<typeof nvd>[]) =>
  upsertIntelItems(parseNvdResponse({ vulnerabilities: list }), config().profile, config().configHash);
const records = () => calls.filter((c) => /\/cves\/\d{4}\//.test(c.url));
const serve = (list: Doc, byId: Doc = {}) =>
  setRoute((url) => {
    if (url === DELTA) return list;
    const id = /\/(CVE-\d{4}-\d+)\.json$/.exec(url)?.[1];
    if (id) return byId[id] ?? record(id);
    return undefined;
  });

describe('pace', () => {
  it.each([
    ['absent', '', '', 15, 30],
    ['at 15 and 30', '15', '30', 15, 30],
    ['at 60 and 60', '60', '60', 60, 60],
  ])('fresh-data-AC1 with the settings %s every source keeps its pace, and F8 asks all at once', async (_n, r, v, rssMin, vulnMin) => {
    vi.stubEnv('SYNC_INTERVAL_RSS_MINUTES', r);
    vi.stubEnv('SYNC_INTERVAL_VULN_MINUTES', v);
    const env = effectiveIntervals();
    const intervals = { rss: env.rssIntervalMin, vuln: env.vulnIntervalMin };
    store(nvd('CVE-2026-9001', ago(60 * MIN), 9.8));
    await post({ scope: 'all' }); // the daemon's first, unscheduled post
    for (let tick = 1; tick <= 24; tick++) {
      await vi.advanceTimersByTimeAsync(NOW + tick * 5 * MIN - Date.now());
      for (const scope of ['rss', 'vuln', ...((tick * 5) % intervals.vuln === 0 ? ['dark'] : [])])
        await post({ scope, scheduled: true, intervals });
    }
    const gaps = (match: (url: string) => boolean) => {
      // Requests of one run (several catalogs or pages) count once.
      const at = times(match).filter((t, i, all) => i === 0 || t - all[i - 1] > MIN);
      return { count: at.length, gaps: [...new Set(at.slice(1).map((t, i) => Math.round((t - at[i]) / MIN)))] };
    };
    const every = (minutes: number) => ({ count: 120 / minutes + 1, gaps: [minutes] });

    const fast = [DELTA, 'known_exploited', ...feeds().filter((f) => !['research', 'advisory'].includes(f.category)).map((f) => f.url)];
    const research = feeds().filter((f) => f.category === 'research').map((f) => f.url);
    const slowFeeds = feeds().filter((f) => f.category === 'advisory').map((f) => f.url);
    expect(fast.length).toBeGreaterThan(4);
    expect(research.length).toBeGreaterThan(0);
    for (const url of fast) expect([url, gaps(is(url))]).toEqual([url, every(5)]);
    for (const url of research) expect([url, gaps((u) => u === url)]).toEqual([url, every(rssMin)]);
    for (const url of slowFeeds) expect([url, gaps((u) => u === url)]).toEqual([url, every(vulnMin)]);
    for (const [name, match] of [
      ['nvd', isNvdCheck],
      ['ghsa', is('api.github.com/advisories')],
      ['epss', is('api.first.org')],
      ['deepdark', is('deepdarkCTI')],
      ['ransomware', is('ransomware.live')],
    ] as const) expect([name, gaps(match)]).toEqual([name, every(vulnMin)]);

    calls.length = 0;
    await post({ scope: 'all' });
    for (const part of [...fast, ...research, ...slowFeeds, 'api.github.com', 'api.first.org', 'deepdarkCTI', 'ransomware.live'])
      expect(times(is(part)).length).toBeGreaterThan(0);
    expect(times(isNvdCheck)).toHaveLength(1);
  }, 60_000);

  it('fresh-data-AC1 the daemon schedules rss and vuln every 5 minutes, and AC2 never queues a scope twice', async () => {
    vi.useRealTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-daemon-'));
    const stub = path.join(dir, 'stub.mjs');
    const log = path.join(dir, 'log.json');
    fs.writeFileSync(
      stub,
      `import fs from 'node:fs';
      const posts = [], periods = []; let active = 0, most = 0;
      globalThis.setInterval = (fn, ms) => { periods.push(ms);
        // Due six times over while the first post is still being answered.
        for (let i = 0; i < 6; i++) setTimeout(fn, 5 + i * 10);
        return 0; };
      globalThis.fetch = async (url, init) => {
        if (!init) return { ok: true };
        posts.push(JSON.parse(init.body)); most = Math.max(most, ++active);
        await new Promise((r) => setTimeout(r, posts.length > 1 ? 150 : 1));
        active--;
        return { ok: true, text: async () => '{"sources":[]}' };
      };
      process.on('exit', () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ posts, periods, most })));`
    );
    await promisify(execFile)(process.execPath, ['--import', stub, path.resolve('scripts/sync-daemon.mjs')], {
      env: { PATH: process.env.PATH, TMPDIR: dir, SYNC_INTERVAL_RSS_MINUTES: '60', SYNC_INTERVAL_VULN_MINUTES: '60' } as unknown as NodeJS.ProcessEnv,
      timeout: 15_000,
    });
    const { posts, periods, most } = JSON.parse(fs.readFileSync(log, 'utf8'));
    fs.rmSync(dir, { recursive: true, force: true });
    expect(periods).toEqual([5 * MIN, 60 * MIN]);
    expect(most).toBe(1);
    expect(posts[0]).toEqual({ scope: 'all' });
    for (const scope of ['rss', 'vuln', 'dark']) {
      const mine = posts.filter((p: Doc) => p.scope === scope);
      expect(mine.length).toBeGreaterThanOrEqual(1);
      expect(mine.length).toBeLessThanOrEqual(2); // one running, one waiting
      expect(mine[0]).toEqual({ scope, scheduled: true, intervals: { rss: 60, vuln: 60 } });
    }
  }, 20_000);

  it('fresh-data-AC2 a source that never answers ends at its limit; the rest is stored and later runs continue', async () => {
    const dead = feeds().find((f) => f.category === 'news')!;
    setRoute((url) => (url === dead.url ? new Promise<string>(() => {}) : undefined));
    const opts = { scheduled: true, intervals: { rss: 15, vuln: 30 } };
    const runs = [runSync('rss', opts), runSync('rss', opts), runSync('rss', opts)];
    const started = Date.now();
    const [first, ...others] = await settle(Promise.all(runs));
    expect(Date.now() - started).toBeLessThanOrEqual(15_000);
    for (const other of others) expect(other).toBe(first); // no second run of the same scope
    expect(calls.filter((c) => c.url === dead.url)).toHaveLength(1);
    expect(first.sources.filter((s) => !s.ok).map((s) => s.source_id)).toEqual([dead.id]);
    const stored = getDb().prepare('SELECT COUNT(DISTINCT source_id) AS n FROM intel_items').get()!.n;
    expect(stored).toBe(first.sources.filter((s) => s.ok && s.items > 0).length);
    expect(Number(stored)).toBeGreaterThan(first.sources.length / 2);
    expect(feed(dead.id)?.status).toBe('error');

    setRoute(() => undefined);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    await settle(runSync('rss', opts));
    expect(feed(dead.id)?.status).toBe('ok');
  });

  it('fresh-data-AC2 two different scopes never sync at the same time', async () => {
    const dead = feeds().find((f) => f.category === 'news')!;
    setRoute((url) => (url === dead.url ? new Promise<string>(() => {}) : undefined));
    await settle(Promise.all([runSync('rss'), runSync('vuln')]));
    const rssStart = times((u) => u === dead.url)[0];
    expect(times(is('known_exploited'))[0]).toBeGreaterThanOrEqual(rssStart + 14_000);
  });
});

describe('conditional requests', () => {
  const TAG = { etag: '"v1"', 'last-modified': 'Fri, 25 Dec 2026 10:00:00 GMT' };
  const news = () => feeds().find((f) => f.category === 'news')!;
  const KEV = 'known_exploited';
  const conditional = (url: string, init: RequestInit) => {
    const h = init.headers as Record<string, string>;
    const body = url.includes(KEV)
      ? JSON.stringify({ vulnerabilities: [kevEntry('CVE-2026-9000', '2026-12-20')] })
      : url === news().url
        ? rss('Zzz one story')
        : null;
    if (body === null) return undefined;
    return h['If-None-Match'] === TAG.etag ? new Response(null, { status: 304 }) : new Response(body, { headers: TAG });
  };
  const scheduled = async () => {
    await vi.advanceTimersByTimeAsync(5 * MIN);
    for (const scope of ['rss', 'vuln'] as const)
      await settle(runSync(scope, { scheduled: true, intervals: { rss: 15, vuln: 30 } }));
  };
  const sent = (match: (url: string) => boolean) => {
    const h = calls.filter((c) => match(c.url)).at(-1)!.headers;
    return [h['If-None-Match'], h['If-Modified-Since']];
  };
  const full = [undefined, undefined];
  const both = [TAG.etag, TAG['last-modified']];

  it('fresh-data-AC3 sends the condition, counts 304 as a success that keeps the items, and F8 asks in full', async () => {
    setRoute(conditional);
    await scheduled();
    expect(sent(is(KEV))).toEqual(full);
    const stored = cveIds();
    const before = { kev: feed('cisa-kev')!, news: feed(news().id)! };
    await scheduled();
    expect(sent(is(KEV))).toEqual(both);
    expect(sent((u) => u === news().url)).toEqual(both);
    for (const [id, was] of [['cisa-kev', before.kev], [news().id, before.news]] as const) {
      expect(feed(id)).toMatchObject({ status: 'ok', items_fetched: was.items_fetched });
      expect(feed(id)!.last_success_at > was.last_success_at).toBe(true);
    }
    expect(cveIds()).toEqual(stored);
    await settle(runSync('all'));
    expect(sent(is(KEV))).toEqual(full);
    expect(sent((u) => u === news().url)).toEqual(full);
  });

  it('fresh-data-AC3 a server that ignores the condition still works', async () => {
    let version = 0;
    setRoute((url) => (url === news().url ? new Response(rss(`Zzz version ${++version}`), { headers: TAG }) : undefined));
    await scheduled();
    await scheduled();
    expect(sent((u) => u === news().url)).toEqual(both);
    expect(feed(news().id)!.status).toBe('ok');
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM intel_items WHERE source_id = ?').get(news().id)!.n).toBe(2);
  });

  it('fresh-data-AC3 after items that could not be stored, the next check asks for the full file', async () => {
    setRoute(conditional);
    getDb().exec("CREATE TRIGGER no_store BEFORE INSERT ON intel_items BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await scheduled().catch(() => {});
    expect(feed('cisa-kev')!.status).toBe('error');
    expect(feed(news().id)!.status).toBe('error');
    getDb().exec('DROP TRIGGER no_store');
    await vi.advanceTimersByTimeAsync(30 * MIN);
    await scheduled();
    expect(sent(is(KEV))).toEqual(full);
    expect(sent((u) => u === news().url)).toEqual(full);
    expect(cveIds()).toContain('CVE-2026-9000');
  });
});

describe('CVE list', () => {
  it('fresh-data-AC4 stores a new CVE with its fields, and fetches a changed one only if stored', async () => {
    store(nvd('CVE-2026-2000', ago(3 * 24 * 60 * MIN)));
    const real = REAL_RECORD;
    serve(
      {
        new: [change('CVE-2026-105084'), change('CVE-2026-1001')],
        updated: [change('CVE-2026-2000'), change('CVE-2026-3000')],
      },
      { 'CVE-2026-105084': real, 'CVE-2026-2000': record('CVE-2026-2000', { score: 7.5 }) }
    );
    await settle(runSync('vuln'));
    expect(records().map((c) => c.url.split('/').at(-1)).sort()).toEqual(
      ['CVE-2026-1001.json', 'CVE-2026-105084.json', 'CVE-2026-2000.json']
    );
    expect(records().find((c) => c.url.includes('105084'))!.url).toBe(
      'https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/2026/105xxx/CVE-2026-105084.json'
    );
    const item = getItemById('CVE-2026-105084')!;
    expect(item.published_at).toBe(real.cveMetadata.datePublished);
    expect(item.cvss_score).toBe(9.1);
    expect(item.summary).toContain('translate5');
    expect(item.vendors).toContain('MittagQI');
    expect(item.products).toContain('translate5');
    expect(getItemById('CVE-2026-1001')).toMatchObject({ cvss_score: null, title: 'Flaw CVE-2026-1001' });
    expect(getItemById('CVE-2026-2000')!.cvss_score).toBe(7.5);
    expect(getItemById('CVE-2026-3000')).toBeNull();

    calls.length = 0;
    await settle(runSync('vuln')); // the same list content
    expect(records()).toEqual([]);
    expect(feed('cve-list')!.status).toBe('ok');
  });

  it('fresh-data-AC4 does not store a rejected or undated record, and never dates one today', async () => {
    serve(
      { new: ['1001', '1002', '1003', '1004'].map((n) => change(`CVE-2026-${n}`)), updated: [] },
      {
        'CVE-2026-1001': record('CVE-2026-1001', { state: 'REJECTED' }),
        'CVE-2026-1002': record('CVE-2026-1002', { published: undefined }),
        'CVE-2026-1003': record('CVE-2026-1003', { published: 'last Tuesday' }),
      }
    );
    await settle(runSync('vuln'));
    expect(cveIds().filter((i) => i < 'CVE-2026-9000')).toEqual(['CVE-2026-1004']);
  });

  it('fresh-data-AC5 requests only addresses built from valid ids, skips bad entries and keeps text plain', async () => {
    const evil = 'https://evil.test/steal.json';
    serve(
      {
        new: [
          change('CVE-2026-1001', ago(MIN), { githubLink: evil, cveOrgLink: evil }),
          change('CVE-2026-../../x'),
          change('../CVE-2026-1002'),
          change('CVE-2026-1003/../../secret'),
          change('CVE-26-1'),
          { cveId: 12345 },
          null,
          change('CVE-2026-1004'),
          change('CVE-2026-1005'),
          change('CVE-2026-1006'),
          change('CVE-2026-1007'),
          change('CVE-2026-1008'),
        ],
        updated: 'nonsense',
      },
      {
        'CVE-2026-1004': record('CVE-2026-6666'),
        'CVE-2026-1005': '<html>not json',
        'CVE-2026-1006': new Response(null, { status: 302, headers: { location: evil } }),
        'CVE-2026-1007': JSON.stringify(record('CVE-2026-1007')) + ' '.repeat(1_000_001),
        'CVE-2026-1008': record('CVE-2026-1008', { title: '<script>alert(1)</script>' }),
      }
    );
    await settle(runSync('vuln'));
    expect(records().map((c) => c.url.split('/').at(-1)!.replace('.json', '')).sort()).toEqual(
      ['1001', '1004', '1005', '1006', '1007', '1008'].map((n) => `CVE-2026-${n}`)
    );
    for (const c of records()) {
      expect(c.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/CVEProject\/cvelistV5\/main\/cves\/2026\/1xxx\/CVE-2026-\d+\.json$/);
      expect(c.init.redirect).toBe('error');
    }
    expect(calls.find((c) => c.url === DELTA)!.init.redirect).toBe('error');
    expect(calls.some((c) => c.url.includes('evil.test'))).toBe(false);
    expect(cveIds().filter((i) => i < 'CVE-2026-9000')).toEqual(['CVE-2026-1001', 'CVE-2026-1008']);
    const item = getItemById('CVE-2026-1008')!;
    expect(item.title).toBe('<script>alert(1)</script>');
    const html = renderToStaticMarkup(
      React.createElement(VulnMonitorPane, {
        vulns: [item], advisories: [], selectedId: null, isMaximized: false,
        onToggleMaximize: () => {}, onSelectItem: () => {},
      })
    );
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it.each([
    ['invalid JSON', () => '{"new":['],
    ['not a change list', () => '{"hello":1}'],
    ['over its size limit', () => JSON.stringify({ new: [change('CVE-2026-1001')], updated: [] }) + ' '.repeat(5_000_001)],
    ['a redirect', () => new Response(null, { status: 301, headers: { location: 'https://evil.test/' } })],
    ['never answered', () => new Promise<string>(() => {})],
  ])('fresh-data-AC5 a list that is %s is shown as failing', async (_n, reply) => {
    setRoute((url) => (url === DELTA ? reply() : undefined));
    await settle(runSync('vuln'));
    expect(feed('cve-list')).toMatchObject({ status: 'error' });
    expect(feed('cve-list')!.error_message).toBeTruthy();
    expect(records()).toEqual([]);
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => change(`CVE-2026-${20000 + i}`));

  it('fresh-data-AC6 requests at most 60 records, new ones first and 5 at a time', async () => {
    store(...['1001', '1002', '1003'].map((n) => nvd(`CVE-2026-${n}`, ago(3 * 24 * 60 * MIN))));
    let active = 0;
    let most = 0;
    setRoute((url) => {
      if (url === DELTA) return { new: many(200), updated: ['1001', '1002', '1003'].map((n) => change(`CVE-2026-${n}`)) };
      const id = /\/(CVE-\d{4}-\d+)\.json$/.exec(url)?.[1];
      if (!id) return undefined;
      most = Math.max(most, ++active);
      return new Promise<string>((resolve) =>
        setTimeout(() => (active--, resolve(JSON.stringify(record(id)))), 100)
      );
    });
    await settle(runSync('vuln'));
    expect(records()).toHaveLength(60);
    expect(records().every((c) => /CVE-2026-2\d{4}\.json$/.test(c.url))).toBe(true);
    expect(most).toBe(5);

    // The rest arrive with the next NVD check, once the NVD has them.
    await vi.advanceTimersByTimeAsync(31 * MIN);
    setRoute((url) =>
      isNvdCheck(url) ? page(200, many(200).map((c) => nvd(c.cveId, ago(60 * MIN)))) : url === DELTA ? { new: [], updated: [] } : undefined
    );
    await settle(runSync('vuln'));
    expect(cveIds().filter((i) => /-2\d{4}$/.test(i))).toHaveLength(200);
  });

  it('fresh-data-AC6 after a 429 no more records are requested in that run', async () => {
    let n = 0;
    setRoute((url) => {
      if (url === DELTA) return { new: many(200), updated: [] };
      if (!/\/(CVE-\d{4}-\d+)\.json$/.test(url)) return undefined;
      return ++n === 8 ? new Response('slow down', { status: 429 }) : JSON.stringify(record(/(CVE-\d{4}-\d+)\.json/.exec(url)![1]));
    });
    await settle(runSync('vuln'));
    expect(records()).toHaveLength(10); // the 429 came in the second group of 5
    expect(cveIds().filter((i) => /-2\d{4}$/.test(i))).toHaveLength(9);
    expect(feed('cve-list')!.status).toBe('error');
  });
});
