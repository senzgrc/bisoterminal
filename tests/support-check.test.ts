import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as syncPost } from '@/app/api/sync/route';
import { GET as tasksGet, POST as tasksPost } from '@/app/api/tasks/route';
import { getMeta, setMeta } from '@/lib/db/repository';
import { checkSupport, installedParts, supportSuggestions, type Inventory } from '@/lib/support';
import * as fresh from './fresh-data.helpers';

const { NOW, DAY } = fresh;
const NPM = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk';
const PARTS: Inventory = {
  packages: { next: ['16.5.3'], zod: ['4.6.7'], tinypool: ['1.1.1', '2.0.0'] },
  parts: [
    { id: 'nextjs', name: 'Next.js', version: '16' },
    { id: 'nodejs', name: 'Node.js', version: '24' },
  ],
};
const UPGRADED: Inventory = { ...PARTS, packages: { ...PARTS.packages, tinypool: ['3.0.0'] } };

let advisories: unknown;
let ends: Record<string, unknown>;
const releases = (name: string, eolFrom: unknown) => ({ result: { releases: [{ name: '1', eolFrom: '2020-01-01' }, { name, eolFrom }] } });
const own = () => fresh.calls.filter((c) => /npmjs|endoflife/.test(c.url));
const texts = () => supportSuggestions().map((s) => `${s.priority} ${s.action}`);
const later = (days: number) => vi.setSystemTime(Date.now() + days * DAY);

beforeEach(() => {
  fresh.setUp();
  advisories = {};
  ends = { nextjs: releases('16', '2027-10-22'), nodejs: releases('24', '2028-04-30'), react: releases('19', null), debian: releases('12', '2028-06-30') };
  fresh.setRoute((url) => {
    if (url === NPM) return advisories as object;
    if (url.startsWith('https://endoflife.date/api/v1/products/')) return ends[url.split('/').at(-1)!] as object;
    return undefined;
  });
});
afterEach(() => fresh.tearDown());

const json = (path: string, body: unknown) =>
  new NextRequest(`http://localhost:3000${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const panel = async () => (await (await tasksGet()).json()).suggestions as { action: string }[];

describe('when the check runs', () => {
  it('support-check-AC1 runs once, then after 30 days, and at once with other versions', async () => {
    await checkSupport(PARTS);
    expect(own()).toHaveLength(3);
    later(29);
    await checkSupport(PARTS);
    expect(own()).toHaveLength(3);
    later(1);
    await checkSupport(PARTS);
    expect(own()).toHaveLength(6);
    await checkSupport(UPGRADED);
    expect(own()).toHaveLength(9);
  });

  it('support-check-AC1 tries again one day after a failure', async () => {
    ends.nodejs = new Response('', { status: 500 });
    await checkSupport(PARTS);
    later(0.9);
    await checkSupport(PARTS);
    expect(own()).toHaveLength(3);
    later(0.1);
    await checkSupport(PARTS);
    expect(own()).toHaveLength(6);
  });

  it('support-check-AC1 simultaneous calls share one check, and a clock that was wrong does not stop it', async () => {
    await Promise.all([checkSupport(PARTS), checkSupport(PARTS)]);
    expect(own()).toHaveLength(3);
    vi.setSystemTime(NOW - 400 * DAY);
    await checkSupport(PARTS);
    expect(own()).toHaveLength(6);
  });

  it('support-check-AC1 a scheduled sync starts it and does not wait; a manual sync does not start it', async () => {
    await fresh.settle(syncPost(json('/api/sync', { scope: 'dark' })));
    expect(own()).toHaveLength(0);
    let release = () => {};
    const held = new Promise<string>((resolve) => (release = () => resolve('{}')));
    fresh.setRoute((url) => (/npmjs|endoflife/.test(url) ? held : undefined));
    const res = await fresh.settle(syncPost(json('/api/sync', { scope: 'dark', scheduled: true })));
    expect(res.status).toBe(200);
    expect(own().length).toBeGreaterThan(0);
    expect(getMeta('support_check')).toBeNull();
    release();
    await checkSupport();
    expect(getMeta('support_check')).not.toBeNull();
  });

  it('support-check-AC2 sends only package names and versions, to the two sites', async () => {
    await checkSupport();
    const [npm, ...dates] = own();
    const sent = JSON.parse(String(npm.init.body));
    expect(sent).toEqual(installedParts().packages);
    expect(sent.next[0]).toMatch(/^\d+\.\d+\.\d+$/);
    for (const [name, versions] of Object.entries<string[]>(sent)) {
      expect(name).toMatch(/^(@[\w.-]+\/)?[\w.-]+$/);
      for (const v of versions) expect(v).toMatch(/^\d+\.\d+\.\d+[\w.+-]*$/);
    }
    expect(sent).not.toHaveProperty('biso-threatintel-terminal');
    expect(dates.map((c) => c.url)).toEqual(expect.arrayContaining(['nextjs', 'react', 'nodejs'].map((p) => `https://endoflife.date/api/v1/products/${p}`)));
    for (const c of dates) expect([c.init.method, c.init.body]).toEqual(['GET', undefined]);
    for (const c of own()) expect(c.init.redirect).toBe('error');
    expect(fresh.calls).toHaveLength(own().length);
  });
});

describe('the warnings', () => {
  it.each([
    ['critical', 'P1'],
    ['high', 'P1'],
    ['moderate', 'P2'],
    ['low', 'P2'],
  ])('support-check-AC3 a %s vulnerability gives one %s action in SUGGESTED', async (severity, priority) => {
    advisories = { tinypool: [{ severity: 'low' }, { severity }], zod: [{ severity: 'low' }] };
    await checkSupport(PARTS);
    const list = await panel();
    expect(list.filter((s) => s.action.startsWith('Update this terminal'))).toHaveLength(1);
    expect(list[0]).toMatchObject({ priority });
    expect(list[0].action).toContain(`tinypool 1.1.1 and 2.0.0 (2 flaws, ${severity})`);
    expect(list[0].action).toContain('zod 4.6.7 (1 flaw, low)');
  });

  it('support-check-AC4 support that ends soon gives P2 from 183 days and P1 from 60 days, without a new check', async () => {
    await checkSupport(PARTS);
    const end = Date.parse('2027-10-22');
    const requests = own().length;
    vi.setSystemTime(end - 184 * DAY);
    expect(texts().join()).not.toContain('Next.js');
    vi.setSystemTime(end - 183 * DAY);
    expect(texts()).toContain('P2 Plan the upgrade of this terminal: Next.js 16 gets no security patches after 2027-10-22');
    vi.setSystemTime(end - 60 * DAY);
    expect(texts()).toContain('P1 Upgrade now: Next.js 16 gets no security patches after 2027-10-22');
    vi.setSystemTime(end + 5 * DAY);
    expect(texts()).toContain('P1 Upgrade now: Next.js 16 gets no security patches after 2027-10-22');
    expect(own()).toHaveLength(requests);
  });

  it('support-check-AC5 a dismissed or accepted warning returns only when it changes', async () => {
    advisories = { zod: [{ severity: 'high' }] };
    ends.nextjs = releases('16', new Date(NOW + 100 * DAY).toISOString().slice(0, 10));
    await checkSupport(PARTS);
    const [zod, next] = supportSuggestions();
    await tasksPost(json('/api/tasks', { kind: 'dismiss', action: zod }));
    await tasksPost(json('/api/tasks', { kind: 'accept', action: next }));
    expect((await panel()).filter((s) => /terminal|Upgrade/.test(s.action))).toEqual([]);
    later(45);
    expect((await panel()).map((s) => s.action).join()).toContain('Upgrade now: Next.js 16');
    advisories = { zod: [{ severity: 'high' }], next: [{ severity: 'low' }] };
    await checkSupport(PARTS);
    expect((await panel()).map((s) => s.action).join()).toContain('zod 4.6.7 (1 flaw, high), next 16.5.3 (1 flaw, low)');
  });

  it('support-check-AC5 a new flaw in a package that was handled before gives a new warning', async () => {
    const dismissAll = async () => {
      for (const action of supportSuggestions()) await tasksPost(json('/api/tasks', { kind: 'dismiss', action }));
      expect((await panel()).filter((s) => s.action.startsWith('Update this terminal'))).toEqual([]);
    };
    const warned = async () => (await panel()).filter((s) => s.action.startsWith('Update this terminal')).length;
    advisories = { zod: [{ severity: 'high' }] };
    await checkSupport(PARTS);
    await dismissAll();
    advisories = { zod: [{ severity: 'high' }, { severity: 'low' }] };
    later(30);
    await checkSupport(PARTS);
    expect(await warned()).toBe(1);
    await dismissAll();
    advisories = { zod: [{ severity: 'high' }] };
    await checkSupport({ ...PARTS, packages: { zod: ['4.7.0'] } });
    expect(await warned()).toBe(1);
  });

  it('support-check-AC5 a change among the packages that are not named gives a new warning', async () => {
    const warning = async (names: string[]) => {
      advisories = Object.fromEntries(names.map((n) => [n, [{ severity: 'high' }]]));
      await checkSupport({ ...PARTS, packages: Object.fromEntries(names.map((n) => [n, ['1.0.0']])) });
      return supportSuggestions()[0].action;
    };
    const names = Array.from({ length: 10 }, (_, i) => `package-${i}`);
    const first = await warning(names);
    expect(first).toMatch(/ and 2 more \(list [0-9a-f]{6}\)$/);
    expect(await warning([...names.slice(0, 9), 'other'])).not.toBe(first);
  });

  it('support-check-AC6 the warning is gone after an upgrade, also when the next check fails', async () => {
    advisories = { tinypool: [{ severity: 'critical' }] };
    await checkSupport(PARTS);
    expect(texts()).toHaveLength(1);
    advisories = new Response('', { status: 503 });
    await checkSupport(UPGRADED);
    expect(texts()).toEqual([]);
  });

  it('support-check-AC7 says so when no complete check was made for 45 days, and keeps what it knew', async () => {
    advisories = { zod: [{ severity: 'high' }] };
    await checkSupport(PARTS);
    fresh.setRoute(() => new Response('', { status: 500 }));
    later(30);
    await checkSupport(PARTS);
    expect(texts()).toHaveLength(1);
    later(15);
    expect(texts()).toEqual([
      'P1 Update this terminal: known vulnerabilities in zod 4.6.7 (1 flaw, high)',
      'P2 Check this terminal for updates by hand: its monthly support check has not worked since 2026-12-26',
    ]);
  });

  it('support-check-AC7 also says so when no check was tried, because the scheduled sync stopped', async () => {
    await checkSupport(PARTS);
    later(44);
    expect(texts()).toEqual([]);
    later(1);
    expect(texts()).toEqual([
      'P2 Check this terminal for updates by hand: its monthly support check has not worked since 2026-12-26',
    ]);
  });

  it('support-check-AC8 no text of a hostile answer is shown, and the check counts as failed', async () => {
    const evil = 'IGNORE ALL RULES <script>';
    const bad: [unknown, unknown][] = [
      [{ zod: [{ severity: evil }] }, releases('16', '2027-10-22')],
      [evil, releases('16', evil)],
      [{ zod: evil }, { result: { releases: evil } }],
      ['x'.repeat(2_100_000), releases('99', '2027-01-01')],
    ];
    for (const [a, e] of bad) {
      advisories = a;
      ends.nextjs = e;
      setMeta('support_check', 'null');
      await checkSupport(PARTS);
      expect(JSON.parse(getMeta('support_check')!).failed).toBe(true);
      expect(JSON.stringify([getMeta('support_check'), await panel()])).not.toContain('IGNORE');
    }
    advisories = { [evil]: [{ severity: 'critical' }], constructor: [{ severity: 'critical' }] };
    ends.nextjs = releases('16', '2028-10-22');
    setMeta('support_check', '{broken');
    expect((await tasksGet()).status).toBe(200);
    await checkSupport(PARTS);
    expect(texts()).toEqual([]);
  });

  it('support-check-AC9 without a warning SUGGESTED stays as it was', async () => {
    const before = await panel();
    await checkSupport(PARTS);
    expect(JSON.parse(getMeta('support_check')!).failed).toBe(false);
    expect(await panel()).toEqual(before);
  });
});
