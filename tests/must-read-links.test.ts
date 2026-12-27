import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BisoBriefPane } from '@/components/terminal/BisoBriefPane';
import { exportBriefToMarkdown } from '@/components/terminal/format';
import { selectMustRead } from '@/lib/brief/must-read';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { resetSingletonDbForTests } from '@/lib/db/client';
import { getAllIntelItems, saveBrief, upsertIntelItems } from '@/lib/db/repository';
import type { BisoBrief, IntelItem, MustReadItem, RawIntelItem } from '@/lib/types';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const EMPTY = 'No must-read articles in the last 7 days.';
const at = (ms: number) => new Date(ms).toISOString();

/** Words unique to each id, so default titles are unrelated stories. */
function item(id: string, overrides: Partial<IntelItem> = {}): IntelItem {
  return {
    id,
    item_type: 'news',
    source_id: `src-${id}`,
    source_name: 'Source',
    title: `alpha${id} bravo${id} charlie${id}`,
    summary: 'Plain summary',
    url: `https://example.com/${encodeURIComponent(id)}`,
    published_at: at(NOW - HOUR),
    updated_at: at(NOW),
    ingested_at: at(NOW),
    cve_id: null,
    cvss_score: null,
    cvss_vector: null,
    severity: 'MEDIUM',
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
    sector_hash: 'hash',
    sector_fit_score: 50,
    biso_priority_score: 50,
    matched_vendors: [],
    matched_regulations: [],
    matched_actors: [],
    matched_keywords: [],
    tags: [],
    ...overrides,
  };
}

const select = (items: IntelItem[]) => selectMustRead(items, NOW);
const ids = (items: IntelItem[]) => select(items).map((e) => e.id);

const invalid: [string, Partial<IntelItem>][] = [
  ['type cve', { item_type: 'cve' }],
  ['javascript: URL', { url: 'javascript:alert(1)' }],
  ['obfuscated javascript: URL', { url: ' JavaScript:alert(1)' }],
  ['javascript: URL with a line break', { url: 'java\nscript:alert(1)' }],
  ['data: URL', { url: 'data:text/html,<script>alert(1)</script>' }],
  ['empty URL', { url: '' }],
  ['fit score 19.9', { sector_fit_score: 19.9 }],
  ['7 days and 1 ms old', { published_at: at(NOW - 7 * DAY - 1) }],
  ['24 hours and 1 ms ahead', { published_at: at(NOW + DAY + 1) }],
  ['date not a date', { published_at: 'not a date' }],
];

describe('selection', () => {
  it('must-read-links-AC1 keeps only the eligible item among rule-breaking copies', () => {
    const good = item('good');
    const copies = invalid.map(([, o], n) => ({ ...good, id: `bad${n}`, source_id: `s${n}`, ...o }));
    expect(ids([...copies, good])).toEqual(['good']);
  });

  it.each(invalid)('must-read-links-AC1 rejects alone: %s', (_name, o) => {
    expect(select([item('a', o)])).toEqual([]);
  });

  it.each<[string, Partial<IntelItem>]>([
    ['fit score 20', { sector_fit_score: 20 }],
    ['exactly 7 days old', { published_at: at(NOW - 7 * DAY) }],
    ['exactly 24 hours ahead', { published_at: at(NOW + DAY) }],
    ['advisory', { item_type: 'advisory' }],
    ['http URL', { url: 'http://example.com/x' }],
  ])('must-read-links-AC1 selects alone: %s', (_name, o) => {
    expect(ids([item('a', o)])).toEqual(['a']);
  });

  it('must-read-links-AC1 entries have exactly the six fields', () => {
    const [entry] = select([item('a')]);
    expect(entry).toStrictEqual({
      id: 'a',
      title: 'alphaa bravoa charliea',
      url: 'https://example.com/a',
      source_name: 'Source',
      published_at: at(NOW - HOUR),
      reason: 'Sector fit 50/100',
    });
  });

  it('must-read-links-AC2 returns 5 in priority, date, id order for any input order', () => {
    const items = [
      item('g', { biso_priority_score: 10 }),
      item('f', { biso_priority_score: 20 }),
      item('e', { biso_priority_score: 60, published_at: at(NOW - 3 * HOUR) }),
      item('d', { biso_priority_score: 60, published_at: at(NOW - 2 * HOUR) }),
      item('c', { biso_priority_score: 60, published_at: at(NOW - 2 * HOUR) }),
      item('b', { biso_priority_score: 70, published_at: at(NOW - 5 * DAY) }),
      item('a', { biso_priority_score: 90, published_at: at(NOW - 6 * DAY) }),
    ];
    const expected = ['a', 'b', 'c', 'd', 'e'];
    for (let r = 0; r < items.length; r++) {
      const rotated = [...items.slice(r), ...items.slice(0, r)];
      for (const input of [rotated, [...rotated].reverse()]) {
        const before = structuredClone(input);
        expect(ids(input)).toEqual(expected);
        expect(input).toEqual(before);
      }
    }
  });

  it('must-read-links-AC2 handles 2 items and none', () => {
    expect(ids([item('a'), item('b')])).toEqual(['a', 'b']);
    expect(select([])).toEqual([]);
  });

  it('must-read-links-AC3 takes at most 2 per source', () => {
    const items = [1, 2, 3, 4].map((n) =>
      item(`a${n}`, { source_id: 'one', biso_priority_score: 90 - n })
    );
    items.push(item('other', { source_id: 'two', biso_priority_score: 1 }));
    expect(ids(items)).toEqual(['a1', 'a2', 'other']);
  });

  const pair = (first: string, second: string) =>
    ids([
      item('first', { title: first, biso_priority_score: 80 }),
      item('second', { title: second, biso_priority_score: 40 }),
    ]);

  it.each<[string, string, string]>([
    ['case, punctuation, one extra word', 'Acme patches critical gateway flaw', 'ACME patches critical gateway flaw today!'],
    ['exactly 80% shared', 'one two three four', 'one two three four five'],
    ['hostile markup around the same words', 'Acme patches critical gateway flaw', '**Acme** [patches]\ncritical_gateway <flaw>'],
    ['identical non-Latin', 'Уязвимость в шлюзе Acme исправлена', 'УЯЗВИМОСТЬ в шлюзе ACME исправлена!'],
  ])('must-read-links-AC4 lists one story once: %s', (_name, a, b) => {
    expect(pair(a, b)).toEqual(['first']);
  });

  it.each<[string, string, string]>([
    ['different last word', 'Acme patches critical gateway flaw', 'Acme patches critical gateway bug'],
    ['different CVE number', 'Acme gateway flaw CVE-2026-1111', 'Acme gateway flaw CVE-2026-2222'],
    ['digit word added to a long title', 'a b c d e f g h i j', 'a b c d e f g h i j 7'],
    ['different Cyrillic', 'Уязвимость в шлюзе исправлена', 'Банк сообщил об утечке данных'],
    ['different Japanese', '銀行で情報漏えい', 'ゲートウェイの脆弱性を修正'],
    ['different Chinese', '网关漏洞已修复', '银行数据泄露'],
  ])('must-read-links-AC4 keeps different stories: %s', (_name, a, b) => {
    expect(pair(a, b)).toEqual(['first', 'second']);
  });

  it('must-read-links-AC4 a skipped duplicate does not use up its source limit', () => {
    const title = 'Acme patches critical gateway flaw';
    const two = (id: string, score: number, o: Partial<IntelItem> = {}) =>
      item(id, { source_id: 'two', biso_priority_score: score, ...o });
    expect(
      ids([
        item('lead', { title, biso_priority_score: 90 }),
        two('dup', 80, { title }),
        two('x', 70),
        two('y', 60),
        two('z', 50),
      ])
    ).toEqual(['lead', 'x', 'y']);
  });

  const reason = (o: Partial<IntelItem>) => select([item('a', o)])[0].reason;
  const all = {
    matched_vendors: ['V1', 'V2', 'V3'],
    matched_regulations: ['R1', 'R2', 'R3'],
    matched_actors: ['A1', 'A2', 'A3'],
    matched_keywords: ['K1', 'K2', 'K3'],
  };

  it.each<[Partial<IntelItem>, string]>([
    [all, 'Stack: V1, V2 · Reg: R1, R2'],
    [{ ...all, matched_regulations: [] }, 'Stack: V1, V2'],
    [{ ...all, matched_vendors: [] }, 'Reg: R1, R2'],
    [{ ...all, matched_vendors: [], matched_regulations: [] }, 'Actor: A1, A2'],
    [{ matched_keywords: all.matched_keywords }, 'Topic: K1, K2'],
    [{ sector_fit_score: 37 }, 'Sector fit 37/100'],
  ])('must-read-links-AC5 reason %#', (o, expected) => {
    expect(reason(o)).toBe(expected);
  });
});

const brief: BisoBrief = {
  id: 'b1',
  sector_code: 'FIN',
  sector_hash: 'h',
  provider: 'deterministic',
  model_label: 'RULES',
  generated_at: at(NOW),
  headline: 'Headline',
  threat_level: 'HIGH',
  executive_summary: 'The summary.',
  top_actions: [{ priority: 'P0', action: 'Act', owner: 'SOC', timeline: '24h', related_ids: [] }],
  board_talking_points: ['Point'],
  regulatory_alerts: [{ code: 'REG', window: '72h', trigger: 'Trigger' }],
  watch_items: [{ id: 'W1', title: 'Watch', why_it_matters: 'Why' }],
};

const entry = (o: Partial<MustReadItem> = {}): MustReadItem => ({
  id: 'NEWS-1',
  title: 'First title',
  url: 'https://example.com/1',
  source_name: 'Wire',
  published_at: '2026-12-24T23:30:00-02:00',
  reason: 'Stack: Acme',
  ...o,
});

const exportMd = (list: MustReadItem[]) => exportBriefToMarkdown(brief, 'Finance', list);

/** Lines of the Must Read section, without the heading and surrounding blank lines. */
function section(md: string): string[] {
  const lines = md.split('\n');
  const start = lines.indexOf('## Must Read');
  const end = lines.indexOf('## Priority Actions');
  expect(start).toBeGreaterThan(lines.indexOf('The summary.'));
  expect(lines.indexOf('The summary.')).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return lines.slice(start + 1, end).filter((l) => l !== '');
}

/** One entry line with backslash escapes removed: nothing left may be Markdown or HTML syntax. */
function linkTarget(line: string): string {
  expect(line).not.toMatch(/[\r\n\u2028\u2029]/);
  const bare = line.replace(/\\[!-/:-@[-`{-~]/g, 'x');
  const m = bare.match(/^- \[([^\]]*)\]\(([^()\s<>]*)\) — ([^\]]*)$/);
  expect(m, line).not.toBeNull();
  expect(m![1]).not.toMatch(/[[<>*_`~]/);
  expect(m![3]).not.toMatch(/[[<>*_`~]/);
  return m![2];
}

describe('export', () => {
  it('must-read-links-AC7 writes one line per entry in order, with the UTC date', () => {
    const md = exportMd([
      entry(),
      entry({ id: '2', title: 'Second title', url: 'https://example.com/2', published_at: '2026-12-20T00:00:00Z' }),
    ]);
    expect(section(md)).toEqual([
      '- [First title](https://example.com/1) — Wire, 2026-12-25: Stack: Acme',
      '- [Second title](https://example.com/2) — Wire, 2026-12-20: Stack: Acme',
    ]);
  });

  it('must-read-links-AC7 empty selection gives the empty line and leaves the rest unchanged', () => {
    const empty = exportMd([]);
    expect(section(empty)).toEqual([EMPTY]);
    const strip = (md: string) => md.replace(/## Must Read[\s\S]*?(?=## Priority Actions)/, '');
    expect(strip(empty)).toBe(strip(exportMd([entry()])));
    for (const part of ['## Headline', '- **[P0]** Act *(Owner: SOC | SLA: 24h)*', '- Point', '- **REG** (72h): Trigger', '- **W1** — Watch: Why']) {
      expect(empty).toContain(part);
    }
  });

  it('must-read-links-AC7 neutralises the hostile title and URL from the spec', () => {
    const lines = section(
      exportMd([entry({ title: 'A](https://evil.example)\n# <b>*x*', url: 'https://example.com/a_(b)' })])
    );
    expect(lines).toHaveLength(1);
    expect(linkTarget(lines[0])).toBe('https://example.com/a_%28b%29');
  });

  it.each([
    'back\\slash at end\\',
    '\\](https://evil.example)',
    '![img](https://evil.example/x.png)',
    '<script>alert(1)</script> <https://evil.example>',
    '`code` __bold__ ~~gone~~ [ref][1]',
    'line one\r\n\r\n## heading\u2028- item\u2029tail\u0085end\vx\fy',
    'Уязвимость в шлюзе — 网关漏洞 — ثغرة أمنية',
  ])('must-read-links-AC7 keeps hostile text on one plain line: %j', (text) => {
    const lines = section(exportMd([entry({ title: text, source_name: text, reason: `Stack: ${text}` })]));
    expect(lines).toHaveLength(1);
    expect(linkTarget(lines[0])).toBe('https://example.com/1');
    expect(lines[0]).not.toMatch(/[\u0085\v\f]/);
  });

  it('must-read-links-AC7 keeps non-Latin titles readable', () => {
    const title = 'Уязвимость 网关漏洞 ثغرة';
    expect(section(exportMd([entry({ title })]))[0]).toContain(`- [${title}](`);
  });

  it.each([
    'https://example.com/a\nb',
    'https://example.com/a\r\n)\n# x',
    'https://exa\nmple.com/a\tb',
    'https://example.com/a b) [c](https://evil.example)',
    'https://example.com/?q=<script>)&x=(1)\\',
  ])('must-read-links-AC7 keeps a hostile feed URL inside one link: %j', (url) => {
    const selection = selectMustRead([item('a', { url })], NOW);
    expect(selection).toHaveLength(1);
    const lines = section(exportMd(selection));
    expect(lines).toHaveLength(1);
    const target = linkTarget(lines[0]);
    expect(new URL(target).protocol).toBe('https:');
    expect(new URL(target).hostname).toBe('example.com');
  });
});

const render = (mustRead: MustReadItem[], isMaximized = false, shown: BisoBrief = brief) =>
  renderToStaticMarkup(
    React.createElement(BisoBriefPane, {
      brief: shown,
      sectorName: 'Finance',
      mustRead,
      isMaximized,
      onToggleMaximize: () => {},
      onOpenImportModal: () => {},
      onInspectId: () => {},
    })
  );

describe('SITREP block (static part of the manual criterion)', () => {
  it.each([false, true])('must-read-links-AC8 shows the block in order, maximized=%s', (max) => {
    const html = render([entry({ published_at: at(Date.now() - 3 * HOUR - 60_000) })], max);
    const order = ['The summary.', 'MUST READ', 'First title', 'IMMEDIATE BISO PRIORITY QUEUE'].map((s) =>
      html.indexOf(s)
    );
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const block = html.slice(order[1], order[3]);
    for (const s of ['Wire', '3h ago', 'Stack: Acme']) expect(block).toContain(s);
  });

  it('must-read-links-AC8 link opens a new tab and a separate labelled button inspects', () => {
    const html = render([entry()]);
    const link = html.match(/<a [^>]*>[\s\S]*?<\/a>/)![0];
    expect(link).toContain('href="https://example.com/1"');
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain('First title');
    expect(link).not.toContain('<button');
    const button = html.match(/<button [^>]*aria-label="[^"]*First title[^"]*"[^>]*>/)![0];
    expect(button).toContain('type="button"');
    expect(button).not.toContain('tabindex="-1"');
  });

  it('must-read-links-AC8 shows hostile text as text and lets long titles wrap', () => {
    const title = `<img src=x onerror=alert(1)> "quoted" ${'x'.repeat(400)}`;
    const html = render([entry({ title, source_name: '<script>s</script>', reason: '<b>r</b>' })]);
    expect(html).not.toMatch(/<img|<script|<b>/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toMatch(/overflow-wrap:anywhere|break-words|break-all/);
  });

  it('must-read-links-AC8 shows the empty text', () => {
    const html = render([]);
    expect(html).toContain('MUST READ');
    expect(html).toContain(EMPTY);
  });

  it('must-read-links-AC8 stays with an imported AI brief', () => {
    const html = render([entry()], false, { ...brief, provider: 'manual-import', model_label: 'IMPORT' });
    expect(html).toContain('MUST READ');
    expect(html).toContain('First title');
  });
});

describe('payload', () => {
  const KEYS = ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'NVD_API_KEY'];
  const saved: Record<string, string | undefined> = {};
  let dir = '';

  beforeAll(() => {
    for (const k of [...KEYS, 'DATA_DIR']) saved[k] = process.env[k];
    for (const k of KEYS) delete process.env[k];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'must-read-'));
    process.env.DATA_DIR = dir;
  });

  afterAll(() => {
    resetSingletonDbForTests();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('must-read-links-AC6 computes must_read from all stored items, whatever brief is saved', () => {
    const config = loadSectorConfig({ forceReload: true });
    const { vendors_and_tech, keywords } = config.profile;
    const now = Date.now();
    const raw = (id: string, o: Partial<RawIntelItem> = {}): RawIntelItem => ({
      id,
      item_type: 'news',
      source_id: `src-${id}`,
      source_name: 'Source',
      title: `${vendors_and_tech.critical[0]} ${keywords.critical[0]} word${id}a word${id}b word${id}c`,
      summary: `${vendors_and_tech.critical.slice(0, 2).join(' ')} ${keywords.critical.slice(0, 3).join(' ')}`,
      url: `https://example.com/${id}`,
      published_at: at(now - HOUR),
      updated_at: at(now),
      ...o,
    });
    upsertIntelItems(
      [
        ...['1', '2', '3', '4', '5', '6'].map((n) => raw(n)),
        raw('7', { item_type: 'advisory' }),
        raw('cve', { item_type: 'cve' }),
        raw('old', { published_at: at(now - 30 * DAY) }),
      ],
      config.profile,
      config.configHash
    );

    const first = buildDashboardPayload();
    expect(first.must_read).toHaveLength(5);
    expect(first.must_read).toEqual(selectMustRead(getAllIntelItems(), Date.now()));

    const imported: BisoBrief = {
      ...brief,
      id: 'claude-cli-test',
      provider: 'claude-cli',
      model_label: 'CLAUDE',
      sector_code: config.profile.short_code,
      sector_hash: config.configHash,
      generated_at: at(Date.now() + 1000),
    };
    saveBrief(imported);

    const second = buildDashboardPayload();
    expect(second.brief).toEqual(imported);
    expect(second.must_read).toEqual(first.must_read);
    expect(Object.keys(second.brief).filter((k) => /must/i.test(k))).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'threatintel.db'))).toBe(true);
  });
});
