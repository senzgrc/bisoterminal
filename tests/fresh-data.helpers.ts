/** Shared by the fresh-data tests: temporary database, fake internet, fixed clock. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { getDb, resetSingletonDbForTests } from '@/lib/db/client';

export const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
export const MIN = 60_000;
export const DAY = 24 * 60 * MIN;
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

export const DELTA = 'https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/delta.json';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Doc = Record<string, any>;
export interface Call {
  url: string;
  at: number;
  headers: Record<string, string>;
  init: RequestInit;
}
type Reply = Response | string | object | Promise<Response | string> | undefined;

export let calls: Call[] = [];
/** A test's own answers; `undefined` falls through to the defaults. */
export let route: (url: string, init: RequestInit) => Reply = () => undefined;
export const setRoute = (next: typeof route) => (route = next);

export const rss = (title: string, date = new Date(Date.now() - MIN).toUTCString()) =>
  `<rss><channel><item><title>${title}</title><link>https://example.test/${encodeURIComponent(title)}</link>` +
  `${date ? `<pubDate>${date}</pubDate>` : ''}<description>${title}</description></item></channel></rss>`;

export const kevEntry = (id: string, dateAdded: string, extra: Doc = {}) => ({
  cveID: id,
  vendorProject: 'Acme',
  product: 'Gadget',
  vulnerabilityName: `KEV name ${id}`,
  dateAdded,
  dueDate: '2027-01-15',
  shortDescription: 'Exploited.',
  ...extra,
});

export const record = (id: string, o: Doc = {}) => ({
  cveMetadata: {
    cveId: id,
    state: o.state ?? 'PUBLISHED',
    datePublished: 'published' in o ? o.published : ago(30 * MIN),
    dateUpdated: o.updated ?? ago(20 * MIN),
  },
  containers: {
    cna: {
      title: o.title ?? `Flaw ${id}`,
      descriptions: [{ lang: 'en', value: o.description ?? `Zzz description of ${id}` }],
      affected: [{ vendor: 'Acme', product: 'Gadget' }],
      metrics: o.score === undefined ? [] : [{ cvssV3_1: { baseScore: o.score } }],
    },
  },
});

export const change = (id: string, updated = ago(10 * MIN), extra: Doc = {}) => ({ cveId: id, dateUpdated: updated, ...extra });

export const nvd = (id: string, published: string, score?: number, extra: Doc = {}) => ({
  cve: {
    id,
    published,
    lastModified: published,
    descriptions: [{ lang: 'en', value: `Zzz flaw ${id}` }],
    metrics: score === undefined ? {} : { cvssMetricV31: [{ cvssData: { baseScore: score } }] },
    ...extra,
  },
});
export const page = (total: number, list: unknown[]) => ({ totalResults: total, vulnerabilities: list });

export const isNvdCheck = (url: string) => url.includes('services.nvd.nist.gov') && !/noRejected|hasKev/.test(url);

function defaults(url: string): Reply {
  if (url === DELTA) return { new: [], updated: [] };
  if (url.includes('services.nvd.nist.gov')) return page(isNvdCheck(url) ? 0 : 5, []);
  if (url.includes('known_exploited')) return { vulnerabilities: [kevEntry('CVE-2026-9000', '2026-12-20')] };
  if (url.includes('api.github.com/advisories')) return [];
  if (url.includes('api.first.org')) return { data: [] };
  if (/ransomware\.live|ransomlook/.test(url)) return [];
  return rss(`Zzz story from ${new URL(url).host}${new URL(url).pathname}`);
}

async function fakeFetch(input: unknown, init: RequestInit = {}): Promise<Response> {
  const url = String(input);
  calls.push({ url, at: Date.now(), headers: (init.headers ?? {}) as Record<string, string>, init });
  const answer = (async () => (await route(url, init)) ?? defaults(url))();
  // Like the real fetch, a request ends when its signal aborts.
  const aborted = new Promise<never>((_r, reject) =>
    init.signal?.addEventListener('abort', () => reject(new Error('This operation was aborted')))
  );
  const reply = await Promise.race([answer, aborted]);
  if (reply instanceof Response) return reply;
  return new Response(typeof reply === 'string' ? reply : JSON.stringify(reply), { status: 200 });
}

let dir = '';

export function setUp(fakeClock = true) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-data-'));
  vi.stubEnv('DATA_DIR', dir);
  for (const key of ['NVD_API_KEY', 'GITHUB_TOKEN', 'AIL_API_URL', 'AIL_API_KEY', 'SYNC_INTERVAL_RSS_MINUTES', 'SYNC_INTERVAL_VULN_MINUTES'])
    vi.stubEnv(key, '');
  calls = [];
  route = () => undefined;
  if (fakeClock) vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  getDb();
}

export async function tearDown() {
  // Lets the yearly figures, which a sync starts and leaves, finish.
  if (vi.isFakeTimers()) await vi.runAllTimersAsync();
  vi.useRealTimers();
  resetSingletonDbForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Runs fake time until the promise settles. */
export async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.finally(() => (done = true)).catch(() => {});
  for (let i = 0; i < 4000 && !done; i++) await vi.advanceTimersByTimeAsync(250);
  expect(done).toBe(true);
  return promise;
}

export const ids = (): string[] =>
  getDb().prepare('SELECT id FROM intel_items ORDER BY id').all().map((r) => String(r.id));
export const cveIds = () => ids().filter((i) => i.startsWith('CVE-'));
export const feed = (id: string) =>
  getDb().prepare('SELECT * FROM feed_status WHERE source_id = ?').get(id) as Doc | undefined;

/** A real record of the CVE Program (2026-12-26), without its references. */
export const REAL_RECORD: Doc = {
  "dataType": "CVE_RECORD",
  "dataVersion": "5.2",
  "cveMetadata": {
    "cveId": "CVE-2026-105084",
    "assignerOrgId": "8254265b-2729-46b6-b9e3-3dfca2d5bfca",
    "state": "PUBLISHED",
    "assignerShortName": "mitre",
    "dateReserved": "2026-10-03T01:24:06.238Z",
    "datePublished": "2026-12-26T05:21:04.550Z",
    "dateUpdated": "2026-12-26T05:22:12.796Z"
  },
  "containers": {
    "cna": {
      "affected": [
        {
          "defaultStatus": "unaffected",
          "product": "translate5",
          "repo": "https://github.com/translate5/translate5",
          "vendor": "MittagQI",
          "versions": [
            {
              "lessThan": "7.40.6",
              "status": "affected",
              "version": "0",
              "versionType": "semver"
            }
          ]
        }
      ],
      "descriptions": [
        {
          "lang": "en",
          "value": "translate5 before 7.40.6 enables an obsolete worker API endpoint for background processing."
        }
      ],
      "metrics": [
        {
          "cvssV3_1": {
            "attackComplexity": "LOW",
            "attackVector": "NETWORK",
            "availabilityImpact": "NONE",
            "baseScore": 9.1,
            "baseSeverity": "CRITICAL",
            "confidentialityImpact": "HIGH",
            "integrityImpact": "HIGH",
            "privilegesRequired": "NONE",
            "scope": "UNCHANGED",
            "userInteraction": "NONE",
            "vectorString": "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N",
            "version": "3.1"
          },
          "format": "CVSS",
          "scenarios": [
            {
              "lang": "en",
              "value": "GENERAL"
            }
          ]
        }
      ],
      "problemTypes": [
        {
          "descriptions": [
            {
              "cweId": "CWE-306",
              "description": "CWE-306 Missing Authentication for Critical Function",
              "lang": "en",
              "type": "CWE"
            }
          ]
        }
      ],
      "providerMetadata": {
        "orgId": "8254265b-2729-46b6-b9e3-3dfca2d5bfca",
        "shortName": "mitre",
        "dateUpdated": "2026-12-26T05:22:12.796Z"
      }
    }
  }
};
