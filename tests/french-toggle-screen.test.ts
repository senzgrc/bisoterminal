import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RootLayout from '@/app/layout';
import HomePage from '@/app/page';
import { buildDefaultLandscapeState, GlobalLandscapeSection } from '@/components/terminal/charts/LandscapeCharts';
import { ChartFrame, CveYearChart } from '@/components/terminal/charts/SvgCharts';
import { CommandList } from '@/components/terminal/CommandList';
import { DarkDeskView } from '@/components/terminal/DarkDeskView';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { NotesProvider } from '@/components/terminal/NotesProvider';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { LangContext } from '@/components/terminal/useText';
import { ALL_AIL_DETECTORS } from '@/lib/dark/ail-analyzer';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getItemById } from '@/lib/db/repository';
import { translateKnown, type Lang } from '@/lib/i18n';
import { FR } from '@/lib/i18n/fr';
import type { LandscapeApiResponse } from '@/lib/landscape';
import { handMadeSnapshot } from './nvd-files.helpers';
import { add, app, closeDb, openDb } from './search-suggestions.helpers';

const request = vi.hoisted(() => ({ cookie: undefined as string | undefined, accept: null as string | null }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (request.cookie ? { value: request.cookie } : undefined) }),
  headers: async () => ({ get: () => request.accept }),
}));
vi.mock('react', async (importOriginal) =>
  (await import('./search-suggestions.react')).patchReact(await importOriginal())
);

beforeEach(() => {
  openDb();
  Object.assign(request, { cookie: undefined, accept: null });
});
afterEach(closeDb);

/** Every visible text and name of a page, with whether an element around it says that it is English. */
function texts(html: string) {
  const found: Array<{ text: string; english: boolean }> = [];
  const open: boolean[] = [];
  const decode = (s: string) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').trim();
  for (const [, close, name, attributes = '', empty, text] of html.matchAll(
    /<(\/?)([\w-]+)((?:\s[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g
  )) {
    if (text !== undefined) {
      if (text.trim()) found.push({ text: decode(text), english: open.at(-1) ?? false });
      continue;
    }
    if (close) {
      open.pop();
      continue;
    }
    const lang = /\slang="([^"]*)"/.exec(attributes)?.[1];
    const english = lang ? lang === 'en' : (open.at(-1) ?? false);
    for (const [, value] of attributes.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)) {
      found.push({ text: decode(value), english });
    }
    if (!empty && !/^(input|br|img|hr|meta|link)$/.test(name)) open.push(english);
  }
  return found;
}
/** Texts that have French but are shown in English. */
const forgotten = (html: string) =>
  texts(html).filter(({ text, english }) => !english && text in FR && FR[text as keyof typeof FR] !== text && !Object.values<string>(FR).includes(text));

const draw = (lang: Lang, node: React.ReactElement) =>
  renderToStaticMarkup(React.createElement(LangContext.Provider, { value: lang }, node));
const page = (lang: Lang) =>
  renderToStaticMarkup(React.createElement(TerminalWorkspace, { initialData: buildDashboardPayload(), initialLang: lang }));

describe('french-toggle on the screen', () => {
  it('french-toggle-AC1 the switch changes the language at once and keeps what was typed', () => {
    const a = app();
    const root = { lang: 'en' };
    Object.assign(document, { documentElement: root, cookie: '' });
    a.type('acme');
    expect(a.props(TopCommandBar)!.lang ?? a.props(LangContext.Provider)!.value).toBe('en');
    a.props(TopCommandBar)!.onSwitchLang('fr');
    expect(a.props(LangContext.Provider)!.value).toBe('fr');
    expect(a.command()).toBe('acme');
    expect(root.lang).toBe('fr-CA');
    expect(document.cookie).toMatch(/^biso-lang=fr;.*samesite=lax/);
    a.props(TopCommandBar)!.onSwitchLang('en');
    expect(a.props(LangContext.Provider)!.value).toBe('en');
    expect(a.command()).toBe('acme');
  });

  it('french-toggle-AC2 AC3 AC4 the first drawing already has the language', async () => {
    const lang = async () => (await RootLayout({ children: null })).props.lang;
    const start = async () => (await HomePage()).props.initialLang;
    expect([await lang(), await start()]).toEqual(['en', 'en']);
    request.accept = 'fr-CA,fr;q=0.9,en;q=0.8';
    expect([await lang(), await start()]).toEqual(['fr-CA', 'fr']);
    request.cookie = 'en';
    expect([await lang(), await start()]).toEqual(['en', 'en']);
    expect(page('fr')).toContain('F1');
    expect(texts(page('fr')).map((x) => x.text)).toContain(FR['02 // CYBER NEWS WIRE']);
  });

  it('french-toggle-AC1 no text of the main page is left in English', () => {
    add({ id: 'CVE-2026-4242', item_type: 'cve', title: 'Remote gateway flaw' });
    expect(forgotten(page('fr'))).toEqual([]);
    // The check itself works: in English the same page has many.
    expect(forgotten(page('en')).length).toBeGreaterThan(50);
  });

  it('french-toggle-AC1 nor of the charts, the dark desk and the drawer', () => {
    const end = '2026-12-03T11:00:00Z';
    const months = Array.from({ length: 60 }, (_, i) => (i % 5 === 1 ? 10 : 0));
    const snapshot = handMadeSnapshot(
      {
        schemaVersion: 1,
        generatedAt: end,
        coverage: { start: '2020-01-01T00:00:00Z', end },
        comparisonWindow: { partialYear: 2026, endMonthDay: '12-03' },
        totalCves: 1777,
        years: [2025, 2026].map((year) => ({ year, total: 1100, severity: { High: 1100 } })),
      },
      { schemaVersion: 1, generatedAt: end, all: { 2025: months, 2026: months }, publishers: { microsoft: { 2025: months, 2026: months } } },
      end
    );
    const response: LandscapeApiResponse = {
      available: true, status: 'ready', snapshot, sector_publishers: ['microsoft'], sector_code: 'X', sector_name: 'X', stale: false, last_error_at: null,
    };
    const nothing = () => {};
    add({ id: 'CVE-2026-4242', item_type: 'cve', title: 'Remote gateway flaw' });
    const data = buildDashboardPayload();
    const item = getItemById('CVE-2026-4242');
    const screens: Array<[string, React.ReactElement]> = [
      ['landscape', React.createElement(GlobalLandscapeSection, {
        response, state: buildDefaultLandscapeState(snapshot, ['microsoft']), onStateChange: nothing, onRefresh: nothing, refreshing: false, onFilterQuery: nothing, onEnlarge: nothing,
      } as never)],
      ['year', React.createElement(CveYearChart, { data: data.charts?.cve_year } as never)],
      ['dark', React.createElement(DarkDeskView, { data, sectorCode: 'X', sectorName: 'X', onCloseToGrid: nothing, onInspectId: nothing, leakItems: [] } as never)],
      ['drawer', React.createElement(IntelInspectorDrawer, { item, sectorCode: 'X', onClose: nothing } as never)],
    ];
    for (const [name, node] of screens) expect(forgotten(draw('fr', node)), name).toEqual([]);
    const landscape = texts(draw('fr', screens[0][1])).map((x) => x.text);
    expect(landscape).toContain(FR['UNIQUE CVES PUBLISHED']);
    expect(landscape.join(' ')).toContain('1\u00a0777');
    expect(landscape.join(' ')).not.toMatch(/\d\.\d%/);
  });

  it('french-toggle-AC6 commands and keys work as in English', async () => {
    const run = async (lang: Lang) => {
      const a = app();
      Object.assign(document, { documentElement: {}, cookie: '' });
      a.props(TopCommandBar)!.onSwitchLang(lang);
      const seen: unknown[] = [];
      for (const command of ['WIRE', 'KEV', 'CHARTS', 'DARK', '/kev fortinet', '/note', '/clear', '/leaks acme', 'BRIEF']) {
        await a.enter(command);
        seen.push([command, a.view(), a.command(), a.notesOpen()]);
      }
      for (const key of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F9']) {
        a.windowKey(key);
        seen.push([key, a.view(), a.notesOpen()]);
      }
      a.windowKey('A', { shiftKey: true });
      return [...seen, a.askOpen()];
    };
    expect(await run('fr')).toEqual(await run('en'));
  });

  it('french-toggle-AC6 the command list explains itself in French', () => {
    const a = app();
    const list = (text: string, lang: Lang) => {
      a.type(text);
      return texts(draw(lang, React.createElement(CommandList, a.bar().find((e) => e.type === CommandList)!.props as never)));
    };
    for (const text of ['/', '/kev', '/vendor ', '/note x', '/zzz', 'x']) {

      const french = list(text, 'fr');
      const english = new Set(list(text, 'en').map((x) => x.text));
      const same = french.filter((x) => english.has(x.text) && / \w+ /.test(x.text));
      expect(same, text).toEqual([]);
    }
    expect(list('/vendor ', 'fr').map((x) => x.text).join(' ')).toContain('par exemple');
  });

  it('french-toggle-AC9 text of a source is marked as English, only on a French page', () => {
    add({ id: 'CVE-2026-4242', item_type: 'cve', title: 'Remote gateway flaw' });
    const of = (lang: Lang) => texts(page(lang)).filter((x) => x.text === 'Remote gateway flaw');
    expect(of('fr').length).toBeGreaterThan(0);
    expect(of('fr').every((x) => x.english)).toBe(true);
    expect(of('en').some((x) => x.english)).toBe(false);
  });

  it('french-toggle-AC8 English says exactly its own keys', () => {
    const shown = new Set(texts(page('en')).map((x) => x.text));
    for (const text of ['02 // CYBER NEWS WIRE', 'ALL WIRE', 'WATCHED VENDOR', 'RELOAD CFG']) expect(shown).toContain(text);
    expect(page('en')).not.toContain('lang="');
  });

  it('french-toggle-AC9 a translated toast is not marked as English, a raw error is translated or marked', () => {
    const toast = (raw: string | null) => {
      const a = app();
      Object.assign(document, { documentElement: {}, cookie: '' });
      a.props(TopCommandBar)!.onSwitchLang('fr');
      a.render();
      if (raw) a.props(NotesProvider)!.notify(raw);
      else a.props(TopCommandBar)!.onExecuteCommand('WATCH');
      const footer = a.props('footer')!;
      return texts(renderToStaticMarkup(React.createElement('footer', null, footer.children))).filter((x) => /WATCH|TÂCHE|Odd/.test(x.text));
    };
    expect(toast(null)).toEqual([{ text: FR['USAGE: WATCH <TERM>'], english: false }]);
    expect(toast('TASK REQUEST FAILED')).toEqual([{ text: FR['TASK REQUEST FAILED'], english: false }]);
    expect(toast('Odd failure')).toEqual([{ text: 'Odd failure', english: true }]);
  });

  it('french-toggle-AC1 AC4 tags, costs and risk values follow the language', () => {
    const fr = (text: string) => translateKnown('fr', text).text.replaceAll('\u00a0', ' ');
    for (const tag of ['ADVISORY', 'CREDS', 'DARK LEAK', 'SECTOR VICTIM', 'RANSOMWARE', '0-DAY']) {
      expect(translateKnown('fr', tag).english, tag).toBe(false);
    }
    expect(fr('$0.123456')).toBe('0,123456 $');
    expect(fr('56.3')).toBe('56,3');
    expect(fr('claude-x · $0.002000 · 1200 INPUT TOKENS FROM CACHE')).toContain('0,002000 $');
  });

  it('french-toggle-AC1 every label that the leak scan, the AI radar and the AIL bridge can give has French', () => {
    // Read from the code that makes them, so a new label without French fails here.
    const scan = readFileSync('src/lib/dark/ail-analyzer.ts', 'utf8');
    const labels = [
      ...[...scan.matchAll(/pushArtifact\(\s*'\w+',\s*'([^']+)'/g)].map((m) => m[1]),
      ...[...scan.matchAll(/label: '([^']+)'/g)].map((m) => m[1]),
      ...ALL_AIL_DETECTORS,
      ...['sin', 'health_id', 'bank_account', 'birth_date'],
      ...[...readFileSync('src/lib/ai-radar.ts', 'utf8').matchAll(/label: '([^']+)'/g)].map((m) => m[1]),
      ...[...readFileSync('src/lib/scoring/sector-scorer.ts', 'utf8').matchAll(/tags\.push\('([^']+)'\)/g)].map((m) => m[1]),
      ...['CONNECTED', 'ERROR', 'none', 'poc', 'active', 'yes', 'no', 'partial', 'total', 'ok', 'error', 'pending'],
      ...['Known', 'Unknown', '7D'],
      ...[...readFileSync('src/lib/security/request-guard.ts', 'utf8').matchAll(/error: '([^']+)'/g)].map((m) => m[1]),
    ];
    expect(labels.length).toBeGreaterThan(50);
    // Names that are the same in both languages.
    const same = new Set(['KEV', 'PoC', 'IBAN']);
    expect(labels.filter((label) => !same.has(label) && translateKnown('fr', label).english)).toEqual([]);
  });

  it('french-toggle-AC1 AC9 a leak shows its artifacts in French', () => {
    const item = {
      ...getItemById(add({ id: 'leak-labels', title: 'Odd leak' }))!,
      artifacts: [{ type: 'phones', label: 'Phone Number', masked_value: '***-***-1234' }, { type: 'phones', label: 'Odd Label', masked_value: '***' }],
    };
    const html = renderToStaticMarkup(
      React.createElement(LangContext.Provider, { value: 'fr' }, React.createElement(IntelInspectorDrawer, { item, sectorCode: 'X', onClose: () => {} } as never))
    );
    const shown = texts(html);
    expect(shown).toContainEqual({ text: 'Numéro de téléphone', english: false });
    expect(shown).toContainEqual({ text: 'Odd Label', english: true });
  });

  it('french-toggle-AC1 a message names a button exactly as the button reads', () => {
    for (const button of ['STOP API', 'RESUME API'] as const) {
      const messages = Object.entries(FR).filter(([key]) => key !== button && key.includes(button));
      expect(messages.length, button).toBeGreaterThan(0);
      for (const [key, french] of messages) expect(french, key).toContain(FR[button]);
    }
    expect(FR['One question at a time: wait for the running CLAUDE API answer.']).toContain(FR['CLAUDE API']);
  });

  it('french-toggle-AC7 every French column heading fits its column, and long texts wrap or scroll', () => {
    // A test has no browser to draw in, so it counts: the headings are 10 px in a fixed-width font, 0.6 em a letter.
    // How the pages really look was checked by hand in a browser at 1600, 1000 and 420 px.
    const tooWide: string[] = [];
    let measured = 0;
    for (const file of ['DarkRadarTab', 'NewsWirePane', 'SectorRadarPane', 'VulnMonitorPane']) {
      const source = readFileSync(`src/components/terminal/${file}.tsx`, 'utf8');
      for (const [, columns, classes, cells] of source.matchAll(/<div className="grid grid-cols-\[([^\]]+)\]([^"]*uppercase[^"]*)">([\s\S]*?)<\/div>/g)) {
        const letter = classes.includes('tracking-wider') ? 6.5 : 6;
        const spans = [...cells.matchAll(/<span[^>]*?(?:\/>|>([\s\S]*?)<\/span>)/g)].map((m) => m[1] ?? '');
        const widths = columns.split('_');
        expect(spans, `${file}: ${columns}`).toHaveLength(widths.length);
        spans.forEach((span, i) => {
          const key = /\bt\('([^']+)'\)/.exec(span)?.[1];
          if (!key || !widths[i].endsWith('px')) return;
          measured++;
          // A heading breaks only at a normal space, so its longest part decides.
          const longest = Math.max(...FR[key as keyof typeof FR].split(' ').map((part) => part.length));
          if (longest * letter > parseInt(widths[i])) tooWide.push(`${file}: ${FR[key as keyof typeof FR]} in ${widths[i]}`);
        });
      }
    }
    expect(measured).toBeGreaterThan(15);
    expect(tooWide).toEqual([]);

    // Below 1024 px the panes scroll instead of lying over the bottom bar.
    expect(page('fr')).toMatch(/<main class="[^"]*max-lg:overflow-y-auto/);
    // The titles of the charts wrap in French; in English they stay on one line, as before.
    const chart = (lang: Lang) =>
      /<h3 class="([^"]*)"/.exec(draw(lang, React.createElement(ChartFrame, { title: 'T', subtitle: 'S', howToRead: '', children: null } as never)))![1];
    expect(chart('fr')).not.toContain('truncate');
    expect(chart('en')).toContain('truncate');
  });
});
