import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { Skull } from 'lucide-react';
import { AskPanel } from '@/components/terminal/AskPanel';
import { BisoBriefPane } from '@/components/terminal/BisoBriefPane';
import { DarkDeskView } from '@/components/terminal/DarkDeskView';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { NotesPanel } from '@/components/terminal/NotesPanel';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { buildDashboardPayload } from '@/lib/dashboard';
import { resetSingletonDbForTests } from '@/lib/db/client';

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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dark-shortcut-'));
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
  const press = (key: string, over: Doc = {}) => {
    render();
    hooks.effects.find((f) => String(f).includes('keydown'))!();
    const preventDefault = vi.fn();
    onKey({ key, target: null, preventDefault, ...over });
    return preventDefault;
  };
  const shift = (key: string, over: Doc = {}) => press(key, { shiftKey: true, ...over });
  const view = () => bar().activeView as string;
  /** The desk itself is on screen, not only selected. */
  const desk = () => find(DarkDeskView) !== undefined;
  const sides = () => [find(AskPanel)!.props.open, find(NotesPanel)!.props.open];
  return { render, find, bar, press, shift, view, desk, sides };
}

/** The header rendered from the workspace's own props, so a click acts on the app. */
const header = (a: ReturnType<typeof app>) => {
  const props = a.bar() as any;
  return mount(TopCommandBar, () => props)();
};
const buttons = (tree: React.ReactElement<Doc>[]) => tree.filter((e) => e.type === 'button');
const dark = (a: ReturnType<typeof app>) => buttons(header(a)).find((e) => textOf(e) === 'DARKShift+D')!;

const VIEWS = ['GRID', 'BRIEF', 'WIRE', 'VULN', 'CHARTS', 'RADAR'] as const;

// ---------------------------------------------------------------- tests

describe('DARK button and Shift+D', () => {
  it('dark-desk-shortcut-AC1 a red DARK button with icon and Shift+D follows CHARTS and is marked when open', () => {
    const a = app();
    const all = buttons(header(a));
    const charts = all.findIndex((e) => textOf(e).startsWith('CHARTS'));
    const closed = all[charts + 1].props;
    expect(textOf(all[charts + 1])).toBe('DARKShift+D');
    expect(elements(closed.children).some((e) => e.type === Skull)).toBe(true);
    expect(closed.className).toContain('#ff5c52');
    expect(closed.className).not.toContain('var(--accent)');
    expect(closed['aria-pressed']).toBe(false);
    expect(closed['aria-keyshortcuts']).toBe('Shift+D');

    a.shift('D');
    const open = dark(a).props;
    expect(open['aria-pressed']).toBe(true);
    expect(open.className).not.toBe(closed.className);
    expect(open.className).toContain('bg-[#ff5c52]');
    a.shift('C'); // another view takes the mark away
    expect(dark(a).props['aria-pressed']).toBe(false);
  });

  it.each(VIEWS)('dark-desk-shortcut-AC2 from %s, Shift+D and a click open the desk and return to the grid', (from) => {
    for (const act of [
      (a: ReturnType<typeof app>) => a.shift('D'),
      (a: ReturnType<typeof app>) => a.shift('d'), // Caps Lock
      (a: ReturnType<typeof app>) => dark(a).props.onClick(),
    ]) {
      const a = app();
      a.bar().onSelectView(from);
      act(a);
      expect([a.view(), a.desk()]).toEqual(['DARK', true]);
      act(a);
      expect([a.view(), a.desk()]).toEqual(['GRID', false]);
    }
  });

  it.each(['D', 'd'])('dark-desk-shortcut-AC2 holding Shift+%s acts once', (key) => {
    const a = app();
    expect(a.shift(key)).toHaveBeenCalled();
    for (let i = 0; i < 3; i++) a.shift(key, { repeat: true });
    expect(a.view()).toBe('DARK');
    a.shift(key);
    for (let i = 0; i < 3; i++) a.shift(key, { repeat: true });
    expect(a.view()).toBe('GRID');
  });

  it.each([{ tagName: 'BODY' }, { tagName: 'BUTTON' }, { tagName: 'INPUT', type: 'checkbox' }])(
    'dark-desk-shortcut-AC2 works with the focus on %o, which is no text field',
    (target) => {
      const a = app();
      a.shift('D', { target });
      expect(a.view()).toBe('DARK');
    }
  );

  it.each([
    ['text input', { target: { tagName: 'INPUT', type: 'text' } }],
    ['search input', { target: { tagName: 'INPUT', type: 'search' } }],
    ['text area', { target: { tagName: 'TEXTAREA' } }],
    ['select', { target: { tagName: 'SELECT' } }],
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Windows/Command', { metaKey: true }],
    ['no Shift', { shiftKey: false }],
  ])('dark-desk-shortcut-AC3 nothing opens, closes or is swallowed: %s', (_name, over) => {
    for (const start of ['GRID', 'DARK', 'WIRE']) {
      const a = app();
      a.bar().onSelectView(start);
      for (const key of ['D', 'd']) expect(a.shift(key, over)).not.toHaveBeenCalled();
      expect(a.view()).toBe(start);
    }
  });

  it.each(['GRID', 'BRIEF'])('dark-desk-shortcut-AC3 nothing happens with the IMPORT AI window open (%s)', (start) => {
    const a = app();
    a.bar().onSelectView(start);
    a.find(BisoBriefPane)!.props.onOpenImportModal();
    for (const key of ['D', 'd']) expect(a.shift(key)).not.toHaveBeenCalled();
    expect(a.view()).toBe(start);
    a.press('Escape'); // closes the window, after which the key works
    a.shift('D');
    expect(a.view()).toBe('DARK');
  });

  it.each([
    ['ASK', [true, false], (a: ReturnType<typeof app>) => a.shift('A')],
    ['NOTES', [false, true], (a: ReturnType<typeof app>) => a.press('F9')],
  ] as const)('dark-desk-shortcut-AC4 the %s panel stays open', (_name, sides, openPanel) => {
    const a = app();
    openPanel(a);
    for (const step of [() => a.shift('D'), () => a.shift('D'), () => dark(a).props.onClick()]) {
      step();
      expect(a.sides()).toEqual(sides);
    }
    expect(a.view()).toBe('DARK');
  });

  it('dark-desk-shortcut-AC4 Shift+A, Shift+C, F1 to F9, / and Escape work as before, also from the desk', () => {
    const a = app();
    const fromDesk = () => a.bar().onSelectView('DARK');

    fromDesk();
    a.shift('A');
    expect([a.sides()[0], a.view()]).toEqual([true, 'DARK']);
    a.shift('A');
    expect(a.sides()[0]).toBe(false);
    a.shift('C');
    expect(a.view()).toBe('CHARTS');
    a.shift('C');
    expect(a.view()).toBe('GRID');

    for (const [key, view] of [['F1', 'GRID'], ['F2', 'BRIEF'], ['F3', 'WIRE'], ['F4', 'VULN']]) {
      fromDesk();
      a.press(key);
      expect(a.view()).toBe(view);
    }
    for (const [key, tab] of [['F5', 'VENDORS'], ['F6', 'REGULATORS'], ['F7', 'CONFIG']]) {
      a.press('F1');
      a.press(key);
      expect(a.find(SectorRadarPane)!.props.activeTab).toBe(tab);
    }
    a.press('F9');
    expect(a.sides()).toEqual([false, true]);
    a.press('F9');

    fromDesk();
    const focus = vi.fn();
    a.bar().commandInputRef.current = { focus };
    expect(a.press('/')).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    a.press('Escape');
    expect(a.view()).toBe('GRID');
    expect(a.find(IntelInspectorDrawer)!.props.item).toBeNull();

    const posted = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', posted);
    a.press('F8');
    expect(posted).toHaveBeenCalledWith('/api/sync', expect.anything());
  });

  it('dark-desk-shortcut-AC5 the status bar and the guide name Shift+D', () => {
    expect(textOf(app().find('footer'))).toContain('SHIFT+D DARK');
    const readme = fs.readFileSync(path.join(__dirname, '..', 'docs/GUIDE.md'), 'utf8');
    expect(readme).toMatch(/`Shift\+D`.*dark threat intel desk/i);
  });
});
