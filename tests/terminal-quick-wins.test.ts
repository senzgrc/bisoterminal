import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  formatClock,
  parseZoneChoice,
  tickerDurationSeconds,
} from '@/components/terminal/format';
import { ZoneClock } from '@/components/terminal/ZoneClock';
import { RiskIndexPanel } from '@/components/terminal/RiskIndexPanel';
import { LiveTickerTape } from '@/components/terminal/LiveTickerTape';
import { computeThreatIndex } from '@/lib/scoring/sector-scorer';
import { clearSectorConfigCache, loadSectorConfig } from '@/lib/config/sector-loader';
import { resetSingletonDbForTests } from '@/lib/db/client';
import { upsertIntelItems } from '@/lib/db/repository';
import { GET as sectorGet, POST as sectorPost } from '@/app/api/sector/route';
import { GET as dashboardGet } from '@/app/api/dashboard/route';
import type { IntelItem } from '@/lib/types';
import { codeOnly } from './source-without-comments';

const ROOT = process.cwd();
const COMPONENTS = path.join(ROOT, 'src/components');

const ZONES = [
  'UTC',
  'local',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Paris',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

const component = (name: string) => codeOnly(path.join(COMPONENTS, 'terminal', name));

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

let seq = 0;
function item(overrides: Partial<IntelItem> = {}): IntelItem {
  const id = `item-${seq++}`;
  return {
    id,
    item_type: 'cve',
    source_id: 'test',
    source_name: 'Test',
    title: `Title ${id}`,
    summary: '',
    url: '',
    published_at: ago(24 * HOUR),
    updated_at: ago(24 * HOUR),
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
    biso_priority_score: 60,
    matched_vendors: [],
    matched_regulations: [],
    matched_actors: [],
    matched_keywords: [],
    tags: [],
    ...overrides,
  };
}
const kev = (o: Partial<IntelItem> = {}) =>
  item({ is_kev: true, kev_date_added: ago(24 * HOUR), ...o });
const news = (o: Partial<IntelItem> = {}) =>
  item({ item_type: 'news', published_at: ago(HOUR), ...o });
const many = (n: number, make: () => IntelItem) => Array.from({ length: n }, make);

describe('terminal-quick-wins clock', () => {
  const winter = new Date('2026-01-15T23:30:05Z');

  it('terminal-quick-wins-AC1 formats UTC, New York, Kolkata and summer time', () => {
    expect(formatClock(winter, 'UTC')).toBe('23:30:05 UTC');
    expect(formatClock(winter, 'America/New_York')).toBe('18:30:05 NEW YORK');
    expect(formatClock(winter, 'Asia/Kolkata')).toBe('05:00:05 KOLKATA');
    expect(formatClock(new Date('2026-07-15T23:30:05Z'), 'America/New_York')).toBe(
      '19:30:05 NEW YORK'
    );
  });

  it('terminal-quick-wins-AC1 shows midnight as 00 and labels the local zone LOCAL', () => {
    expect(formatClock(new Date('2026-01-15T00:00:00Z'), 'UTC')).toBe('00:00:00 UTC');
    expect(formatClock(winter, 'local')).toMatch(/^([01]\d|2[0-3]):\d{2}:\d{2} LOCAL$/);
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(formatClock(winter, 'local')).toBe(
      `${pad(winter.getHours())}:${pad(winter.getMinutes())}:${pad(winter.getSeconds())} LOCAL`
    );
  });

  it('terminal-quick-wins-AC2 returns every zone choice unchanged', () => {
    for (const zone of ZONES) expect(parseZoneChoice(zone)).toBe(zone);
  });

  it('terminal-quick-wins-AC2 falls back to UTC for missing or unknown values', () => {
    for (const bad of [null, '', 'Mars/Base', '<script>']) {
      expect(parseZoneChoice(bad)).toBe('UTC');
    }
  });

  it('terminal-quick-wins-AC3 offers exactly the listed zones, each of which formats', () => {
    const source = component('format.ts');
    const list = /ZONE_CHOICES = \[([\s\S]*?)\]/.exec(source)?.[1] ?? '';
    expect([...list.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])).toEqual([...ZONES]);
    for (const zone of ZONES) {
      expect(formatClock(new Date(), zone)).toMatch(/^\d{2}:\d{2}:\d{2} [A-Z ]+$/);
    }
  });

  it('terminal-quick-wins-AC3 first render shows a UTC clock as a closed button', () => {
    const html = renderToStaticMarkup(React.createElement(ZoneClock));
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>--:--:-- UTC<\/button>/);
    expect(html).not.toContain('role="menu"');
  });

  it('terminal-quick-wins-AC3 source guards storage, marks the choice and captures Escape', () => {
    const clock = component('ZoneClock.tsx');
    // Every storage access sits inside a try block.
    expect(clock.match(/localStorage/g)?.length).toBe(2);
    expect(clock.match(/try \{\s*(return parseZoneChoice\()?window\.localStorage/g)?.length).toBe(2);
    expect(clock).toContain('menuitemradio');
    expect(clock).toContain('aria-checked');
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab']) expect(clock).toContain(key);
    const dismiss = component('useDismiss.ts');
    expect(dismiss).toMatch(/addEventListener\(['"]keydown['"], onKeyDown, true\)/);
    expect(dismiss).toContain('stopPropagation()');
  });
});

describe('terminal-quick-wins ticker', () => {
  it('terminal-quick-wins-AC4 moves at 60 px per second', () => {
    expect(tickerDurationSeconds(6000)).toBe(100);
    expect(tickerDurationSeconds(1200)).toBe(20);
    expect(tickerDurationSeconds(90)).toBe(1.5);
  });

  it('terminal-quick-wins-AC4 returns 0 for zero, negative and NaN widths', () => {
    for (const bad of [0, -1, -6000, Number.NaN]) expect(tickerDurationSeconds(bad)).toBe(0);
  });

  it('terminal-quick-wins-AC4 unmeasured ticker is rendered standing still', () => {
    const html = renderToStaticMarkup(
      React.createElement(LiveTickerTape, {
        items: [item()],
        sectorCode: 'FIN',
        onSelectItem: () => {},
      })
    );
    expect(html).toContain('animation-duration:0s');
  });

  const css = () =>
    fs.readFileSync(path.join(ROOT, 'src/app/globals.css'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('terminal-quick-wins-AC5 removes the fixed 65s duration', () => {
    expect(css()).not.toMatch(/\b65s\b/);
  });

  it('terminal-quick-wins-AC5 turns the animation off under reduced motion', () => {
    const block = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/.exec(
      css()
    )?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/\.ticker-track\s*\{[^}]*animation\s*:\s*none/);
    expect(block).toMatch(/overflow-x\s*:\s*(auto|scroll)/);
  });

  it('terminal-quick-wins-AC5 pauses on hover and on keyboard focus', () => {
    expect(css()).toMatch(
      /\.ticker-container:hover \.ticker-track,\s*\.ticker-container:has\(:focus-visible\) \.ticker-track\s*\{\s*animation-play-state:\s*paused/
    );
  });
});

describe('terminal-quick-wins hidden configuration (API)', () => {
  const original = fs.readFileSync(path.join(ROOT, 'sector.config.yaml'), 'utf-8');
  const savedEnv = {
    DATA_DIR: process.env.DATA_DIR,
    SECTOR_CONFIG_PATH: process.env.SECTOR_CONFIG_PATH,
  };
  let tmp: string;
  let configPath: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tqw-'));
    configPath = path.join(tmp, 'sector.config.yaml');
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.SECTOR_CONFIG_PATH = configPath;
    resetSingletonDbForTests();
    clearSectorConfigCache();
  });

  beforeEach(() => {
    fs.writeFileSync(configPath, original, 'utf-8');
    clearSectorConfigCache();
  });

  afterAll(() => {
    resetSingletonDbForTests();
    clearSectorConfigCache();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function allKeys(value: unknown): string[] {
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([k, v]) => [k, ...allKeys(v)]);
  }

  async function checkClean(res: Response) {
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(configPath);
    const body = JSON.parse(text);
    expect(allKeys(body)).not.toContain('raw_yaml');
    expect(allKeys(body)).not.toContain('config_path');
    return body;
  }

  it('terminal-quick-wins-AC6 GET /api/sector hides path and YAML and keeps other fields', async () => {
    const body = await checkClean(await sectorGet());
    expect(Object.keys(body).sort()).toEqual([
      'active_sector',
      'available_sectors',
      'config_hash',
      'profile',
    ]);
    expect(body.profile.short_code).toBe('FIN-P&C');
    expect(body.config_hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('terminal-quick-wins-AC6 GET /api/dashboard hides path and YAML and keeps other fields', async () => {
    const config = loadSectorConfig();
    upsertIntelItems(
      [
        {
          id: 'CVE-2026-11111',
          item_type: 'cve',
          source_id: 'cisa-kev',
          source_name: 'CISA KEV',
          title: 'Fortinet FortiOS flaw',
          summary: 'Actively exploited.',
          url: 'https://example.com/a',
          published_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          cve_id: 'CVE-2026-11111',
          is_kev: true,
        },
      ],
      config.profile,
      config.configHash
    );
    const body = await checkClean(await dashboardGet());
    for (const key of [
      'sector',
      'threat_index',
      'brief',
      'ticker',
      'wire',
      'vulns',
      'advisories',
      'vendors',
      'regulators',
      'actors',
      'feeds',
      'last_sync_at',
    ]) {
      expect(body).toHaveProperty(key);
    }
    expect(Object.keys(body.sector).sort()).toEqual([
      'accent_color',
      'available_sectors',
      'biso_persona',
      'config_hash',
      'key',
      'name',
      'short_code',
      'sla_targets',
    ]);
    expect(body.threat_index.components).toHaveLength(4);
  });

  async function errorsFromAllCalls(): Promise<string[]> {
    const errors: string[] = [];
    for (const call of [sectorGet, sectorPost, dashboardGet]) {
      clearSectorConfigCache();
      const res = await call();
      expect(res.status).toBe(500);
      const { error } = await res.json();
      expect(typeof error).toBe('string');
      expect(error.length).toBeGreaterThan(0);
      for (const secret of [tmp, 'sector.config.yaml', 'SECRET_MARKER']) {
        expect(error).not.toContain(secret);
      }
      errors.push(error);
    }
    return errors;
  }

  it('terminal-quick-wins-AC7 missing file gives a clean error', async () => {
    fs.rmSync(configPath);
    await errorsFromAllCalls();
  });

  it('terminal-quick-wins-AC7 validation failure is clean and names the invalid field', async () => {
    const broken = original.replace('kev_days: 14', 'kev_days: "SECRET_MARKER"');
    expect(broken).not.toBe(original);
    fs.writeFileSync(configPath, broken, 'utf-8');
    for (const error of await errorsFromAllCalls()) expect(error).toContain('sla_targets.kev_days');
  });

  it('terminal-quick-wins-AC7 unknown active sector does not echo the file value', async () => {
    fs.writeFileSync(
      configPath,
      original.replace('active_sector: financial-pc-insurance', 'active_sector: SECRET_MARKER'),
      'utf-8'
    );
    for (const error of await errorsFromAllCalls()) expect(error).toContain('active_sector');
  });

  it('terminal-quick-wins-AC7 rejected values under a sector key are not echoed', async () => {
    fs.writeFileSync(
      configPath,
      [
        'active_sector: SECRET_MARKER',
        'sectors:',
        '  SECRET_MARKER:',
        '    name: x',
        '    short_code: X',
        '    biso_persona: long enough persona',
        '    feeds:',
        '      sector_rss:',
        '        - { id: a, name: b, url: "https://example.com", category: SECRET_MARKER }',
        '',
      ].join('\n'),
      'utf-8'
    );
    for (const error of await errorsFromAllCalls()) expect(error).toContain('category');
  });

  it.each([
    ['unclosed flow sequence', 'key: [SECRET_MARKER'],
    ['bad indentation', 'key: value\n  SECRET_MARKER: : :'],
    ['unresolved alias', 'key: *SECRET_MARKER'],
  ])('terminal-quick-wins-AC7 YAML syntax error (%s) is clean', async (_name, line) => {
    fs.writeFileSync(configPath, `${original}\n${line}\n`, 'utf-8');
    await errorsFromAllCalls();
  });
});

describe('terminal-quick-wins hidden configuration (UI source)', () => {
  it('terminal-quick-wins-AC8 no component code names the config file or its content', () => {
    const files = walk(COMPONENTS);
    expect(files.length).toBeGreaterThan(5);
    const hits = files.flatMap((file) => {
      const code = codeOnly(file).toLowerCase();
      return ['raw_yaml', 'config_path', 'sector.config', 'yaml', 'single-file']
        .filter((word) => code.includes(word))
        .map((word) => `${path.relative(ROOT, file)}: ${word}`);
    });
    expect(hits).toEqual([]);
  });

  it('terminal-quick-wins-AC8 footer keeps the hash and the CONFIG tab keeps its content', () => {
    expect(component('TerminalWorkspace.tsx')).toMatch(/config_hash/);
    const pane = component('SectorRadarPane.tsx');
    for (const text of [
      'data.sector.name',
      'sla_targets.kev_days',
      'sla_targets.critical_days',
      'sla_targets.high_days',
      'data.vendors.length',
      'data.regulators.length',
      'data.actors.length',
      'data.feeds.length',
      'available_sectors',
      'RELOAD',
    ]) {
      expect(pane).toContain(text);
    }
  });
});

describe('terminal-quick-wins RISK IDX', () => {
  const ids = ['top_priority', 'recent_kev', 'sector_kev', 'sector_news'];
  const rows: Array<[string, () => IntelItem[], number[], number, string]> = [
    ['2 KEVs and 1 news item', () => [kev(), kev(), news()], [39, 6, 1.2, 1.5], 47.7, 'ELEVATED'],
    [
      '12 KEVs and 7 news items',
      () => [
        ...many(12, () => kev({ biso_priority_score: 100 })),
        ...many(7, () => news({ biso_priority_score: 100 })),
      ],
      [65, 18, 7.2, 10],
      100,
      'CRITICAL',
    ],
    [
      '1 advisory with sector fit 0',
      () => [item({ item_type: 'advisory', sector_fit_score: 0 })],
      [11.7, 0, 0, 0],
      11.7,
      'GUARDED',
    ],
    ['no items', () => [], [0, 0, 0, 0], 0, 'GUARDED'],
  ];

  it.each(rows)('terminal-quick-wins-AC9 %s', (_name, make, points, score, level) => {
    const result = computeThreatIndex(make(), NOW);
    expect(result.components.map((c) => c.id)).toEqual(ids);
    expect(result.components.map((c) => c.max)).toEqual([65, 18, 12, 10]);
    expect(result.components.map((c) => c.points)).toEqual(points);
    expect(result.score).toBe(score);
    expect(result.level).toBe(level);
  });

  it('terminal-quick-wins-AC9 component values are the measured inputs', () => {
    const result = computeThreatIndex([kev(), kev({ sector_fit_score: 0 }), news()], NOW);
    // recent_kev counts all new KEVs, sector_kev only matching ones.
    expect(result.components.map((c) => c.value)).toEqual([60, 2, 1, 1]);
    const unmatched = computeThreatIndex([item({ sector_fit_score: 0 })], NOW);
    expect(unmatched.components[0].value).toBeNull();
  });

  it('terminal-quick-wins-AC9 shown points add up to the shown score', () => {
    let state = 1;
    const rand = (n: number) => {
      state = (state * 48271) % 2147483647;
      return state % n;
    };
    for (let run = 0; run < 2000; run++) {
      const priority = () => ({ biso_priority_score: rand(1001) / 10 });
      const items = [
        ...many(rand(14), () => kev({ ...priority(), sector_fit_score: rand(2) * 50 })),
        ...many(rand(9), () => news(priority())),
        ...many(rand(5), () => item(priority())),
      ];
      const { score, components } = computeThreatIndex(items, NOW);
      const sum = Math.round(components.reduce((a, c) => a + c.points, 0) * 10) / 10;
      for (const c of components) {
        expect(c.points).toBeGreaterThanOrEqual(0);
        expect(c.points).toBeLessThanOrEqual(c.max);
        expect(Math.round(c.points * 10) / 10).toBe(c.points);
      }
      if (score < 100) expect(sum).toBe(score);
      else expect(sum).toBeGreaterThanOrEqual(100);
    }
  });

  const panel = () => component('RiskIndexPanel.tsx');

  it('terminal-quick-wins-AC10 panel source contains the arrow sentence', () => {
    expect(panel()).toContain(
      'The arrow shows how much the score changed in the last 24 hours. It does not reflect changes to EPSS or CVSS values.'
    );
  });

  it('terminal-quick-wins-AC10 panel source states the levels and required notes', () => {
    const source = panel();
    expect(source).toContain('GUARDED below 40, ELEVATED from 40, HIGH from 62, CRITICAL from 80');
    expect(source).toContain('Counts all new KEVs, not only those matching the sector.');
    expect(source).toContain('fixed average of 18');
    expect(source).toContain('cut to 100');
  });

  it('terminal-quick-wins-AC10 badge is a closed button showing the score and level', () => {
    const index = computeThreatIndex([kev(), kev(), news()], NOW);
    const html = renderToStaticMarkup(React.createElement(RiskIndexPanel, { index }));
    expect(html).toMatch(/^<div[^>]*><button[^>]*aria-expanded="false"/);
    expect(html).toContain('47.7');
    expect(html).toContain('ELEVATED');
    expect(html).not.toContain('role="dialog"');
  });
});
