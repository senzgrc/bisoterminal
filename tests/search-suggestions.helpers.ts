/** Shared by the search-suggestions tests: temporary database, the real search route behind a
 * fake fetch, and the workspace with its top bar. No network. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { NextRequest } from 'next/server';
import { vi } from 'vitest';
import { POST } from '@/app/api/search/route';
import { AskPanel } from '@/components/terminal/AskPanel';
import { CommandList } from '@/components/terminal/CommandList';
import { DarkDeskView } from '@/components/terminal/DarkDeskView';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { NewsWirePane } from '@/components/terminal/NewsWirePane';
import { NotesPanel } from '@/components/terminal/NotesPanel';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { ChatContext, type ChatApi } from '@/components/terminal/useChat';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getDb, resetSingletonDbForTests } from '@/lib/db/client';
import type { DashboardPayload } from '@/lib/types';
import { runInStore, type Store } from './search-suggestions.react';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Doc = Record<string, any>;

// ---------------------------------------------------------------- database

let dir = '';
export function openDb() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-sugg-'));
  vi.stubEnv('DATA_DIR', dir);
  resetSingletonDbForTests();
  return getDb();
}
export function closeDb() {
  vi.useRealTimers();
  resetSingletonDbForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
}

let serial = 0;
/** Stores one item; anything not given is filler that no test searches for. */
export function add(o: Doc = {}): string {
  const id = o.id ?? `item-${++serial}`;
  const at = o.published_at ?? '2026-12-01T00:00:00.000Z';
  const row: Doc = {
    id, item_type: 'news', source_id: 'qq', source_name: 'Qq Feed', title: `Qq title ${id}`,
    summary: '', url: 'https://example.test/x', published_at: at, updated_at: at, ingested_at: at,
    severity: 'HIGH', ...o,
  };
  for (const k of ['vendors_json', 'matched_vendors_json', 'matched_actors_json', 'tags_json']) {
    if (Array.isArray(row[k])) row[k] = JSON.stringify(row[k]);
  }
  const keys = Object.keys(row);
  getDb()
    .prepare(`INSERT INTO intel_items (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...keys.map((k) => row[k]));
  return id;
}

export async function post(body: unknown, raw = false) {
  const res = await POST(
    new NextRequest('http://localhost/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw ? String(body) : JSON.stringify(body),
    })
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Doc };
}

// ---------------------------------------------------------------- elements

export function elements(node: unknown): React.ReactElement<Doc>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement<Doc>(node)) return [];
  if (node.type === CommandList) return [node, ...elements((CommandList as any)(node.props))];
  return [node, ...elements(node.props.children)];
}
export const textOf = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement<Doc>(node)) return textOf(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
};

export function mount<P>(Component: (props: P) => React.ReactNode, props: () => P) {
  const store: Store = { slots: [], index: 0, pending: [] };
  return () => elements(runInStore(store, () => Component(props())));
}

// ---------------------------------------------------------------- app

export const tick = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

export const VENDORS = ['Acme Cloud', 'Acme Mail', 'Zentrix'];
export const ACTORS = ['LockBit', 'Acme Spider', 'Volt Typhoon'];

export function app(patch: (d: DashboardPayload) => void = () => {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const calls: Array<{ url: string; method: string; body: any; signal?: AbortSignal | null }> = [];
  const net: { search?: (body: Doc) => Response | Promise<Response> | undefined } = {};
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init.method ?? 'GET', body, signal: init.signal });
      if (url !== '/api/search') return new Promise<Response>(() => {}); // never answers
      const answer = Promise.resolve(
        net.search?.(body) ?? post(body).then((r) => new Response(r.text, { status: r.status }))
      );
      return Promise.race([
        answer,
        new Promise<Response>((_r, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        ),
      ]);
    })
  );
  const scrolled: string[] = [];
  vi.stubGlobal('document', {
    addEventListener: () => {},
    removeEventListener: () => {},
    getElementById: (id: string) => ({ scrollIntoView: () => scrolled.push(id) }),
  });
  let onKey: (e: unknown) => void = () => {};
  vi.stubGlobal('window', {
    addEventListener: (_t: string, fn: typeof onKey) => (onKey = fn),
    removeEventListener: () => {},
  });

  const initialData = buildDashboardPayload();
  initialData.vendors = VENDORS.map((vendor) => ({ vendor })) as any;
  initialData.actors = ACTORS.map((actor) => ({ actor })) as any;
  patch(initialData);

  const workspace = mount(TerminalWorkspace, () => ({ initialData }));
  let tree = workspace();
  const find = (type: unknown) => tree.find((e) => e.type === type);
  const barStore = mount(TopCommandBar, () => find(TopCommandBar)!.props as any);
  let bar = barStore();
  const render = () => {
    tree = workspace();
    bar = barStore();
  };
  const focus = vi.fn();
  const select = vi.fn();
  (find(TopCommandBar)!.props.commandInputRef as any).current = { focus, select };

  const input = () => bar.find((e) => e.type === 'input')!.props;
  const form = () => bar.find((e) => e.type === 'form')!.props;
  const rows = () => bar.filter((e) => e.props.role === 'option');
  const listShown = () => bar.some((e) => e.type === CommandList);
  const model = () => bar.find((e) => e.type === CommandList)?.props.model as Doc | undefined;
  const rowTitles = (): string => (model()?.rows ?? []).map((r: Doc) => r.item?.title ?? r.name ?? r.key).join('|');
  const headings = (): string[] => (model()?.groups ?? []).map((g: Doc) => g.label);
  const notes = (): string => (model()?.notes ?? []).join(' | ');
  const spoken = () => textOf(bar.find((e) => e.props.role === 'status'));
  const highlighted = () => rows().findIndex((r) => r.props['aria-selected']);

  const type = (value: string) => {
    render();
    input().onChange({ target: { value } });
    render();
  };
  /** Waits out the pause in typing and lets the answer arrive. */
  const answer = async (ms = 200) => {
    await vi.advanceTimersByTimeAsync(ms);
    await tick();
    render();
  };
  const search = async (value: string) => {
    type(value);
    await answer();
  };
  const event = (over: Doc) => {
    const e: Doc = {
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false,
      nativeEvent: { isComposing: false }, keyCode: 0, target: { tagName: 'INPUT', type: 'text' },
      prevented: false, stopped: false, ...over,
    };
    e.preventDefault = () => (e.prevented = true);
    e.stopPropagation = () => (e.stopped = true);
    return e;
  };
  /** A key in the bar, as the browser handles it: input, then window, then form submit. */
  const key = (name: string, over: Doc = {}) => {
    render();
    const e = event({ key: name, ...over });
    input().onKeyDown(e);
    if (name === 'Enter' && !e.prevented) form().onSubmit(event({}));
    render();
    if (!e.stopped && name === 'Escape') onKey(e);
    render();
    return e;
  };
  /** A key outside the bar. */
  const windowKey = (name: string, over: Doc = {}) => {
    render();
    const e = event({ key: name, target: null, ...over });
    onKey(e);
    render();
    return e;
  };
  const enter = async (value?: string) => {
    if (value !== undefined) type(value);
    const e = key('Enter');
    await tick();
    render();
    return e;
  };
  const click = async (index: number) => {
    render();
    rows()[index].props.onClick();
    await tick();
    render();
  };

  const props = (type_: unknown) => {
    render();
    return find(type_)?.props;
  };
  const command = () => props(TopCommandBar)!.commandText as string;
  const view = () => props(TopCommandBar)!.activeView as string;
  const filter = () => props(TopCommandBar)!.activeFilterLabel as string | null;
  const inspected = () => props(IntelInspectorDrawer)!.item as Doc | null;
  const chat = () => props(ChatContext.Provider)!.value as ChatApi;
  const askOpen = () => props(AskPanel)!.open as boolean;
  const notesOpen = () => props(NotesPanel)!.open as boolean;
  const wire = () => props(NewsWirePane);
  const vulns = () => props(VulnMonitorPane);
  const radar = () => props(SectorRadarPane);
  const desk = () => props(DarkDeskView);
  const posted = () => calls.filter((c) => c.url === '/api/search' && c.body?.q !== undefined);
  const screen = () => (render(), textOf(tree));

  return {
    initialData, calls, net, scrolled, focus, select, render, input, form, rows, rowTitles, listShown,
    model, headings, notes, spoken, highlighted, type, answer, search, key, windowKey, enter, click,
    command, view, filter, inspected, chat, askOpen, notesOpen, wire, vulns, radar, desk, posted,
    screen, bar: () => bar, props,
  };
}
