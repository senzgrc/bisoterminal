import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as landscapeGet } from '@/app/api/charts/landscape/route';
import { GET as dashboardGet } from '@/app/api/dashboard/route';
import { buildDefaultLandscapeState, GlobalLandscapeSection } from '@/components/terminal/charts/LandscapeCharts';
import { getDb, resolveDbPath } from '@/lib/db/client';
import { setMeta, upsertFeedStatus } from '@/lib/db/repository';
import { refreshLandscapeSnapshot, resetLandscapeStateForTests } from '@/lib/ingest/nvd-landscape';
import {
  computeMonthlyLandscape,
  computeSectorOverlay,
  LANDSCAPE_SEVERITIES,
  type LandscapeSnapshot,
} from '@/lib/landscape';
import type { DashboardPayload } from '@/lib/types';
import * as fresh from './fresh-data.helpers';
import { cpe, cve, nvdFetch, type FakeNvd } from './nvd-files.helpers';
import { codeOnly } from './source-without-comments';

const { NOW, DAY, MIN } = fresh;
const HOUR = 60 * MIN;
const severities = new Set(LANDSCAPE_SEVERITIES);

/** In every month 5 Microsoft CVEs two years ago, 10 last year and 20 this year. */
function raw(end: string): FakeNvd {
  const current = Number(end.slice(0, 4));
  const cves = [5, 10, 20].flatMap((n, i) =>
    Array.from({ length: 12 * n }, (_, k) => cve(`${current - 2 + i}-${String((k % 12) + 1).padStart(2, '0')}-01`, cpe('a:microsoft')))
  );
  return { modified: end, files: { [current]: cves } };
}

let downloads = 0;
let answer: () => ReturnType<typeof raw> | null;
beforeEach(() => {
  fresh.setUp();
  resetLandscapeStateForTests();
  downloads = 0;
  const data = raw('2026-12-03T11:00:00Z');
  answer = () => data;
  // One check of the NVD starts with the file of the current year.
  vi.stubGlobal('fetch', nvdFetch(() => answer(), (url) => {
    if (url.endsWith(`${new Date().getUTCFullYear()}.meta`)) downloads++;
  }));
});
afterEach(() => {
  resetLandscapeStateForTests();
  return fresh.tearDown();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
async function snapshot(end: string): Promise<LandscapeSnapshot> {
  const data = raw(end);
  answer = () => data;
  resetLandscapeStateForTests();
  const folder = path.dirname(resolveDbPath());
  for (const name of ['nvd-landscape.json', 'nvd-landscape']) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
  getDb().exec("DELETE FROM app_meta WHERE key = 'nvd_landscape_attempt'");
  // The files cannot be from the future.
  vi.setSystemTime(Math.max(Date.now(), Date.parse(end)));
  return (await refreshLandscapeSnapshot()).snapshot!;
}
const dashboard = async () => (await (await dashboardGet()).json()) as DashboardPayload;

describe('backup', () => {
  it('safety-followups-AC1 the build is told not to follow any path to the private files', () => {
    const calls = (file: string, pattern: RegExp) => fs.readFileSync(file, 'utf8').match(pattern) ?? [];
    const found = [
      ...calls('src/lib/db/backup.ts', /\b(?:fs\.\w+|path\.join)\([^\n]*/g),
      ...calls('src/lib/db/client.ts', /\bpath\.(?:join|resolve)\([^\n]*/g),
      ...calls('src/lib/ingest/nvd-landscape.ts', /\bpath\.join\([^\n]*/g),
    ];
    expect(found.length).toBeGreaterThan(12);
    for (const call of found) expect(call).toMatch(/^[\w.]+\(\/\* turbopackIgnore: true \*\//);
  });

  it('safety-followups-AC2 tries again at once after a restart, and then waits an hour', async () => {
    const dir = path.join(path.dirname(resolveDbPath()), 'copies');
    vi.stubEnv('BACKUP_DIR', dir);
    const start = async () => {
      vi.resetModules();
      return (await import('@/lib/db/backup')).backupWhenDue;
    };
    const copies = () => (fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).length : 0);
    fs.writeFileSync(dir, 'a file where the folder should be');
    const first = await start();
    first();
    fs.rmSync(dir);
    fs.mkdirSync(dir);
    later(5 * MIN);
    first();
    expect(copies()).toBe(0);
    const second = await start();
    second();
    expect(copies()).toBe(1);
    (await start())();
    expect(copies()).toBe(1);

    // A failure after the restart waits again.
    fs.rmSync(dir, { recursive: true });
    fs.writeFileSync(dir, 'x');
    second();
    later(59 * MIN);
    fs.rmSync(dir);
    fs.mkdirSync(dir);
    second();
    expect(copies()).toBe(0);
    later(MIN);
    second();
    expect(copies()).toBe(1);
  });
});

describe('landscape charts', () => {
  const overlay = (snap: LandscapeSnapshot, year: number, comparison: number) =>
    computeSectorOverlay(snap, ['microsoft'], { year, comparison, severities });

  it('safety-followups-AC3 both years count the same complete months', async () => {
    const snap = await snapshot('2026-12-03T11:00:00Z');
    expect(overlay(snap, 2026, 2025)).toMatchObject({ total_current: 220, total_comparison: 110, delta_pct: 100, months_label: 'JAN–NOV' });
    expect(overlay(snap, 2025, 2026)).toMatchObject({ total_current: 110, total_comparison: 220, months_label: 'JAN–NOV' });
    expect(overlay(snap, 2025, 2024)).toMatchObject({ total_current: 120, total_comparison: 60, months_label: '' });
    expect(overlay(snap, 2026, 2025).publishers[0]).toMatchObject({ current: 220, comparison: 110, delta_pct: 100 });
  });

  it('safety-followups-AC3 gives no percentage in January, and one month in February', async () => {
    const january = overlay(await snapshot('2027-01-09T11:00:00Z'), 2027, 2026);
    expect(january).toMatchObject({ delta_pct: null, months_label: 'JAN, NOT COMPLETE' });
    expect(january.publishers[0].delta_pct).toBeNull();
    expect(overlay(await snapshot('2027-02-09T11:00:00Z'), 2027, 2026)).toMatchObject({ total_comparison: 10, delta_pct: 100, months_label: 'JAN' });
    expect(overlay(await snapshot('2026-12-31T23:00:00Z'), 2026, 2025)).toMatchObject({ total_comparison: 120, months_label: '' });
  });

  it('safety-followups-AC3 the last day of a month is not a complete month before its last hour', async () => {
    expect(overlay(await snapshot('2026-11-30T01:00:00Z'), 2026, 2025).months_label).toBe('JAN–OCT');
    expect(overlay(await snapshot('2026-11-30T23:10:00Z'), 2026, 2025).months_label).toBe('JAN–NOV');
    expect(overlay(await snapshot('2026-12-31T00:30:00Z'), 2026, 2025).months_label).toBe('JAN–NOV');
  });

  it('safety-followups-AC3 an impossible or missing end date falls back to the date of the data', async () => {
    // Also a stored file from before this check must not break the page.
    const stored = await snapshot('2026-12-03T11:00:00Z');
    stored.coverage.end = '2026-14-05';
    expect(() => overlay(stored, 2026, 2026)).not.toThrow();
  });

  it('safety-followups-AC4 a partly covered month has no percentage, in either year', async () => {
    const snap = await snapshot('2026-12-03T11:00:00Z');
    const deltas = (year: number, comparison: number) =>
      computeMonthlyLandscape(snap, { year, comparison, severities, scope: 'publisher', subject: 'microsoft' }).months.map((m) => m.delta_pct);
    expect(deltas(2026, 2025)).toEqual([...Array(11).fill(100), null]);
    expect(deltas(2025, 2026)).toEqual([...Array(11).fill(-50), null]);
    expect(deltas(2025, 2024)).toEqual(Array(12).fill(100));
  });

  it('safety-followups-AC5 downloads at most every 5 minutes, also with refresh=1 and after a failure', async () => {
    const get = async () => {
      const res = await landscapeGet(new NextRequest('http://localhost:3000/api/charts/landscape?refresh=1'));
      return ((await res.json()) as { available: boolean }).available;
    };
    answer = () => null;
    expect([await get(), await get(), downloads]).toEqual([false, false, 1]);
    const data = raw('2026-12-03T11:00:00Z');
    answer = () => data;
    later(5 * MIN);
    expect([await get(), await get(), downloads]).toEqual([true, true, 2]);
    // A restart forgets the attempt, but the stored data has its time.
    resetLandscapeStateForTests();
    expect([await get(), downloads]).toEqual([true, 2]);
    later(5 * MIN);
    expect([await get(), downloads]).toEqual([true, 3]);
  });

  it('safety-followups-AC5 keeps the pause after a failure and a restart, and with a clock that was wrong', async () => {
    answer = () => null;
    await refreshLandscapeSnapshot({ force: true });
    resetLandscapeStateForTests();
    await refreshLandscapeSnapshot({ force: true });
    expect(downloads).toBe(1);
    // The clock goes back a day: one attempt, then the pause.
    later(-DAY);
    await refreshLandscapeSnapshot({ force: true });
    await refreshLandscapeSnapshot({ force: true });
    expect(downloads).toBe(2);
  });

  it('safety-followups-AC6 refuses data without a plain date, and does not hide a stopped sync', async () => {
    for (const date of ['not a date', '2026-99-99T00:00:00Z', `2026-12-03T11:00:00Z${'x'.repeat(5000)}`]) {
      const bad = raw('2026-12-03T11:00:00Z');
      bad.modified = date;
      answer = () => bad;
      later(6 * MIN);
      expect((await refreshLandscapeSnapshot({ force: true })).ok, date.slice(0, 30)).toBe(false);
    }
    upsertFeedStatus({
      source_id: 'cisa-kev', source_name: 'KEV', source_type: 'x', status: 'ok', items_fetched: 1, duration_ms: 1, error_message: null,
      last_attempt_at: new Date(NOW - 2 * HOUR).toISOString(), last_success_at: new Date(NOW - 2 * HOUR).toISOString(),
    });
    expect((await dashboard()).health!.sync_stopped_since).toBe(new Date(NOW - 2 * HOUR).toISOString());
  });

  it('safety-followups-AC6 FEEDS shows the source, its data date and a failure', async () => {
    const feed = async () => (await dashboard()).feeds.find((f) => f.source_id === 'nvd-landscape');
    await snapshot('2026-12-26T08:00:00Z');
    expect(await feed()).toMatchObject({ status: 'ok', items_fetched: 420, newest_at: '2026-12-26T08:00:00.000Z', warning: null });
    const okAt = (await feed())!.last_success_at;
    answer = () => null;
    later(7 * HOUR);
    await refreshLandscapeSnapshot();
    expect(await feed()).toMatchObject({ status: 'error', last_success_at: okAt, warning: 'Failing: offline' });
  });

  it('safety-followups-AC6 the header counts it after 18 hours without success, or with data older than 3 days', async () => {
    const show = async (okAgo: number, dataAgo: number) => {
      upsertFeedStatus({
        source_id: 'nvd-landscape', source_name: 'NVD files', source_type: 'charts', status: 'ok', items_fetched: 1, duration_ms: 1, error_message: null,
        last_attempt_at: new Date(NOW).toISOString(), last_success_at: new Date(NOW - okAgo).toISOString(),
      });
      setMeta('feed_newest', JSON.stringify({ 'nvd-landscape': new Date(NOW - dataAgo).toISOString() }));
      return (await dashboard()).health!.stopped_feeds;
    };
    expect(await show(18 * HOUR, 2 * DAY)).toEqual([]);
    expect(await show(19 * HOUR, DAY)).toEqual(['NVD files']);
    expect(await show(0, 3 * DAY + HOUR)).toEqual(['NVD files']);
    // With a slower schedule it has more time.
    setMeta('sync_intervals', JSON.stringify({ rss: 15, vuln: 1440 }));
    expect(await show(26 * HOUR, DAY)).toEqual([]);
  });

  it('safety-followups-AC7 says how old the data is, and which months the strip counts', async () => {
    const show = async (snap: LandscapeSnapshot) =>
      renderToStaticMarkup(
        React.createElement(GlobalLandscapeSection, {
          response: { available: true, status: 'ready', snapshot: snap, sector_publishers: ['microsoft'], sector_code: 'X', sector_name: 'X', stale: false, last_error_at: null },
          loading: false, refreshing: false, state: buildDefaultLandscapeState(snap, ['microsoft']),
          onStateChange: () => {}, onRefresh: () => {}, onEnlarge: () => {}, onFilterQuery: () => {},
        })
      );
    const old = await show(await snapshot(new Date(NOW - 23 * DAY).toISOString()));
    expect(old).toContain('(23 DAYS OLD)');
    expect(old).toContain('JAN–NOV · ');
    expect(await show(await snapshot(new Date(NOW - 7 * DAY - HOUR).toISOString()))).toContain('(7 DAYS OLD)');
    expect(await show(await snapshot(new Date(NOW - 7 * DAY).toISOString()))).not.toContain('DAYS OLD');
  });

  it('safety-followups-AC8 the browser code stays free of Node.js', () => {
    expect(codeOnly('src/lib/landscape.ts')).not.toMatch(/node:|require\(/);
  });
});
