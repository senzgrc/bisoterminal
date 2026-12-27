import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewsWirePane } from '@/components/terminal/NewsWirePane';
import { ResearchTab } from '@/components/terminal/ResearchTab';
import { selectMustRead } from '@/lib/brief/must-read';
import { clearSectorConfigCache, loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { resetSingletonDbForTests } from '@/lib/db/client';
import { getAllFeedStatuses, getAllIntelItems, upsertIntelItems } from '@/lib/db/repository';
import { runSync } from '@/lib/ingest/orchestrator';
import { parseRssOrAtomXml } from '@/lib/ingest/rss';
import { filterByPublisher, listPublishers } from '@/lib/research';
import { GLOBAL_CYBER_FEEDS, getActiveRssFeeds, REGULATORY_FEEDS } from '@/lib/sources/global-feeds';
import type { RawIntelItem, ResearchReport, SectorProfile } from '@/lib/types';

const ROOT = path.resolve(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'research');
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

/** The table of research feeds in the spec: id (null if the spec gives only the URL), URL, publisher. */
const SPEC_FEEDS: Array<[string | null, string | null, string]> = [
  ['unit42', 'https://unit42.paloaltonetworks.com/feed/', 'Palo Alto Unit 42'],
  [null, 'https://unit42.paloaltonetworks.com/category/threat-research/feed/', 'Palo Alto Unit 42'],
  ['google-ti', null, 'Google / Mandiant'],
  ['cisco-talos', null, 'Cisco Talos'],
  ['sans-isc', null, 'SANS ISC'],
  ['msrc-blog', null, 'Microsoft'],
  [null, 'https://www.microsoft.com/en-us/security/blog/topic/threat-intelligence/feed/', 'Microsoft'],
  [null, 'https://www.crowdstrike.com/en-us/blog/feed', 'CrowdStrike'],
  [null, 'https://www.sentinelone.com/labs/feed/', 'SentinelLabs'],
  [null, 'https://securelist.com/feed/', 'Kaspersky Securelist'],
  [null, 'https://www.welivesecurity.com/en/rss/feed/', 'ESET WeLiveSecurity'],
  [null, 'https://research.checkpoint.com/feed/', 'Check Point Research'],
  [null, 'https://www.proofpoint.com/us/rss.xml', 'Proofpoint'],
  [null, 'https://www.recordedfuture.com/feed', 'Recorded Future'],
  [null, 'https://thedfirreport.com/feed/', 'The DFIR Report'],
  [null, 'https://www.elastic.co/security-labs/rss/feed.xml', 'Elastic Security Labs'],
  [null, 'https://news.sophos.com/en-us/category/threat-research/feed/', 'Sophos'],
];

const feedById = (id: string) => GLOBAL_CYBER_FEEDS.find((f) => f.id === id)!;
const feedByUrl = (url: string) => GLOBAL_CYBER_FEEDS.find((f) => f.url === url)!;
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, `${name}.xml`), 'utf-8');

/** Fixture file name -> feed URL. */
const FIXTURE_URLS: Record<string, string> = {
  unit42: 'https://unit42.paloaltonetworks.com/feed/',
  'unit42-threat-research': 'https://unit42.paloaltonetworks.com/category/threat-research/feed/',
  'msrc-blog': 'https://www.microsoft.com/en-us/security/blog/feed/',
  'msrc-threat-intel':
    'https://www.microsoft.com/en-us/security/blog/topic/threat-intelligence/feed/',
  crowdstrike: 'https://www.crowdstrike.com/en-us/blog/feed',
  sentinellabs: 'https://www.sentinelone.com/labs/feed/',
  securelist: 'https://securelist.com/feed/',
  welivesecurity: 'https://www.welivesecurity.com/en/rss/feed/',
  'checkpoint-research': 'https://research.checkpoint.com/feed/',
  proofpoint: 'https://www.proofpoint.com/us/rss.xml',
  'recorded-future': 'https://www.recordedfuture.com/feed',
  'dfir-report': 'https://thedfirreport.com/feed/',
  'elastic-security-labs': 'https://www.elastic.co/security-labs/rss/feed.xml',
  'sophos-threat-research': 'https://news.sophos.com/en-us/category/threat-research/feed/',
};

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-tab-'));
  const config = path.join(dir, 'sector.config.yaml');
  fs.copyFileSync(path.join(ROOT, 'sector.config.yaml'), config);
  vi.stubEnv('SECTOR_CONFIG_PATH', config);
  vi.stubEnv('DATA_DIR', path.join(dir, 'data'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  clearSectorConfigCache();
  resetSingletonDbForTests();
});

afterEach(() => {
  resetSingletonDbForTests();
  clearSectorConfigCache();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function store(items: RawIntelItem[]) {
  const config = loadSectorConfig({ forceReload: true });
  upsertIntelItems(items, config.profile, config.configHash);
}

function raw(sourceId: string, id: string, publishedMs: number, extra: Partial<RawIntelItem> = {}): RawIntelItem {
  return {
    id,
    item_type: 'news',
    source_id: sourceId,
    source_name: sourceId,
    title: `Title ${id}`,
    summary: 'Summary.',
    url: `https://example.com/${id}`,
    published_at: iso(publishedMs),
    updated_at: iso(publishedMs),
    severity: 'INFO',
    ...extra,
  };
}

const research = () => buildDashboardPayload({ forceReloadSector: true }).research;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type Entry = { title: string; link?: string; date?: string; description?: string };
function rss(entries: Entry[]): string {
  const items = entries.map(
    (e, i) =>
      `<item><title>${e.title}</title><link>${e.link ?? `https://example.com/a${i}`}</link>` +
      (e.date === undefined ? '' : `<pubDate>${e.date}</pubDate>`) +
      `<description>${e.description ?? ''}</description></item>`
  );
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.join('')}</channel></rss>`;
}
const GOOD_DATE = 'Thu, 24 Dec 2026 10:00:00 +0000';

/** fetch stub: a string is a 200 body, a number a status, 'hang' never answers until aborted. */
function stubFetch(answer: (url: string) => string | number | 'hang') {
  const stats = { inFlight: 0, max: 0, urls: [] as string[] };
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: { signal?: AbortSignal }) => {
      // The regulatory sources are asked beside the feeds, by their own rules (regulatory-watch).
      if (REGULATORY_FEEDS.some((f) => f.url === url)) return Promise.resolve(new Response('', { status: 404 }));
      stats.urls.push(url);
      stats.max = Math.max(stats.max, ++stats.inFlight);
      const result = answer(url);
      return new Promise<Response>((resolve, reject) => {
        if (result === 'hang') {
          init?.signal?.addEventListener('abort', () => {
            stats.inFlight--;
            reject(new DOMException('This operation was aborted', 'AbortError'));
          });
          return;
        }
        setTimeout(() => {
          stats.inFlight--;
          resolve(
            typeof result === 'number'
              ? new Response('', { status: result, statusText: 'Not Found' })
              : new Response(result, { status: 200 })
          );
        }, 1);
      });
    })
  );
  return stats;
}

const fixtureFor = (url: string): string => {
  const name = Object.keys(FIXTURE_URLS).find((n) => FIXTURE_URLS[n] === url);
  return name ? fixture(name) : rss([]);
};

async function sync(limitMs = 20 * 14000) {
  let done = false;
  const running = runSync('rss').finally(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(limitMs);
  expect(done, `sync finished within ${limitMs} ms`).toBe(true);
  const summary = await running;
  vi.setSystemTime(NOW);
  return summary;
}

// ---------------------------------------------------------------- AC1

const profile = (feeds: Partial<SectorProfile['feeds']> = {}): SectorProfile =>
  ({
    feeds: { include_global_feeds: true, sector_rss: [], exclude_feeds: [], ...feeds },
  }) as SectorProfile;

const specMatches = (feeds: ReturnType<typeof getActiveRssFeeds>, [id, url]: (typeof SPEC_FEEDS)[number]) =>
  feeds.filter((f) => (id ? f.id === id : f.url === url));

describe('threat-research-tab feeds', () => {
  it('threat-research-tab-AC1 lists every research feed once with a unique id', () => {
    const feeds = getActiveRssFeeds(profile());
    expect(new Set(feeds.map((f) => f.id)).size).toBe(feeds.length);
    expect(new Set(feeds.map((f) => f.url)).size).toBe(feeds.length);
    for (const spec of SPEC_FEEDS) {
      const found = specMatches(feeds, spec);
      expect(found.length, String(spec[0] ?? spec[1])).toBe(1);
      if (spec[1]) expect(found[0].url).toBe(spec[1]);
      expect(found[0].publisher).toBe(spec[2]);
    }
    expect(feeds.filter((f) => f.publisher)).toHaveLength(SPEC_FEEDS.length);
  });

  it('threat-research-tab-AC1 uses no FeedBurner pvexyqv7v0v address in any shipped sector', () => {
    const shipped = loadSectorConfig({ forceReload: true });
    for (const feed of getActiveRssFeeds(shipped.profile)) expect(feed.url).not.toContain('pvexyqv7v0v');
    expect(fs.readFileSync(path.join(ROOT, 'sector.config.yaml'), 'utf-8')).not.toContain('pvexyqv7v0v');
    expect(JSON.stringify(GLOBAL_CYBER_FEEDS)).not.toContain('pvexyqv7v0v');
  });

  it('threat-research-tab-AC1 exclude_feeds removes any research feed', () => {
    const all = getActiveRssFeeds(profile()).filter((f) => f.publisher);
    for (const feed of all) {
      const left = getActiveRssFeeds(profile({ exclude_feeds: [feed.id] }));
      expect(left.map((f) => f.id)).not.toContain(feed.id);
      expect(left.filter((f) => f.publisher)).toHaveLength(all.length - 1);
    }
    const none = getActiveRssFeeds(profile({ exclude_feeds: all.map((f) => f.id.toUpperCase()) }));
    expect(none.filter((f) => f.publisher)).toEqual([]);
  });

  it('threat-research-tab-AC1 has no research feed when include_global_feeds is false', () => {
    const own = { id: 'own', name: 'Own', url: 'https://example.com/feed', category: 'sector-news' as const };
    const feeds = getActiveRssFeeds(profile({ include_global_feeds: false, sector_rss: [own] }));
    expect(feeds.map((f) => f.id)).toEqual(['own']);
  });
});

// ---------------------------------------------------------------- AC2

describe('threat-research-tab research list', () => {
  it('threat-research-tab-AC2 keeps the 90 day window with limits, sorted, past 120 newer wire items', () => {
    const noise = Array.from({ length: 140 }, (_, i) =>
      raw(i % 2 ? 'krebs' : 'insurance-journal-cyber', `NOISE-${String(i).padStart(3, '0')}`, NOW - i * 60_000)
    );
    store([
      ...noise,
      raw('cisco-talos', 'R-old-limit', NOW - 90 * DAY),
      raw('cisco-talos', 'R-too-old', NOW - 90 * DAY - 1),
      raw('sans-isc', 'R-future-limit', NOW + DAY),
      raw('sans-isc', 'R-too-future', NOW + DAY + 1),
      raw('google-ti', 'R-tie-b', NOW - 40 * DAY),
      raw('msrc-blog', 'R-tie-a', NOW - 40 * DAY),
      raw('google-ti', 'R-mid', NOW - 30 * DAY),
    ]);
    const payload = buildDashboardPayload({ forceReloadSector: true });
    expect(payload.research.map((r) => r.id)).toEqual([
      'R-future-limit',
      'R-mid',
      'R-tie-a',
      'R-tie-b',
      'R-old-limit',
    ]);
    const expectedWire = getAllIntelItems()
      .filter((i) => i.item_type === 'news')
      .sort((a, b) => b.published_at.localeCompare(a.published_at))
      .slice(0, 120)
      .map((i) => i.id);
    expect(payload.wire.map((i) => i.id)).toEqual(expectedWire);
    expect(payload.wire).toHaveLength(120);
  });

  it('threat-research-tab-AC2 holds the 30 newest per publisher, counting both of its feeds', () => {
    const unit = Array.from({ length: 40 }, (_, i) =>
      raw(i % 2 ? 'unit42' : 'unit42-threat-research', `U-${String(i).padStart(2, '0')}`, NOW - (i + 1) * HOUR)
    );
    const talos = Array.from({ length: 31 }, (_, i) =>
      raw('cisco-talos', `T-${String(i).padStart(2, '0')}`, NOW - (i + 1) * DAY)
    );
    store([...unit, ...talos, raw('krebs', 'K', NOW), raw('bleepingcomputer', 'B', NOW)]);
    const list = research();
    const ids = (publisher: string) => list.filter((r) => r.publisher === publisher).map((r) => r.id);
    expect(ids('Palo Alto Unit 42')).toEqual(unit.slice(0, 30).map((r) => r.id));
    expect(ids('Cisco Talos')).toEqual(talos.slice(0, 30).map((r) => r.id));
    expect(list).toHaveLength(60);
  });

  it('threat-research-tab-AC2 stores the newest entries of a feed longer than 50, in any order', () => {
    const entries = Array.from({ length: 335 }, (_, i) => ({
      title: `Entry ${i}`,
      link: `https://example.com/e${i}`,
      date: new Date(NOW - (335 - i) * HOUR).toUTCString(),
    }));
    const items = parseRssOrAtomXml(rss(entries), feedById('elastic-security-labs'), 25);
    expect(items.map((i) => i.title)).toEqual(
      Array.from({ length: 25 }, (_, i) => `Entry ${334 - i}`)
    );
  });

  // ------------------------------------------------------------ AC3

  it('threat-research-tab-AC3 marks NEW up to exactly 48 hours', () => {
    store([
      raw('cisco-talos', 'exact', NOW - 48 * HOUR),
      raw('cisco-talos', 'past', NOW - 48 * HOUR - 1),
      raw('cisco-talos', 'recent', NOW - HOUR),
    ]);
    expect(Object.fromEntries(research().map((r) => [r.id, r.is_new]))).toEqual({
      exact: true,
      past: false,
      recent: true,
    });
  });

  it('threat-research-tab-AC3 a later sync with a newer date does not make an article NEW again', async () => {
    let date = new Date(NOW - 10 * DAY).toUTCString();
    stubFetch((url) =>
      url === feedById('cisco-talos').url
        ? rss([{ title: 'Same', link: 'https://example.com/same', date }])
        : rss([])
    );
    await sync();
    date = new Date(NOW - HOUR).toUTCString();
    await sync();
    const list = research();
    expect(list).toHaveLength(1);
    expect(list[0].is_new).toBe(false);
    expect(list[0].published_at).toBe(iso(NOW - 10 * DAY));
  });

  // ------------------------------------------------------------ AC4

  const parse = (name: string) =>
    parseRssOrAtomXml(fixture(name), feedByUrl(FIXTURE_URLS[name]), 25);
  const SHARED = 'https://unit42.paloaltonetworks.com/identity-extortion-cloud-lateral-movement/';
  const MAIN_ONLY = 'https://unit42.paloaltonetworks.com/2026-insights-wrapped/';

  for (const order of [
    ['unit42', 'unit42-threat-research'],
    ['unit42-threat-research', 'unit42'],
  ]) {
    it(`threat-research-tab-AC4 one labelled report for a shared article, stored ${order.join(' then ')}`, () => {
      for (const name of order) store(parse(name));
      const check = () => {
        const list = research();
        const shared = list.filter((r) => r.url === SHARED);
        expect(shared).toHaveLength(1);
        expect(shared[0].publisher).toBe('Palo Alto Unit 42');
        expect(shared[0].threat_research).toBe(true);
        const main = list.filter((r) => r.url === MAIN_ONLY);
        expect(main).toHaveLength(1);
        expect(main[0].threat_research).toBe(false);
        expect(new Set(list.map((r) => r.url)).size).toBe(list.length);
      };
      check();
      store(parse('unit42'));
      check();
    });
  }

  it('threat-research-tab-AC4 an article in both Microsoft feeds is one report, in either order', () => {
    for (const name of ['msrc-threat-intel', 'msrc-blog', 'msrc-threat-intel']) store(parse(name));
    const list = research();
    const links = new Set([...parse('msrc-blog'), ...parse('msrc-threat-intel')].map((i) => i.url));
    expect(list).toHaveLength(links.size);
    expect(links.size).toBeLessThan(parse('msrc-blog').length + parse('msrc-threat-intel').length);
    for (const r of list) {
      expect(r.publisher).toBe('Microsoft');
      expect(r.threat_research).toBe(false);
    }
  });

  it('threat-research-tab-AC4 a publisher with two feeds gets at most 2 must-read entries', () => {
    store(
      ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'].map((w, i) =>
        raw(i % 2 ? 'unit42' : 'unit42-threat-research', w, NOW - HOUR, {
          title: `Ransomware ${w} hits insurance claims processing Guidewire ${w}`,
          summary: 'Ransomware data breach at an insurer. NYDFS 500 reporting. Guidewire zero-day.',
        })
      )
    );
    const items = getAllIntelItems();
    expect(items.every((i) => i.sector_fit_score >= 20)).toBe(true);
    expect(selectMustRead(items, NOW)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- AC5

describe('threat-research-tab dates', () => {
  /** Zone and its offset in December, as Date.getTimezoneOffset gives it. */
  const ZONES: Array<[string, number]> = [
    ['UTC', 0],
    ['America/Los_Angeles', 480],
    ['Europe/Berlin', -60],
    ['Asia/Kolkata', -330],
    ['Pacific/Auckland', -780],
    ['Pacific/Kiritimati', -840],
  ];
  const dec = (day: number, time: string) => `2026-12-${String(day).padStart(2, '0')}T${time}.000Z`;

  /** Dates as given in each fixture, converted to UTC by hand, newest first. */
  const EXPECTED: Record<string, string[]> = {
    'unit42-threat-research': [dec(18, '15:00:21'), dec(15, '15:00:08'), dec(3, '23:00:13'), dec(2, '15:00:42')],
    'msrc-threat-intel': [dec(23, '22:22:29'), dec(23, '03:35:12'), dec(23, '02:43:08'), dec(21, '16:48:41')],
    crowdstrike: [dec(23, '05:00:00'), dec(18, '06:00:00'), dec(15, '06:00:00'), dec(14, '08:00:00')],
    sentinellabs: [dec(16, '14:00:00'), dec(2, '14:00:03'), '2026-11-30T14:00:00.000Z', '2026-11-18T14:00:00.000Z'],
    securelist: [dec(24, '08:00:08'), dec(23, '10:00:34'), dec(22, '08:00:17'), dec(21, '10:00:34')],
    welivesecurity: [dec(22, '09:51:35'), dec(21, '15:07:49'), dec(21, '10:00:00'), dec(18, '10:30:30')],
    'checkpoint-research': [dec(21, '17:23:50'), dec(16, '15:07:30'), dec(14, '15:52:09'), dec(10, '15:38:28')],
    proofpoint: [dec(16, '14:22:48'), dec(14, '13:52:29'), dec(14, '04:14:04'), dec(11, '14:25:27')],
    'recorded-future': [dec(18, '00:00:00'), dec(17, '00:00:00'), dec(16, '00:00:00')],
    'dfir-report': [
      dec(14, '14:44:06'),
      '2026-08-24T14:28:41.000Z',
      '2026-06-29T13:07:17.000Z',
      '2026-05-11T14:05:04.000Z',
    ],
    'elastic-security-labs': [dec(22, '15:20:07'), dec(18, '23:42:23'), dec(17, '16:39:46'), dec(16, '15:30:00')],
    'sophos-threat-research': [dec(22, '00:00:00'), dec(15, '00:00:00'), dec(9, '00:00:00'), dec(9, '00:00:00')],
  };

  for (const [zone, offset] of ZONES) {
    it(`threat-research-tab-AC5 reads feed dates the same with TZ=${zone}`, () => {
      vi.stubEnv('TZ', zone);
      // Proves that the zone change took effect.
      expect(new Date(NOW).getTimezoneOffset()).toBe(offset);
      const items = parseRssOrAtomXml(
        rss([
          { title: 'crowdstrike style', date: 'Dec 23, 2026 00:00:00-0500' },
          { title: 'proofpoint style', date: '16 Dec 2026 14:22:48' },
        ]),
        feedById('proofpoint')
      );
      expect(Object.fromEntries(items.map((i) => [i.title, i.published_at]))).toEqual({
        'crowdstrike style': '2026-12-23T05:00:00.000Z',
        'proofpoint style': '2026-12-16T14:22:48.000Z',
      });
      for (const [name, dates] of Object.entries(EXPECTED)) {
        const parsed = parseRssOrAtomXml(fixture(name), feedByUrl(FIXTURE_URLS[name]), 25);
        expect(parsed.map((i) => i.published_at), name).toEqual(dates);
      }
    });
  }

  // ------------------------------------------------------------ AC6

  const UNREADABLE = [undefined, '', 'soon', 'yesterday', 'Q4 2026', '31/12/2026', '2026-13-45', 'Week 51, 2026'];

  it('threat-research-tab-AC6 skips entries with a missing or unreadable date, keeps the rest', () => {
    const items = parseRssOrAtomXml(
      rss([
        ...UNREADABLE.map((date, i) => ({ title: `bad ${i}`, date })),
        { title: 'good', date: GOOD_DATE },
      ]),
      feedById('cisco-talos')
    );
    expect(items.map((i) => i.title)).toEqual(['good']);
  });

  it('threat-research-tab-AC6 does not invent a date for a placeholder such as "TBD 2026"', () => {
    const items = parseRssOrAtomXml(
      rss([
        { title: 'placeholder', date: 'TBD 2026' },
        { title: 'good', date: GOOD_DATE },
      ]),
      feedById('cisco-talos')
    );
    expect(items.map((i) => i.title)).toEqual(['good']);
  });

  it('threat-research-tab-AC6 reports an error status for a feed with no readable date', async () => {
    const talos = feedById('cisco-talos').url;
    const sans = feedById('sans-isc').url;
    stubFetch((url) => {
      if (url === talos) return rss([{ title: 'a' }, { title: 'b', date: 'soon' }]);
      if (url === sans) return rss([{ title: 'c' }, { title: 'kept', date: GOOD_DATE }]);
      return rss([]);
    });
    await sync();
    const status = Object.fromEntries(getAllFeedStatuses().map((s) => [s.source_id, s]));
    expect(status['cisco-talos'].status).toBe('error');
    expect(status['cisco-talos'].error_message).toMatch(/date/i);
    expect(status['sans-isc'].status).toBe('ok');
    // A feed without entries is not a date problem.
    expect(status['google-ti'].status).toBe('ok');
    expect(getAllIntelItems().map((i) => i.title)).toEqual(['kept']);
  });
});

// ---------------------------------------------------------------- AC7

describe('threat-research-tab summaries', () => {
  function summaryOf(description: string): string {
    store(
      parseRssOrAtomXml(
        rss([{ title: 'T', date: GOOD_DATE, description }]),
        feedById('cisco-talos')
      )
    );
    const list = research();
    expect(list).toHaveLength(1);
    return list[0].summary;
  }

  it('threat-research-tab-AC7 decodes the spec example', () => {
    expect(summaryOf('&lt;p&gt;It&#x2019;s new.&lt;/p&gt;')).toBe('It’s new.');
  });

  it('threat-research-tab-AC7 removes tags and decodes decimal and hex entities in CDATA', () => {
    expect(
      summaryOf('<![CDATA[<p class="x">A &#8220;new&#8221; <strong>loader</strong> &#x26; <a href="https://e.com">RAT</a>.</p>]]>')
    ).toBe('A “new” loader & RAT.');
  });

  it('threat-research-tab-AC7 says so for an empty description', () => {
    expect(summaryOf('')).toBe('No summary in the feed');
  });

  it('threat-research-tab-AC7 says so when only tags and the closing line are left', () => {
    expect(
      summaryOf('<![CDATA[<p></p><p>The post <a href="https://e.com">T</a> appeared first on <a href="https://e.com">Unit 42</a>.</p>]]>')
    ).toBe('No summary in the feed');
  });

  it('threat-research-tab-AC7 drops the closing "appeared first on" line', () => {
    expect(
      summaryOf('<![CDATA[<p>Real text.</p>\n<p>The post <a href="https://e.com">T</a> appeared first on <a href="https://e.com">Unit 42</a>.</p>]]>')
    ).toBe('Real text.');
  });

  it('threat-research-tab-AC7 shows no script or markup from hostile feed text', () => {
    const summary = summaryOf(
      esc('<script>alert("x")</script><style>p{}</style><img src=x onerror=alert(1)><p>Safe words.</p>')
    );
    expect(summary).toBe('Safe words.');
  });

  it('threat-research-tab-AC7 uses content:encoded when the feed has no description', () => {
    store(parseRssOrAtomXml(fixture('recorded-future'), feedById('recorded-future'), 25));
    const report = research().find((r) => r.title.startsWith('HashWhisker'))!;
    expect(report.summary).toMatch(/^Executive Summary Insikt Group identified/);
    expect(report.summary).not.toContain('<');
  });

  it('threat-research-tab-AC7 gives fixture entries without any text the fixed line', () => {
    for (const name of ['crowdstrike', 'proofpoint']) {
      store(parseRssOrAtomXml(fixture(name), feedById(name), 25));
    }
    const list = research();
    expect(list).toHaveLength(8);
    for (const r of list) expect(r.summary).toBe('No summary in the feed');
  });

  it('threat-research-tab-AC7 cleans the double-escaped Sophos text', () => {
    store(parseRssOrAtomXml(fixture('sophos-threat-research'), feedById('sophos-threat-research'), 25));
    const list = research();
    expect(list).toHaveLength(4);
    for (const r of list) expect(r.summary).not.toMatch(/<|>|&lt;|&gt;|&quot;|&amp;|CDATA/);
    expect(list[0].summary).toContain('Sophos X-Ops presents several updates');
  });

  const SENTENCE = 'This sentence describes one part of the intrusion chain in detail. ';

  it('threat-research-tab-AC7 cuts a long text at its last complete sentence', () => {
    const full = SENTENCE.repeat(20).trim();
    const summary = summaryOf(full);
    expect(full.startsWith(summary)).toBe(true);
    expect(summary.length).toBeGreaterThanOrEqual(100);
    expect(summary.length).toBeLessThan(full.length);
    expect(summary.endsWith('detail.')).toBe(true);
  });

  it('threat-research-tab-AC7 cuts at a whole word with three dots when under 100 characters would remain', () => {
    const full = `Short one. ${'intrusion '.repeat(120)}`.trim();
    const summary = summaryOf(full);
    expect(summary.endsWith('...')).toBe(true);
    const head = summary.slice(0, -3);
    expect(full.startsWith(head)).toBe(true);
    expect(full[head.length]).toBe(' ');
    expect(head.length).toBeGreaterThan(100);
  });

  it('threat-research-tab-AC7 does not take the dot of "e.g." for the end of a sentence', () => {
    const complete = SENTENCE.repeat(3).trim();
    const full = `${complete} The operators then abused several signed tools, e.g. ${'rundll32 and '.repeat(60)}more.`;
    expect(summaryOf(full).endsWith('e.g.')).toBe(false);
  });
});

// ---------------------------------------------------------------- AC8

describe('threat-research-tab sync failures', () => {
  it('threat-research-tab-AC8 completes with a 404, a hanging and a non-feed answer, 5 at a time', async () => {
    const notFound = feedById('cisco-talos').url;
    const silent = feedById('sans-isc').url;
    const garbage = feedById('google-ti').url;
    const stats = stubFetch((url) => {
      if (url === notFound) return 404;
      if (url === silent) return 'hang';
      if (url === garbage) return '<html><body>Please enable JavaScript <<< &&&';
      return fixtureFor(url);
    });
    const summary = await sync();
    expect(summary.sources.length).toBe(stats.urls.length);
    expect(stats.max).toBeLessThanOrEqual(5);
    const status = Object.fromEntries(getAllFeedStatuses().map((s) => [s.source_id, s]));
    expect(status['cisco-talos'].status).toBe('error');
    expect(status['cisco-talos'].error_message).toContain('404');
    expect(status['sans-isc'].status).toBe('error');
    expect(status['sans-isc'].error_message).toMatch(/abort|time/i);
    const publishers = listPublishers(research());
    expect(publishers).toEqual(
      expect.arrayContaining(['Palo Alto Unit 42', 'Microsoft', 'CrowdStrike', 'Sophos', 'Proofpoint'])
    );
    expect(publishers).toHaveLength(12);
  });

  it('threat-research-tab-AC8 ends within 14 seconds per group of 5 when no feed answers', async () => {
    const stats = stubFetch(() => 'hang');
    const feeds = getActiveRssFeeds(loadSectorConfig({ forceReload: true }).profile);
    const summary = await sync(Math.ceil(feeds.length / 5) * 14000);
    expect(stats.urls).toHaveLength(feeds.length);
    expect(stats.max).toBe(5);
    expect(summary.sources.every((s) => !s.ok)).toBe(true);
  });
});

// ---------------------------------------------------------------- AC9 and AC10

function tab(reports: ResearchReport[], publisher = 'ALL') {
  return renderToStaticMarkup(
    React.createElement(ResearchTab, {
      reports,
      publishers: listPublishers(reports),
      publisher,
      onPublisherChange: () => {},
      selectedId: null,
      onInspectId: () => {},
    })
  );
}

describe('threat-research-tab hostile text and rendering', () => {
  const titles = [
    '&lt;img src=x onerror=alert(1)&gt;',
    '<![CDATA[<img src=x onerror=alert(1)>]]>',
    '&amp;lt;img src=x onerror=alert(1)&amp;gt;',
    '&#x3c;img src=x onerror=alert(1)&#x3e;',
  ];

  for (const title of titles) {
    it(`threat-research-tab-AC9 renders ${title} as text without a link`, () => {
      store(
        parseRssOrAtomXml(
          rss([{ title, link: 'javascript:alert(1)', date: GOOD_DATE, description: title }]),
          feedById('cisco-talos')
        )
      );
      const list = research();
      for (const r of list) expect(r.url).toBe('');
      const html = tab(list);
      expect(html).not.toContain('<img');
      expect(html).not.toContain('<a ');
      expect(html).not.toContain('href=');
      if (list.length) expect(html).toContain('img src=x');
    });
  }

  it('threat-research-tab-AC9 the escaped title of the criterion reaches the list', () => {
    store(
      parseRssOrAtomXml(
        rss([{ title: titles[0], link: 'javascript:alert(1)', date: GOOD_DATE }]),
        feedById('cisco-talos')
      )
    );
    const list = research();
    expect(list).toHaveLength(1);
    expect(list[0].url).toBe('');
    expect(tab(list)).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('threat-research-tab-AC9 empties other script links and never renders raw HTML', () => {
    const links = ['JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example'];
    store(
      parseRssOrAtomXml(
        rss(links.map((link, i) => ({ title: `t${i}`, link, date: GOOD_DATE }))),
        feedById('cisco-talos')
      )
    );
    const list = research();
    expect(list).toHaveLength(links.length);
    expect(list.map((r) => r.url)).toEqual(links.map(() => ''));
    for (const file of ['ResearchTab.tsx', 'NewsWirePane.tsx']) {
      const source = fs.readFileSync(path.join(ROOT, 'src/components/terminal', file), 'utf-8');
      expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
    }
  });

  // AC10 is manual in the browser; these cover what static rendering can show.
  const report = (o: Partial<ResearchReport>): ResearchReport => ({
    id: 'a',
    cve_id: null,
    title: 'Report title',
    summary: 'Report summary.',
    url: 'https://example.com/report',
    source_name: 'Cisco Talos',
    published_at: iso(NOW - HOUR),
    sector_fit_score: 0,
    vendors: [],
    matched_vendors: [],
    matched_regulations: [],
    matched_actors: [],
    tags: [],
    publisher: 'Cisco Talos',
    is_new: false,
    threat_research: false,
    ...o,
  });

  it('threat-research-tab-AC10 shows the fields, a safe link and a labelled inspect button', () => {
    const html = tab([
      report({ is_new: true, threat_research: true, matched_vendors: ['guidewire'], matched_regulations: ['NYDFS'] }),
    ]);
    for (const text of ['Cisco Talos', 'Report title', 'Report summary.', 'guidewire', 'NYDFS', '>NEW<', 'THREAT RESEARCH', 'FIT 0']) {
      expect(html).toContain(text);
    }
    const link = /<a [^>]*>/.exec(html)![0];
    expect(link).toContain('href="https://example.com/report"');
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(html).toMatch(/<button[^>]*aria-label="[^"]*Report title[^"]*"/);
    const plain = tab([report({})]);
    expect(plain).not.toContain('>NEW<');
    expect(plain).not.toContain('THREAT RESEARCH');
  });

  it('threat-research-tab-AC10 filters by publisher and names the empty state', () => {
    const list = [report({}), report({ id: 'b', publisher: 'Sophos', title: 'Other one' })];
    expect(listPublishers(list)).toEqual(['Cisco Talos', 'Sophos']);
    expect(filterByPublisher(list, 'ALL')).toHaveLength(2);
    expect(filterByPublisher(list, 'Sophos').map((r) => r.id)).toEqual(['b']);
    const html = tab(list, 'Sophos');
    expect(html).toContain('Other one');
    expect(html).not.toContain('Report title');
    expect(html).toMatch(/<option[^>]*>ALL<\/option>/);
    expect(tab([])).toContain('No research reports match this filter.');
  });

  it('threat-research-tab-AC10 pane 02 has a RESEARCH tab that shows the reports', () => {
    const html = renderToStaticMarkup(
      React.createElement(NewsWirePane, {
        wire: [],
        advisories: [],
        research: [report({})],
        researchPublishers: ['Cisco Talos'],
        onInspectId: () => {},
        sectorCode: 'FIN',
        selectedId: null,
        isMaximized: false,
        onToggleMaximize: () => {},
        onSelectItem: () => {},
        initialFilter: 'RESEARCH',
      })
    );
    expect(html).toMatch(/>RESEARCH<\/button>/);
    expect(html).toContain('Report title');
    expect(html).toContain('1 REPORTS');
  });
});

// ---------------------------------------------------------------- Review round 1 regressions

describe('threat-research-tab review round 1', () => {
  const icsFeed = {
    id: 'cisa-ics-advisories',
    name: 'CISA ICS Advisories',
    url: 'https://www.cisa.gov/cybersecurity-advisories/ics-advisories.xml',
    category: 'advisory' as const,
  };

  const DATE_CASES: Array<[string, string]> = [
    ['Thu, 17 Dec 26 12:00:00 +0000', '2026-12-17T12:00:00.000Z'],
    ['Thu, Dec 17, 2026 12:00:00 +0000', '2026-12-17T12:00:00.000Z'],
    ['Thursday, December 17, 2026 07:00:00 -0500', '2026-12-17T12:00:00.000Z'],
  ];

  for (const [date, expected] of DATE_CASES) {
    it(`threat-research-tab-AC5 reads "${date}" in research and other feeds`, () => {
      for (const feed of [feedById('cisco-talos'), icsFeed]) {
        const items = parseRssOrAtomXml(rss([{ title: 'T', date }]), feed);
        expect(items.map((i) => [i.published_at, i.updated_at]), feed.id).toEqual([[expected, expected]]);
      }
    });
  }

  it('threat-research-tab-AC5 a non-research feed keeps dates it accepted before this ticket', () => {
    // Month first without a comma: not a strict form, but Date.parse always read it.
    const items = parseRssOrAtomXml(
      rss([{ title: 'T', date: 'December 17 2026 12:00:00 GMT' }]),
      icsFeed
    );
    expect(items.map((i) => i.published_at)).toEqual(['2026-12-17T12:00:00.000Z']);
  });

  it('threat-research-tab-AC5 still skips "TBD 2026" in a research feed next to a two-digit year', () => {
    const items = parseRssOrAtomXml(
      rss([
        { title: 'placeholder', date: 'TBD 2026' },
        { title: 'good', date: 'Thu, 17 Dec 26 12:00:00 +0000' },
      ]),
      feedById('cisco-talos')
    );
    expect(items.map((i) => i.title)).toEqual(['good']);
  });

  const otherFeed = {
    id: 'other-news',
    name: 'Other News',
    url: 'https://example.com/other',
    category: 'sector-news' as const,
  };
  const link = 'https://example.com/shared-report';
  const oldDate = NOW - 10 * DAY;

  for (const [label, otherDate] of [
    ['later', new Date(NOW - HOUR).toUTCString()],
    ['missing', undefined],
  ] as const) {
    for (const order of ['research first', 'other feed first']) {
      it(`threat-research-tab-AC3 stays not NEW when another feed has a ${label} date, ${order}`, () => {
        const report = parseRssOrAtomXml(
          rss([{ title: 'Shared', link, date: new Date(oldDate).toUTCString() }]),
          feedById('cisco-talos')
        );
        const other = parseRssOrAtomXml(rss([{ title: 'Shared', link, date: otherDate }]), otherFeed);
        expect(other[0].id).toBe(report[0].id);
        for (const items of order === 'research first' ? [report, other] : [other, report]) store(items);
        const check = () =>
          expect(research().map((r) => [r.publisher, r.published_at, r.is_new])).toEqual([
            ['Cisco Talos', iso(oldDate), false],
          ]);
        check();
        store(other);
        check();
      });
    }
  }

  const storedSummary = (description: string) => {
    store(
      parseRssOrAtomXml(rss([{ title: 'T', date: GOOD_DATE, description }]), feedById('cisco-talos'))
    );
    return research()[0].summary;
  };

  for (const [label, description] of [
    ['CDATA HTML', '<![CDATA[<p>The &lt;iframe&gt; tag is abused.</p>]]>'],
    ['escaped HTML', '&lt;p&gt;The &amp;lt;iframe&amp;gt; tag is abused.&lt;/p&gt;'],
    ['CDATA without literal tags', '<![CDATA[The &lt;iframe&gt; tag is abused.]]>'],
  ]) {
    it(`threat-research-tab-AC7 keeps an escaped tag name as text (${label})`, () => {
      expect(storedSummary(description)).toBe('The <iframe> tag is abused.');
    });
  }

  it('threat-research-tab-AC7 still repairs old stored rows with leftover markup', () => {
    store([
      raw('cisco-talos', 'old', NOW - HOUR, {
        summary:
          '<p>Old &#x2019;text&#x2019; with a <a href="https://e.com">link</a>.</p> <p>The post <a href="https://e.com">T</a> appeared first on <a href="https://e.com">Unit 42</a>.</p>',
      }),
    ]);
    expect(research()[0].summary).toBe('Old ’text’ with a link.');
  });
});
