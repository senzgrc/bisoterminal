/** Slash commands, keys, existing behavior and layout: AC5-AC13. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DarkDeskView } from '@/components/terminal/DarkDeskView';
import { LiveTickerTape } from '@/components/terminal/LiveTickerTape';
import { CommandList } from '@/components/terminal/CommandList';
import { getItemById } from '@/lib/db/repository';
import { add, app, closeDb, mount, openDb, textOf, tick, type Doc } from './search-suggestions.helpers';

vi.mock('react', async (importOriginal) =>
  (await import('./search-suggestions.react')).patchReact(await importOriginal())
);

beforeEach(() => void openDb());
afterEach(closeDb);

type App = ReturnType<typeof app>;
const NAMES = ['cve', 'kev', 'vendor', 'actor', 'news', 'leaks', 'ask', 'note', 'clear', 'help'];
const names = (a: App) => (a.model()?.rows ?? []).filter((r: Doc) => r.kind === 'command').map((r: Doc) => r.command.name);
const html = (a: App) =>
  renderToStaticMarkup(React.createElement(CommandList, a.bar().find((e) => e.type === CommandList)!.props as never));
const item = (o: Doc) => getItemById(add(o))!;
const box = (a: App) => a.bar().find((e) => typeof e.props.className === 'string' && e.props.className.includes('top-full'))!;
/** Commands must not start these. */
const harmful = (a: App) =>
  a.calls.filter((c) => (/\/api\/(sync|sector|chat|dark\/ail-sync|dark\/scan|brief)/.test(c.url) && c.method !== 'GET') || c.method === 'DELETE');

describe('the command list', () => {
  it('search-suggestions-AC5 ten commands in order, each with argument and explanation', () => {
    const a = app();
    a.type('/');
    expect(names(a)).toEqual(NAMES);
    const shown = html(a).split('role="option"').slice(1);
    const args = ['&lt;id or words&gt;', '[words]', '&lt;name&gt;', '&lt;name&gt;', '&lt;words&gt;', '[words or country]', '&lt;question&gt;', '', '', ''];
    shown.forEach((row, i) => {
      expect(row).toMatch(new RegExp(`/(<!-- -->)?${NAMES[i]}`));
      expect(row).toContain(args[i]);
      expect(row).toMatch(/<\/span><span class="[^"]*">[^<]{8,}<\/span>/);
    });
    expect(a.input().placeholder).toMatch(/\/ FOR COMMANDS/i);
  });

  it.each([['/c', ['cve', 'clear']], ['/CL', ['clear']], ['/Ne', ['news']], ['/a', ['actor', 'ask']], ['/e', []]])(
    'search-suggestions-AC5 %s keeps only names that start so',
    (text, expected) => {
      const a = app();
      a.type(text);
      expect(names(a)).toEqual(expected);
    }
  );

  it.each(['cve', 'vendor', 'actor', 'news', 'ask'])(
    'search-suggestions-AC5 choosing /%s puts it in the bar with a space and shows its hint',
    async (name) => {
      const a = app();
      a.type('/');
      await a.click(NAMES.indexOf(name));
      expect(a.command()).toBe(`/${name} `);
      expect(a.notes()).toContain(`/${name} <`);
      expect(a.listShown()).toBe(true);
      expect([a.view(), a.askOpen(), a.filter()]).toEqual(['GRID', false, null]);
    }
  );

  it.each<[string, (a: App) => unknown[], unknown[]]>([
    ['kev', (a) => [a.view(), a.vulns()!.externalFilterPreset], ['VULN', 'KEV']],
    ['leaks', (a) => [a.view()], ['DARK']],
    ['note', (a) => [a.notesOpen()], [true]],
    ['clear', (a) => [a.filter(), a.view()], [null, 'GRID']],
  ])('search-suggestions-AC5 choosing /%s runs it', async (name, read, expected) => {
    const a = app();
    if (name === 'clear') await a.enter('fortinet');
    a.type('/');
    await a.click(NAMES.indexOf(name));
    expect(read(a)).toEqual(expected);
    expect([a.command(), a.listShown()]).toEqual(['', false]);
  });

  it.each([
    ['/cve gate', ['c-kev', 'c-plain']],
    ['/kev gate', ['c-kev']],
    ['/news gate', ['n-1']],
    ['/leaks gate', ['l-1']],
  ])('search-suggestions-AC6 %s lists only its kind', async (text, expected) => {
    add({ id: 'c-kev', item_type: 'cve', title: 'gate', is_kev: 1 });
    add({ id: 'c-plain', item_type: 'cve', title: 'gate' });
    add({ id: 'a-1', item_type: 'advisory', title: 'gate' });
    add({ id: 'n-1', title: 'gate' });
    add({ id: 'l-1', item_type: 'dark_leak', title: 'gate' });
    const a = app();
    await a.search(text);
    expect(a.model()!.rows.map((r: Doc) => r.item.id).sort()).toEqual(expected);
  });

  it('search-suggestions-AC6 at most 8, and nothing is asked before 2 characters', async () => {
    for (let i = 0; i < 12; i++) add({ title: `gate ${i}` });
    const a = app();
    await a.search('/news g');
    expect([a.rows().length, a.posted().length]).toEqual([0, 0]);
    await a.search('/news ga');
    expect(a.rows()).toHaveLength(8);
  });

  it('search-suggestions-AC6 /vendor and /actor list matching names from their own list, at most 8', () => {
    const a = app((d) => {
      d.vendors = Array.from({ length: 12 }, (_, i) => ({ vendor: `Vend ${i}` })) as never;
      d.actors = [{ actor: 'Vend Bear' }, { actor: 'Other' }] as never;
    });
    a.type('/vendor vend');
    expect(a.model()!.rows).toHaveLength(8);
    expect(a.model()!.rows.every((r: Doc) => r.list === 'vendor')).toBe(true);
    a.type('/actor vend');
    expect(a.model()!.rows.map((r: Doc) => [r.list, r.name])).toEqual([['actor', 'Vend Bear']]);
  });

  it('search-suggestions-AC6 country codes and names', async () => {
    const leak = (id: string, o: Doc) => add({ id, item_type: 'dark_leak', ...o });
    leak('ca', { dark_country: 'CA', title: 'Maple victim' });
    leak('us-text', { dark_country: 'US', title: 'Canada branch of a firm' });
    leak('us-ca', { dark_country: 'US', title: 'ca carrier scam' });
    const a = app();
    for (const text of ['/leaks CA', '/leaks ca']) {
      await a.search(text);
      expect(a.model()!.rows.map((r: Doc) => r.item.id)).toEqual(['ca']);
    }
    await a.search('/leaks canada');
    expect(a.model()!.rows.map((r: Doc) => r.item.id).sort()).toEqual(['ca', 'us-text']);
  });
});

describe('Enter on a command', () => {
  it.each(['/cve CVE-2026-4242', '/cve cve-2026-4242'])('search-suggestions-AC7 %s opens that CVE', async (text) => {
    const cve = item({ id: 'CVE-2026-4242', cve_id: 'CVE-2026-4242', item_type: 'cve', title: 'the one' });
    const a = app((d) => void (d.vulns = [cve]));
    await a.enter(text);
    expect(a.inspected()?.id).toBe(cve.id);
    expect([a.command(), a.listShown()]).toEqual(['', false]);
  });

  it.each([
    ['/cve remote gateway', 'VULN', '"REMOTE GATEWAY"', null],
    ['/kev', 'VULN', null, 'KEV'],
    ['/kev fortinet', 'VULN', '"FORTINET"', 'KEV'],
    ['/KEV fortinet', 'VULN', '"FORTINET"', 'KEV'],
    ['/vendor zentrix', 'GRID', 'VENDOR:ZENTRIX', undefined],
    ['/actor lockbit', 'GRID', 'ACTOR:LOCKBIT', undefined],
  ])('search-suggestions-AC7 %s', async (text, view, label, preset) => {
    const a = app();
    a.windowKey('F3');
    await a.enter(text);
    expect([a.view(), a.filter()]).toEqual([view, label]);
    if (preset !== undefined) {
      // The pane is on the grid: go there to read what it was given.
      a.windowKey('F1');
      expect(a.vulns()!.externalFilterPreset).toBe(preset);
    }
    expect([a.command(), a.listShown()]).toEqual(['', false]);
  });

  it('search-suggestions-AC7 /news opens WIRE filtered, with ALL WIRE selected', async () => {
    const hit = item({ title: 'Big breach today' });
    const miss = item({ title: 'Other story' });
    const a = app((d) => void (d.wire = [hit, miss]));
    await a.enter('/news breach');
    expect(a.view()).toBe('WIRE');
    expect(a.wire()!.initialFilter).toBe('ALL');
    expect(a.wire()!.wire.map((i: Doc) => i.id)).toEqual([hit.id]);
    expect([a.command(), a.listShown()]).toEqual(['', false]);
  });

  it.each([
    ['/leaks', ['Maple one', 'Acme two', 'Quiet three']],
    ['/leaks acme', ['Acme two']],
    ['/leaks canada', ['Maple one']],
    ['/leaks CA', ['Maple one']],
  ])('search-suggestions-AC7 %s opens the DARK DESK with ALL and that search', async (text, shown) => {
    const leak = (title: string, o: Doc) => item({ item_type: 'dark_leak', title, ...o });
    const leaks = [
      leak('Maple one', { dark_country: 'CA', summary: 'Country: CA', sector_fit_score: 90, leak_watch_hit: 1 }),
      leak('Acme two', { dark_country: 'US', summary: 'Country: US' }),
      leak('Quiet three', { dark_country: 'FR', summary: 'Country: FR' }),
    ];
    const a = app((d) => void (d.dark_leaks = leaks));
    a.windowKey('D', { shiftKey: true }); // the desk is already open
    expect(a.desk()).toBeDefined();
    await a.enter(text);
    expect([a.view(), a.command(), a.listShown()]).toEqual(['DARK', '', false]);
    const props = a.desk()!;
    const deskText = textOf(mount(DarkDeskView, () => props as never)()[0]);
    for (const l of leaks) expect([l.title, deskText.includes(l.title)]).toEqual([l.title, shown.includes(l.title)]);
  });

  it('search-suggestions-AC7 /note opens NOTES or leaves it open, and creates nothing', async () => {
    const a = app();
    for (let i = 0; i < 2; i++) {
      await a.enter('/note');
      expect([a.notesOpen(), a.command(), a.listShown()]).toEqual([true, '', false]);
    }
    expect(a.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('search-suggestions-AC7 /clear does what CLEAR does', async () => {
    const a = app();
    await a.enter('fortinet');
    a.windowKey('F3');
    await a.enter('/clear');
    expect([a.view(), a.filter(), a.command(), a.listShown()]).toEqual(['GRID', null, '', false]);
  });

  it('search-suggestions-AC7 /help keeps the list open with commands, typed commands and keys', async () => {
    const a = app();
    await a.enter('/help');
    expect([a.listShown(), a.command()]).toEqual([true, '/help']);
    expect(names(a)).toEqual(NAMES);
    for (const word of ['CLEAR', 'SYNC', 'RELOAD', 'BRIEF', 'WIRE', 'KEV', 'CRIT', 'POC', 'DARK', 'SECTOR', 'CHARTS', 'AI', 'WATCH', 'CVE id', 'regulator', 'Esc', 'Tab', 'Enter', 'F1', 'Shift+A', 'Shift+C']) {
      expect(a.notes()).toContain(word);
    }
    a.key('Escape');
    a.type('/');
    await a.click(NAMES.indexOf('help'));
    expect([a.listShown(), a.command()]).toEqual([true, '/help']);
    expect(a.notes()).toContain('WATCH');
  });
});

describe('/ask', () => {
  it('search-suggestions-AC8 puts the question in ASK exactly as typed, replacing unsent text, sending nothing', async () => {
    const a = app();
    a.chat().chat.setDraft('old unsent');
    await a.enter('/ask what  ABOUT "acme" 100%? ');
    expect(a.askOpen()).toBe(true);
    expect(a.chat().state.draft).toBe('what  ABOUT "acme" 100%? ');
    expect(a.chat().state.turns).toHaveLength(0);
    expect([a.command(), a.listShown()]).toEqual(['', false]);
    expect(harmful(a)).toEqual([]);
  });

  it('search-suggestions-AC8 /ask alone keeps unsent text', async () => {
    const a = app();
    a.chat().chat.setDraft('keep me');
    await a.enter('/ask');
    expect([a.askOpen(), a.chat().state.draft]).toEqual([true, 'keep me']);
  });

  it('search-suggestions-AC8 500 characters are accepted; 501 open nothing and give the limit', async () => {
    const a = app();
    await a.enter(`/ask ${'q'.repeat(501)}`);
    expect([a.askOpen(), a.chat().state.draft]).toEqual([false, '']);
    expect(a.notes()).toContain('500');
    expect(a.command()).toHaveLength(506);
    await a.enter(`/ask ${'q'.repeat(500)}`);
    expect([a.askOpen(), a.chat().state.draft.length]).toEqual([true, 500]);
  });

  it('search-suggestions-AC8 no slash command syncs, reloads, deletes or calls a paid service', async () => {
    const a = app();
    for (const text of ['/cve x y', '/kev', '/vendor Zentrix', '/actor LockBit', '/news ab', '/leaks', '/ask hi', '/note', '/clear', '/help', '/sync', '/reload']) {
      await a.enter(text);
      await a.answer(500);
    }
    expect(harmful(a)).toEqual([]);
  });
});

describe('commands that cannot run', () => {
  it.each([
    ['/foo', /Type \/ for the commands.*remove the \//],
    ['/sync', /Type \/ for the commands.*remove the \//],
    ['/foo bar', /Type \/ for the commands.*remove the \//],
    ['/cve', /\/cve <id or words>.*for example \/cve \S+/],
    ['/cve   ', /\/cve <id or words>.*for example \/cve \S+/],
    ['/vendor', /\/vendor <name>.*for example \/vendor \S+/],
    ['/actor ', /\/actor <name>.*for example \/actor \S+/],
    ['/news', /\/news <words>.*for example \/news \S+/],
  ])('search-suggestions-AC9 %s runs nothing, keeps the text and names the problem', async (text, problem) => {
    const a = app();
    a.windowKey('F2');
    for (const closed of [false, true]) {
      a.type(text);
      if (closed) a.key('Escape');
      await a.enter();
      expect([a.command(), a.view(), a.filter(), a.askOpen(), a.listShown()]).toEqual([text, 'BRIEF', null, false, true]);
      expect(a.notes()).toMatch(problem);
    }
    expect(a.calls.filter((c) => c.method !== 'GET' && c.url !== '/api/search')).toEqual([]);
  });
});

describe('keys in the list', () => {
  it('search-suggestions-AC10 Down and Up wrap through all rows and scroll to them', () => {
    const a = app();
    a.type('/');
    expect(a.highlighted()).toBe(-1);
    for (let i = 0; i < 10; i++) {
      expect(a.key('ArrowDown').prevented).toBe(true);
      expect(a.highlighted()).toBe(i);
      expect(a.scrolled.at(-1)).toBe(a.rows()[i].props.id);
    }
    a.key('ArrowDown');
    expect(a.highlighted()).toBe(0);
    a.key('ArrowUp');
    expect(a.highlighted()).toBe(9);
    a.type('/c');
    expect(a.highlighted()).toBe(-1);
    a.key('ArrowUp');
    expect(a.highlighted()).toBe(1);
  });

  it('search-suggestions-AC10 Enter chooses the highlighted row, across groups', async () => {
    add({ title: 'acme story' });
    const a = app();
    await a.search('acme');
    expect(a.rows().length).toBeGreaterThan(1);
    a.key('ArrowUp');
    await a.enter();
    expect(a.inspected()?.title).toBe('acme story');
    expect(a.filter()).toBeNull();
  });

  it('search-suggestions-AC10 the mouse highlights when it moves, not when it rests', () => {
    const a = app();
    a.type('/');
    const move = (x: number) => {
      a.rows()[2].props.onPointerMove({ pointerType: 'mouse', clientX: x, clientY: 1 });
      a.render();
    };
    move(1);
    move(1);
    expect(a.highlighted()).toBe(-1);
    move(2);
    expect(a.highlighted()).toBe(2);
  });

  it('search-suggestions-AC10 Home and End stay with the text cursor', () => {
    const a = app();
    a.type('/');
    for (const k of ['Home', 'End', 'ArrowLeft', 'ArrowRight']) expect(a.key(k).prevented).toBe(false);
  });

  it.each([
    ['/', 0, '/cve '],
    ['/ke', 0, '/kev '],
    ['/no', 0, '/note'],
    ['/c', 2, '/clear'],
    ['/', 3, '/vendor '],
  ])('search-suggestions-AC10 Tab on %s with %i arrows completes to %s', (text, downs, expected) => {
    const a = app();
    a.type(text);
    for (let i = 0; i < downs; i++) a.key('ArrowDown');
    expect(a.key('Tab').prevented).toBe(true);
    expect(a.command()).toBe(expected);
  });

  it.each([
    ['complete name', '/kev', false],
    ['argument', '/news abc', false],
    ['plain text', 'acme', false],
    ['Shift+Tab', '/ke', true],
    ['Shift+Tab on commands', '/', true],
  ])('search-suggestions-AC10 otherwise Tab leaves and closes: %s', (_n, text, shiftKey) => {
    const a = app();
    a.type(text);
    expect(a.key('Tab', { shiftKey }).prevented).toBe(false);
    expect([a.listShown(), a.command()]).toEqual([false, text]);
  });

  it('search-suggestions-AC10 Down opens a closed list again only when there is text', () => {
    const a = app();
    a.type('');
    a.key('ArrowDown');
    expect(a.listShown()).toBe(false);
    a.type('/');
    a.key('Escape');
    a.key('ArrowDown');
    expect([a.listShown(), a.highlighted()]).toEqual([true, -1]);
  });

  it.each([
    ['isComposing', { nativeEvent: { isComposing: true } }],
    ['keyCode 229', { keyCode: 229 }],
  ])('search-suggestions-AC10 Enter that confirms an input method does nothing (%s)', async (_n, over) => {
    const a = app();
    a.type('/kev');
    expect(a.key('Enter', over).prevented).toBe(true);
    a.type('/');
    a.key('ArrowDown');
    a.key('Enter', over);
    await tick();
    expect([a.view(), a.command(), a.filter()]).toEqual(['GRID', '/', null]);
  });
});

describe('Escape, focus and the / key', () => {
  it('search-suggestions-AC11 the first Escape closes only the list, the next follows the old order', () => {
    const cve = item({ item_type: 'cve', title: 'open one' });
    const a = app((d) => void (d.vulns = [cve]));
    a.props(LiveTickerTape)!.onSelectItem(cve);
    a.windowKey('F3');
    a.type('acme');
    const first = a.key('Escape');
    expect([first.stopped, first.prevented, a.listShown(), a.command()]).toEqual([true, true, false, 'acme']);
    expect([a.inspected()?.id, a.view()]).toEqual([cve.id, 'WIRE']);
    expect(a.key('Escape').stopped).toBe(false);
    expect([a.inspected(), a.view()]).toEqual([null, 'WIRE']);
    a.key('Escape');
    expect([a.view(), a.command()]).toEqual(['GRID', 'acme']);
  });

  it('search-suggestions-AC11 focus elsewhere closes the list; focus returning does not open it', () => {
    const a = app();
    a.type('/');
    const inside = {};
    const blur = (relatedTarget: unknown) => {
      a.form().onBlur({ relatedTarget, currentTarget: { contains: (n: unknown) => n === inside } });
      a.render();
    };
    blur(inside);
    expect(a.listShown()).toBe(true);
    blur(null); // click or tap on the page
    expect(a.listShown()).toBe(false);
    a.input().onFocus?.({});
    a.render();
    expect(a.listShown()).toBe(false);
    a.type('/c');
    blur({});
    expect(a.listShown()).toBe(false);
  });

  it('search-suggestions-AC11 / outside a text field focuses and selects the bar, typing nothing', () => {
    const a = app();
    const e = a.windowKey('/');
    expect(e.prevented).toBe(true);
    expect(a.focus).toHaveBeenCalled();
    expect(a.select).toHaveBeenCalled();
    expect([a.command(), a.listShown()]).toEqual(['', false]);
  });
});

describe('typed commands as before', () => {
  type Check = (a: App) => void;
  const view = (v: string, label: string | null = null): Check => (a) => expect([a.view(), a.filter()]).toEqual([v, label]);
  const preset = (p: string): Check => (a) => {
    expect(a.view()).toBe('VULN');
    a.windowKey('F1');
    expect(a.vulns()!.externalFilterPreset).toBe(p);
  };
  const sent = (url: string): Check => (a) => expect(a.calls.some((c) => c.url === url && c.method === 'POST')).toBe(true);
  const cases: Array<[string, Check]> = [
    ['CLEAR', view('GRID')],
    ['reset', view('GRID')],
    ['SYNC', sent('/api/sync')],
    ['RELOAD', sent('/api/sector')],
    ['CFG', sent('/api/sector')],
    ['BRIEF', view('BRIEF')],
    ['wire', view('WIRE')],
    ['KEV', preset('KEV')],
    ['CRIT', preset('CRIT')],
    ['POC', preset('POC')],
    ...['DARK', 'LEAKS', 'SCAN', 'GANGS'].map((c): [string, Check] => [c, view('DARK')]),
    ...['CHARTS', 'CLOCK', 'GRAPHS', 'ANALYTICS'].map((c): [string, Check] => [c, view('CHARTS')]),
    ['SECTOR', (a) => expect(a.radar()!.activeTab).toBe('CONFIG')],
    ['CVE-2026-4242', (a) => expect(a.inspected()?.id).toBe('CVE-2026-4242')],
    ['AI', view('WIRE', 'AI')],
    ['WATCH acme', sent('/api/watchlist')],
    ['REGULATOR', (a) => expect(a.filter()).toBe(`REG:${a.initialData.regulators[0].code}`)],
    ['some free text', view('GRID', '"SOME FREE TEXT"')],
    ['acme '.repeat(30).trim(), view('GRID', `"${'ACME '.repeat(30).trim()}"`)],
  ];

  it.each(cases)('search-suggestions-AC12 %s with the list open, closed, loading or failed', async (command, check) => {
    const cve = item({ id: 'CVE-2026-4242', cve_id: 'CVE-2026-4242', item_type: 'cve' });
    for (const state of ['open', 'closed', 'loading', 'failed']) {
      const a = app((d) => void (d.vulns = [cve]));
      const text = command === 'REGULATOR' ? a.initialData.regulators[0].code : command;
      if (state === 'loading') a.net.search = () => new Promise<Response>(() => {});
      if (state === 'failed') a.net.search = () => Response.json({}, { status: 500 });
      a.type(text);
      if (state !== 'loading') await a.answer();
      if (state === 'closed') a.key('Escape');
      await a.enter();
      expect([state, a.listShown()]).toEqual([state, false]);
      check(a);
    }
  });

  it('search-suggestions-AC12 F1 to F9, Shift+A and Shift+C still work with text in the bar', () => {
    const a = app();
    a.type('acme');
    for (const [k, v] of [['F2', 'BRIEF'], ['F3', 'WIRE'], ['F4', 'VULN'], ['F1', 'GRID']]) {
      a.windowKey(k);
      expect(a.view()).toBe(v);
    }
    for (const [k, tab] of [['F5', 'VENDORS'], ['F6', 'REGULATORS'], ['F7', 'CONFIG']]) {
      a.windowKey(k);
      expect(a.radar()!.activeTab).toBe(tab);
    }
    a.windowKey('F9');
    expect(a.notesOpen()).toBe(true);
    a.windowKey('A', { shiftKey: true });
    expect([a.askOpen(), a.notesOpen()]).toEqual([true, false]);
    a.windowKey('C', { shiftKey: true });
    expect(a.view()).toBe('CHARTS');
    a.windowKey('F8');
    expect(a.calls.some((c) => c.url === '/api/sync')).toBe(true);
  });
});

/** Class names and roles only: real layout, scrolling and touch need the owner's browser check. */
describe('narrow window, touch and screen reader', () => {
  it('search-suggestions-AC13 the list floats below dialogs, fits the window, scrolls and has 36 px rows', () => {
    const a = app();
    a.type('/');
    const classes: string = box(a).props.className;
    for (const c of ['absolute', 'left-0', 'z-40', 'max-w-[calc(100vw-1.5rem)]', 'overflow-y-auto', 'overflow-x-hidden', '[overflow-wrap:anywhere]']) {
      expect(classes.split(' ')).toContain(c);
    }
    expect(classes).toMatch(/max-h-\[\d+vh\]/);
    for (const row of a.rows()) expect(row.props.className).toContain('min-h-[36px]');
    // The form places it, and no ancestor clips it.
    expect(a.bar().find((e) => e.type === 'form')!.props.className).toContain('relative');
    expect(a.bar().find((e) => e.type === 'header')!.props.className).not.toContain('overflow');
  });

  it('search-suggestions-AC13 a tap does not take the focus away, so the first touch chooses', () => {
    const a = app();
    a.type('/');
    const preventDefault = vi.fn();
    box(a).props.onMouseDown({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
  });

  it('search-suggestions-AC13 named combobox, open state, highlighted row', () => {
    const a = app();
    a.type('');
    expect(a.input()).toMatchObject({ role: 'combobox', 'aria-expanded': false });
    expect(a.input()['aria-label']).toBeTruthy();
    a.type('/');
    expect(a.input()['aria-expanded']).toBe(true);
    const listbox = a.bar().find((e) => e.props.role === 'listbox')!;
    expect(a.input()['aria-controls']).toBe(listbox.props.id);
    expect(a.input()['aria-activedescendant']).toBeUndefined();
    a.key('ArrowDown');
    a.key('ArrowDown');
    expect(a.input()['aria-activedescendant']).toBe(a.rows()[1].props.id);
    expect(a.rows()[1].props['aria-selected']).toBe(true);
  });

  it('search-suggestions-AC13 the number of results and the loading, empty and error texts are announced', async () => {
    add({ title: 'alpha story' });
    const a = app();
    a.type('alpha');
    expect(a.spoken()).toContain('Searching');
    await a.answer();
    expect(a.spoken()).toContain('1 results');
    await a.search('zzzz');
    expect(a.spoken()).toContain('0 results');
    expect(a.spoken()).toContain('Nothing stored matches');
    a.net.search = () => Response.json({}, { status: 500 });
    await a.search('yyyy');
    expect(a.spoken()).toContain('search failed');
  });
});
