// Safety tests for the dark web layer. Fake secrets only, no network.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import YAML from 'yaml';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { clearSectorConfigCache, loadSectorConfig } from '@/lib/config/sector-loader';
import { getDb, resetSingletonDbForTests } from '@/lib/db/client';
import {
  upsertDarkSources,
  applyDarkCvePocs,
  ensureCurrentSectorScores,
  getAllFeedStatuses,
  getAllIntelItems,
  getItemById,
  getRecentDarkTriageScans,
  upsertFeedStatus,
  upsertIntelItems,
} from '@/lib/db/repository';
import { analyzeLeakText } from '@/lib/dark/ail-analyzer';
import { DEEPDARK_CATALOGS, parseDeepDarkMarkdown } from '@/lib/ingest/deepdark-cti';
import { fetchRansomwareLeaks, mergeAndNormalizeRansomwareVictims } from '@/lib/ingest/ransomware-leaks';
import { fetchAilBridgeLeaks, getAilBridgeStatus, pushSectorTrackersToAil } from '@/lib/ingest/ail-bridge';
import { stripHtml } from '@/lib/ingest/http';
import { runSync } from '@/lib/ingest/orchestrator';
import { buildBisoBriefPrompt, buildSingleItemMemoPrompt, formatItemLine } from '@/lib/brief/prompt-builder';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { loadChatData } from '@/lib/chat/data';
import { GET as dashboardGet } from '@/app/api/dashboard/route';
import { GET as itemsGet } from '@/app/api/items/route';
import { GET as detailGet } from '@/app/api/cve/[id]/route';
import { GET as briefGet } from '@/app/api/brief/route';
import { GET as promptGet } from '@/app/api/brief/prompt/route';
import { GET as chatGet, POST as chatPost } from '@/app/api/chat/route';
import { GET as darkGet } from '@/app/api/dark/route';
import { POST as scanPost } from '@/app/api/dark/scan/route';
import { POST as ailSyncPost } from '@/app/api/dark/ail-sync/route';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import type { RawIntelItem } from '@/lib/types';

const AIL_URL = 'http://ail-internal.invalid:7000';
const AWS = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const GH = ['ghp_', 'aBcDeFgHiJkLmNoPqRsTuVwXyZ123456'].join('');
const KEY_BODY = 'FAKEKEYBODYLINEONEabcdefgh\nFAKEKEYBODYLINETWOijklmnop';
const pem = (kind: string, end = true) =>
  [`-----BEGIN ${kind}-----`, KEY_BODY, end ? `-----END ${kind}-----` : ''].join('\n');

const BAD_LINKS = [
  `http://${'a'.repeat(56)}.onion/claim`,
  `HTTP://${'B'.repeat(56)}.ONION/x`,
  'https://business-data-leaks.com/post/1',
  'https://github.com.evil.example/p',
  'https://github.com@evil.example/p',
  'https://www.ransomware.live@evil.example/p',
  'HTTPS://EVIL-UPPER.EXAMPLE/p',
  'https://evil-dot.example./p',
];
const BAD = /\.onion|business-data-leaks|evil\.example|evil-upper|evil-dot/i;
const GOOD_LEAK = 'https://www.ransomware.live/id/trusted';
const GOOD_POC = 'https://github.com/example/poc';

const raw = (over: Partial<RawIntelItem> & { id: string }): RawIntelItem => ({
  item_type: 'dark_leak',
  source_id: 'ransomware-leaks',
  source_name: 'Ransomware.live',
  title: `Victim ${over.id}`,
  summary: 'Insurance claim posted',
  url: GOOD_LEAK,
  published_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  dark_group: 'Akira',
  dark_sector: 'Insurance',
  ...over,
});

const config = () => loadSectorConfig({ forceReload: true });
const drawer = (id: string) =>
  renderToStaticMarkup(
    React.createElement(IntelInspectorDrawer, { item: getItemById(id), sectorCode: 'T', onClose: () => {} })
  );
const post = (url: string, body: unknown) =>
  new NextRequest(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

let tmp: string;
const saved = { ...process.env };

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dark-safety-'));
  process.env.DATA_DIR = path.join(tmp, 'data');
  delete process.env.AIL_API_URL;
  delete process.env.AIL_API_KEY;
  resetSingletonDbForTests();
  clearSectorConfigCache();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled in tests'));

  const c = config();
  upsertIntelItems(
    [
      ...BAD_LINKS.map((_, n) => raw({ id: `DARK-BAD${n}` })),
      raw({ id: 'DARK-GOOD' }),
      raw({ id: 'CVE-2026-90001', item_type: 'cve', cve_id: 'CVE-2026-90001', url: 'https://nvd.nist.gov/x', dark_group: null }),
    ],
    c.profile,
    c.configHash
  );
  // Rows as an older build stored them.
  const db = getDb();
  BAD_LINKS.forEach((u, n) => db.prepare('UPDATE intel_items SET url = ? WHERE id = ?').run(u, `DARK-BAD${n}`));
  db.prepare('UPDATE intel_items SET has_dark_poc = 1, poc_urls_json = ? WHERE id = ?').run(
    JSON.stringify([...BAD_LINKS, GOOD_POC]),
    'CVE-2026-90001'
  );
});

afterEach(() => {
  delete process.env.AIL_API_URL;
  delete process.env.AIL_API_KEY;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled in tests'));
});

afterAll(() => {
  vi.restoreAllMocks();
  resetSingletonDbForTests();
  process.env = saved;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('dark-cti-layer links in stored rows', () => {
  it('dark-cti-layer-AC4 the directory sends no raw underground address', async () => {
    upsertDarkSources([
      {
        id: 'RAWTEST-1',
        category: 'ransomware_gang',
        name: '[Raw test gang](http://rawtestname.onion',
        status: 'ONLINE',
        url_raw: 'http://rawtestaddress.onion/a',
        url_defanged: 'hxxp://rawtestaddress[.]onion/a',
        clickable_url: '',
        is_onion: true,
        actor_name: null,
        attack_type: null,
        cve_id: null,
        vendor: null,
        description: 'Channel: https://t.me/rawtest and HTTP://rawtestmirror.onion',
        updated_at: new Date().toISOString(),
      },
    ]);
    for (const query of ['', '?category=ransomware_gang&q=raw']) {
      const text = await (await darkGet(new NextRequest(`http://localhost/api/dark${query}`))).text();
      expect(text).toContain('rawtestaddress[.]onion');
      expect(text).toContain('"name":"Raw test gang"');
      expect(text).toContain('hxxps://t[.]me/rawtest');
      expect(text).not.toMatch(/https?:\/\/[^"\s]*(\.onion|t\.me)/i);
    }
  });

  it('dark-cti-layer-AC11 no route or prompt returns an untrusted stored link', async () => {
    const detail = (id: string) =>
      detailGet(new NextRequest('http://localhost/api/cve/x'), { params: Promise.resolve({ id }) });
    const local = (question: string) =>
      chatPost(post('http://localhost/api/chat', { engine: 'LOCAL', question }));
    const responses = [
      await dashboardGet(),
      await itemsGet(new NextRequest('http://localhost/api/items?limit=500')),
      await briefGet(),
      await promptGet(),
      await chatGet(),
      await local('show ransomware leaks'),
      await local('DARK-BAD0'),
      await darkGet(new NextRequest('http://localhost/api/dark')),
      await detail('DARK-GOOD'),
      // cveV5 lookup goes to the stubbed fetch and fails.
      await detail('CVE-2026-90001'),
      ...(await Promise.all(BAD_LINKS.map((_, n) => detail(`DARK-BAD${n}`)))),
    ];
    let all = '';
    for (const res of responses) {
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toMatch(BAD);
      all += body;
    }
    expect(all).toContain('DARK-BAD0'); // the rows stay visible
    expect(all).toContain(GOOD_LEAK);
    expect(all).toContain(GOOD_POC);

    const items = loadChatData().items;
    expect(JSON.stringify(items)).not.toMatch(BAD);
    expect(items.map((i) => formatItemLine(i)).join('\n')).not.toMatch(BAD);

    // Nothing was deleted from the database.
    const row = getDb().prepare('SELECT url FROM intel_items WHERE id = ?').get('DARK-BAD0');
    expect(row?.url).toBe(BAD_LINKS[0]);
  });

  it('dark-cti-layer-AC11 drawer has no OPEN SOURCE or PoC anchor for untrusted stored links', () => {
    BAD_LINKS.forEach((_, n) => {
      const html = drawer(`DARK-BAD${n}`);
      expect(html).toContain(`Victim DARK-BAD${n}`);
      expect(html).not.toContain('OPEN SOURCE');
      expect(html).not.toMatch(BAD);
    });
    expect(drawer('DARK-GOOD')).toContain(`href="${GOOD_LEAK}"`);
    const cve = drawer('CVE-2026-90001');
    expect(cve).toContain(`href="${GOOD_POC}"`);
    expect(cve).not.toMatch(BAD);
  });

  it('dark-cti-layer-AC11 ingestion never uses the gang claim_url or a look-alike permalink', () => {
    const rows = BAD_LINKS.map((u, n) => ({ victim: `V${n}`, group: 'Akira', claim_url: u, permalink: n % 2 ? u : '' }));
    const items = mergeAndNormalizeRansomwareVictims(rows, [], config().profile);
    expect(items).toHaveLength(BAD_LINKS.length);
    for (const i of items) expect(i.url).toBe('https://www.ransomware.live/group/akira');
  });

  it('dark-cti-layer-AC4 only trusted PoC links are parsed and stored', () => {
    const md = ['|Vendor|CVE|Type|PoC|', '|---|---|---|---|', ...[...BAD_LINKS, GOOD_POC].map((u) => `|V|CVE-2026-90002|RCE|${u}|`)];
    expect(parseDeepDarkMarkdown(md.join('\n'), 'cve_poc').cvePocs.get('CVE-2026-90002')).toEqual([GOOD_POC]);

    const c = config();
    upsertIntelItems([raw({ id: 'CVE-2026-90002', item_type: 'cve', cve_id: 'CVE-2026-90002', url: '' })], c.profile, c.configHash);
    applyDarkCvePocs(new Map([['CVE-2026-90002', [...BAD_LINKS, GOOD_POC]]]), c.profile, c.configHash);
    const row = getDb().prepare('SELECT poc_urls_json FROM intel_items WHERE id = ?').get('CVE-2026-90002');
    expect(JSON.parse(String(row?.poc_urls_json))).toEqual([GOOD_POC]);
  });
});

describe('dark-cti-layer masking', () => {
  const out = (text: string) => {
    const r = analyzeLeakText(text);
    return JSON.stringify(r.artifacts) + r.redacted_excerpt;
  };

  it('dark-cti-layer-AC2 masks whole private key blocks, with or without an end marker', () => {
    for (const kind of ['RSA PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
      for (const end of [true, false]) {
        expect(out(pem(kind, end))).not.toContain('FAKEKEYBODY');
      }
    }
    expect(out(`${pem('PRIVATE KEY')}\nafter-the-block`)).toContain('after-the-block');
  });

  it('dark-cti-layer-AC2 redacts both of two e-mail addresses that share a mask', () => {
    const plain = out('alice@insurer.example and alan@insurer.example');
    const combo = out('alice@insurer.example:Passw0rdOne! alan@insurer.example:Passw0rdTwo!');
    for (const secret of ['alice@', 'alan@']) {
      expect(plain).not.toContain(secret);
      expect(combo).not.toContain(secret);
    }
    expect(combo).not.toMatch(/Passw0rd(One|Two)/);
  });

  it('dark-cti-layer-AC2 leaves no part of a secret that crosses the excerpt cut', () => {
    const secrets = [GH, AWS, '4532015112830366', 'DE89370400440532013000', 'alice@insurer.example:Passw0rdOne!'];
    for (const secret of secrets) {
      for (let at = 570; at < 600; at += 3) {
        const excerpt = analyzeLeakText(`${'. '.repeat(at / 2)}${secret} tail`).redacted_excerpt;
        expect(excerpt).not.toContain(secret.slice(0, 8));
      }
    }
  });

  it('dark-cti-layer-AC2 masks ransomware victim titles and summaries', () => {
    const [item] = mergeAndNormalizeRansomwareVictims(
      [{ victim: `alice@insurer.example ${GH}`, group: 'Akira', description: pem('PRIVATE KEY') }],
      [],
      config().profile
    );
    const text = item.title + item.summary + JSON.stringify(item.artifacts);
    expect(text).not.toContain('alice@');
    expect(text).not.toContain(GH);
    expect(text).not.toContain('FAKEKEYBODY');
  });

  it('dark-cti-layer-AC12 masks the scan label and key block in response, prompt and stored row', async () => {
    const res = await scanPost(
      post('http://localhost/api/dark/scan', { text: pem('RSA PRIVATE KEY'), label: `alice@insurer.example ${AWS}`, save: true })
    );
    expect(res.status).toBe(200);
    const all = (await res.text()) + JSON.stringify(getRecentDarkTriageScans(5));
    expect(all).toContain('PRIVATE KEY BLOCK REDACTED');
    for (const secret of [AWS, 'alice@', 'FAKEKEYBODY']) expect(all).not.toContain(secret);
  });
});

describe('dark-cti-layer AIL bridge', () => {
  const configure = () => {
    process.env.AIL_API_URL = AIL_URL;
    process.env.AIL_API_KEY = 'fake-ail-token';
  };
  const hang = () =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_u, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error(`aborted ${AIL_URL}`)));
        })
    );
  const answer = (body: () => Response) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => body());

  it('dark-cti-layer-AC8 works with no AIL settings', async () => {
    const fetchMock = answer(() => new Response('[]'));
    expect(getAilBridgeStatus('old error').status).toBe('unconfigured');
    expect(await fetchAilBridgeLeaks(config().profile)).toEqual([]);
    expect((await ailSyncPost()).status).toBe(400);
    const summary = await runSync('dark');
    expect(summary.sources.map((s) => s.source_id)).not.toContain('ail-bridge');
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/v1/'))).toBe(false);
    expect((await dashboardGet()).status).toBe(200);
    expect((await darkGet(new NextRequest('http://localhost/api/dark'))).status).toBe(200);
  });

  it('dark-cti-layer-AC8 pull and tracker pushes refuse redirects', async () => {
    configure();
    const fetchMock = answer(() => new Response('[]'));
    await fetchAilBridgeLeaks(config().profile);
    await pushSectorTrackersToAil(config().profile);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    for (const [, init] of fetchMock.mock.calls) expect(init?.redirect).toBe('error');
  });

  it('dark-cti-layer-AC8 a hanging pull times out with a generic error', async () => {
    configure();
    hang();
    vi.useFakeTimers();
    const result = expect(fetchAilBridgeLeaks(config().profile)).rejects.toThrow(/^AIL bridge request failed$/);
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });

  it('dark-cti-layer-AC8 a hanging tracker push times out after 10 seconds', async () => {
    configure();
    hang();
    // AbortSignal.timeout ignores fake timers, so shorten it and record the value asked for.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(), 5);
      return c.signal;
    });
    const profile = { ...config().profile, threat_actors: ['Akira', 'LockBit'] };
    const res = await pushSectorTrackersToAil(profile);
    expect(res.pushed).toBe(0);
    expect(res.failed).toBeGreaterThanOrEqual(2);
    expect(timeout).toHaveBeenCalledWith(10000);
  });

  it('dark-cti-layer-AC8 errors never carry the bridge address or response text', async () => {
    configure();
    for (const fail of [
      () => new Response(`secret body ${AIL_URL}`, { status: 500, statusText: 'Boom' }),
      () => new Response(`not json ${AIL_URL}`),
      () => {
        throw new TypeError(`fetch failed ${AIL_URL}`);
      },
    ]) {
      answer(fail);
      await expect(fetchAilBridgeLeaks(config().profile)).rejects.toThrow(/^AIL bridge request failed$/);
    }
    // Only the bridge request mentions its address; the public feeds just fail.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
      throw new TypeError(String(u).startsWith(AIL_URL) ? `fetch failed ${AIL_URL}` : 'offline');
    });
    const summary = JSON.stringify(await runSync('dark'));
    expect(summary).toContain('AIL bridge request failed');
    expect(summary).not.toContain('ail-internal');

    // A row an older build stored with the address.
    upsertFeedStatus({
      source_id: 'ail-bridge',
      source_name: 'CIRCL AIL Bridge',
      source_type: 'dark',
      last_attempt_at: null,
      last_success_at: null,
      status: 'error',
      items_fetched: 0,
      duration_ms: 1,
      error_message: `HTTP 500 from ${AIL_URL}/api/v1/get/items/recent`,
    });
    expect(JSON.stringify(getAllFeedStatuses())).not.toContain('ail-internal');
    const screens =
      (await (await dashboardGet()).text()) +
      (await (await darkGet(new NextRequest('http://localhost/api/dark'))).text());
    expect(screens).not.toContain('ail-internal');
  });

  // Valid JSON, so only a size limit can reject it.
  const huge = () => new Response(`[${' '.repeat(10_500_000)}]`);

  it('dark-cti-layer-AC8 an oversized AIL response is rejected', async () => {
    configure();
    answer(huge);
    await expect(fetchAilBridgeLeaks(config().profile)).rejects.toThrow(/^AIL bridge request failed$/);
  });

  it('dark-cti-layer-AC5 oversized leak monitor responses are rejected', async () => {
    answer(huge);
    await expect(fetchRansomwareLeaks(config().profile)).rejects.toThrow(/too large/);
  });

  const pull = async (entry: object) => {
    configure();
    answer(() => new Response(JSON.stringify([{ id: '1', ...entry }])));
    const [item] = await fetchAilBridgeLeaks(config().profile);
    return item;
  };

  it('dark-cti-layer-AC8 masks secrets in AIL titles and content', async () => {
    const item = await pull({ title: `alice@insurer.example ${GH}`, content: pem('PRIVATE KEY') });
    const text = item.title + item.summary + JSON.stringify(item.artifacts);
    for (const secret of ['alice@', GH, 'FAKEKEYBODY']) expect(text).not.toContain(secret);
  });

  it('dark-cti-layer-AC8 masks secrets in the AIL source field', async () => {
    const item = await pull({ title: 't', content: 'c', source: `paste ${GH}` });
    expect(JSON.stringify(item)).not.toContain(GH);
  });

  it('dark-cti-layer-AC10 caps group and sector at 80 characters in brief prompt and brief', () => {
    const c = config();
    upsertIntelItems([raw({ id: 'DARK-LONG', dark_group: 'G'.repeat(400), dark_sector: 'S'.repeat(400) })], c.profile, c.configHash);
    const item = getItemById('DARK-LONG')!;
    const prompt = buildBisoBriefPrompt([item], c);
    expect(prompt).toContain('G'.repeat(80));
    expect(prompt).not.toContain('G'.repeat(81));
    expect(prompt).not.toContain('S'.repeat(81));
    expect(JSON.stringify(generateDeterministicBrief([{ ...item, sector_fit_score: 80 }], c))).not.toMatch(/G{81}/i);
  });

  it('dark-cti-layer-AC10 caps the AIL source in the item memo prompt', async () => {
    const c = config();
    upsertIntelItems([await pull({ title: 't', content: 'c', source: 'Z'.repeat(400) })], c.profile, c.configHash);
    const item = getDb().prepare("SELECT id FROM intel_items WHERE source_id = 'ail-bridge'").get();
    expect(buildSingleItemMemoPrompt(getItemById(String(item?.id))!, c)).not.toContain('Z'.repeat(81));
  });
});

describe('dark-cti-layer review findings: sync scopes (A)', () => {
  const offline = () => vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  const ids = (s: { sources: Array<{ source_id: string }> }) => s.sources.map((x) => x.source_id);
  const calls = (mock: ReturnType<typeof offline>, part: string) =>
    mock.mock.calls.filter(([u]) => String(u).includes(part)).length;

  it('dark-cti-layer-AC8 vuln and dark requested together both run', async () => {
    offline();
    const [vuln, dark] = await Promise.all([runSync('vuln'), runSync('dark')]);
    expect([vuln.scope, dark.scope]).toEqual(['vuln', 'dark']);
    expect(ids(vuln)).toContain('cisa-kev');
    expect(ids(dark)).toEqual(expect.arrayContaining(['deepdark-cti', 'ransomware-leaks']));
    expect(dark.started_at >= vuln.finished_at).toBe(true);
  });

  it('dark-cti-layer-AC8 the same scope twice runs once, and again later', async () => {
    const mock = offline();
    const [a, b] = await Promise.all([runSync('dark'), runSync('dark')]);
    expect(a).toEqual(b);
    expect(calls(mock, 'recentvictims')).toBe(1);
    await runSync('dark');
    expect(calls(mock, 'recentvictims')).toBe(2);
  });

  it('dark-cti-layer-AC8 all requested during another scope still runs every scope', async () => {
    offline();
    const [rss, all, dark] = await Promise.all([runSync('rss'), runSync('all'), runSync('dark')]);
    expect(rss.scope).toBe('rss');
    expect(all.scope).toBe('all');
    expect(ids(all)).toEqual(expect.arrayContaining(['cisa-kev', 'deepdark-cti', 'ransomware-leaks', ...ids(rss)]));
    expect(dark).toEqual(all); // covered by the waiting 'all'
  });

  it('dark-cti-layer-AC8 a failing sync does not lose the one queued behind it', async () => {
    const db = getDb();
    db.exec("CREATE TRIGGER fail_brief BEFORE INSERT ON biso_briefs BEGIN SELECT RAISE(ABORT, 'forced'); END");
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
      // The first dark request belongs to the queued run: let that one succeed.
      if (String(u).includes('deepdarkCTI')) db.exec('DROP TRIGGER IF EXISTS fail_brief');
      throw new Error('offline');
    });
    const [rss, dark] = await Promise.allSettled([runSync('rss'), runSync('dark')]);
    db.exec('DROP TRIGGER IF EXISTS fail_brief');
    expect(rss.status).toBe('rejected');
    expect(dark.status).toBe('fulfilled');
    expect((await runSync('rss')).scope).toBe('rss');
  });

  it('dark-cti-layer-AC8 the daemon posts every scheduled scope, one at a time', async () => {
    const preload = path.join(tmp, 'daemon-stub.mjs');
    const log = path.join(tmp, 'daemon-log.json');
    fs.writeFileSync(
      preload,
      `import fs from 'node:fs';
      const seen = []; let active = 0;
      globalThis.setInterval = (fn) => { setImmediate(fn); return 0; };
      globalThis.fetch = async (url, init) => {
        if (!init) return { ok: true };
        seen.push({ scope: JSON.parse(init.body).scope, active: ++active });
        await new Promise((r) => setTimeout(r, 20));
        active--;
        return { ok: true, text: async () => '{"sources":[]}' };
      };
      process.on('exit', () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(seen)));`
    );
    await promisify(execFile)(
      process.execPath,
      ['--import', preload, path.resolve('scripts/sync-daemon.mjs')],
      { env: { ...process.env, TMPDIR: tmp }, timeout: 15_000 }
    );
    const seen = JSON.parse(fs.readFileSync(log, 'utf8')) as Array<{ scope: string; active: number }>;
    expect(seen.map((s) => s.scope)).toEqual(['all', 'rss', 'vuln', 'dark']);
    expect(seen.map((s) => s.active)).toEqual([1, 1, 1, 1]);
  }, 20_000);
});

describe('dark-cti-layer review findings: masking class (B, H)', () => {
  const squash = (s: string) => s.replace(/[\s-]+/g, '').toUpperCase();
  /** True when any 9 characters in a row of the secret survive. */
  const leaks = (text: string, secret: string) => {
    const s = squash(secret);
    const hay = squash(text);
    for (let i = 0; i + 9 <= s.length; i++) if (hay.includes(s.slice(i, i + 9))) return true;
    return false;
  };
  const view = (text: string) => {
    const r = analyzeLeakText(text);
    return { r, all: `${JSON.stringify(r.artifacts)}\n${r.redacted_excerpt}` };
  };

  const CARDS = ['4111111111111111', '4111 1111 1111 1111', '4111-1111-1111-1111', '378282246310005', '5555555555554444'];
  const IBANS = [
    'BE68539007547034',
    'ES9121000418450200051332',
    'DE89370400440532013000',
    'GB82 WEST 1234 5698 7654 32',
  ];
  const BEFORE = [
    '', '2026-12-26 ', '12/27 ', '14:05:33 ', '26.12.2026 ', 'EUR ', 'USD 1,250.00 ', '500 ', '7\n',
    'ref 42 - ', 'card ', 'IBAN: ', 'PAN=', 'exp 12 27 ', 'CVV 123 ', 'BIC ABCDEF12 ', '2026\r\n',
  ];
  const AFTER = [
    '', ' EUR', ' BIC', ' 12/27', ' 123', ' 2026-12-26', ' 14:05', ' USD 500', '\n99', ' - paid',
    ' CVV 123', ' 1,000.00', ' GBP\nnext line', ' 4', '.', ', ok',
  ];

  it.each([
    ['credit_cards', CARDS],
    ['iban', IBANS],
  ] as const)('dark-cti-layer-AC2 masks %s whatever surrounds it', (type, secrets) => {
    const bad: string[] = [];
    for (const secret of secrets)
      for (const a of BEFORE)
        for (const b of AFTER) {
          const { r, all } = view(a + secret + b);
          if (leaks(all, secret) || !r.summary_counts[type]) bad.push(JSON.stringify(a + secret + b));
        }
    expect(bad.length, bad.slice(0, 8).join(' | ')).toBe(0);
  });

  it.each([
    ['cards in a row', ['4111111111111111', '5555555555554444', '378282246310005'], ' '],
    ['cards on lines', ['4111111111111111', '5555555555554444'], '\n'],
    ['cards with dashes', ['4111111111111111', '5555555555554444'], ' - '],
    ['spaced cards', ['4111 1111 1111 1111', '5555 5555 5555 4444'], ' '],
    ['IBANs in a row', ['BE68539007547034', 'ES9121000418450200051332', 'DE89370400440532013000'], ' '],
    ['IBANs on lines', ['GB82 WEST 1234 5698 7654 32', 'BE68 5390 0754 7034'], '\n'],
    ['card then IBAN', ['4111111111111111', 'BE68539007547034'], ' '],
    ['IBAN then card', ['BE68539007547034', '4111111111111111'], ' '],
  ])('dark-cti-layer-AC2 masks several secrets: %s', (_n, secrets, sep) => {
    const { all } = view(secrets.join(sep));
    for (const secret of secrets) expect(leaks(all, secret), secret).toBe(false);
  });

  it.each([
    ['lower-case IBAN', 'be68539007547034'],
    ['card after an underscore', 'card_4111111111111111'],
    ['card glued to a currency code', '4111111111111111EUR'],
  ])('dark-cti-layer-AC2 masks a %s', (_n, text) => {
    expect(view(text).all).not.toMatch(/4111111111111111|be68539007547034/i);
  });

  it('dark-cti-layer-AC2 keeps quoted sentences and JSON around a password readable', () => {
    const phrase = view('Write to bob@x.com: "please call us today" about the claim');
    expect(phrase.r.redacted_excerpt).toContain('"please call us today" about the claim');
    const json = view('{"bob@x.com":"hunter22","country":"Belgium"}');
    expect(json.r.redacted_excerpt).toContain('"country":"Belgium"');
  });

  it.each([
    ['a@b.com:12345', '12345'],
    ['bob@x.com:abc12', 'abc12'],
    ['bob@x.com;Zq7', 'Zq7'],
    ['bob@x.com|q1w2e', 'q1w2e'],
    ['bob@x.com : 98765', '98765'],
    ['bob@x.com:\n54321', '54321'],
    ['bob@x.com: hunter', 'hunter'],
    ['bob@x.com:qwert', 'qwert'],
    ['bob@x.com:Zx9kk, then amy@x.com:Pl3mm', 'Zx9kk'],
    ['bob@x.com:Zx9kk amy@x.com:Pl3mm', 'Pl3mm'],
    ['bob@x.com:Zx9kk\nbob@x.com:Pl3mm', 'Pl3mm'],
    ['2026-12-26 14:05 bob@x.com:abc12 EUR', 'abc12'],
    ['bob@x.com:Pa"ssw0rd99', 'ssw0rd99'],
    ["bob@x.com:Pa'ssw0rd99 end", 'ssw0rd99'],
    ['bob@x.com:<b>Zq77', 'Zq77'],
    ['bob@x.com:"Secret123"', 'Secret123'],
    ["bob@x.com: 'Secret123'", 'Secret123'],
    ['bob@x.com:`Secret123`', 'Secret123'],
    ['bob@x.com:"Secret 123 x"', '123 x'],
    ['bob@x.com:"Se\\"cret123"', 'cret123'],
    ['bob@x.com:"Secret"tail99', 'tail99'],
    ['{"bob@x.com":"hunter22"}', 'hunter22'],
    ["'bob@x.com' : 'hunter22'", 'hunter22'],
    ['"bob@x.com:hunter22"', 'hunter22'],
    ['bob@x.com:"hunter22', 'hunter22'],
  ])('dark-cti-layer-AC2 masks the password in %j', (text, password) => {
    const { r, all } = view(text);
    expect(all).not.toContain(password);
    expect(all).not.toContain('bob@x');
    expect(r.summary_counts.credentials).toBeGreaterThanOrEqual(1);
  });

  it.each([
    'see https://host:8080/path for details',
    'meeting 2026-12-26 14:05:33 in room 4',
    'paid 1,250.00 EUR on 12/27, ref 42',
    'order 4111111111111112 shipped',
    'transfer BE68539007547035 EUR failed',
    'ratio 3:1 at 10:30; ports 80, 443 and 8080',
    'CVE-2026-12345 exploited since 2026-01-01',
    'Claim posted: 250 GB of HR files, deadline 7 days',
  ])('dark-cti-layer-AC2 keeps ordinary text readable: %j', (text) => {
    expect(analyzeLeakText(text).redacted_excerpt).toBe(text);
  });

  it('dark-cti-layer-AC2 keeps the words around masked values readable', () => {
    expect(analyzeLeakText('contact a@b.com: call us today').redacted_excerpt).toBe(
      'contact a***@b.com: call us today'
    );
    const text = analyzeLeakText('On 2026-12-26 card 4111111111111111 EUR was charged').redacted_excerpt;
    expect(text).toBe('On 2026-12-26 card 4111-****-****-1111 EUR was charged');
  });

  it('dark-cti-layer-AC12 keeps surrounded secrets out of the response, memo prompt and stored row', async () => {
    const text =
      'a@b.com:12345\n2026-12-26 4111111111111111\nBE68539007547034 EUR\n12/27 5555555555554444\nES9121000418450200051332 BIC\nbob@x.com:abc12';
    const res = await scanPost(post('http://localhost/api/dark/scan', { text, save: true }));
    const all = (await res.text()) + JSON.stringify(getRecentDarkTriageScans(5));
    for (const secret of [
      '12345\\n', ':12345', '4111111111111111', 'BE68539007547034', '5555555555554444',
      'ES9121000418450200051332', 'abc12',
    ])
      expect(all).not.toContain(secret);
  });
});

describe('dark-cti-layer review findings: victims, watch lists, desk, feeds (C to G)', () => {
  const victims = (names: string[], group = 'Akira') =>
    mergeAndNormalizeRansomwareVictims(names.map((victim) => ({ victim, group })), [], config().profile);
  const idOf = (key: string) => `DARK-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 14).toUpperCase()}`;

  it('dark-cti-layer-AC5 keeps distinct non-Latin victims of one gang apart', () => {
    const names = [
      'Газпром', 'Роснефть', '株式会社東京', '株式会社大阪', '삼성', 'شركة الأولى', 'Ελλάδα', 'Acme Газ',
      'Acme Нефть', '!!!', '???',
    ];
    const items = victims(names);
    expect(new Set(items.map((i) => i.id)).size).toBe(names.length);
    expect(items).toHaveLength(names.length);
    expect(victims(['A'], 'Группа')[0].id).not.toBe(victims(['A'], 'Банда')[0].id);
  });

  it.each([
    ['Acme Corp.', 'akira::acmecorp'],
    ['ACME-CORP', 'akira::acmecorp'],
    ['Café Zürich', 'akira::cafzrich'],
  ])('dark-cti-layer-AC5 keeps the id of the Latin name %s', (name, key) => {
    expect(victims([name])[0].id).toBe(idOf(key));
  });

  it('dark-cti-layer-AC5 still merges one non-Latin victim seen by both monitors', () => {
    const items = mergeAndNormalizeRansomwareVictims(
      [{ victim: 'Газпром', group: 'Akira' }],
      [{ post_title: 'газпром', group_name: 'akira' }],
      config().profile
    );
    expect(items).toHaveLength(1);
  });

  const withWatch = <T>(lists: object, run: () => T): T => {
    const file = YAML.parse(fs.readFileSync('sector.config.yaml', 'utf8'));
    const sector = file.sectors[file.active_sector];
    sector.dark_intel.leak_watch = { ...sector.dark_intel.leak_watch, ...lists };
    const target = path.join(tmp, 'watch.yaml');
    fs.writeFileSync(target, YAML.stringify(file));
    process.env.SECTOR_CONFIG_PATH = target;
    try {
      return run();
    } finally {
      delete process.env.SECTOR_CONFIG_PATH;
      clearSectorConfigCache();
    }
  };

  it.each([
    ['organisation', { org_names: ['Zorblax'] }, 'Zorblax Ltd', 'files'],
    ['third party', { third_party_watch: ['Quuxsoft'] }, 'Some firm', 'data taken from Quuxsoft'],
    ['domain', { domains: ['zorblax.example'] }, 'Some firm', 'mail from bob@zorblax.example'],
    ['regex', { custom_regex: ['zz-[0-9]{4}'] }, 'Some firm', 'internal code zz-1234'],
    ['regex on a masked secret', { custom_regex: ['AKIAIOSF'] }, 'Some firm', `key ${AWS}`],
    ['term far down the text', { org_names: ['Zorblax'] }, 'Some firm', `${'filler '.repeat(150)}Zorblax`],
  ])('dark-cti-layer-AC7 rechecks stored leaks when the %s watch changes', (name, lists, victim, description) => {
    getDb().exec("DELETE FROM intel_items WHERE item_type = 'dark_leak'");
    const ingest = () => {
      const c = config();
      const items = mergeAndNormalizeRansomwareVictims(
        [{ victim, group: 'Akira', description, attackdate: '2020-01-01' }],
        [],
        c.profile
      );
      upsertIntelItems(items, c.profile, c.configHash);
      return items[0].id;
    };
    const state = () => {
      ensureCurrentSectorScores(config());
      return getAllIntelItems().find((i) => i.item_type === 'dark_leak')!;
    };
    const hit = () => {
      const i = state();
      expect(i).toMatchObject({ leak_watch_hit: true, sector_fit_score: 100, biso_priority_score: 100, severity: 'CRITICAL' });
      expect(i.tags).toContain('DIRECT HIT');
    };
    const clear = () => {
      const i = state();
      expect(i.leak_watch_hit).toBe(false);
      expect(i.biso_priority_score).toBeLessThan(100);
      expect(i.severity).not.toBe('CRITICAL');
      expect(i.tags).not.toContain('DIRECT HIT');
    };

    ensureCurrentSectorScores(config());
    ingest();
    clear();
    // A term inside a masked secret cannot be found later: the raw text is never stored.
    if (name !== 'regex on a masked secret') {
      withWatch(lists, hit); // added after the leak left the feed
      clear(); // removed again
    }
    withWatch(lists, () => {
      ensureCurrentSectorScores(config());
      ingest();
      hit();
    });
    clear(); // removed after it was ingested with the term
  });

  const source = (category: string, n: number, status: 'ONLINE' | 'OFFLINE') => ({
    id: `T-${category}-${status}-${n}`,
    category: category as 'forum',
    name: `${category} ${status} ${String(n).padStart(4, '0')}`,
    status,
    url_raw: '',
    url_defanged: '',
    clickable_url: '',
    is_onion: false,
    actor_name: null,
    attack_type: null,
    cve_id: null,
    vendor: null,
    description: '',
    updated_at: new Date().toISOString(),
  });

  it('dark-cti-layer-AC11 every directory tab keeps its entries past 600 active ones', async () => {
    getDb().exec('DELETE FROM dark_sources');
    const cats = DEEPDARK_CATALOGS.map((c) => c.category);
    const rows = cats.flatMap((c) => {
      const active = c === 'cve_poc' ? 2500 : 5;
      return [
        ...Array.from({ length: active }, (_, n) => source(c, n, 'ONLINE')),
        ...Array.from({ length: 3 }, (_, n) => source(c, n, 'OFFLINE')),
      ];
    });
    upsertDarkSources(rows);
    const desk = await (await darkGet(new NextRequest('http://localhost/api/dark'))).json();
    for (const c of cats) {
      const mine = desk.sources.filter((s: { category: string }) => s.category === c);
      expect(mine.length, c).toBe(rows.filter((r) => r.category === c).length);
    }
    expect(desk.stats.total_sources).toBe(rows.length);
    expect(desk.stats.online_gangs).toBe(5);
    getDb().exec('DELETE FROM dark_sources');
  });

  const feeds = (down: string[]) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
      const url = String(u);
      if (down.some((d) => url.includes(d))) throw new Error('offline');
      if (url.includes('deepdarkCTI')) return new Response('|Name|Status|Description|\n|---|---|---|\n|X|ONLINE|y|');
      return new Response(
        JSON.stringify([{ victim: 'V', post_title: 'V', group: 'Akira', group_name: 'Akira' }])
      );
    });
  const seven = DEEPDARK_CATALOGS.slice(1).map((c) => `/${c.file}`);

  it.each([
    ['nothing down', [], 'ok', 'ok', ''],
    ['seven catalogs down', seven, 'error', 'ok', '7 of 8'],
    ['one catalog down', ['/maas.md'], 'error', 'ok', '1 of 8'],
    ['ransomware.live down', ['recentvictims'], 'ok', 'error', 'Ransomware.live'],
    ['RansomLook down', ['ransomlook.io/api'], 'ok', 'error', 'RansomLook'],
  ] as const)('dark-cti-layer-AC8 feed status with %s', async (_n, down, catalog, monitors, message) => {
    feeds([...down]);
    const summary = await runSync('dark');
    const status = Object.fromEntries(getAllFeedStatuses().map((f) => [f.source_id, f]));
    expect(status['deepdark-cti'].status).toBe(catalog);
    expect(status['ransomware-leaks'].status).toBe(monitors);
    expect(status['deepdark-cti'].items_fetched).toBeGreaterThan(0);
    expect(status['ransomware-leaks'].items_fetched).toBeGreaterThan(0);
    const errors = summary.sources.map((s) => s.error ?? '').join(' ');
    if (message) expect(errors).toContain(message);
    else expect(errors.trim()).toBe('');
  });

  it('dark-cti-layer-AC11 an open desk loads again after a sync', async () => {
    const effects: Array<{ run: () => void; deps: unknown[] }> = [];
    const useEffect = (run: () => void, deps: unknown[]) => void effects.push({ run, deps });
    vi.resetModules();
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react') & { default?: object }>('react');
      return { ...actual, useEffect, default: { ...(actual.default ?? actual), useEffect } };
    });
    try {
      const { DarkDeskView } = await import('@/components/terminal/DarkDeskView');
      for (const refreshKey of ['sync-1', 'sync-2']) {
        renderToStaticMarkup(
          React.createElement(DarkDeskView, {
            sectorCode: 'T',
            sectorName: 'Test',
            refreshKey,
            onCloseToGrid: () => {},
            onSelectItem: () => {},
          })
        );
      }
    } finally {
      vi.doUnmock('react');
      vi.resetModules();
    }
    const [first, second] = effects;
    expect(first.deps).toContain('sync-1');
    expect(second.deps).toContain('sync-2');
    const mock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    second.run();
    expect(mock.mock.calls[0][0]).toBe('/api/dark');
    // F8 changes last_sync_at, which the workspace hands to the desk.
    const workspace = fs.readFileSync('src/components/terminal/TerminalWorkspace.tsx', 'utf8');
    expect(workspace).toMatch(/<DarkDeskView[^>]*?refreshKey=\{[^}]*\$\{data\.last_sync_at\}[^}]*\$\{settingsHash\}/s);
  });
});

describe('dark-cti-layer review findings: long input and old rows (I, J)', () => {
  // Linear work on these sizes takes milliseconds; quadratic work takes minutes.
  const LIMIT_MS = 4000;
  const long = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const UNITS = [
    'a', '<', '>', '[', '(', 'a.', 'a@', '@a.', 'a@a.aa:', 'eyJ-', 'eyJaaaaaaaaaaa.', '-----BEGIN ',
    '-----BEGIN PRIVATE KEY', '1 ', '1-', 'AB12 ', 'A1\n', ' ', '- ', '&#1', '<script', '<style',
    '<![CDATA[', ']]>', 'http://', '.onion', 'aaaaaaaaaaaaaaaa.', '555-', '+1 ', 'CVE-2026-', 'xoxb-',
  ];
  const timed = (run: () => unknown) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };

  it.each(UNITS)('dark-cti-layer-AC2 handles a very long run of %j quickly', (unit) => {
    expect(timed(() => analyzeLeakText(long(unit, 120_000)))).toBeLessThan(LIMIT_MS);
    expect(timed(() => stripHtml(long(unit, 1_000_000)))).toBeLessThan(LIMIT_MS);
  }, 120_000);

  it('dark-cti-layer-AC5 handles huge relayed claims and catalog cells quickly', async () => {
    const profile = config().profile;
    for (const unit of ['a', '<', 'a@', '[', '(', '1 ', 'a.']) {
      const huge = long(unit, 3_000_000);
      expect(
        timed(() =>
          mergeAndNormalizeRansomwareVictims(
            [{ victim: huge, group: huge, activity: huge, description: huge, permalink: huge }],
            [{ post_title: `v${huge}`, group_name: 'g', description: huge }],
            profile
          )
        ),
        unit
      ).toBeLessThan(LIMIT_MS);
      for (const { category } of DEEPDARK_CATALOGS) {
        const row = `|V ${huge}|CVE-2026-1111 ${huge}|${huge}|${huge}|`;
        expect(timed(() => parseDeepDarkMarkdown(row, category)), `${category} ${unit}`).toBeLessThan(LIMIT_MS);
      }
      process.env.AIL_API_URL = AIL_URL;
      process.env.AIL_API_KEY = 'fake-ail-token';
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async () => new Response(JSON.stringify([{ id: '1', title: huge, content: huge, source: huge }]))
      );
      const start = performance.now();
      await fetchAilBridgeLeaks(profile);
      expect(performance.now() - start, unit).toBeLessThan(LIMIT_MS);
    }
  }, 120_000);

  it.each([
    ['<p>Hello <b>World</b></p>', 'Hello World'],
    ['<![CDATA[Feed <i>title</i>]]>', 'Feed title'],
    ['a<script>x()</script>b<style>p{}</style>c', 'a b c'],
    ['Tom &amp; Jerry &lt;3 &quot;q&quot; &#39;s&#39; &apos; &#65;&nbsp;end', 'Tom & Jerry <3 "q" \'s\' \' A end'],
    ['  many \n\t spaces  ', 'many spaces'],
    ['5 < 6 and unclosed <tag', '5 < 6 and unclosed <tag'],
    ['<a href="x">link</a> then <script>never closed', 'link then never closed'],
    ['x <![CDATA[unclosed', 'x <![CDATA[unclosed'],
  ])('dark-cti-layer-AC10 news feed text %j is unchanged by stripHtml', (input, output) => {
    expect(stripHtml(input)).toBe(output);
  });

  const insertOld = (id: string, title: string, summary: string, type = 'dark_leak') =>
    getDb()
      .prepare(
        `INSERT INTO intel_items (id, item_type, source_id, source_name, title, summary, published_at, updated_at, ingested_at)
         VALUES (?, ?, 's', 'S', ?, ?, '2026-01-01', '2026-01-01', '2026-01-01')`
      )
      .run(id, type, title, summary);
  const read = (id: string) => getDb().prepare('SELECT title, summary FROM intel_items WHERE id = ?').get(id)!;
  const count = () => getDb().prepare('SELECT COUNT(*) AS n FROM intel_items').get()!.n;

  it('dark-cti-layer-AC6 re-masks old leak text once and leaves everything else exactly', () => {
    const clean: Array<[string, string, string, string?]> = [
      ['OLD-1', 'Acme Corp [AKIRA] (Insurance)', 'Group: Akira · Sector: Insurance — 250 GB of files'],
      ['OLD-2', 'Long [AKIRA]', `Group: Akira — ${'claim text '.repeat(200)}end`],
      ['OLD-3', 'Газпром [LOCKBIT]', 'see https://host:8080, ratio 3:1 — 株式会社'],
      ['OLD-4', 'Two  spaces [AKIRA]', 'First line\nsecond  line '],
      ['OLD-5', 'News item', `mail bob@x.com about ${AWS}`, 'news'],
    ];
    for (const row of clean) insertOld(...row);
    insertOld('OLD-S', `bob@x.com:abc12 [AKIRA]`, `2026-12-26 4111111111111111 and BE68539007547034 EUR ${GH} ${'x '.repeat(400)}tail`);
    const before = count();
    resetSingletonDbForTests();

    expect(count()).toBe(before);
    const masked = read('OLD-S');
    const text = `${masked.title} ${masked.summary}`;
    for (const secret of ['abc12', 'bob@x', '4111111111111111', 'BE68539007547034', GH]) expect(text).not.toContain(secret);
    expect(String(masked.summary).endsWith('tail')).toBe(true);
    for (const [id, title, summary] of clean) expect(read(id), id).toEqual({ title, summary });

    resetSingletonDbForTests();
    expect(read('OLD-S')).toEqual(masked);
  });
});
