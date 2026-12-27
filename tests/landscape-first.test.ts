import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildDefaultLandscapeState, GlobalLandscapeSection } from '@/components/terminal/charts/LandscapeCharts';
import { ChartsObservatoryView } from '@/components/terminal/ChartsObservatoryView';
import { buildTerminalCharts } from '@/lib/charts';
import type { LandscapeApiResponse } from '@/lib/landscape';
import { handMadeSnapshot } from './nvd-files.helpers';

const END = '2026-12-03T11:00:00Z';
const byYear = <T,>(value: T) => ({ 2025: value, 2026: value });
const months = Array.from({ length: 60 }, (_, i) => (i % 5 === 1 ? 10 : 0));
const snapshot = handMadeSnapshot(
  {
    schemaVersion: 1,
    generatedAt: END,
    coverage: { start: '2020-01-01T00:00:00Z', end: END },
    comparisonWindow: { partialYear: 2026, endMonthDay: '12-03' },
    totalCves: 777,
    years: [2025, 2026].map((year) => ({ year, total: 100, severity: { High: 100 } })),
  },
  { schemaVersion: 1, generatedAt: END, all: byYear(months), publishers: { microsoft: byYear(months) } },
  END
);
const ready: LandscapeApiResponse = {
  available: true, status: 'ready', snapshot, sector_publishers: ['microsoft'], sector_code: 'X', sector_name: 'X', stale: false, last_error_at: null,
};
const nothing = () => {};
const view = (initialLandscape?: LandscapeApiResponse | null) =>
  renderToStaticMarkup(
    React.createElement(ChartsObservatoryView, {
      charts: buildTerminalCharts([], Date.parse(END)), sectorCode: 'X', sectorName: 'X', initialLandscape,
      onCloseToGrid: nothing, onInspectId: nothing, onFilterQuery: nothing,
    })
  );
const order = (html: string) =>
  html.match(/GLOBAL VULNERABILITY LANDSCAPE \/\/|UNIQUE CVES PUBLISHED|TRACKED PUBLISHERS IN|(?<=>)(?:0[1-9]|10)(?= \/\/ )/g) ?? [];
const BLOCK = ['GLOBAL VULNERABILITY LANDSCAPE //', 'UNIQUE CVES PUBLISHED', 'TRACKED PUBLISHERS IN'];

describe('landscape-first', () => {
  it('landscape-first-AC1 the landscape, 08 and 09 come before 01, and every chart appears once', () => {
    expect(order(view(ready))).toEqual([...BLOCK, '08', '09', '01', '02', '03', '04', '05', '06', '07', '10']);
  });

  it('landscape-first-AC2 the landscape on its own keeps its order', () => {
    const html = renderToStaticMarkup(
      React.createElement(GlobalLandscapeSection, {
        response: ready, loading: false, refreshing: false, state: buildDefaultLandscapeState(snapshot, ['microsoft']),
        onStateChange: nothing, onRefresh: nothing, onEnlarge: nothing, onFilterQuery: nothing,
      })
    );
    expect(order(html)).toEqual([...BLOCK, '06', '07', '08', '09', '10']);
  });

  it('landscape-first-AC3 without data one message stands first and the live charts stay', () => {
    for (const [html, message] of [
      [view(null), 'GLOBAL LANDSCAPE SNAPSHOT UNAVAILABLE'],
      [view(undefined), 'Loading global vulnerability landscape'],
    ]) {
      expect(html.split(message)).toHaveLength(2);
      expect(html.indexOf(message)).toBeLessThan(html.indexOf('01 // '));
      expect(order(html)).toEqual(['01', '02', '03', '04', '05']);
    }
  });
});
