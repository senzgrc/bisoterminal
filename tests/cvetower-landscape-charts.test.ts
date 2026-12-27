import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  limited,
  readLandscapeSnapshot,
  refreshLandscapeSnapshot,
  resetLandscapeStateForTests,
  writeLandscapeSnapshot,
} from '@/lib/ingest/nvd-landscape';
import {
  computeLandscapeView,
  computeLinearTrendline,
  computeMonthlyLandscape,
  computeSectorOverlay,
  LANDSCAPE_SEVERITIES,
  matchSectorPublishers,
  type LandscapeApiResponse,
  type LandscapeSeverity,
  type LandscapeSnapshot,
} from '@/lib/landscape';
import { buildTerminalCharts } from '@/lib/charts';
import { ChartsObservatoryView } from '@/components/terminal/ChartsObservatoryView';
import { MonthlySeverityBreakdownChart } from '@/components/terminal/charts/LandscapeCharts';
import { GET as landscapeGet } from '@/app/api/charts/landscape/route';
import { resetSingletonDbForTests } from '@/lib/db/client';
import type { IntelItem } from '@/lib/types';
import { cve, handMadeSnapshot, nvdFetch, type FakeNvd } from './nvd-files.helpers';
import { codeOnly } from './source-without-comments';

function makeMonthly60(perMonth: number[]): number[] {
  // 12 months * 5 severities [Critical, High, Medium, Low, Unknown]
  const arr = new Array<number>(60).fill(0);
  for (let m = 0; m < 12; m++) {
    const total = perMonth[m] ?? 0;
    const crit = Math.floor(total * 0.15);
    const high = Math.floor(total * 0.35);
    const med = Math.floor(total * 0.4);
    const low = total - crit - high - med;
    arr[m * 5 + 0] = crit;
    arr[m * 5 + 1] = high;
    arr[m * 5 + 2] = med;
    arr[m * 5 + 3] = low;
    arr[m * 5 + 4] = 0;
  }
  return arr;
}

function makeRawFixtures() {
  const rawSummary = {
    schemaVersion: 1,
    generatedAt: '2026-12-03T11:33:22Z',
    coverage: {
      start: '2020-01-01T00:00:00.000Z',
      end: '2026-12-03T11:33:10.078Z',
      nvdLastSync: '2026-12-03T11:33:10.078Z',
      kevLastSync: '2026-12-03T11:33:17.026Z',
    },
    comparisonWindow: {
      partialYear: 2026,
      endMonthDay: '12-03',
      endTime: '11:33:10.078000Z',
    },
    totalCves: 289778,
    catalogKev: 1810,
    kevAdditions: {
      years: { '2024': 186, '2025': 245, '2026': 326 },
      through: { '2024': 173, '2025': 228, '2026': 326 },
    },
    weaknessLabels: {
      names: {
        'CWE-79': 'Cross-site Scripting',
        'CWE-89': 'SQL Injection',
        'CWE-787': 'Out-of-bounds Write',
      },
    },
    years: [
      {
        year: 2024,
        total: 1000,
        critical: 100,
        kev: 20,
        severity: { Critical: 100, High: 300, Medium: 450, Low: 100, Unknown: 50 },
        kevSeverity: { Critical: 10, High: 8, Medium: 2, Low: 0, Unknown: 0 },
        categories: {
          OS: {
            total: 200,
            critical: 20,
            kev: 5,
            severity: { Critical: 20, High: 80, Medium: 80, Low: 20, Unknown: 0 },
            kevSeverity: { Critical: 3, High: 2, Medium: 0, Low: 0, Unknown: 0 },
          },
          Application: {
            total: 650,
            critical: 60,
            kev: 12,
            severity: { Critical: 60, High: 180, Medium: 310, Low: 70, Unknown: 30 },
            kevSeverity: { Critical: 6, High: 5, Medium: 1, Low: 0, Unknown: 0 },
          },
          Hardware: {
            total: 100,
            critical: 15,
            kev: 3,
            severity: { Critical: 15, High: 30, Medium: 40, Low: 10, Unknown: 5 },
            kevSeverity: { Critical: 1, High: 1, Medium: 1, Low: 0, Unknown: 0 },
          },
          Unknown: {
            total: 50,
            critical: 5,
            kev: 0,
            severity: { Critical: 5, High: 10, Medium: 20, Low: 0, Unknown: 15 },
            kevSeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 },
          },
        },
        insights: {
          causes: {
            'CWE-79': [10, 40, 120, 10, 0, 0, 1, 0, 0, 0],
            'CWE-89': [25, 30, 45, 5, 0, 2, 1, 0, 0, 0],
          },
          causeKnown: [60, 180, 250, 50, 0, 6, 5, 1, 0, 0],
          impactKnown: [100, 300, 450, 100, 0, 10, 8, 2, 0, 0],
          impacts: {
            confidentiality: [90, 250, 300, 50, 0, 9, 7, 1, 0, 0],
            integrity: [85, 220, 260, 40, 0, 8, 6, 1, 0, 0],
            availability: [95, 260, 280, 30, 0, 9, 7, 1, 0, 0],
          },
          remoteUnauthenticated: [70, 120, 140, 20, 0, 8, 5, 1, 0, 0],
          reachKnown: [100, 300, 450, 100, 0, 10, 8, 2, 0, 0],
        },
      },
      {
        year: 2025,
        total: 1200,
        critical: 120,
        kev: 25,
        severity: { Critical: 120, High: 360, Medium: 540, Low: 120, Unknown: 60 },
        kevSeverity: { Critical: 12, High: 10, Medium: 3, Low: 0, Unknown: 0 },
        categories: {
          OS: {
            total: 240,
            critical: 24,
            kev: 6,
            severity: { Critical: 24, High: 96, Medium: 96, Low: 24, Unknown: 0 },
            kevSeverity: { Critical: 4, High: 2, Medium: 0, Low: 0, Unknown: 0 },
          },
          Application: {
            total: 780,
            critical: 72,
            kev: 15,
            severity: { Critical: 72, High: 216, Medium: 372, Low: 84, Unknown: 36 },
            kevSeverity: { Critical: 7, High: 6, Medium: 2, Low: 0, Unknown: 0 },
          },
          Hardware: {
            total: 120,
            critical: 18,
            kev: 4,
            severity: { Critical: 18, High: 36, Medium: 48, Low: 12, Unknown: 6 },
            kevSeverity: { Critical: 1, High: 2, Medium: 1, Low: 0, Unknown: 0 },
          },
          Unknown: {
            total: 60,
            critical: 6,
            kev: 0,
            severity: { Critical: 6, High: 12, Medium: 24, Low: 0, Unknown: 18 },
            kevSeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 },
          },
        },
        through: {
          total: 1000,
          critical: 100,
          kev: 20,
          severity: { Critical: 100, High: 300, Medium: 450, Low: 100, Unknown: 50 },
          kevSeverity: { Critical: 10, High: 8, Medium: 2, Low: 0, Unknown: 0 },
          categories: {
            OS: {
              total: 200,
              critical: 20,
              kev: 5,
              severity: { Critical: 20, High: 80, Medium: 80, Low: 20, Unknown: 0 },
              kevSeverity: { Critical: 3, High: 2, Medium: 0, Low: 0, Unknown: 0 },
            },
            Application: {
              total: 650,
              critical: 60,
              kev: 12,
              severity: { Critical: 60, High: 180, Medium: 310, Low: 70, Unknown: 30 },
              kevSeverity: { Critical: 6, High: 5, Medium: 1, Low: 0, Unknown: 0 },
            },
            Hardware: {
              total: 100,
              critical: 15,
              kev: 3,
              severity: { Critical: 15, High: 30, Medium: 40, Low: 10, Unknown: 5 },
              kevSeverity: { Critical: 1, High: 1, Medium: 1, Low: 0, Unknown: 0 },
            },
            Unknown: {
              total: 50,
              critical: 5,
              kev: 0,
              severity: { Critical: 5, High: 10, Medium: 20, Low: 0, Unknown: 15 },
              kevSeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 },
            },
          },
          insights: {
            causes: { 'CWE-79': [10, 40, 100, 10, 0, 0, 1, 0, 0, 0] },
            causeKnown: [60, 180, 250, 50, 0, 6, 5, 1, 0, 0],
            impactKnown: [100, 300, 450, 100, 0, 10, 8, 2, 0, 0],
            impacts: {
              confidentiality: [80, 220, 280, 40, 0, 8, 6, 1, 0, 0],
              integrity: [70, 200, 240, 30, 0, 7, 5, 1, 0, 0],
              availability: [90, 250, 300, 50, 0, 9, 7, 1, 0, 0],
            },
            remoteUnauthenticated: [60, 110, 130, 20, 0, 8, 5, 1, 0, 0],
            reachKnown: [100, 300, 450, 100, 0, 10, 8, 2, 0, 0],
          },
        },
        insights: {
          causes: { 'CWE-79': [12, 48, 120, 12, 0, 0, 1, 0, 0, 0] },
          causeKnown: [70, 210, 300, 60, 0, 7, 6, 1, 0, 0],
          impactKnown: [120, 360, 540, 120, 0, 12, 10, 3, 0, 0],
          impacts: {
            confidentiality: [100, 270, 340, 50, 0, 10, 8, 2, 0, 0],
            integrity: [90, 240, 280, 40, 0, 9, 7, 2, 0, 0],
            availability: [110, 300, 360, 60, 0, 11, 9, 2, 0, 0],
          },
          remoteUnauthenticated: [75, 135, 150, 25, 0, 9, 6, 2, 0, 0],
          reachKnown: [120, 360, 540, 120, 0, 12, 10, 3, 0, 0],
        },
      },
      {
        year: 2026,
        total: 1500,
        critical: 150,
        kev: 30,
        severity: { Critical: 150, High: 450, Medium: 600, Low: 150, Unknown: 150 },
        kevSeverity: { Critical: 15, High: 12, Medium: 3, Low: 0, Unknown: 0 },
        categories: {
          OS: {
            total: 300,
            critical: 30,
            kev: 8,
            severity: { Critical: 30, High: 120, Medium: 120, Low: 30, Unknown: 0 },
            kevSeverity: { Critical: 5, High: 3, Medium: 0, Low: 0, Unknown: 0 },
          },
          Application: {
            total: 900,
            critical: 90,
            kev: 18,
            severity: { Critical: 90, High: 260, Medium: 400, Low: 100, Unknown: 50 },
            kevSeverity: { Critical: 8, High: 7, Medium: 3, Low: 0, Unknown: 0 },
          },
          Hardware: {
            total: 150,
            critical: 20,
            kev: 4,
            severity: { Critical: 20, High: 50, Medium: 50, Low: 20, Unknown: 10 },
            kevSeverity: { Critical: 2, High: 2, Medium: 0, Low: 0, Unknown: 0 },
          },
          Unknown: {
            total: 150,
            critical: 10,
            kev: 0,
            severity: { Critical: 10, High: 20, Medium: 30, Low: 0, Unknown: 90 },
            kevSeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 },
          },
        },
        insights: {
          causes: {
            'CWE-79': [15, 60, 200, 25, 0, 1, 2, 0, 0, 0],
            'CWE-787': [50, 90, 40, 10, 0, 6, 4, 0, 0, 0],
          },
          causeKnown: [90, 270, 360, 80, 0, 10, 8, 2, 0, 0],
          impactKnown: [150, 450, 600, 150, 0, 15, 12, 3, 0, 0],
          impacts: {
            confidentiality: [130, 380, 410, 70, 0, 13, 10, 2, 0, 0],
            integrity: [120, 340, 350, 60, 0, 12, 9, 2, 0, 0],
            availability: [145, 420, 490, 90, 0, 14, 11, 2, 0, 0],
          },
          remoteUnauthenticated: [110, 180, 160, 30, 0, 12, 8, 2, 0, 0],
          reachKnown: [150, 450, 600, 150, 0, 15, 12, 3, 0, 0],
        },
      },
    ],
  };

  const rawMonthly = {
    schemaVersion: 1,
    generatedAt: '2026-12-03T11:33:22Z',
    all: {
      '2025': makeMonthly60([100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100]),
      '2026': makeMonthly60([100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 20]),
    },
    categories: {
      OS: {
        '2025': makeMonthly60([20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20]),
        '2026': makeMonthly60([25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 5]),
      },
      Application: {
        '2025': makeMonthly60([60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60]),
        '2026': makeMonthly60([70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 10]),
      },
      Hardware: {
        '2025': makeMonthly60([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]),
        '2026': makeMonthly60([15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 5]),
      },
      Unknown: {
        '2025': makeMonthly60([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]),
        '2026': makeMonthly60([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0]),
      },
    },
    publishers: {
      microsoft: {
        '2025': makeMonthly60([30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]),
        '2026': makeMonthly60([40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 5]),
      },
      fortinet: {
        '2025': makeMonthly60([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]),
        '2026': makeMonthly60([15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2]),
      },
      tenda: {
        '2025': makeMonthly60([20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20]),
        '2026': makeMonthly60([25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 25, 3]),
      },
    },
  };

  return { rawSummary, rawMonthly };
}

function makeSnapshot(): LandscapeSnapshot {
  const { rawSummary, rawMonthly } = makeRawFixtures();
  return handMadeSnapshot(rawSummary, rawMonthly, '2026-12-26T12:00:00.000Z');
}

function makeIntelItem(overrides: Partial<IntelItem> = {}): IntelItem {
  return {
    id: 'CVE-2026-10001',
    item_type: 'cve',
    source_id: 'nvd-cve',
    source_name: 'NVD CVE 2.0',
    title: 'Fortinet FortiOS flaw',
    summary: 'Perimeter flaw',
    url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-10001',
    published_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    ingested_at: '2026-12-21T00:00:00Z',
    cve_id: 'CVE-2026-10001',
    cvss_score: 9.8,
    cvss_vector: null,
    severity: 'CRITICAL',
    epss_score: 0.8,
    epss_percentile: 0.99,
    cwe_ids: [],
    vendors: ['fortinet'],
    products: ['fortios'],
    is_kev: true,
    kev_date_added: '2026-12-22',
    kev_due_date: '2027-01-10',
    kev_ransomware_use: 'Known',
    kev_required_action: 'Patch',
    sector_hash: 'h1',
    sector_fit_score: 70,
    biso_priority_score: 92,
    matched_vendors: ['fortinet'],
    matched_regulations: [],
    matched_actors: ['Akira'],
    matched_keywords: [],
    tags: ['RANSOMWARE'],
    ...overrides,
  };
}

describe('cvetower-landscape-charts ingestion and cache (AC1-AC2)', () => {
  let tmpDir: string;
  const year = new Date().getUTCFullYear();
  const data: FakeNvd = {
    modified: new Date(Date.now() - 60_000).toISOString(),
    files: { [year]: [cve(`${year - 1}-01-01`, { weaknesses: [{ description: [{ value: 'CWE-79' }] }], products: 'dropped' })] },
  };
  const nvd = () => data;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landscape-test-'));
    vi.stubEnv('DATA_DIR', tmpDir);
    resetSingletonDbForTests();
    resetLandscapeStateForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetLandscapeStateForTests();
    vi.unstubAllEnvs();
    resetSingletonDbForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('cvetower-landscape-charts-AC1 validates, trims, and atomically caches gzipped snapshots', async () => {
    vi.stubGlobal('fetch', nvdFetch(nvd));
    const res = await refreshLandscapeSnapshot({ force: true });
    expect(res.ok).toBe(true);
    expect(res.snapshot).not.toBeNull();
    // Only names of weaknesses that are shown, and nothing else from the records.
    expect(Object.keys(res.snapshot!.weakness_labels)).toEqual(['CWE-79']);
    expect(JSON.stringify(res.snapshot)).not.toContain('dropped');

    expect(readLandscapeSnapshot()).toEqual(res.snapshot);
    expect(fs.readdirSync(tmpDir, { recursive: true }).filter((f) => String(f).endsWith('.tmp'))).toEqual([]);
  });

  it('cvetower-landscape-charts-AC2 keeps prior cache on failure, rejects oversized payloads, and coalesces concurrent refreshes', async () => {
    const good = makeSnapshot();
    good.fetched_at = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    writeLandscapeSnapshot(good);

    // 1. Network failure keeps existing cache intact and never throws
    vi.stubGlobal('fetch', nvdFetch(() => null));
    const failRes = await refreshLandscapeSnapshot({ force: true });
    expect(failRes.ok).toBe(false);
    expect(failRes.snapshot).toEqual(good);
    expect(readLandscapeSnapshot()).toEqual(good);

    // 2. A file that is no gzip or JSON keeps existing cache intact
    resetLandscapeStateForTests();
    resetSingletonDbForTests();
    fs.rmSync(path.join(tmpDir, 'threatintel.db'), { force: true });
    for (const file of ['threatintel.db-wal', 'threatintel.db-shm']) fs.rmSync(path.join(tmpDir, file), { force: true });
    vi.stubGlobal('fetch', nvdFetch(nvd, undefined, () => Buffer.from('{bad-json')));
    const badRes = await refreshLandscapeSnapshot({ force: true });
    expect(badRes).toMatchObject({ ok: false, snapshot: good });
    expect(badRes.error).not.toContain('5 minutes');
    expect(readLandscapeSnapshot()).toEqual(good);

    // 3. Oversized data is refused before the end
    let sent = 0;
    const endless = async function* () {
      while (true) {
        sent++;
        yield Buffer.alloc(100);
      }
    };
    const drain = async () => {
      for await (const chunk of limited(1000)(endless())) void chunk;
    };
    await expect(drain()).rejects.toThrow('too large');
    expect(sent).toBe(11);

    // 4. Concurrent refreshes share a single download
    vi.stubEnv('DATA_DIR', path.join(tmpDir, 'concurrent'));
    resetSingletonDbForTests();
    resetLandscapeStateForTests();
    const urls: string[] = [];
    vi.stubGlobal('fetch', nvdFetch(nvd, (url) => urls.push(url)));
    const [r1, r2] = await Promise.all([refreshLandscapeSnapshot({ force: true }), refreshLandscapeSnapshot({ force: true })]);
    expect([r1.ok, r2.ok]).toEqual([true, true]);
    expect(urls.length).toBe(new Set(urls).size);
  });
});

describe('cvetower-landscape-charts pure analytics (AC3-AC7)', () => {
  const allSev = new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES);

  it('cvetower-landscape-charts-AC3 switches between matched YTD and full-year comparison accurately', () => {
    const snap = makeSnapshot();

    // 2026 is partialYear => 2025 uses its .through slice (1000) instead of full year (1200)
    const matchedView = computeLandscapeView(snap, { year: 2026, comparison: 2025, severities: allSev });
    expect(matchedView.matched_period).toBe(true);
    expect(matchedView.period_note).toContain('MATCHED YTD');
    expect(matchedView.kpis[0]).toMatchObject({ id: 'unique', value: 1500, comparison: 1000, delta_pct: 50 });

    // 2025 vs 2024 are both completed years => full year 1200 vs 1000
    const fullView = computeLandscapeView(snap, { year: 2025, comparison: 2024, severities: allSev });
    expect(fullView.matched_period).toBe(false);
    expect(fullView.period_note).toContain('FULL PUBLICATION YEAR');
    expect(fullView.kpis[0]).toMatchObject({ id: 'unique', value: 1200, comparison: 1000, delta_pct: 20 });
  });

  it('cvetower-landscape-charts-AC4 computes KPIs and Signal cards accurately under severity filters', () => {
    const snap = makeSnapshot();
    const view = computeLandscapeView(snap, { year: 2026, comparison: 2025, severities: allSev });

    expect(view.kpis.map((k) => [k.id, k.value])).toEqual([
      ['unique', 1500],
      ['critical', 150],
      ['kev', 30],
      ['catalog', 1810],
    ]);

    expect(view.signals.find((s) => s.id === 'kev_share')?.value).toBe('2.0%');
    expect(view.signals.find((s) => s.id === 'remote_unauth')?.value).toBe('480');
    expect(view.signals.find((s) => s.id === 'top_cwe')).toMatchObject({
      value: 'CWE-79',
    });
    expect(view.signals.find((s) => s.id === 'top_cwe')?.note).toContain('Cross-site Scripting');
    expect(view.signals.find((s) => s.id === 'top_impact')?.value).toBe('AVAILABILITY');

    // Critical-only filter shifts top CWE to CWE-787 (50 crit vs 15 crit for CWE-79)
    const critOnly = computeLandscapeView(snap, {
      year: 2026,
      comparison: 2025,
      severities: new Set<LandscapeSeverity>(['Critical']),
    });
    expect(critOnly.kpis[0].value).toBe(150);
    expect(critOnly.signals.find((s) => s.id === 'top_cwe')?.value).toBe('CWE-787');
    expect(critOnly.signals.find((s) => s.id === 'kev_share')?.value).toBe('10.0%');
  });

  it('cvetower-landscape-charts-AC5 builds multi-year vulnerability and category trajectories', () => {
    const snap = makeSnapshot();
    const viewAll = computeLandscapeView(snap, {
      year: 2026,
      comparison: 2025,
      severities: allSev,
      catTrendMetric: 'kev',
    });

    expect(viewAll.year_trend.years).toEqual([2024, 2025, 2026]);
    expect(viewAll.year_trend.series.map((s) => s.id)).toEqual(['all', 'crit', 'kev']);
    expect(viewAll.year_trend.series[0].values).toEqual([1000, 1000, 1500]);

    expect(viewAll.category_trend.metric).toBe('kev');
    expect(viewAll.category_trend.series.map((s) => s.id)).toEqual(['OS', 'Application', 'Hardware', 'Unknown']);
    expect(viewAll.category_trend.series.find((s) => s.id === 'OS')?.values).toEqual([5, 5, 8]);
  });

  it('cvetower-landscape-charts-AC6 decodes 60-int monthly arrays, marks partial months, and computes OLS trendline', () => {
    const snap = makeSnapshot();
    const monthly = computeMonthlyLandscape(snap, {
      year: 2026,
      comparison: 2025,
      severities: allSev,
      scope: 'all',
    });

    expect(monthly.months).toHaveLength(12);
    // Coverage ends 2026-12-03 => December (month 12) is partial
    expect(monthly.partial_month).toBe(12);
    expect(monthly.months[11].is_partial).toBe(true);
    expect(monthly.months[0].is_partial).toBe(false);
    // Complete months Jan..Nov increase by +10 every month => exact slope +10.0
    expect(monthly.trendline?.slope).toBe(10);
    expect(monthly.trendline?.points).toHaveLength(11);

    // Publisher scope decodes publisher series cleanly
    const pubMonthly = computeMonthlyLandscape(snap, {
      year: 2026,
      comparison: 2025,
      severities: allSev,
      scope: 'publisher',
      subject: 'microsoft',
    });
    expect(pubMonthly.subject_label).toBe('MICROSOFT');
    expect(pubMonthly.months[0].current_total).toBe(40);
    expect(pubMonthly.months[0].comparison_total).toBe(30);

    // Degenerate single point yields null trendline
    expect(computeLinearTrendline([{ index: 0, value: 100 }])).toBeNull();
  });

  it('cvetower-landscape-charts-AC7 intersects sector vendors with public publishers without leaking private names', () => {
    const snap = makeSnapshot();
    const matched = matchSectorPublishers(snap, [
      'Microsoft',
      'Fortinet FortiOS',
      'PrivateSecretInternalVendorXYZ',
    ]);
    expect(matched.sort()).toEqual(['fortinet', 'microsoft']);
    expect(matched).not.toContain('tenda');
    expect(matched.join(' ')).not.toContain('PrivateSecretInternalVendorXYZ');

    const overlay = computeSectorOverlay(snap, matched, {
      year: 2026,
      comparison: 2025,
      severities: allSev,
    });
    expect(overlay.matched_count).toBe(2);
    expect(overlay.publishers[0].publisher).toBe('microsoft');
    expect(overlay.publishers[1].publisher).toBe('fortinet');
    expect(overlay.total_current).toBeGreaterThan(overlay.total_comparison);
  });
});

describe('cvetower-landscape-charts API route and UI safety (AC8-AC12)', () => {
  const savedDataDir = process.env.DATA_DIR;
  let apiTmpDir: string;

  beforeAll(() => {
    apiTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landscape-api-'));
    process.env.DATA_DIR = apiTmpDir;
    resetSingletonDbForTests();
    resetLandscapeStateForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetLandscapeStateForTests();
  });

  afterAll(() => {
    resetSingletonDbForTests();
    if (savedDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = savedDataDir;
    fs.rmSync(apiTmpDir, { recursive: true, force: true });
  });

  it('cvetower-landscape-charts-AC8 GET /api/charts/landscape serves cached data and falls back gracefully offline', async () => {
    // Offline with empty cache => available: false, HTTP 200
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    const offlineRes = await landscapeGet();
    expect(offlineRes.status).toBe(200);
    const offlineBody = (await offlineRes.json()) as LandscapeApiResponse;
    expect(offlineBody.available).toBe(false);
    expect(offlineBody.status).toBe('unavailable');
    expect(offlineBody.snapshot).toBeNull();

    // Cached snapshot present => available: true + sector publisher intersection
    const snap = makeSnapshot();
    writeLandscapeSnapshot(snap);
    const cachedRes = await landscapeGet();
    expect(cachedRes.status).toBe(200);
    const cachedBody = (await cachedRes.json()) as LandscapeApiResponse;
    expect(cachedBody.available).toBe(true);
    expect(cachedBody.status).toBe('ready');
    expect(cachedBody.snapshot?.catalog_kev).toBe(1810);
    expect(cachedBody.sector_publishers).toContain('microsoft');
    expect(cachedBody.sector_publishers).toContain('fortinet');
    expect(cachedBody.sector_publishers).not.toContain('tenda');
  });

  it('cvetower-landscape-charts-AC9 keeps all 5 existing Live Ops charts intact and renders sub-tabs', () => {
    const charts = buildTerminalCharts([makeIntelItem()], Date.parse('2026-12-26T12:00:00Z'));
    const html = renderToStaticMarkup(
      React.createElement(ChartsObservatoryView, {
        charts,
        sectorCode: 'FIN-P&C',
        sectorName: 'Financial Services & P&C Insurance',
        onCloseToGrid: () => {},
        onInspectId: () => {},
        onFilterQuery: () => {},
      })
    );

    expect(html).toContain('ALL');
    expect(html).toContain('LIVE OPS (5)');
    expect(html).toContain('GLOBAL LANDSCAPE');
    expect(html).toContain('01 // CVEs per Month: This Year vs. Last Year');
    expect(html).toContain('02 // Prioritise Patching by Exploitation');
    expect(html).toContain('03 // Time-to-Exploit Compression');
    expect(html).toContain('04 // Technology Exposure Surface');
    expect(html).toContain('05 // Ransomware &amp; Extortion Velocity');
  });

  it('cvetower-landscape-charts-AC10 renders KPIs, Signals, Sector Strip, and charts 06-10 with accessible encodings', () => {
    const charts = buildTerminalCharts([makeIntelItem()], Date.parse('2026-12-26T12:00:00Z'));
    const snap = makeSnapshot();
    const initialLandscape: LandscapeApiResponse = {
      available: true,
      status: 'ready',
      snapshot: snap,
      sector_publishers: ['microsoft', 'fortinet'],
      sector_code: 'FIN-P&C',
      sector_name: 'Financial Services & P&C Insurance',
      stale: false,
      last_error_at: null,
    };

    const html = renderToStaticMarkup(
      React.createElement(ChartsObservatoryView, {
        charts,
        sectorCode: 'FIN-P&C',
        sectorName: 'Financial Services & P&C Insurance',
        initialLandscape,
        onCloseToGrid: () => {},
        onInspectId: () => {},
        onFilterQuery: () => {},
      })
    );

    for (const expected of [
      'UNIQUE CVES PUBLISHED',
      'CRITICAL CVES',
      'CVES IN CISA KEV',
      'FULL KEV CATALOG',
      'KNOWN EXPLOITATION',
      'NETWORK · NO PRIVILEGES',
      'LEADING WEAKNESS (CWE)',
      'LEADING POTENTIAL IMPACT',
      'FIN-P&amp;C TRACKED PUBLISHERS IN GLOBAL LANDSCAPE',
      '06 // Multi-Year Vulnerability Trajectory',
      '07 // Category Trajectory by Year',
      '08 // Monthly Breakdown by Severity &amp; Scope',
      '09 // Severity Distribution (Year vs. Comparison)',
      '10 // Product Category Breakdown (Year vs. Comparison)',
      'VIEW AS TABLE',
      'stroke-dasharray',
      'landscape-comp-hatch',
    ]) {
      expect(html).toContain(expected);
    }

    // Publisher dropdown pins [SECTOR] optgroup ahead of general publishers
    const monthlyModel = computeMonthlyLandscape(snap, {
      year: 2026,
      comparison: 2025,
      severities: new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES),
      scope: 'publisher',
      subject: 'microsoft',
    });
    const pubHtml = renderToStaticMarkup(
      React.createElement(MonthlySeverityBreakdownChart, {
        model: monthlyModel,
        severities: new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES),
        scope: 'publisher',
        subject: 'microsoft',
        onScopeChange: () => {},
        onSubjectChange: () => {},
        allPublishers: ['microsoft', 'fortinet', 'tenda'],
        sectorPublishers: ['microsoft', 'fortinet'],
      })
    );
    expect(pubHtml).toContain('SECTOR TRACKED PUBLISHERS');
    expect(pubHtml).toContain('[SECTOR] MICROSOFT');
    expect(pubHtml.indexOf('[SECTOR] MICROSOFT')).toBeLessThan(pubHtml.indexOf('TENDA'));
  });

  it('cvetower-landscape-charts-AC11 escapes untrusted HTML and never references hidden config filenames in UI components', () => {
    const charts = buildTerminalCharts([makeIntelItem()], Date.parse('2026-12-26T12:00:00Z'));
    const snap = makeSnapshot();
    snap.weakness_labels['CWE-79'] = '<script>alert(1)</script> XSS Label';

    const html = renderToStaticMarkup(
      React.createElement(ChartsObservatoryView, {
        charts,
        sectorCode: 'FIN-P&C',
        sectorName: 'Financial Services & P&C Insurance',
        initialLandscape: {
          available: true,
          status: 'ready',
          snapshot: snap,
          sector_publishers: ['microsoft'],
          sector_code: 'FIN-P&C',
          sector_name: 'Financial Services & P&C Insurance',
          stale: false,
          last_error_at: null,
        },
        onCloseToGrid: () => {},
        onInspectId: () => {},
        onFilterQuery: () => {},
      })
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const landscapeSrc = codeOnly(
      path.join(process.cwd(), 'src/components/terminal/charts/LandscapeCharts.tsx')
    ).toLowerCase();
    expect(landscapeSrc).not.toContain('dangerouslysetinnerhtml');
    for (const forbidden of ['raw_yaml', 'config_path', 'sector.config', 'yaml', 'single-file']) {
      expect(landscapeSrc).not.toContain(forbidden);
    }
  });

  it('cvetower-landscape-charts-AC12 renders gracefully when landscape snapshot is unavailable and stays narrow-safe', () => {
    const charts = buildTerminalCharts([makeIntelItem()], Date.parse('2026-12-26T12:00:00Z'));
    const html = renderToStaticMarkup(
      React.createElement(ChartsObservatoryView, {
        charts,
        sectorCode: 'FIN-P&C',
        sectorName: 'Financial Services & P&C Insurance',
        initialLandscape: {
          available: false,
          status: 'unavailable',
          snapshot: null,
          sector_publishers: [],
          sector_code: 'FIN-P&C',
          sector_name: 'Financial Services & P&C Insurance',
          stale: true,
          last_error_at: '2026-12-26T11:00:00Z',
        },
        onCloseToGrid: () => {},
        onInspectId: () => {},
        onFilterQuery: () => {},
      })
    );
    expect(html).toContain('GLOBAL LANDSCAPE SNAPSHOT UNAVAILABLE');
    expect(html).toContain('RETRY LANDSCAPE');
    // Live Ops charts still render cleanly alongside the unavailable notice
    expect(html).toContain('01 // CVEs per Month: This Year vs. Last Year');
  });
});
