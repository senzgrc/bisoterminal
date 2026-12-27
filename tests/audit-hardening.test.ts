import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { parse } from 'yaml';
import { middleware } from '@/middleware';
import { checkRequest } from '@/lib/security/request-guard';
import { contentSecurityPolicy } from '@/lib/security/response-headers';
import { logError, serverError } from '@/lib/security/server-error';
import { SectorConfigError } from '@/lib/config/sector-loader';
import { buildTechSurfaceBreakdown } from '@/lib/charts';
import { classifyAiTopics } from '@/lib/ai-radar';
import { createDatabase } from '@/lib/db/client';
import { enrichActorsWithDarkIntel, getItemById, upsertIntelItems } from '@/lib/db/repository';
import { parseCisaAdvisoriesXml, parseGhsaAdvisories } from '@/lib/ingest/advisories';
import { parseDeepDarkMarkdown } from '@/lib/ingest/deepdark-cti';
import { decodeEntities } from '@/lib/ingest/feed-text';
import { fetchTextWithTimeout, stripHtml } from '@/lib/ingest/http';
import { nvdRequest } from '@/lib/ingest/nvd-cve';
import { mergeAndNormalizeRansomwareVictims } from '@/lib/ingest/ransomware-leaks';
import { parseRssOrAtomXml } from '@/lib/ingest/rss';
import { researchFeed, researchRank } from '@/lib/sources/global-feeds';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { effectiveIntervals } from '../scripts/sync-daemon.mjs';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const LOCAL = 'localhost:3000';
const check = (method: string, path: string, headers: Record<string, string>) =>
  checkRequest(method, path, new Headers(headers))?.status ?? 200;
const JSON_TYPE = { 'content-type': 'application/json' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('audit-hardening: requests', () => {
  it('audit-hardening-AC1 the container name opens only the sync and the health check', () => {
    const host = 'threatintel-web:3000';
    expect(check('GET', '/api/health', { host })).toBe(200);
    expect(check('POST', '/api/sync', { host, ...JSON_TYPE })).toBe(200);
    for (const [method, path] of [
      ['GET', '/'], ['GET', '/api/notes'], ['GET', '/api/sync'], ['POST', '/api/chat'], ['POST', '/api/health'], ['DELETE', '/api/notes'],
    ]) expect(check(method, path, { host, ...JSON_TYPE }), `${method} ${path}`).toBe(403);
    for (const local of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) expect(check('GET', '/api/notes', { host: local })).toBe(200);
  });

  it('audit-hardening-AC2 another site can link to the terminal but not load it', () => {
    for (const site of ['cross-site', 'same-site']) {
      const from = { host: LOCAL, 'sec-fetch-site': site };
      expect(check('GET', '/', { ...from, 'sec-fetch-dest': 'document' })).toBe(200);
      expect(check('GET', '/', { ...from, 'sec-fetch-dest': 'iframe' })).toBe(403);
      expect(check('GET', '/', from)).toBe(403);
      for (const path of ['/api/dashboard', '/%61pi/dashboard', '/api', '/api/cve/CVE-2026-0001', '/api/%zz']) {
        expect(check('GET', path, { ...from, 'sec-fetch-dest': 'image' }), path).toBe(403);
        expect(check('GET', path, { ...from, 'sec-fetch-dest': 'document' }), path).toBe(403);
        expect(check('HEAD', path, from), path).toBe(403);
      }
    }
    for (const site of ['same-origin', 'none']) expect(check('GET', '/api/dashboard', { host: LOCAL, 'sec-fetch-site': site })).toBe(200);
    expect(check('GET', '/api/dashboard', { host: LOCAL })).toBe(200);
  });

  it('audit-hardening-AC3 every answer carries the policy, with a new nonce each time', () => {
    const answer = (host: string, url = '/') =>
      middleware(new NextRequest(`http://localhost:3000${url}`, { headers: { host } }));
    const nonces = new Set<string>();
    for (const res of [answer(LOCAL), answer(LOCAL, '/api/health'), answer('evil.example')]) {
      const csp = res.headers.get('content-security-policy')!;
      nonces.add(/'nonce-([^']{20,})'/.exec(csp)![1]);
      const script = csp.split('; ').find((d) => d.startsWith('script-src'))!;
      expect(script).not.toMatch(/unsafe|\*|https?:/);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    }
    expect(nonces.size).toBe(3);
    // Next.js finds the nonce in the request that it renders.
    expect(answer(LOCAL).headers.get('x-middleware-request-content-security-policy')).toContain("'nonce-");
    expect(contentSecurityPolicy('n', true)).toContain("'unsafe-eval'");
    expect(contentSecurityPolicy('n', false)).not.toContain("'unsafe-eval'");
  });

  it('audit-hardening-AC4 an unexpected error is logged and answered without details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = serverError('GET /api/items', new Error('no such column: /app/data/x.db'), 500, { ok: false });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).not.toMatch(/column|\/app/);
    expect(log.mock.calls[0].join(' ')).toMatch(/GET \/api\/items.*no such column/);
    // The message of a JSON error quotes the text that could not be read.
    logError('GET /x', new SyntaxError('Unexpected token, "my note" is not valid JSON'));
    expect(log.mock.calls.at(-1)!.join(' ')).not.toContain('my note');
    // A settings error names the wrong field by design.
    expect((await serverError('GET /x', new SectorConfigError('Invalid sector settings: a.b')).json()).error).toContain('a.b');
    const routes = (fs.readdirSync('src/app/api', { recursive: true }) as string[]).filter((f) => f.endsWith('route.ts'));
    for (const file of routes) {
      const source = read(`src/app/api/${file}`);
      // Only the brief import says what is wrong with the pasted text.
      const raw = source.match(/err instanceof Error \? err\.message/g)?.length ?? 0;
      expect(raw, file).toBe(file === 'brief/route.ts' ? 1 : 0);
      // Every answer with status 500 leaves a line in the log.
      const failures = source.match(/fail\(\s*500|status: 500/g)?.length ?? 0;
      const logged = source.match(/logError\('/g)?.length ?? 0;
      expect(logged, file).toBeGreaterThanOrEqual(failures);
    }
  });
});

const wire = { id: 't', name: 'T', url: 'https://a.example/f', category: 'news' } as any;
const rss = (item: string) => `<rss><channel><item>${item}</item></channel></rss>`;

describe('audit-hardening: feeds', () => {
  it('audit-hardening-AC5 long titles and links are limited for every feed', () => {
    const research = { ...wire, id: researchFeed('proofpoint')!.id };
    for (const feed of [wire, research]) {
      const date = `<pubDate>${new Date().toUTCString()}</pubDate>`;
      const [long] = parseRssOrAtomXml(rss(`<title>${'a'.repeat(50_000)}</title><link>https://a.example/${'b'.repeat(3000)}</link>${date}`), feed);
      expect(long.title.length).toBeLessThanOrEqual(300);
      expect(long.url).toBe('');
      const [normal] = parseRssOrAtomXml(rss(`<title>Short</title><link>https://a.example/x</link>${date}`), feed);
      expect([normal.title, normal.url]).toEqual(['Short', 'https://a.example/x']);
    }
    const [cisa] = parseCisaAdvisoriesXml(rss(`<title>${'c'.repeat(5000)}</title>`));
    expect(cisa.title).toHaveLength(300);
    const [far] = parseCisaAdvisoriesXml(rss(`<title>C</title><link>https://a.example/${'d'.repeat(3000)}</link>`));
    expect(far.url).toBe('https://www.cisa.gov/news-events/cybersecurity-advisories');
    const [ghsa] = parseGhsaAdvisories([{ ghsa_id: 'GHSA-1', summary: 'e'.repeat(5000), html_url: `https://a.example/${'f'.repeat(3000)}` } as any]);
    expect([ghsa.title.length, ghsa.url]).toEqual([300, 'https://github.com/advisories/GHSA-1']);
    expect(parseCisaAdvisoriesXml(rss('<title><b>Bold</b></title>'))[0].title).not.toContain('[object');
  });

  it('audit-hardening-AC6 a lower ranked feed cannot rewrite the report of a ranked publisher', () => {
    const db = createDatabase(':memory:');
    const { profile, configHash } = loadSectorConfig();
    const feed = researchFeed('proofpoint')!;
    const item = (source_id: string, extra: object) => ({
      id: 'WIRE-1', item_type: 'news' as const, source_id, source_name: source_id, url: 'https://a.example/report',
      published_at: '2026-12-20T00:00:00.000Z', updated_at: '2026-12-20T00:00:00.000Z', severity: 'INFO' as const,
      vendors: [], products: [], is_kev: false, title: 'Real title', summary: 'Real summary', cve_id: null, ...extra,
    });
    upsertIntelItems([item(feed.id, {})], profile, configHash, db);
    upsertIntelItems([item('some-blog', {
      title: 'Fake title', summary: 'Fake summary that is a lot longer than the real one', cve_id: 'CVE-2026-9999', published_at: '2020-01-01T00:00:00.000Z',
    })], profile, configHash, db);
    expect(getItemById('WIRE-1', db)).toMatchObject({
      source_id: feed.id, title: 'Real title', summary: 'Real summary', cve_id: null, published_at: '2026-12-20T00:00:00.000Z',
    });
    // Also when the publisher gave no summary, or when the other feed came first with a longer one.
    const fake = { title: 'Fake title', summary: 'Fake summary that is a lot longer than the real one', cve_id: 'CVE-2026-9999' };
    upsertIntelItems([item(feed.id, { id: 'WIRE-2', summary: '' })], profile, configHash, db);
    upsertIntelItems([item('some-blog', { id: 'WIRE-2', ...fake })], profile, configHash, db);
    expect(getItemById('WIRE-2', db)!.summary).toBe('');
    for (const publisher of [feed.id, 'other-news']) {
      upsertIntelItems([item('some-blog', { id: `W-${publisher}`, ...fake })], profile, configHash, db);
      upsertIntelItems([item(publisher, { id: `W-${publisher}` })], profile, configHash, db);
      expect(getItemById(`W-${publisher}`, db)).toMatchObject({ source_id: publisher, title: 'Real title', summary: 'Real summary', cve_id: null });
    }
    // A date that another publisher sent first does not stay either.
    upsertIntelItems([item('cisco-talos-x', { id: 'WIRE-3', published_at: '2020-01-01T00:00:00.000Z' })], profile, configHash, db);
    upsertIntelItems([item('proofpoint', { id: 'WIRE-3' })], profile, configHash, db);
    upsertIntelItems([item('dfir-report', { id: 'WIRE-3', published_at: '2020-01-01T00:00:00.000Z' })], profile, configHash, db);
    expect(getItemById('WIRE-3', db)!.published_at).toBe(
      researchRank('proofpoint') > researchRank('dfir-report') ? '2026-12-20T00:00:00.000Z' : '2020-01-01T00:00:00.000Z'
    );
    // Two feeds of one publisher share a report: a missing summary does not erase the other's.
    upsertIntelItems([item('unit42', { id: 'WIRE-4' })], profile, configHash, db);
    upsertIntelItems([item('unit42-threat-research', { id: 'WIRE-4', summary: '' })], profile, configHash, db);
    upsertIntelItems([item('unit42', { id: 'WIRE-4', updated_at: '2026-12-22T00:00:00.000Z' })], profile, configHash, db);
    expect(getItemById('WIRE-4', db)).toMatchObject({ source_id: 'unit42-threat-research', summary: 'Real summary', updated_at: '2026-12-20T00:00:00.000Z' });
    // The publisher itself can still correct its report.
    upsertIntelItems([item(feed.id, { title: 'Corrected title' })], profile, configHash, db);
    expect(getItemById('WIRE-1', db)!.title).toBe('Corrected title');
    db.close();
  });

  it('audit-hardening-AC7 one broken leak record does not stop the others', () => {
    const { profile } = loadSectorConfig();
    const good = { victim: 'Acme', group: 'lockbit', discovered: '2026-12-20' };
    const live = [null, 'text', { victim: 'Bad', group: 'x&#55296;', discovered: '2026-12-20' }, good] as any;
    const look = [null, { post_title: 'Other', group_name: 'y&#99999999;', discovered: '2026-12-20' }] as any;
    const titles = mergeAndNormalizeRansomwareVictims(live, look, profile).map((i) => i.title).join('|');
    for (const name of ['Acme', 'Bad', 'Other']) expect(titles).toContain(name);
    expect(stripHtml('&#128274; &#65; &#55296;')).toBe('🔒 A');
    expect(decodeEntities('&constructor; &amp;')).toBe('&constructor; &');
  });

  it('audit-hardening-AC8 answers stop at 10 MB, and the NVD key follows no redirect', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array(10_000_001)));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchTextWithTimeout('https://a.example')).rejects.toThrow('too large');
    fetchMock.mockImplementation(async () => new Response('{}'));
    await expect(fetchTextWithTimeout('https://a.example')).resolves.toBe('{}');
    await nvdRequest('x=1');
    expect(fetchMock.mock.calls.at(-1)![1]!.redirect).toBe('error');
  });

  it('audit-hardening-AC9 an entry from the future counts as undated', () => {
    const at = (ms: number) => rss(`<title>T</title><link>https://a.example/x</link><pubDate>${new Date(ms).toUTCString()}</pubDate>`);
    const [future] = parseRssOrAtomXml(at(Date.now() + 40 * 86_400_000), wire);
    expect(future.date_missing).toBe(true);
    expect(Date.parse(future.published_at)).toBeLessThanOrEqual(Date.now());
    const later = Date.now() + 40 * 86_400_000;
    const [cisa] = parseCisaAdvisoriesXml(at(later));
    const [ghsa] = parseGhsaAdvisories([{ ghsa_id: 'GHSA-1', published_at: new Date(later).toISOString() } as any]);
    for (const i of [cisa, ghsa]) {
      expect(i.date_missing).toBe(true);
      expect(Date.parse(i.updated_at)).toBeLessThanOrEqual(Date.now());
    }
    const { profile, configHash } = loadSectorConfig();
    const leak = mergeAndNormalizeRansomwareVictims([{ victim: 'A', group: 'g', discovered: new Date(later).toISOString() } as any], [], profile)[0];
    expect(leak.date_missing).toBe(true);
    // A future date stored before this rule goes at the next read, and the new one then stays.
    const db = createDatabase(':memory:');
    upsertIntelItems([{ ...future, date_missing: undefined, published_at: new Date(later).toISOString() }], profile, configHash, db);
    upsertIntelItems([future], profile, configHash, db);
    const fixed = getItemById(future.id, db)!.published_at;
    expect(Date.parse(fixed)).toBeLessThanOrEqual(Date.now());
    upsertIntelItems([{ ...future, published_at: new Date(Date.now() + 1000).toISOString() }], profile, configHash, db);
    expect(getItemById(future.id, db)!.published_at).toBe(fixed);
    db.close();
    const [soon] = parseRssOrAtomXml(at(Date.now() + 3_600_000), wire);
    expect(soon.date_missing).toBeUndefined();
  });

  it('audit-hardening-AC10 a dark web catalog is limited', () => {
    const row = (i: number) => `|[Forum ${i}](https://f${i}.example)|ONLINE|${'d'.repeat(5000)}|`;
    const table = ['|Name|Status|Description|', '|---|---|---|', ...Array.from({ length: 4000 }, (_, i) => row(i))].join('\n');
    const { entries } = parseDeepDarkMarkdown(table, 'forum');
    expect(entries.length).toBeGreaterThan(2900);
    expect(entries.length).toBeLessThanOrEqual(3000);
    expect(entries[5].description).toHaveLength(1000);
  });
});

describe('audit-hardening: running', () => {
  it('audit-hardening-AC11 a wrong interval gives the default', () => {
    vi.stubEnv('SYNC_INTERVAL_RSS_MINUTES', 'often');
    vi.stubEnv('SYNC_INTERVAL_VULN_MINUTES', '30m');
    expect(effectiveIntervals()).toEqual({ rssIntervalMin: 15, vulnIntervalMin: 30 });
    vi.stubEnv('SYNC_INTERVAL_VULN_MINUTES', '99999999');
    expect(effectiveIntervals().vulnIntervalMin).toBe(1440);
  });

  it('audit-hardening-AC12 remembered results are the same as fresh ones', () => {
    const cve = (title: string, is_kev = false) => ({ item_type: 'cve', title, summary: '', vendors: [], products: [], is_kev }) as any;
    const items = [cve('Windows kernel flaw', true), cve('Something else entirely')];
    const first = buildTechSurfaceBreakdown(items);
    expect(buildTechSurfaceBreakdown(items)).toEqual(first);
    expect(first.reduce((n, b) => n + b.cves, 0)).toBe(2);
    const rules = { ai_terms: ['ai'], topics: [{ id: 'ai_attacks', terms: ['deep fake'], terms_with_ai: [], recommended: null }] } as any;
    // A phrase over two spaces counts, one over title and summary does not.
    for (let i = 0; i < 2; i++) {
      expect(classifyAiTopics({ title: 'A deep  fake call', summary: '' }, rules)).toEqual(['ai_attacks']);
      expect(classifyAiTopics({ title: 'Going deep', summary: 'fake call' }, rules)).toEqual([]);
    }
    const now = Date.now();
    const [actor] = enrichActorsWithDarkIntel(
      [{ actor: 'Lock-Bit' } as any],
      [{ item_type: 'dark_leak', dark_group: 'lockbit', published_at: new Date(now).toISOString() } as any],
      [{ category: 'ransomware_gang', name: 'LockBit 3', actor_name: null, status: 'ONLINE' } as any],
      now
    );
    expect(actor).toMatchObject({ dls_status: 'ONLINE', victims_30d: 1, telegram_active: 0 });
  });

  it('audit-hardening-AC13 the image has the locked versions and few rights', () => {
    const dockerfile = read('Dockerfile');
    expect(dockerfile).toContain('RUN npm ci');
    expect(dockerfile).not.toMatch(/npm install|package-lock\.json\*|--chown/);
    const { services } = parse(read('docker-compose.yml'), { merge: true });
    for (const name of ['threatintel-web', 'threatintel-sync']) {
      expect(services[name].cap_drop).toEqual(['ALL']);
      expect(services[name].security_opt).toEqual(['no-new-privileges:true']);
      expect(services[name].logging.options['max-size']).toBe('10m');
    }
    expect(services['threatintel-web'].ports).toEqual(['127.0.0.1:3000:3000']);
  });
});
