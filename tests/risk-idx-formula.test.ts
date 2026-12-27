import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RiskIndexPanel } from '@/components/terminal/RiskIndexPanel';
import { computeThreatIndex } from '@/lib/scoring/sector-scorer';
import type { IntelItem, ThreatIndex } from '@/lib/types';
import { codeOnly } from './source-without-comments';

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

let seq = 0;
function item(ageMs: number, o: Partial<IntelItem> = {}): IntelItem {
  const id = `item-${seq++}`;
  return {
    id,
    item_type: 'advisory',
    source_id: 'test',
    source_name: 'Test',
    title: id,
    summary: '',
    url: '',
    published_at: ago(ageMs),
    updated_at: ago(ageMs),
    ingested_at: ago(HOUR),
    cve_id: null,
    cvss_score: null,
    cvss_vector: null,
    severity: 'HIGH',
    epss_score: null,
    epss_percentile: null,
    cwe_ids: [],
    vendors: [],
    products: [],
    is_kev: false,
    kev_date_added: null,
    kev_due_date: null,
    kev_ransomware_use: null,
    kev_required_action: null,
    sector_hash: '',
    sector_fit_score: 50,
    biso_priority_score: 100,
    matched_vendors: [],
    matched_regulations: [],
    matched_actors: [],
    matched_keywords: [],
    tags: [],
    ...o,
  };
}
/** KEV whose publication date equals its KEV date. */
const kev = (ageMs: number, o: Partial<IntelItem> = {}) =>
  item(ageMs, { item_type: 'cve', is_kev: true, kev_date_added: ago(ageMs), ...o });
const news = (ageMs: number, o: Partial<IntelItem> = {}) => item(ageMs, { item_type: 'news', ...o });
const many = (n: number, make: () => IntelItem) => Array.from({ length: n }, make);

const run = (items: IntelItem[], at = NOW) => computeThreatIndex(items, at);
const points = (r: ThreatIndex) => r.components.map((c) => c.points);
const values = (r: ThreatIndex) => r.components.map((c) => c.value);

describe('RISK IDX age weight', () => {
  it.each([
    [0, 65],
    [7, 65],
    [48.5, 45.5],
    [90, 26],
    [400, 26],
  ])('risk-idx-formula-AC1 advisory aged %s days scores %s', (days, score) => {
    expect(run([item(days * DAY)]).score).toBe(score);
  });

  it('risk-idx-formula-AC1 weight starts to fall only after exactly 7 days', () => {
    const atSeven = run([item(7 * DAY)]);
    expect(atSeven.components[0].value).toBe(100);
    // Rounding hides 1 ms, so also check a step large enough to show.
    expect(run([item(7 * DAY + 1)]).score).toBe(65);
    expect(run([item(8 * DAY)]).score).toBe(64.5);
    expect(run([item(89 * DAY)]).score).toBe(26.5);
    expect(run([item(90 * DAY + 1)]).score).toBe(26);
  });

  it('risk-idx-formula-AC1 age uses the latest of publication and KEV date not after T', () => {
    const old = { item_type: 'cve' as const, is_kev: true };
    expect(run([item(200 * DAY, { ...old, kev_date_added: ago(DAY) })]).score).toBe(65 + 3 + 0.6);
    // Publication newer than the KEV date.
    expect(run([item(0, { ...old, kev_date_added: ago(200 * DAY) })]).score).toBe(65);
    // A KEV date after T is ignored for age and counts.
    const future = run([item(200 * DAY, { ...old, kev_date_added: ago(-DAY) })]);
    expect(points(future)).toEqual([26, 0, 0, 0]);
    // A future publication date is known through its KEV date.
    const byKev = run([item(-DAY, { ...old, kev_date_added: ago(0) })]);
    expect(points(byKev)).toEqual([65, 3, 0.6, 0]);
  });

  it('risk-idx-formula-AC1 missing or invalid KEV date falls back to the publication date', () => {
    for (const bad of [null, 'not-a-date']) {
      const r = run([item(2 * DAY, { is_kev: true, kev_date_added: bad })]);
      expect(points(r)).toEqual([65, 3, 0.6, 0]);
    }
  });
});

const advisories = () => many(10, () => item(48.5 * DAY, { biso_priority_score: 80 }));
const activeWeek = () => [
  ...many(5, () => kev(2 * DAY, { biso_priority_score: 90 })),
  ...advisories(),
  ...many(4, () => news(HOUR, { biso_priority_score: 60 })),
];
const quietWeek = () => [...many(5, () => kev(90 * DAY, { biso_priority_score: 90 })), ...advisories()];

describe('RISK IDX active and quiet week', () => {
  it.each([
    ['active', activeWeek, 68.4, [44.5, 15, 3, 6], 68.5, 'HIGH', 62.0, 6.5],
    ['quiet', quietWeek, 49.3, [32.1, 0, 0, 0], 32.1, 'GUARDED', 32.5, -0.4],
  ] as const)(
    'risk-idx-formula-AC2 %s week',
    (_name, make, top, pts, score, level, before, delta) => {
      const items = make();
      const r = run(items);
      expect(r.components[0].value).toBe(top);
      expect(points(r)).toEqual(pts);
      expect(r.score).toBe(score);
      expect(r.level).toBe(level);
      expect(run(items, NOW - DAY).score).toBe(before);
      expect(r.delta_24h).toBe(delta);
    }
  );

  it('risk-idx-formula-AC2 quiet week scores lower than the active week', () => {
    expect(run(quietWeek()).score).toBeLessThan(run(activeWeek()).score);
  });
});

describe('RISK IDX sector KEVs', () => {
  const half = (n: number, days: number) =>
    many(n, () => kev(days * DAY, { biso_priority_score: 50 }));

  it.each([
    [11, 20, 11, [29.4, 0, 6.6, 0], 36.0, 'GUARDED'],
    [22, 20, 22, [29.4, 0, 12, 0], 41.4, 'ELEVATED'],
    [22, 31, 0, [26.9, 0, 0, 0], 26.9, 'GUARDED'],
  ] as const)(
    'risk-idx-formula-AC3 %s KEVs added %s days ago',
    (n, days, value, pts, score, level) => {
      const r = run(half(n, days));
      expect(r.components[2].value).toBe(value);
      expect(points(r)).toEqual(pts);
      expect(r.score).toBe(score);
      expect(r.level).toBe(level);
    }
  );

  it('risk-idx-formula-AC3 30 days counts, 1 ms older does not, 20 reaches the maximum', () => {
    expect(values(run([kev(30 * DAY)]))[2]).toBe(1);
    expect(values(run([kev(30 * DAY + 1)]))[2]).toBe(0);
    expect(points(run(half(20, 30)))[2]).toBe(12);
    expect(points(run(half(19, 30)))[2]).toBe(11.4);
  });

  it('risk-idx-formula-AC3 recent KEVs: 7 days counts, 1 ms older does not, fit is ignored', () => {
    expect(points(run([kev(7 * DAY)]))[1]).toBe(3);
    expect(points(run([kev(7 * DAY + 1)]))[1]).toBe(0);
    const unmatched = run([kev(DAY, { sector_fit_score: 19 })]);
    expect(values(unmatched).slice(1)).toEqual([1, 0, 0]);
    expect(values(run([kev(DAY, { sector_fit_score: 20 })])).slice(1)).toEqual([1, 1, 0]);
  });

  it('risk-idx-formula-AC3 sector news: 24 hours counts, 1 ms older does not', () => {
    expect(points(run([news(DAY)]))[3]).toBe(1.5);
    expect(points(run([news(DAY + 1)]))[3]).toBe(0);
    expect(points(run([news(0)]))[3]).toBe(1.5);
    expect(points(run([news(-1)]))[3]).toBe(0);
  });
});

describe('RISK IDX 24 hour change', () => {
  const cve = (ageMs: number, o: Partial<IntelItem> = {}) =>
    item(ageMs, { item_type: 'cve', biso_priority_score: 80, ...o });

  it.each([
    [
      'CVE 200 days old, added to KEV 12 hours ago',
      () => cve(200 * DAY, { is_kev: true, kev_date_added: ago(12 * HOUR) }),
      55.6,
      20.8,
      34.8,
    ],
    ['KEV added 7.5 days ago', () => kev(7.5 * DAY, { biso_priority_score: 80 }), 52.4, 55.6, -3.2],
    ['advisory 3 days ago', () => item(3 * DAY, { biso_priority_score: 80 }), 52.0, 52.0, 0],
    ['advisory 1 hour ago', () => item(HOUR, { biso_priority_score: 80 }), 52.0, 0, 52.0],
  ] as const)('risk-idx-formula-AC4 %s', (_name, make, score, before, delta) => {
    const items = [make()];
    expect(run(items).score).toBe(score);
    expect(run(items, NOW - DAY).score).toBe(before);
    expect(run(items).delta_24h).toBe(delta);
  });

  it('risk-idx-formula-AC4 an item published exactly 24 hours ago was already known', () => {
    expect(run([item(DAY)]).delta_24h).toBe(0);
    expect(run([item(DAY - 1)]).delta_24h).toBe(65);
  });

  it('risk-idx-formula-AC4 change is not limited to 15', () => {
    const fresh = [...many(6, () => kev(HOUR)), ...many(7, () => news(HOUR))];
    expect(run(fresh).delta_24h).toBe(run(fresh).score);
    expect(run(fresh).delta_24h).toBeGreaterThan(15);
  });

  it('risk-idx-formula-AC4 change is 0 when the score is cut to 100 at both moments', () => {
    const full = [
      ...many(34, () => kev(2 * DAY)),
      ...many(4, () => news(HOUR)),
      ...many(4, () => news(25 * HOUR)),
    ];
    expect(run(full, NOW - DAY).score).toBe(100);
    expect(run(full).score).toBe(100);
    expect(run(full).delta_24h).toBe(0);
  });
});

describe('RISK IDX new items beat old ones', () => {
  it('risk-idx-formula-AC5 a new priority 50 item enters the top 15', () => {
    const items = [
      ...many(15, () => item(100 * DAY, { biso_priority_score: 95 })),
      item(HOUR, { biso_priority_score: 50 }),
    ];
    const r = run(items);
    expect(r.components[0].value).toBe(38.8);
    expect(r.score).toBe(25.2);
    expect(r.delta_24h).toBe(0.5);
  });
});

describe('RISK IDX bad dates and empty data', () => {
  const bad = 'not-a-date';
  const noNaN = (r: ThreatIndex) => {
    const nums = [r.score, r.delta_24h, ...points(r), ...values(r).filter((v) => v !== null)];
    for (const n of nums) expect(Number.isFinite(n)).toBe(true);
  };

  it.each([
    ['no items', () => [], 0],
    ['KEV dated 3 days in the future', () => [kev(-3 * DAY)], 0],
    ['advisory with invalid date', () => [item(0, { published_at: bad })], 26],
    ['KEV with both dates invalid', () => [kev(0, { published_at: bad, kev_date_added: bad })], 26],
  ] as const)('risk-idx-formula-AC6 %s', (_name, make, score) => {
    const r = run([...make()]);
    expect(r.score).toBe(score);
    expect(r.delta_24h).toBe(0);
    noNaN(r);
  });

  it('risk-idx-formula-AC6 nothing known gives 0 points everywhere', () => {
    expect(points(run([]))).toEqual([0, 0, 0, 0]);
    expect(points(run([news(-1), kev(-3 * DAY)]))).toEqual([0, 0, 0, 0]);
  });

  it('risk-idx-formula-AC6 undated items never count in the other components', () => {
    const r = run([
      kev(0, { published_at: bad, kev_date_added: bad }),
      news(0, { published_at: bad }),
    ]);
    expect(values(r).slice(1)).toEqual([0, 0, 0]);
    expect(r.components[0].value).toBe(40);
    noNaN(r);
  });

  it('risk-idx-formula-AC6 known items with no sector item use 18 and keep value null', () => {
    const r = run([item(HOUR, { sector_fit_score: 19 })]);
    expect(r.components[0].value).toBeNull();
    expect(points(r)).toEqual([11.7, 0, 0, 0]);
    expect(r.score).toBe(11.7);
  });
});

describe('RISK IDX purity', () => {
  it('risk-idx-formula-AC7 same result in any order, input unchanged', () => {
    const items = [...activeWeek(), ...quietWeek(), item(0, { published_at: 'not-a-date' })];
    const snapshot = structuredClone(items);
    const first = run(items);
    expect(items).toEqual(snapshot);
    const shuffled = [...items].reverse();
    shuffled.push(...shuffled.splice(0, 7));
    const reordered = structuredClone(shuffled);
    expect(run(shuffled)).toEqual(first);
    expect(shuffled).toEqual(reordered);
  });
});

describe('RISK IDX panel', () => {
  const COMPONENTS = path.join(process.cwd(), 'src/components');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? walk(full) : [full];
    });

  it('risk-idx-formula-AC8 the old arrow sentence is gone from all components', () => {
    for (const file of walk(COMPONENTS)) {
      expect(fs.readFileSync(file, 'utf-8'), file).not.toContain(
        'The arrow shows the change in sector news volume'
      );
    }
  });

  it('risk-idx-formula-AC8 the panel contains the new sentences', () => {
    const source = codeOnly(path.join(COMPONENTS, 'terminal/RiskIndexPanel.tsx'));
    for (const sentence of [
      'The arrow shows how much the score changed in the last 24 hours.',
      'It does not reflect changes to EPSS or CVSS values.',
      'Items count fully for 7 days, then less each day, down to 40% after 90 days.',
      'Sector KEVs added in the last 30 days.',
    ]) {
      expect(source).toContain(sentence);
    }
  });

  it.each([
    ['up in red', [kev(12 * HOUR, { biso_priority_score: 80 })], '▲', '#ff3b30'],
    ['down in green', [kev(7.5 * DAY, { biso_priority_score: 80 })], '▼', '#00e676'],
    ['a square for 0', [item(3 * DAY)], '■', '#7d8b9d'],
  ])('risk-idx-formula-AC8 badge shows the score and delta_24h: %s', (_name, items, sign, color) => {
    const index = run(items);
    const html = renderToStaticMarkup(React.createElement(RiskIndexPanel, { index })).replace(
      /<!-- -->/g,
      ''
    );
    expect(html).toContain(`RISK IDX ${index.score.toFixed(1)}`);
    expect(html).toMatch(
      new RegExp(`${color}\\]">${sign} ${Math.abs(index.delta_24h).toFixed(1).replace('.', '\\.')}<`)
    );
  });
});
