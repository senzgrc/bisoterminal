import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildCveYearComparison,
  buildCvssEpssScatter,
  buildDailySparkline,
  buildRansomwareVelocity,
  buildTechSurfaceBreakdown,
  buildTerminalCharts,
  buildTimeToExploitBuckets,
} from '@/lib/charts';
import { ChartsObservatoryView } from '@/components/terminal/ChartsObservatoryView';
import { ChartsRadarTab } from '@/components/terminal/ChartsRadarTab';
import { MiniSparklineSvg, VulnDistributionStrip } from '@/components/terminal/charts/SvgCharts';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import type { IntelItem } from '@/lib/types';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();

function makeItem(overrides: Partial<IntelItem> = {}): IntelItem {
  return {
    id: 'CVE-2026-10001',
    item_type: 'cve',
    source_id: 'nvd-cve',
    source_name: 'NVD CVE 2.0',
    title: 'Fortinet FortiOS vulnerability',
    summary: 'Perimeter appliance flaw',
    url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-10001',
    published_at: daysAgo(2),
    updated_at: daysAgo(2),
    ingested_at: daysAgo(1),
    cve_id: 'CVE-2026-10001',
    cvss_score: 9.8,
    cvss_vector: null,
    severity: 'CRITICAL',
    epss_score: 0.75,
    epss_percentile: 0.99,
    cwe_ids: [],
    vendors: ['fortinet'],
    products: ['fortios'],
    is_kev: false,
    kev_date_added: null,
    kev_due_date: null,
    kev_ransomware_use: null,
    kev_required_action: null,
    sector_hash: 'h1',
    sector_fit_score: 50,
    biso_priority_score: 80,
    matched_vendors: ['fortinet'],
    matched_regulations: [],
    matched_actors: [],
    matched_keywords: [],
    tags: [],
    ...overrides,
  };
}

describe('terminal-charts-observatory analytics (AC1-AC5)', () => {
  it('terminal-charts-observatory-AC1 builds monthly series for both years without NaN on an empty history', () => {
    const empty = buildCveYearComparison({ months: {}, same_date: {}, last_ok_at: null, last_error_at: null }, null, NOW);
    for (const series of [empty.all, empty.exploited]) {
      expect(series.months).toHaveLength(12);
      expect(series.months.every((m) => m.this_year === null && m.last_year === null && m.change_pct === null)).toBe(true);
      expect(series.ytd).toEqual({ this_year: null, last_year: null, change_pct: null, incomplete: true });
    }
  });

  it('terminal-charts-observatory-AC2 places CVEs into the exact CVSS x EPSS quadrants', () => {
    const items = [
      makeItem({ id: 'Q-URGENT', cvss_score: 9.8, epss_score: 0.65, is_kev: true }),
      makeItem({ id: 'Q-STEALTH', cvss_score: 5.3, epss_score: 0.42, is_kev: false }),
      makeItem({ id: 'Q-HICVSS', cvss_score: 8.8, epss_score: 0.02, is_kev: false }),
      makeItem({ id: 'Q-LOW', cvss_score: 4.1, epss_score: 0.01, is_kev: false }),
    ];
    const q = buildCvssEpssScatter(items);
    expect(q.points).toHaveLength(4);
    expect(q.counts).toEqual({ urgent: 1, stealth: 1, highCvssLowEpss: 1, low: 1 });
    expect(q.points.find((p) => p.id === 'Q-URGENT')?.isKev).toBe(true);
  });

  it('terminal-charts-observatory-AC3 buckets Time-to-Exploit accurately and computes median days', () => {
    const items = [
      makeItem({ id: 'K-0', is_kev: true, published_at: '2026-12-20T00:00:00Z', kev_date_added: '2026-12-20' }),
      makeItem({ id: 'K-5', is_kev: true, published_at: '2026-12-15T00:00:00Z', kev_date_added: '2026-12-20' }),
      makeItem({ id: 'K-20', is_kev: true, published_at: '2026-12-01T00:00:00Z', kev_date_added: '2026-12-21' }),
      makeItem({ id: 'K-60', is_kev: true, published_at: '2026-10-20T00:00:00Z', kev_date_added: '2026-12-19' }),
      makeItem({ id: 'K-BAD', is_kev: true, published_at: 'bad', kev_date_added: 'bad' }),
    ];
    const tte = buildTimeToExploitBuckets(items);
    expect(tte.measured_count).toBe(4);
    expect(tte.median_days).toBe(13); // avg(5, 20) rounded
    expect(tte.buckets.find((b) => b.id === 'zero_day')?.count).toBe(1);
    expect(tte.buckets.find((b) => b.id === 'd1_7')?.count).toBe(1);
    expect(tte.buckets.find((b) => b.id === 'd8_30')?.count).toBe(1);
    expect(tte.buckets.find((b) => b.id === 'd31_90')?.count).toBe(1);
  });

  it('terminal-charts-observatory-AC4 classifies technology exposure surfaces accurately', () => {
    const items = [
      makeItem({ id: 'N1', title: 'Fortinet FortiOS VPN flaw', is_kev: true, vendors: ['fortinet'], products: ['fortios'] }),
      makeItem({ id: 'C1', title: 'Okta SSO cloud bypass', summary: 'Cloud identity issue', is_kev: false, vendors: ['okta'], products: ['sso'] }),
      makeItem({ id: 'E1', title: 'Guidewire claims server flaw', summary: 'Policy platform flaw', is_kev: false, vendors: ['guidewire'], products: ['claimcenter'] }),
      makeItem({ id: 'B1', title: 'Chrome V8 sandbox escape', summary: 'Browser engine bug', is_kev: true, vendors: ['google'], products: ['chrome'] }),
    ];
    const surfaces = buildTechSurfaceBreakdown(items);
    expect(surfaces.find((s) => s.id === 'network')).toMatchObject({ cves: 1, kevs: 1 });
    expect(surfaces.find((s) => s.id === 'cloud_saas')).toMatchObject({ cves: 1, kevs: 0 });
    expect(surfaces.find((s) => s.id === 'enterprise')).toMatchObject({ cves: 1, kevs: 0 });
    expect(surfaces.find((s) => s.id === 'browsers')).toMatchObject({ cves: 1, kevs: 1 });
  });

  it('terminal-charts-observatory-AC5 builds ransomware velocity, top groups, and 14d sparkline', () => {
    const items = [
      makeItem({
        id: 'R1',
        item_type: 'news',
        published_at: daysAgo(1),
        tags: ['RANSOMWARE'],
        matched_actors: ['Akira'],
        sector_fit_score: 60,
      }),
      makeItem({
        id: 'R2',
        item_type: 'news',
        published_at: daysAgo(1),
        tags: ['RANSOMWARE'],
        matched_actors: ['Akira'],
        sector_fit_score: 5,
      }),
    ];
    const rv = buildRansomwareVelocity(items, 14, NOW);
    expect(rv.series).toHaveLength(14);
    expect(rv.series.reduce((s, d) => s + d.total, 0)).toBe(2);
    expect(rv.series.reduce((s, d) => s + d.sector, 0)).toBe(1);
    expect(rv.top_groups[0]).toEqual({ name: 'Akira', count: 2 });

    const spark = buildDailySparkline(items, 14, NOW);
    expect(spark).toHaveLength(14);
    expect(spark.reduce((s, d) => s + d.count, 0)).toBe(1);
  });
});

describe('terminal-charts-observatory UI & safety (AC6-AC7)', () => {
  it('terminal-charts-observatory-AC6 renders all 5 SVG charts, Enlarge buttons, How to read it, and escapes untrusted titles', () => {
    const charts = buildTerminalCharts(
      [
        makeItem({
          id: 'CVE-XSS',
          title: '<img src=x onerror=alert(1)> Fortinet flaw',
          is_kev: true,
          kev_date_added: daysAgo(0).slice(0, 10),
          tags: ['RANSOMWARE'],
          matched_actors: ['Akira'],
        }),
      ],
      NOW
    );

    const obsHtml = renderToStaticMarkup(
      React.createElement(ChartsObservatoryView, {
        charts,
        sectorCode: 'FIN-P&C',
        sectorName: 'Financial Services & P&C Insurance',
        onCloseToGrid: () => {},
        onInspectId: () => {},
        onFilterQuery: () => {},
      })
    );
    expect(obsHtml).toContain('<svg');
    expect(obsHtml).toContain('HOW TO READ IT');
    expect(obsHtml).toContain('Enlarge');
    expect(obsHtml).toContain('Prioritise Patching by Exploitation');
    expect(obsHtml).toContain('CVEs per Month: This Year vs. Last Year');
    expect(obsHtml).toContain('Time-to-Exploit Compression');
    expect(obsHtml).toContain('Technology Exposure Surface');
    expect(obsHtml).toContain('Ransomware &amp; Extortion Velocity');
    expect(obsHtml).not.toContain('<img ');

    const radarHtml = renderToStaticMarkup(
      React.createElement(ChartsRadarTab, { charts, onInspectId: () => {}, onOpenCharts: () => {} })
    );
    expect(radarHtml).toContain('FULL OBSERVATORY');
    expect(radarHtml).toContain('<svg');

    const sparkHtml = renderToStaticMarkup(
      React.createElement(MiniSparklineSvg, { points: charts.sparkline_14d })
    );
    expect(sparkHtml).toContain('<polyline');

    const stripHtml = renderToStaticMarkup(
      React.createElement(VulnDistributionStrip, { counts: charts.cvss_epss.counts })
    );
    expect(stripHtml).toContain('URG');
  });

  it('terminal-charts-observatory-AC7 keeps VulnMonitorPane working when optional chart props are omitted', () => {
    const html = renderToStaticMarkup(
      React.createElement(VulnMonitorPane, {
        vulns: [makeItem()],
        advisories: [],
        selectedId: null,
        isMaximized: false,
        onToggleMaximize: () => {},
        onSelectItem: () => {},
      })
    );
    expect(html).toContain('CVE-2026-10001');
  });
});
