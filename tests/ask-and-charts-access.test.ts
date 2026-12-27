import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BarChart3, MessageSquare } from 'lucide-react';
import { AskPanel } from '@/components/terminal/AskPanel';
import { BisoBriefPane } from '@/components/terminal/BisoBriefPane';
import { ChartsObservatoryView } from '@/components/terminal/ChartsObservatoryView';
import { ChartsRadarTab } from '@/components/terminal/ChartsRadarTab';
import { ChatTab } from '@/components/terminal/ChatTab';
import { VulnDistributionStrip } from '@/components/terminal/charts/SvgCharts';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { NotesPanel } from '@/components/terminal/NotesPanel';
import { NotesProvider } from '@/components/terminal/NotesProvider';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { ChatContext, type ChatApi } from '@/components/terminal/useChat';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import { buildDashboardPayload } from '@/lib/dashboard';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { resetSingletonDbForTests } from '@/lib/db/client';
import { getItemById, upsertIntelItems } from '@/lib/db/repository';

// Lets a test call components without a DOM. Outside hooks mode, React is untouched.
const hooks = vi.hoisted(() => ({
  active: false,
  slots: [] as unknown[],
  index: 0,
  context: null as unknown,
  effects: [] as Array<() => unknown>,
}));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const slot = (init: () => unknown): number => {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = init();
    return i;
  };
  const patched = {
    useState: (initial: unknown) => {
      if (!hooks.active) return actual.useState(initial);
      const i = slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial));
      const slots = hooks.slots;
      const set = (next: unknown) => {
        slots[i] = typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[i]) : next;
      };
      return [slots[i], set];
    },
    useRef: (initial: unknown) =>
      hooks.active ? hooks.slots[slot(() => ({ current: initial }))] : actual.useRef(initial),
    useCallback: (fn: never, deps: never) => (hooks.active ? fn : actual.useCallback(fn, deps)),
    useMemo: (fn: () => unknown, deps: never) => (hooks.active ? fn() : actual.useMemo(fn, deps)),
    useEffect: (fn: () => undefined, deps: never) =>
      hooks.active ? void hooks.effects.push(fn) : actual.useEffect(fn, deps),
    useContext: (ctx: never) => (hooks.active ? hooks.context : actual.useContext(ctx)),
  };
  return { ...actual, ...patched, default: { ...actual, ...patched } };
});

/* eslint-disable @typescript-eslint/no-explicit-any */
type Doc = Record<string, any>;
const noop = () => {};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-charts-'));
  vi.stubEnv('DATA_DIR', path.join(dir, 'data'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  resetSingletonDbForTests();
});
afterEach(() => {
  Object.assign(hooks, { active: false, context: null, effects: [] });
  vi.restoreAllMocks();
  resetSingletonDbForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- helpers

function elements(node: unknown): React.ReactElement<Doc>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement<Doc>(node)) return [];
  return [node, ...elements(node.props.children)];
}
const textOf = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement<Doc>(node)) return textOf(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
};

/** Calls a component in hooks mode; state is kept between renders. */
function mount<P>(Component: (props: P) => React.ReactNode, props: () => P, context: () => unknown = () => null) {
  const slots: unknown[] = [];
  return () => {
    Object.assign(hooks, { slots, index: 0, context: context(), active: true, effects: [] });
    try {
      return elements(Component(props()));
    } finally {
      hooks.active = false;
    }
  };
}

function app() {
  const initialData = buildDashboardPayload();
  const render = mount(TerminalWorkspace, () => ({ initialData }));
  let onKey: (e: unknown) => void = noop;
  vi.stubGlobal('window', {
    addEventListener: (_t: string, fn: typeof onKey) => (onKey = fn),
    removeEventListener: noop,
  });
  const find = (type: unknown) => render().find((e) => e.type === type);
  const bar = () => find(TopCommandBar)!.props;
  const ask = () => find(AskPanel)!.props;
  const notes = () => find(NotesPanel)!.props;
  const inspector = () => find(IntelInspectorDrawer)!.props;
  const chat = () => find(ChatContext.Provider)!.props.value as ChatApi;
  const press = (key: string, over: Doc = {}) => {
    render();
    hooks.effects.find((f) => String(f).includes('keydown'))!();
    const preventDefault = vi.fn();
    onKey({ key, target: null, preventDefault, ...over });
    return preventDefault;
  };
  const shift = (key: string, over: Doc = {}) => press(key, { shiftKey: true, ...over });
  /** [ASK open, CHARTS open] */
  const open = (): [boolean, boolean] => [ask().open, bar().activeView === 'CHARTS'];
  return { initialData, render, find, bar, ask, notes, inspector, chat, press, shift, open };
}

/** The header rendered from the workspace's own props, so a click acts on the app. */
const header = (a: ReturnType<typeof app>) => {
  const props = a.bar() as any;
  return mount(TopCommandBar, () => props)();
};
const buttons = (tree: React.ReactElement<Doc>[]) => tree.filter((e) => e.type === 'button');
const named = (tree: React.ReactElement<Doc>[], name: string) =>
  buttons(tree).find((e) => textOf(e).startsWith(name))!;

const item = { id: 'CVE-2026-0001', matched_vendors: [], vendors: [], title: 't' } as any;

const chatState = () => ({
  engine: 'API' as const,
  choice: 'SONNET' as const,
  draft: 'UNSENT QUESTION',
  turns: [{ engine: 'LOCAL' as const, question: 'FIRST Q', answer: { text: 'FIRST A', ids: [] } as any }],
  pending: { LOCAL: false, API: false },
  analysisLocked: false,
  status: {
    suggested: ['Suggested prompt'],
    api: { state: 'READY', spent_usd: 1.25, remaining_usd: 3.75 },
  } as any,
  message: 'STATUS MESSAGE',
});
const inChat = (value: ChatApi, el: React.ReactElement) =>
  renderToStaticMarkup(React.createElement(ChatContext.Provider, { value }, el));
const chatView = (value: ChatApi) =>
  inChat(value, React.createElement(ChatTab, { refreshKey: 1, onInspectId: noop }));
const askView = (value: ChatApi) =>
  inChat(value, React.createElement(AskPanel, { open: true, onClose: noop, onInspectId: noop, refreshKey: 1 }));

// ---------------------------------------------------------------- AC1

describe('header buttons', () => {
  it('ask-and-charts-access-AC1 ASK then CHARTS follow F9 with icon, color, name and key', () => {
    const a = app();
    const all = buttons(header(a));
    const f9 = all.findIndex((e) => textOf(e).startsWith('F9'));
    const [ask, charts] = all.slice(f9 + 1, f9 + 3);
    for (const [btn, name, key, color, Icon] of [
      [ask, 'ASK', 'Shift+A', '#00d4ff', MessageSquare],
      [charts, 'CHARTS', 'Shift+C', '#ff9900', BarChart3],
    ] as const) {
      expect(textOf(btn)).toBe(name + key);
      expect(elements(btn.props.children).some((e) => e.type === Icon)).toBe(true);
      expect(btn.props.className).toContain(color);
      expect(btn.props.className).not.toContain('var(--accent)');
      expect(btn.props['aria-pressed']).toBe(false);
      expect(btn.props['aria-keyshortcuts']).toBe(key);
    }
  });

  it.each(['ASK', 'CHARTS'])('ask-and-charts-access-AC1 the open %s button is marked and reported', (name) => {
    const a = app();
    const closed = named(header(a), name).props;
    named(header(a), name).props.onClick();
    const opened = named(header(a), name).props;
    expect(opened['aria-pressed']).toBe(true);
    expect(opened.className).not.toBe(closed.className);
    expect(opened.className).toContain('text-black');
    expect(named(header(a), name === 'ASK' ? 'CHARTS' : 'ASK').props['aria-pressed']).toBe(false);
  });
});

// ---------------------------------------------------------------- AC2, AC3

describe('keys', () => {
  it.each([
    ['A', 0],
    ['a', 0], // Caps Lock
    ['C', 1],
    ['c', 1],
  ])('ask-and-charts-access-AC2 Shift+%s opens, ignores repeats, then closes', (key, which) => {
    const a = app();
    const expected = (on: boolean) => (which === 0 ? [on, false] : [false, on]);
    expect(a.shift(key)).toHaveBeenCalled();
    expect(a.open()).toEqual(expected(true));
    a.shift(key, { repeat: true });
    a.shift(key, { repeat: true });
    expect(a.open()).toEqual(expected(true));
    a.shift(key);
    expect(a.open()).toEqual(expected(false));
    a.shift(key, { repeat: true });
    expect(a.open()).toEqual(expected(false));
    expect(a.bar().activeView).toBe('GRID');
  });

  it.each([{ tagName: 'BODY' }, { tagName: 'BUTTON' }, { tagName: 'INPUT', type: 'checkbox' }])(
    'ask-and-charts-access-AC2 both keys work with focus on %o',
    (target) => {
      const a = app();
      a.shift('A', { target });
      a.shift('C', { target });
      expect(a.open()).toEqual([true, true]);
    }
  );

  it('ask-and-charts-access-AC2 clicks toggle both, and CHARTS returns to the grid from any view', () => {
    const a = app();
    for (const [name, on] of [
      ['ASK', [true, false]],
      ['CHARTS', [false, true]],
    ] as const) {
      named(header(a), name).props.onClick();
      expect(a.open()).toEqual(on);
      named(header(a), name).props.onClick();
      expect(a.open()).toEqual([false, false]);
      expect(a.bar().activeView).toBe('GRID');
    }
    a.press('F3');
    a.shift('C');
    a.shift('C');
    expect(a.bar().activeView).toBe('GRID');
  });

  it.each([
    ['text input', { target: { tagName: 'INPUT', type: 'text' } }],
    ['search input', { target: { tagName: 'INPUT', type: 'search' } }],
    ['text area', { target: { tagName: 'TEXTAREA' } }],
    ['select', { target: { tagName: 'SELECT' } }],
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Command', { metaKey: true }],
    ['no Shift', { shiftKey: false }],
  ])('ask-and-charts-access-AC3 nothing happens or is swallowed: %s', (_name, over) => {
    for (const wasOpen of [false, true]) {
      const a = app();
      if (wasOpen) {
        a.shift('A');
        a.shift('C');
      }
      for (const key of ['A', 'a', 'C', 'c']) expect(a.shift(key, over)).not.toHaveBeenCalled();
      expect(a.open()).toEqual([wasOpen, wasOpen]);
    }
  });

  it('ask-and-charts-access-AC3 nothing happens with the IMPORT AI window open', () => {
    const a = app();
    a.find(BisoBriefPane)!.props.onOpenImportModal();
    expect(a.shift('A')).not.toHaveBeenCalled();
    expect(a.shift('C')).not.toHaveBeenCalled();
    expect(a.open()).toEqual([false, false]);
  });
});

// ---------------------------------------------------------------- AC4

describe('one conversation', () => {
  it('ask-and-charts-access-AC4 tab and panel show the same chat, also side by side and after reopening', () => {
    const value: ChatApi = { state: chatState(), chat: {} as any };
    const view = chatView(value);
    for (const part of ['FIRST Q', 'FIRST A', 'UNSENT QUESTION', 'STATUS MESSAGE', '$1.25', '$3.75', 'SONNET']) {
      expect(view).toContain(part);
    }
    const tab = inChat(
      value,
      React.createElement(BisoBriefPane, { ...paneProps(), initialTab: 'ASK' })
    );
    expect(tab).toContain(view);
    expect(askView(value)).toContain(view);

    // In the app both sit under one chat provider, and closing the panel loses nothing.
    const a = app();
    const provider = a.find(ChatContext.Provider)!;
    const inside = elements(provider.props.children).map((e) => e.type);
    expect(inside).toContain(AskPanel);
    expect(inside).toContain(BisoBriefPane);
    expect(a.render().filter((e) => e.type === ChatContext.Provider)).toHaveLength(1);
    a.chat().chat.setDraft('half typed');
    a.chat().chat.setEngine('API');
    a.chat().chat.setChoice('HAIKU');
    a.shift('A');
    a.shift('A');
    a.shift('A');
    expect(a.chat().state).toMatchObject({ draft: 'half typed', engine: 'API', choice: 'HAIKU' });
  });
});

function paneProps() {
  const data = buildDashboardPayload();
  return {
    brief: data.brief,
    sectorName: data.sector.name,
    mustRead: data.must_read,
    isMaximized: false,
    onToggleMaximize: noop,
    onOpenImportModal: noop,
    onInspectId: noop,
  };
}

// ---------------------------------------------------------------- AC5, AC6

describe('the panel stays and shares its place', () => {
  it('ask-and-charts-access-AC5 stays open across views, filters, articles, the inspector and a refresh', async () => {
    const a = app();
    a.shift('A');
    const steps: Array<[string, () => unknown]> = [
      ...['F2', 'F3', 'F4', 'F5', 'F1', '/'].map((k): [string, () => unknown] => [k, () => a.press(k)]),
      ['charts', () => a.shift('C')],
      ['grid', () => a.shift('C')],
      ['command filter', () => a.bar().onExecuteCommand('fortinet')],
      ['vendor filter', () => a.find(SectorRadarPane)!.props.onFilterByVendor('x')],
      ['article', () => a.find(VulnMonitorPane)!.props.onSelectItem(item)],
      ['Escape closes article', () => a.press('Escape')],
      ['clear', () => a.bar().onClearFilters()],
    ];
    for (const [name, step] of steps) {
      step();
      expect([name, a.ask().open]).toEqual([name, true]);
    }

    let poll: () => void = noop;
    vi.stubGlobal('setInterval', (fn: () => void) => ((poll = fn), 1));
    vi.stubGlobal('clearInterval', noop);
    const next = { ...a.initialData, config_note: 'new', ticker: [item] };
    const fetched = vi.fn(async () => Response.json(next));
    vi.stubGlobal('fetch', fetched);
    a.render();
    vi.stubGlobal('document', { hidden: false, addEventListener: noop, removeEventListener: noop });
    hooks.effects.find((f) => String(f).includes('pollWhileVisible'))!();
    poll();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toHaveBeenCalledWith('/api/dashboard', expect.anything());
    expect(a.ask().open).toBe(true);
  });

  it('ask-and-charts-access-AC5 an id in an answer opens the inspector on the right, above which ASK stays', async () => {
    const a = app();
    a.shift('A');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ item })));
    a.ask().onInspectId(item.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(a.inspector().item).toMatchObject({ id: item.id });
    expect(a.ask().open).toBe(true);

    const config = loadSectorConfig();
    const at = '2026-12-01T00:00:00.000Z';
    upsertIntelItems(
      [{ id: item.id, item_type: 'cve', source_id: 't', source_name: 'T', title: 'T', summary: '', url: 'https://example.com', published_at: at, updated_at: at }],
      config.profile,
      config.configHash
    );
    const drawer = inChat(
      { state: chatState(), chat: {} as any },
      React.createElement(IntelInspectorDrawer, { item: getItemById(item.id)!, sectorCode: 'X', onClose: noop })
    );
    expect(drawer).toMatch(/z-50 flex justify-end/);
    const panel = askView({ state: chatState(), chat: {} as any });
    expect(panel).toMatch(/<aside[^>]*left-0 z-\[55\]/);
  });

  it('ask-and-charts-access-AC6 ASK and NOTES replace each other and keep what was typed', () => {
    const a = app();
    const state = () => [a.ask().open, a.notes().open];
    a.chat().chat.setDraft('typed question');
    const steps: Array<[() => unknown, boolean, boolean]> = [
      [() => a.press('F9'), false, true],
      [() => a.shift('A'), true, false],
      [() => a.press('F9'), false, true],
      [() => a.bar().onToggleAsk(), true, false],
      [() => a.bar().onToggleNotes(), false, true],
      [() => a.bar().onToggleAsk(), true, false],
      [() => a.press('F9'), false, true],
      [() => a.press('F9'), false, false],
      [() => a.shift('A'), true, false],
    ];
    for (const [step, ask, notes] of steps) {
      step();
      expect(state()).toEqual([ask, notes]);
      // The note text lives in this provider, which holds both panels throughout.
      const inside = elements(a.find(NotesProvider)!.props.children).map((e) => e.type);
      expect(inside).toContain(NotesPanel);
      expect(inside).toContain(AskPanel);
    }
    expect(a.chat().state.draft).toBe('typed question');
  });

  it('ask-and-charts-access-AC6 both panels use the left edge, full height, at most 400 px', () => {
    const place = (html: string) =>
      html.match(/<aside[^>]*class="([^"]*)"/)![1].split(' ').filter((c) => /^(fixed|inset|left|right|z-|w-|max-w)/.test(c));
    const ask = askView({ state: chatState(), chat: {} as any });
    const notes = renderToStaticMarkup(
      React.createElement(NotesProvider, {
        refreshKey: 1,
        notify: noop,
        children: React.createElement(NotesPanel, { open: true, onClose: noop, onInspectId: noop }),
      })
    );
    expect(place(ask)).toEqual(['fixed', 'inset-y-0', 'left-0', 'z-[55]', 'w-full', 'max-w-[400px]']);
    expect(place(notes)).toEqual(place(ask));
  });
});

// ---------------------------------------------------------------- AC7

/** A panel with a fake document; `focus` moves document.activeElement. */
function focusRig() {
  const doc = { body: {} as any, activeElement: null as any };
  const node = (): any => {
    const n = { focus: () => (doc.activeElement = n), contains: (x: unknown) => x === n };
    return n;
  };
  vi.stubGlobal('document', doc);
  const panel = <P>(Component: (p: P) => React.ReactNode, props: P) => {
    const el = node();
    const render = mount(Component, () => props);
    return {
      el,
      /** Opens it and returns the closing cleanups. */
      open: () => {
        const aside = render().find((e) => e.type === 'aside')!;
        aside.props.ref.current = el;
        const cleanups = hooks.effects.map((f) => f()).filter((c): c is () => void => typeof c === 'function');
        return () => cleanups.forEach((c) => c());
      },
    };
  };
  return { doc, node, panel };
}
const panelOf = (a: ReturnType<typeof app>) => {
  const props = a.ask() as any;
  return mount(AskPanel, () => props)();
};
const askProps = { open: true, onClose: noop, onInspectId: noop, refreshKey: 1 };

describe('focus and Escape', () => {
  it('ask-and-charts-access-AC7 takes the focus and gives it back, without stealing it', () => {
    const { doc, node, panel } = focusRig();
    const opener = node();
    const elsewhere = node();
    const ask = panel(AskPanel, askProps);

    opener.focus();
    let close = ask.open();
    expect(doc.activeElement).toBe(ask.el);
    close();
    expect(doc.activeElement).toBe(opener);

    close = ask.open();
    elsewhere.focus();
    close();
    expect(doc.activeElement).toBe(elsewhere);
  });

  it('ask-and-charts-access-AC7 after ASK replaced NOTES, closing returns to the first element', () => {
    const { doc, node, panel } = focusRig();
    const opener = node();
    opener.focus();
    const closeNotes = panel(NotesPanel, { open: true, onClose: noop, onInspectId: noop }).open();
    closeNotes();
    const closeAsk = panel(AskPanel, askProps).open();
    closeAsk();
    expect(doc.activeElement).toBe(opener);
  });

  it('ask-and-charts-access-AC7 Escape inside closes only the panel; outside works as before', () => {
    const a = app();
    const escapeInside = (key: string) => {
      const aside = panelOf(a).find((e) => e.type === 'aside')!;
      const event = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      aside.props.onKeyDown(event);
      return event;
    };
    a.shift('A');
    a.shift('C');
    a.press('Escape');
    expect(a.bar().activeView).toBe('GRID');
    expect(a.ask().open).toBe(true);

    a.press('F3');
    a.render().find((e) => e.type !== TopCommandBar && e.props.onSelectItem)!.props.onSelectItem(item);
    a.press('Escape');
    expect([a.inspector().item, a.bar().activeView, a.ask().open]).toEqual([null, 'WIRE', true]);

    a.render().find((e) => e.props.onSelectItem)!.props.onSelectItem(item);
    expect(escapeInside('x').stopPropagation).not.toHaveBeenCalled();
    expect(a.ask().open).toBe(true);
    expect(escapeInside('Escape').stopPropagation).toHaveBeenCalled();
    expect(a.ask().open).toBe(false);
    expect([a.inspector().item?.id, a.bar().activeView]).toEqual([item.id, 'WIRE']);
  });

  it('ask-and-charts-access-AC7 the close button has a name and closes the panel', () => {
    const a = app();
    a.shift('A');
    const close = panelOf(a).find((e) => e.props['aria-label'] === 'Close ask')!;
    expect(close.type).toBe('button');
    close.props.onClick();
    expect(a.ask().open).toBe(false);
  });
});

// ---------------------------------------------------------------- AC8

describe('a running question', () => {
  it.each([
    ['answer', () => Response.json({ answer: { text: 'LATE ANSWER', ids: [], engine: 'LOCAL' } }), 'LATE ANSWER'],
    ['error', () => Response.json({ error: 'LATE ERROR' }, { status: 500 }), 'LATE ERROR'],
  ])('ask-and-charts-access-AC8 its %s is there on reopening, and nothing is sent again', async (_n, reply, shown) => {
    let release: (r: Response) => void = noop;
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ suggested: [], api: null });
      sent.push(url);
      return new Promise<Response>((r) => (release = r));
    });
    const a = app();
    a.shift('A');
    a.chat().chat.setDraft('my question');
    const asking = a.chat().chat.submit();
    a.shift('A'); // close while on its way
    release(reply());
    await asking;

    a.shift('A');
    expect(askView(a.chat())).toContain(shown);
    // Mounting the chat view (reopening) only reads the status.
    const view = mount(ChatTab, () => ({ refreshKey: 1, onInspectId: noop }), () => a.chat());
    view();
    for (const effect of hooks.effects) effect();
    a.press('F9');
    a.shift('A');
    a.shift('A');
    a.shift('C');
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual(['/api/chat']);
    expect(a.chat().state.turns).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- AC9

describe('charts entry points', () => {
  it.each([true, false])('ask-and-charts-access-AC9 one CHARTS button in the header (chart data: %s)', (has) => {
    const a = app();
    const props = { ...(a.bar() as any) };
    if (!has) props.data = { ...props.data, charts: undefined };
    const found = buttons(mount(TopCommandBar, () => props)()).filter((e) => textOf(e).includes('CHARTS'));
    expect(found.map(textOf)).toEqual(['CHARTSShift+C']);
  });

  it.each(['CHARTS', 'CLOCK', 'GRAPHS', 'ANALYTICS', 'charts'])(
    'ask-and-charts-access-AC9 the %s command opens the full view',
    (command) => {
      const a = app();
      a.bar().onExecuteCommand(command);
      expect(a.find(ChartsObservatoryView)).toBeDefined();
    }
  );

  it.each([
    ['pane 04 preview', SectorRadarPane],
    ['QUADRANT link', VulnMonitorPane],
  ])('ask-and-charts-access-AC9 the %s opens the full view', (_name, pane) => {
    const a = app();
    a.find(pane)!.props.onOpenCharts();
    expect(a.bar().activeView).toBe('CHARTS');
  });

  it('ask-and-charts-access-AC9 pane 04 keeps its CHARTS tab, and the QUADRANT link is wired', () => {
    const data = buildDashboardPayload();
    const open = vi.fn();
    const select = vi.fn();
    const radar = mount(SectorRadarPane, () => ({ data, activeTab: 'CHARTS', onSelectTab: select, onOpenCharts: open }) as any)();
    named(radar, 'CHARTS').props.onClick();
    expect(select).toHaveBeenCalledWith('CHARTS');
    expect(radar.find((e) => e.type === ChartsRadarTab)!.props.onOpenCharts).toBe(open);
    const counts = { urgent: 1, stealth: 1, highCvssLowEpss: 1, low: 1 };
    named(mount(VulnDistributionStrip, () => ({ counts, onOpenCharts: open }))(), 'QUADRANT').props.onClick();
    expect(open).toHaveBeenCalled();
  });

  it('ask-and-charts-access-AC9 without chart data the view opens with its "no data" message', () => {
    const html = renderToStaticMarkup(
      React.createElement(ChartsObservatoryView, { sectorCode: 'X', sectorName: 'Y', onCloseToGrid: noop, onInspectId: noop, onFilterQuery: noop } as any)
    );
    expect(html).toContain('No telemetry loaded yet');
  });
});

// ---------------------------------------------------------------- AC10

describe('narrow window and existing keys', () => {
  it('ask-and-charts-access-AC10 nothing in the panel is wider than a 420 px window', () => {
    const html = askView({ state: chatState(), chat: {} as any });
    for (const [, px] of html.matchAll(/(?<!max-)(?:\bw|min-w)-\[(\d+)px\]/g)) expect(Number(px)).toBeLessThanOrEqual(400);
    expect(html).toMatch(/<aside[^>]*w-full max-w-\[400px\]/);
    expect(html).toContain('[overflow-wrap:anywhere]');
    expect(html).toContain('aria-label="Close ask"');
  });

  it('ask-and-charts-access-AC10 F1 to F9, / and Escape work as before', () => {
    const a = app();
    const radar = () => a.find(SectorRadarPane)!.props.activeTab;
    for (const [key, view] of [['F2', 'BRIEF'], ['F3', 'WIRE'], ['F4', 'VULN'], ['F1', 'GRID']]) {
      a.press(key);
      expect(a.bar().activeView).toBe(view);
    }
    for (const [key, tab] of [['F5', 'VENDORS'], ['F6', 'REGULATORS'], ['F7', 'CONFIG']]) {
      a.press(key);
      expect(radar()).toBe(tab);
    }
    const focus = vi.fn();
    a.bar().commandInputRef.current = { focus };
    a.press('/');
    expect(focus).toHaveBeenCalled();
    a.press('F9');
    expect(a.notes().open).toBe(true);
    a.press('F2');
    a.press('Escape');
    expect(a.bar().activeView).toBe('GRID');
    const posted = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', posted);
    a.press('F8');
    expect(posted).toHaveBeenCalledWith('/api/sync', expect.anything());
  });

  it('ask-and-charts-access-AC10 the status bar hint names both new keys', () => {
    const hint = textOf(app().find('footer'));
    expect(hint).toContain('SHIFT+A ASK');
    expect(hint).toContain('SHIFT+C CHARTS');
  });
});
