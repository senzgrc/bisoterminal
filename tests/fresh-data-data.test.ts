/** fresh-data AC11-AC14: unscored CVEs, merging, scores, speed and FEEDS. */
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import { buildCvssEpssScatter } from '@/lib/charts';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { buildBisoBriefPrompt, buildSingleItemMemoPrompt, formatItemLine } from '@/lib/brief/prompt-builder';
import { answerLocal } from '@/lib/chat/local';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getDb } from '@/lib/db/client';
import { getAllIntelItems, getItemById, upsertFeedStatus, upsertIntelItems } from '@/lib/db/repository';
import { parseCisaKevCatalog } from '@/lib/ingest/cisa-kev';
import { parseCveRecord } from '@/lib/ingest/cve-list';
import { parseNvdResponse } from '@/lib/ingest/nvd-cve';
import { runSync } from '@/lib/ingest/orchestrator';
import { scoreIntelItem } from '@/lib/scoring/sector-scorer';
import { getActiveRssFeeds } from '@/lib/sources/global-feeds';
import type { RawIntelItem } from '@/lib/types';
import {
  DAY, DELTA, MIN, ago, change, feed, isNvdCheck, kevEntry, nvd, page, record, rss, setRoute, setUp, settle, tearDown,
  type Doc,
} from './fresh-data.helpers';

// Opens the vulnerability list sorted by NEWEST when a test asks for it.
const view = vi.hoisted(() => ({ sort: null as string | null }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const useState = (initial: unknown) => actual.useState(initial === 'PRIORITY' && view.sort ? view.sort : initial);
  return { ...actual, useState, default: { ...actual, useState } };
});

const config = () => loadSectorConfig();
const upsert = (items: RawIntelItem[]) => upsertIntelItems(items, config().profile, config().configHash);
const fromNvd = (...list: ReturnType<typeof nvd>[]) => parseNvdResponse({ vulnerabilities: list });
const pane = (vulns: ReturnType<typeof getAllIntelItems>, newestVulns?: typeof vulns) =>
  renderToStaticMarkup(
    React.createElement(VulnMonitorPane, {
      vulns, newestVulns, advisories: [], selectedId: null, isMaximized: false,
      onToggleMaximize: () => {}, onSelectItem: () => {},
    })
  );
const drawer = (id: string) =>
  renderToStaticMarkup(
    React.createElement(IntelInspectorDrawer, { item: getItemById(id), sectorCode: 'FIN', onClose: () => {} })
  );

describe('unscored CVEs', () => {
  beforeEach(() => setUp());
  afterEach(tearDown);
  const ID = 'CVE-2026-1001';

  it('fresh-data-AC11 says "not scored yet" everywhere and shows no 0, LOW or INFO', () => {
    upsert(fromNvd(nvd(ID, ago(60 * MIN), undefined, { descriptions: [{ lang: 'en', value: 'Microsoft Exchange zero-day' }] })));
    upsert([{ ...fromNvd(nvd(ID, ago(60 * MIN)))[0], epss_score: 0.9 }]);
    const items = getAllIntelItems();
    const item = items[0];
    expect(item.cvss_score).toBeNull();

    const list = pane(items);
    expect(list).toContain('title="not scored yet"');
    expect(list).not.toMatch(/>(INFO|LOW|0\.0)</);
    const inspector = drawer(ID);
    expect(inspector.match(/not scored yet/g)!.length).toBeGreaterThanOrEqual(2); // severity and CVSS
    expect(inspector).not.toMatch(/>(INFO|LOW)</);

    const brief = generateDeterministicBrief(items, config());
    const text = JSON.stringify(brief);
    expect(text).toContain('not scored yet');
    expect(text).not.toMatch(/CVSS (0|N\/A)|\bINFO\b/);
    for (const prompt of [
      formatItemLine(item),
      buildBisoBriefPrompt(items, config()).split('<untrusted_feed_data>')[1],
      buildSingleItemMemoPrompt(item, config()),
      answerLocal(`what is ${ID}?`, { config: config(), items, brief }).text,
    ]) {
      expect(prompt).toContain('not scored yet');
      expect(prompt).not.toMatch(/Severity:? (INFO|LOW)|CVSS:? ?(0|N\/A)/);
    }
    const chart = buildCvssEpssScatter(items);
    expect(chart.counts).toEqual({ urgent: 0, stealth: 0, highCvssLowEpss: 0, low: 0 });
    expect(chart.unscored).toBe(1);
  });

  it('fresh-data-AC11 a KEV keeps HIGH, and a score replaces the text at the next refresh', () => {
    upsert(parseCisaKevCatalog({ vulnerabilities: [kevEntry('CVE-2026-1002', '2026-12-20')] }));
    expect(getItemById('CVE-2026-1002')!.severity).toBe('HIGH');
    expect(drawer('CVE-2026-1002')).toMatch(/>HIGH</);
    expect(drawer('CVE-2026-1002')).toContain('not scored yet'); // the CVSS figure

    upsert(fromNvd(nvd(ID, ago(60 * MIN))));
    expect(drawer(ID)).toContain('not scored yet');
    upsert(fromNvd(nvd(ID, ago(60 * MIN), 9.8)));
    const vulns = buildDashboardPayload().vulns.filter((i) => i.id === ID);
    expect(vulns[0]).toMatchObject({ cvss_score: 9.8, severity: 'CRITICAL' });
    expect(pane(vulns)).not.toContain('not scored yet');
    expect(drawer(ID)).not.toContain('not scored yet');
  });
});

describe('merging and scores', () => {
  beforeEach(() => setUp());
  afterEach(tearDown);

  it.each([
    ['both scored', 8.1, 9.8, 9.8],
    ['only the CVE list scored', 8.1, undefined, 8.1],
    ['only NVD scored', undefined, 5.0, 5.0],
    ['neither scored', undefined, undefined, null],
  ])('fresh-data-AC12 %s: any order, repeated, gives the same result', (_n, listScore, nvdScore, expected) => {
    const sources = (id: string) => ({
      list: () => parseCveRecord(record(id, { score: listScore, published: '2026-12-22T08:00:00Z', title: 'List title' }), id)!,
      nvd: () => fromNvd(nvd(id, '2026-12-22T09:00:00', nvdScore))[0],
      kev: () => parseCisaKevCatalog({ vulnerabilities: [kevEntry(id, '2026-12-24')] })[0],
    });
    const orders = ['list nvd kev', 'list kev nvd', 'nvd list kev', 'nvd kev list', 'kev list nvd', 'kev nvd list'];
    const results = orders.map((order, n) => {
      const id = `CVE-2026-300${n}`;
      const seen: string[] = [];
      for (let round = 0; round < 3; round++) {
        for (const name of order.split(' ') as Array<keyof ReturnType<typeof sources>>) upsert([sources(id)[name]()]);
        const i = getItemById(id)!;
        seen.push(
          JSON.stringify([i.title, i.published_at, i.cvss_score, i.severity, i.is_kev, i.kev_date_added, i.kev_due_date, i.kev_ransomware_use])
            .replaceAll(id, 'ID')
        );
      }
      expect(new Set(seen).size).toBe(1);
      expect(getItemById(id)!.cvss_score).toBe(expected);
      return seen[0];
    });
    expect([...new Set(results)]).toHaveLength(1);
  });

  it('fresh-data-AC12 a corrected list score counts until the NVD has its own', () => {
    const id = 'CVE-2026-3100';
    const list = (score: number) => parseCveRecord(record(id, { score, published: '2026-12-22T08:00:00Z' }), id)!;
    const fromNvdWith = (score?: number) => fromNvd(nvd(id, '2026-12-22T09:00:00', score))[0];
    const shown = () => [getItemById(id)!.cvss_score, getItemById(id)!.severity];
    upsert([fromNvdWith()]);
    upsert([list(5)]);
    expect(shown()).toEqual([5, 'MEDIUM']);
    upsert([list(9.8)]);
    upsert([parseCisaKevCatalog({ vulnerabilities: [kevEntry(id, '2026-12-24')] })[0]]);
    upsert([fromNvdWith()]);
    expect(getItemById(id)!.cvss_score).toBe(9.8);
    upsert([fromNvdWith(7.1)]);
    upsert([list(5)]);
    expect(getItemById(id)!.cvss_score).toBe(7.1);
  });
  it.each([24, 72])('fresh-data-AC12 a CVE passing %i hours loses its recency points without being sent again', async (h) => {
    const id = 'CVE-2026-1001';
    upsert(fromNvd(nvd(id, ago(h * 60 * MIN - 20 * MIN), 7)));
    const opts = { scheduled: true, intervals: { rss: 15, vuln: 30 } };
    await settle(runSync('vuln', opts));
    const before = getItemById(id)!.biso_priority_score;
    await vi.advanceTimersByTimeAsync(30 * MIN);
    await settle(runSync('vuln', opts));
    const after = getItemById(id)!;
    expect(after.biso_priority_score).toBeLessThan(before);
    expect(after.biso_priority_score).toBe(scoreIntelItem(after, config().profile).biso_priority_score);
  });

  it.each([30, 60])('fresh-data-AC12 with 4,000 CVEs and a %i minute interval each gets its EPSS within 24 hours', async (vuln) => {
    const all = Array.from({ length: 4000 }, (_, i) => `CVE-2026-${10000 + i}`);
    // The newest 100 are unknown to FIRST, so they never leave the front of the queue.
    upsert(fromNvd(...all.map((id, i) => nvd(id, ago(DAY + (i < 100 ? i : 4100 - i) * 1000), 5))));
    const known = new Set(all.slice(100));
    setRoute((url) => {
      if (!url.includes('api.first.org')) return undefined;
      const asked = decodeURIComponent(url.split('cve=')[1]).split(',');
      return { data: asked.filter((c) => known.has(c)).map((cve) => ({ cve, epss: '0.1', percentile: '0.5', date: '2026-12-26' })) };
    });
    const waiting = () =>
      getDb()
        .prepare("SELECT cve_id FROM intel_items WHERE epss_score IS NULL")
        .all()
        .filter((r) => known.has(String(r.cve_id))).length;
    // Only EPSS is due: everything else has just been tried.
    const others = ['cisa-kev', 'cve-list', 'nvd-cve', 'cisa-advisories', 'github-advisories'];
    const start = Date.now();
    while (waiting() > 0 && Date.now() - start < DAY) {
      for (const source_id of others)
        upsertFeedStatus({ source_id, source_name: source_id, source_type: 'x', last_attempt_at: ago(0), last_success_at: ago(0), status: 'ok', items_fetched: 0, duration_ms: 0, error_message: null });
      await settle(runSync('vuln', { scheduled: true, intervals: { rss: 15, vuln } }));
      await vi.advanceTimersByTimeAsync(vuln * MIN);
    }
    expect(waiting()).toBe(0);
  }, 90_000);
});

describe('speed and NEWEST', () => {
  beforeEach(() => setUp(false));
  afterEach(tearDown);
  const bulk = (n: number, offset = 0) =>
    Array.from({ length: n }, (_, i) =>
      nvd(`CVE-2026-${100000 + offset + i}`, ago(2 * DAY + i * MIN), 9.8, {
        descriptions: [{ lang: 'en', value: 'Microsoft Exchange remote code execution actively exploited by ransomware.' }],
      })
    );
  /** The smaller of wall and CPU time, so that test files running alongside do not count. */
  const timed = (work: () => unknown) => {
    const wall = performance.now();
    const cpu = process.cpuUsage();
    work();
    const used = process.cpuUsage(cpu);
    return Math.min(performance.now() - wall, (used.user + used.system) / 1000);
  };

  it('fresh-data-AC13 with 15,000 items the dashboard data takes at most 1 second (median of 5)', { retry: 3, timeout: 60_000 }, () => {
    upsert(fromNvd(...bulk(13_500)));
    upsert(
      Array.from({ length: 1500 }, (_, i): RawIntelItem => ({
        id: `WIRE-${i}`, item_type: 'news', source_id: 'bleepingcomputer', source_name: 'BleepingComputer',
        title: `Ransomware hits insurer ${i}`, summary: 'Claims data breach at a Guidewire customer.', url: '',
        published_at: ago(i * MIN), updated_at: ago(i * MIN), severity: 'INFO', vendors: [], products: [], is_kev: false,
      }))
    );
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM intel_items').get()!.n).toBe(15_000);
    buildDashboardPayload();
    const times = Array.from({ length: 5 }, () => timed(buildDashboardPayload)).sort((a, b) => a - b);
    console.info(`[fresh-data-AC13] dashboard median ${Math.round(times[2])} ms`);
    expect(times[2]).toBeLessThanOrEqual(1000);
  });

  it('fresh-data-AC13 during the first fill with 3,900 CVEs the dashboard answers within 2 seconds', async () => {
    const list = bulk(3900);
    setRoute((url) => {
      if (!isNvdCheck(url)) return undefined;
      const from = Number(new URL(url).searchParams.get('startIndex'));
      return page(list.length, list.slice(from, from + 2000));
    });
    let done = false;
    const sync = runSync('vuln').finally(() => (done = true));
    const waits: number[] = [];
    while (!done) {
      // A request arrives now: it waits for the event loop, then is built.
      waits.push(timed(() => {}));
      const asked = performance.now();
      const cpu = process.cpuUsage();
      await new Promise((r) => setImmediate(r));
      buildDashboardPayload();
      const used = process.cpuUsage(cpu);
      waits.push(Math.min(performance.now() - asked, (used.user + used.system) / 1000));
      await new Promise((r) => setTimeout(r, 5));
    }
    await sync;
    expect(Math.max(...waits)).toBeLessThanOrEqual(2000);
    expect(getAllIntelItems().filter((i) => i.item_type === 'cve').length).toBeGreaterThanOrEqual(3900);
  }, 60_000);

  it('fresh-data-AC13 NEWEST starts with the 60 newest CVEs, low priority too; the priority order is unchanged', () => {
    upsert(fromNvd(...bulk(200)));
    const fresh = Array.from({ length: 60 }, (_, i) => nvd(`CVE-2026-${200000 + i}`, ago((i + 1) * MIN)));
    upsert(fromNvd(...fresh));
    const data = buildDashboardPayload();
    const freshIds = fresh.map((f) => f.cve.id);
    expect(data.vulns).toHaveLength(160);
    expect(data.vulns.some((v) => freshIds.includes(v.id))).toBe(false);
    const priorities = data.vulns.map((v) => v.biso_priority_score);
    expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
    const shown = (html: string) => [...html.matchAll(/truncate">(CVE-\d{4}-\d+)</g)].map((m) => m[1]);
    expect(shown(pane(data.vulns, data.vulns_newest))).toEqual(data.vulns.map((v) => v.id));
    view.sort = 'NEWEST';
    try {
      expect(shown(pane(data.vulns, data.vulns_newest)).slice(0, 60)).toEqual(freshIds);
    } finally {
      view.sort = null;
    }
  });
});

describe('FEEDS', () => {
  beforeEach(() => setUp());
  afterEach(tearDown);
  const feeds = () => getActiveRssFeeds(config().profile);
  const rows = () => new Map(buildDashboardPayload().feeds.map((f) => [f.source_id, f]));
  const status = (source_id: string, successAgo = 0, over: Doc = {}) =>
    upsertFeedStatus({
      source_id, source_name: source_id, source_type: 'x', last_attempt_at: ago(0), last_success_at: ago(successAgo),
      status: 'ok', items_fetched: 1, duration_ms: 1, error_message: null, ...over,
    });
  const html = (data = buildDashboardPayload()) => {
    const noop = () => {};
    return renderToStaticMarkup(
      React.createElement(SectorRadarPane, {
        data, activeTab: 'FEEDS', onSelectTab: noop, isMaximized: false, onToggleMaximize: noop,
        onFilterByVendor: noop, onFilterByRegulator: noop, onFilterByActor: noop, onReloadSector: noop,
        reloadingSector: false, onInspectId: noop, onOpenCharts: noop, onOpenDarkDesk: noop,
      })
    );
  };

  it.each([
    ['cve-list', 5, DAY],
    ['nvd-cve', 30, DAY],
    ['github-advisories', 30, 4 * DAY],
    ['bleepingcomputer', 5, 4 * DAY],
    ['thehackernews', 5, 4 * DAY],
    ['securityweek', 5, 4 * DAY],
    ['darkreading', 5, 4 * DAY],
    ['therecord', 5, 4 * DAY],
    ['ransomware-leaks', 30, 4 * DAY],
    ['cisa-kev', 5, 21 * DAY],
    ['cisa-advisories', 30, 21 * DAY],
    ['first-epss', 30, null],
    ['deepdark-cti', 30, null],
    ['krebs', 15, null],
  ])('fresh-data-AC14 %s warns past 3 intervals of %i minutes plus 5, and past its newest limit', (id, interval, limit) => {
    const newest = (age: number) =>
      getDb()
        .prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('feed_newest', ?)")
        .run(JSON.stringify({ [id]: ago(age) }));
    const late = (3 * interval + 5) * MIN;
    status(id, late - MIN);
    newest((limit ?? 400 * DAY) - MIN);
    expect(rows().get(id)!.warning).toBeNull();
    status(id, late + MIN);
    expect(rows().get(id)!.warning).toMatch(/success/i);
    status(id);
    newest((limit ?? 400 * DAY) + MIN);
    if (limit) expect(rows().get(id)!.warning).toMatch(/newest item/i);
    else expect(rows().get(id)!.warning).toBeNull();
    status(id, 0, { status: 'error', error_message: 'HTTP 500' });
    expect(rows().get(id)!.warning).toContain('HTTP 500');
  });

  it('fresh-data-AC14 quiet blogs, a KEV weekend and a filtered feed without a match give no warning', async () => {
    const quiet = feeds().find((f) => f.category === 'research')!;
    const filtered = feeds().find((f) => f.filter_keywords?.length)!;
    const old = new Date(Date.now() - 90 * DAY).toUTCString();
    setRoute((url) => {
      if (url === quiet.url) return rss('An old post', old);
      if (url === filtered.url) return rss('Gardening tips');
      if (url.includes('known_exploited')) return { vulnerabilities: [kevEntry('CVE-2026-9000', '2026-12-23')] };
      return undefined;
    });
    await settle(runSync('all'));
    for (const id of [quiet.id, filtered.id, 'cisa-kev']) expect([id, rows().get(id)!.warning]).toEqual([id, null]);
    expect(rows().get(filtered.id)!.newest_at).toBeNull();
  });

  it('fresh-data-AC14 future or missing dates do not make a source look fresh', async () => {
    const [undated, future] = feeds().filter((f) => f.category === 'news');
    const stale = new Date(Date.now() - 6 * DAY).toUTCString();
    const ahead = new Date(Date.now() + 6 * DAY).toUTCString();
    let first = true;
    setRoute((url) => {
      if (url === undated.url) return first ? rss('Old', stale) : rss('No date', '');
      if (url === future.url) return first ? rss('Old too', stale) : rss('Tomorrow', ahead);
      if (url.includes('api.github.com')) return [{ ghsa_id: 'GHSA-aaaa', summary: 'no date' }];
      return undefined;
    });
    await settle(runSync('all'));
    first = false;
    await settle(runSync('all'));
    for (const id of [undated.id, future.id]) {
      expect(rows().get(id)!.newest_at).toBe(new Date(Date.parse(stale)).toISOString());
      expect(rows().get(id)!.warning).toMatch(/newest item/i);
    }
    expect(rows().get('github-advisories')!.newest_at).toBeNull();
  });

  it('fresh-data-AC14 each row shows last success and newest age, and a warned source is not counted ok', async () => {
    await settle(runSync('all'));
    const data = buildDashboardPayload();
    const [news] = data.feeds.filter((f) => f.source_id === 'bleepingcomputer');
    expect(news.warning).toBeNull();
    const ok = data.feeds.filter((f) => f.status === 'ok' && !f.warning).length;
    const warned = { ...news, warning: 'Newest item is 9d old', newest_at: null };
    const out = html({ ...data, feeds: [warned] });
    expect(out).toContain('Newest item is 9d old');
    expect(out).toContain('unknown');
    expect(out).toContain('LAST OK');
    expect(out).toContain('NEWEST');
    const count = (list: typeof data.feeds) => /(\d+)\s*\/\s*(\d+)/.exec(html({ ...data, feeds: list }).replace(/<!-- -->/g, ''));
    const some = data.feeds.map((f) => (f.source_id === 'bleepingcomputer' ? warned : f));
    expect(Number(count(some)![1])).toBe(ok - 1);
    expect(Number(count(data.feeds)![1])).toBe(ok);
  });

  it('fresh-data-AC14 EPSS fails only when all its requests fail', async () => {
    upsert(fromNvd(...Array.from({ length: 100 }, (_, i) => nvd(`CVE-2026-${10000 + i}`, ago(DAY), 5))));
    let n = 0;
    setRoute((url) => (url.includes('api.first.org') && ++n === 1 ? new Response('no', { status: 500 }) : undefined));
    await settle(runSync('vuln'));
    expect(feed('first-epss')!.status).toBe('ok');
    setRoute((url) => (url.includes('api.first.org') ? new Response('no', { status: 500 }) : undefined));
    await settle(runSync('vuln'));
    expect(feed('first-epss')!.status).toBe('error');
    expect(rows().get('first-epss')!.warning).toMatch(/fail/i);
  });

  it('fresh-data-AC14 the CVE list shows the newest date of the list, and fails when all its records fail', async () => {
    setRoute((url) => (url === DELTA ? { new: [change('CVE-2026-1001', ago(2 * DAY))], updated: [] } : undefined));
    await settle(runSync('vuln'));
    expect(rows().get('cve-list')!.warning).toMatch(/newest item/i);
    setRoute((url) => {
      if (url === DELTA) return { new: [change('CVE-2026-1002')], updated: [] };
      return url.includes('/cves/') ? new Response('gone', { status: 404 }) : undefined;
    });
    await settle(runSync('vuln'));
    expect(rows().get('cve-list')!.warning).toMatch(/fail/i);
  });
});
