import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { DELETE, GET, POST } from '@/app/api/watchlist/route';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { createDatabase, getDb, resetSingletonDbForTests, resolveDbPath } from '@/lib/db/client';
import { getItemById, rescoreAllItems, saveBrief, setMeta, upsertIntelItems } from '@/lib/db/repository';
import { addWatchTerm } from '@/lib/db/watchlist';
import { BisoBriefPane } from '@/components/terminal/BisoBriefPane';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { NewsWirePane } from '@/components/terminal/NewsWirePane';
import { PinButton } from '@/components/terminal/PinButton';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import { WatchlistTab } from '@/components/terminal/WatchlistTab';
import { useWatchlist, WatchlistContext, type WatchlistApi } from '@/components/terminal/useWatchlist';
import { findPin, parseWatchCommand } from '@/components/terminal/watchlist-client';
import type { BriefWatchItem, RawIntelItem, WatchlistEntry } from '@/lib/types';

// Lets a test call components and hooks without a DOM. Outside hooks mode, React is untouched.
const hooks = vi.hoisted(() => ({
  active: false,
  slots: [] as unknown[],
  index: 0,
  context: null as unknown,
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
    useEffect: (fn: never, deps: never) => (hooks.active ? undefined : actual.useEffect(fn, deps)),
    useContext: (ctx: never) => (hooks.active ? hooks.context : actual.useContext(ctx)),
  };
  return { ...actual, ...patched, default: { ...actual, ...patched } };
});

/* eslint-disable @typescript-eslint/no-explicit-any */
type Doc = Record<string, any>;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-'));
  vi.stubEnv('DATA_DIR', path.join(dir, 'data'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  resetSingletonDbForTests();
});

afterEach(() => {
  hooks.active = false;
  hooks.context = null;
  resetSingletonDbForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- helpers

function raw(id: string, over: Partial<RawIntelItem> = {}): RawIntelItem {
  return {
    id,
    item_type: 'news',
    source_id: 'test',
    source_name: 'Test',
    title: `Title ${id}`,
    summary: '',
    url: 'https://example.com/a',
    published_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

function seed(...items: RawIntelItem[]) {
  const config = loadSectorConfig();
  upsertIntelItems(items, config.profile, config.configHash);
}

async function call(method: 'GET' | 'POST' | 'DELETE', body?: unknown) {
  const req = new NextRequest('http://localhost:3000/api/watchlist', {
    method,
    headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const res = method === 'GET' ? await GET() : method === 'POST' ? await POST(req) : await DELETE(req);
  return { status: res.status, body: (await res.json()) as Doc };
}

const list = async () => (await call('GET')).body.entries as Doc[];
const addTerm = (term: unknown) => call('POST', { kind: 'term', term });
const addItem = (item_id: unknown) => call('POST', { kind: 'item', item_id });
const pause = () => new Promise((r) => setTimeout(r, 50));
const tables = () =>
  getDb()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r.name);

/** The browser's fetch, answered by the real route handlers. */
function serveApi() {
  const stub = vi.fn(async (url: string, init: { method: 'POST' | 'DELETE'; body: string }) => {
    expect(url).toBe('/api/watchlist');
    const { status, body } = await call(init.method, init.body);
    return Response.json(body, { status });
  });
  vi.stubGlobal('fetch', stub);
  return stub;
}

/** All elements in a React tree, without rendering child components. */
function elements(node: unknown): React.ReactElement<Doc>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement<Doc>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement<Doc>(node)) return textOf(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}

const api = (entries: WatchlistEntry[], over: Partial<WatchlistApi> = {}): WatchlistApi => ({
  entries,
  addTerm: async () => false,
  toggleItem: async () => {},
  addSuggestion: async () => {},
  remove: async () => {},
  ...over,
});

const withList = (entries: WatchlistEntry[], el: React.ReactElement) =>
  renderToStaticMarkup(React.createElement(WatchlistContext.Provider, { value: api(entries) }, el));

/** Fails on a <button> inside another <button>. */
function expectNoNestedButtons(html: string) {
  let depth = 0;
  for (const [tag] of html.matchAll(/<\/?button\b/g)) {
    depth += tag.startsWith('</') ? -1 : 1;
    expect(depth).toBeLessThanOrEqual(1);
  }
}

/** Calls a component in hooks mode, with `context` as the watchlist. */
function mount<P>(Component: (props: P) => React.ReactNode, props: P, context: () => WatchlistApi) {
  const slots: unknown[] = [];
  return () => {
    const value = context();
    Object.assign(hooks, { slots, index: 0, context: value, active: true });
    try {
      return elements(Component(props));
    } finally {
      hooks.active = false;
    }
  };
}

const at = '2026-12-25T00:00:00.000Z';
const SUGGESTIONS = [
  { id: 'SUG-1', title: 'First suggestion', why_it_matters: 'Because one' },
  { id: 'SUG-2', title: 'Second suggestion', why_it_matters: 'Because two' },
] as BriefWatchItem[];
const ENTRIES: WatchlistEntry[] = [
  {
    id: 'e1',
    kind: 'term',
    created_at: at,
    term: '<img src=x onerror=alert(1)>',
    match_count: 7,
    matches: [{ id: 'M-1', title: '<script>alert(2)</script>' }],
  },
  { id: 'e2', kind: 'item', created_at: at, item_id: 'LIVE', title: 'Live title', available: true },
  { id: 'e3', kind: 'item', created_at: at, item_id: 'GONE', title: 'Gone title', available: false },
];

// ---------------------------------------------------------------- AC1-AC6

describe('watchlist API', () => {
  it('user-watchlist-AC1 adds a stored item, keeps it after deletion, 404 for unknown ids', async () => {
    seed(raw('ITEM-1', { title: 'Stored title' }));
    expect(await list()).toEqual([]);

    for (const id of ['NOPE', 'ITEM-%', "' OR 1=1 --"]) {
      const res = await addItem(id);
      expect(res.status).toBe(404);
      expect(typeof res.body.error).toBe('string');
    }
    expect(await list()).toEqual([]);

    // The title comes from the stored item, never from the request.
    const added = await call('POST', { kind: 'item', item_id: 'ITEM-1', title: 'Forged' });
    expect(added.status).toBe(200);
    expect(added.body.entries).toHaveLength(1);
    const [entry] = added.body.entries;
    expect(entry).toMatchObject({ kind: 'item', item_id: 'ITEM-1', title: 'Stored title', available: true });
    expect(entry.id).toBeTruthy();
    expect(Date.parse(entry.created_at)).not.toBeNaN();

    getDb().prepare('DELETE FROM intel_items WHERE id = ?').run('ITEM-1');
    expect(await list()).toEqual([{ ...entry, available: false }]);
  });

  it('user-watchlist-AC2 cleans terms and checks length and body shape', async () => {
    const added = await addTerm('  Palo \t\n  Alto ');
    expect(added.status).toBe(200);
    expect(added.body.entries[0]).toMatchObject({
      kind: 'term',
      term: 'Palo Alto',
      match_count: 0,
      matches: [],
    });

    const long = `${'y'.repeat(39)} ${'y'.repeat(40)}`;
    for (const term of ['ab', '  cd  ', 'x'.repeat(80), ` ${long.replace(' ', '    ')} `]) {
      expect((await addTerm(term)).status).toBe(200);
    }
    const before = await list();
    // Newest first.
    expect(before.map((e) => e.term)).toEqual([long, 'x'.repeat(80), 'cd', 'ab', 'Palo Alto']);

    const bad: unknown[] = [
      { kind: 'term', term: 'a' },
      { kind: 'term', term: '   a   ' },
      { kind: 'term', term: '      ' },
      { kind: 'term', term: 'z'.repeat(81) },
      { kind: 'term', term: 42 },
      { kind: 'term' },
      { kind: 'item' },
      { kind: 'item', item_id: '' },
      { kind: 'item', item_id: 7 },
      { kind: 'vendor', term: 'Okta' },
      { term: 'Okta' },
      { id: 5 },
      { id: '' },
      {},
      [],
      'null',
      '"Okta"',
      '{"kind":"term",',
      '',
    ];
    for (const body of bad) {
      for (const method of ['POST', 'DELETE'] as const) {
        const res = await call(method, body);
        expect([res.status, method, body]).toEqual([400, method, body]);
        expect(Object.keys(res.body)).toEqual(['error']);
      }
    }
    expect(await list()).toEqual(before);
  });

  it('user-watchlist-AC3 refuses duplicates and a 101st entry', async () => {
    seed(raw('ITEM-1'), raw('ITEM-2'));
    await addTerm('Citrix');
    await addItem('ITEM-1');
    for (const res of [await addTerm('cITRIX'), await addTerm('  citrix '), await addItem('ITEM-1')]) {
      expect(res.status).toBe(409);
      expect(typeof res.body.error).toBe('string');
    }
    expect(await list()).toHaveLength(2);

    for (let i = 0; i < 98; i++) expect(addWatchTerm(`term ${i}`)).toBe('added');
    for (const res of [await addTerm('one more'), await addItem('ITEM-2')]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toContain('100');
    }
    expect(await list()).toHaveLength(100);
  });

  it('user-watchlist-AC3 holds for simultaneous requests in one process', async () => {
    for (let i = 0; i < 99; i++) addWatchTerm(`term ${i}`);
    const last = await Promise.all([addTerm('left'), addTerm('right')]);
    expect(last.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await list()).toHaveLength(100);
  });

  it.each([
    ['the last free place', 99, ['left', 'right'], 'limit', 100],
    ['a duplicate', 0, ['Citrix', 'CITRIX'], 'duplicate', 1],
  ] as const)(
    'user-watchlist-AC3 holds when two connections race for %s',
    async (_name, filled, terms, loser, total) => {
      for (let i = 0; i < filled; i++) addWatchTerm(`term ${i}`);
      getDb();
      const url = (file: string) => JSON.stringify(pathToFileURL(path.resolve(file)).href);
      const script = path.join(dir, 'race.mjs');
      fs.writeFileSync(
        script,
        `import fs from 'node:fs';
         const w = await import(${url('src/lib/db/watchlist.ts')});
         const c = await import(${url('src/lib/db/client.ts')});
         const [term, ready] = process.argv.slice(2);
         const db = (c.createDatabase ?? c.default.createDatabase)(${JSON.stringify(resolveDbPath())});
         fs.writeFileSync(ready, '');
         process.stdout.write((w.addWatchTerm ?? w.default.addWatchTerm)(term, db));
         db.close();`
      );
      // Another connection holds the write lock until both are waiting to write.
      const lock = createDatabase(resolveDbPath());
      lock.exec('BEGIN IMMEDIATE');
      const ready = terms.map((_, i) => path.join(dir, `ready-${i}`));
      const runs = terms.map(
        (term, i) =>
          new Promise<string>((resolve, reject) => {
            const child = spawn(process.execPath, ['--import', 'tsx', script, term, ready[i]]);
            let out = '';
            let err = '';
            child.stdout.on('data', (d) => (out += d));
            child.stderr.on('data', (d) => (err += d));
            child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
          })
      );
      try {
        await vi.waitFor(() => expect(ready.every((f) => fs.existsSync(f))).toBe(true), {
          timeout: 15_000,
          interval: 20,
        });
        await new Promise((r) => setTimeout(r, 200));
      } finally {
        lock.exec('COMMIT');
        lock.close();
      }
      expect((await Promise.all(runs)).sort()).toEqual(['added', loser].sort());
      expect(await list()).toHaveLength(total);
    },
    30_000
  );

  it('user-watchlist-AC4 counts whole-word matches over every field, newest 3', async () => {
    const day = (n: number) => `2026-12-0${n}T00:00:00.000Z`;
    seed(
      raw('T', { title: 'SAP flaw', published_at: day(2) }),
      raw('S', { summary: 'A sap system was hit', published_at: day(4) }),
      raw('V', { vendors: ['SAP'], published_at: day(1) }),
      raw('P', { products: ['Sap'], published_at: day(3) }),
      raw('NO', { title: 'The data disappeared', published_at: day(9) }),
      raw('ADV-X', { item_type: 'advisory', cve_id: 'CVE-2026-4242' }),
      raw('CVE-2026-7777', { item_type: 'cve', cve_id: 'CVE-2026-7777' }),
      raw('PCT', { title: 'Sale %% off' }),
      raw('UND', { summary: 'name __ here' }),
      raw('DOT', { summary: 'glob .* used' })
    );
    const entry = async (term: string) => {
      const res = await addTerm(term);
      expect(res.status).toBe(200);
      return res.body.entries[0] as Doc;
    };
    const sap = await entry('sap');
    expect(sap.match_count).toBe(4);
    expect(sap.matches).toEqual([
      { id: 'S', title: 'Title S' },
      { id: 'P', title: 'Title P' },
      { id: 'T', title: 'SAP flaw' },
    ]);
    for (const [term, id] of [
      ['cve-2026-4242', 'ADV-X'],
      ['CVE-2026-7777', 'CVE-2026-7777'],
      ['%%', 'PCT'],
      ['__', 'UND'],
      ['.*', 'DOT'],
    ]) {
      const found = await entry(term);
      expect([term, found.match_count, found.matches.map((m: Doc) => m.id)]).toEqual([term, 1, [id]]);
    }
  });

  it('user-watchlist-AC5 removes one entry and treats hostile text as plain text', async () => {
    seed(raw('ITEM-1'));
    const before = tables();
    const hostile = [
      "x'); DROP TABLE intel_items;--",
      '<img src=x onerror=alert(1)>',
      '(a+)+$ [z-a] \\',
      '" OR ""="',
      '${process.env.HOME}',
      '__proto__',
    ];
    for (const term of hostile) {
      const res = await addTerm(term);
      expect(res.status).toBe(200);
      expect(res.body.entries[0].term).toBe(term);
    }
    // Control characters are refused, or come back unchanged. Never altered, never a crash.
    for (const term of ['ab\u0000cd', 'ab\u0007cd', 'ab\u001b[31m', 'ab\u007fcd', 'ab\ud800cd']) {
      const count = (await list()).length;
      const res = await addTerm(term);
      expect([200, 400]).toContain(res.status);
      if (res.status === 200) expect(res.body.entries[0].term).toBe(term);
      else expect(await list()).toHaveLength(count);
    }
    expect(tables()).toEqual(before);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM intel_items').get()!.n).toBe(1);

    const all = await list();
    for (const id of ['unknown', "' OR 1=1 --", '%']) {
      expect(await call('DELETE', { id })).toEqual({ status: 200, body: { entries: all } });
    }
    const removed = await call('DELETE', { id: all[1].id });
    expect(removed.status).toBe(200);
    expect(removed.body.entries).toEqual(all.filter((e) => e.id !== all[1].id));
  });

  it('user-watchlist-AC6 upgrades an old database and keeps entries over restart and rescore', async () => {
    const config = loadSectorConfig();
    seed(raw('ITEM-1', { title: 'Old row', vendors: ['Citrix'] }));
    saveBrief({
      id: 'b1',
      sector_code: config.profile.short_code,
      sector_hash: config.configHash,
      provider: 'manual-import',
      model_label: 'm',
      generated_at: at,
      headline: 'h',
      threat_level: 'ELEVATED',
      executive_summary: 's',
      top_actions: [],
      board_talking_points: [],
      regulatory_alerts: [],
      watch_items: [],
    } as never);
    setMeta('k', 'v');
    getDb()
      .prepare('INSERT INTO feed_status (source_id, source_name, source_type) VALUES (?, ?, ?)')
      .run('f', 'F', 'rss');
    getDb().exec('DROP TABLE watchlist_entries'); // the file as it was before this change
    const snapshot = () =>
      ['intel_items', 'feed_status', 'biso_briefs', 'app_meta'].map((t) => ({
        schema: getDb().prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(t),
        rows: getDb().prepare(`SELECT * FROM ${t}`).all(),
      }));
    const old = snapshot();
    for (const table of old) expect(table.rows).toHaveLength(1);

    resetSingletonDbForTests();
    expect(tables()).toContain('watchlist_entries');
    expect(snapshot()).toEqual(old);

    expect((await addItem('ITEM-1')).status).toBe(200);
    expect((await addTerm('Citrix')).status).toBe(200);
    const entries = await list();
    expect(entries).toHaveLength(2);

    resetSingletonDbForTests();
    expect(await list()).toEqual(entries);

    seed(raw('ITEM-2'));
    rescoreAllItems({ ...config.profile, short_code: 'OTHER' }, 'other-hash');
    expect(await list()).toEqual(entries);
  });

  it('user-watchlist-AC6 keeps one list when the configured sector changes', async () => {
    const configPath = path.join(dir, 'sector.config.yaml');
    const shipped = fs.readFileSync('sector.config.yaml', 'utf-8');
    fs.writeFileSync(configPath, shipped);
    vi.stubEnv('SECTOR_CONFIG_PATH', configPath);
    seed(raw('ITEM-1'));
    await addItem('ITEM-1');
    await addTerm('Epic');
    const first = buildDashboardPayload({ forceReloadSector: true });
    expect(first.watchlist).toEqual(await list());

    const changed = shipped.replace(/^active_sector:.*$/m, 'active_sector: healthcare');
    expect(changed).not.toBe(shipped);
    fs.writeFileSync(configPath, changed);
    const after = buildDashboardPayload({ forceReloadSector: true });
    expect(after.sector.short_code).not.toBe(first.sector.short_code);
    expect(after.watchlist).toEqual(first.watchlist);
  });
});

// ---------------------------------------------------------------- AC8

describe('watchlist screen', () => {
  const tab = (entries: WatchlistEntry[]) =>
    withList(entries, React.createElement(WatchlistTab, { suggestions: SUGGESTIONS, onInspectId: () => {} }));

  it('user-watchlist-AC8 shows own entries first, then suggestions, as plain text', () => {
    const html = tab(ENTRIES);
    const own = html.indexOf('MY WATCHLIST');
    const suggested = html.indexOf('SUGGESTED');
    expect(own).toBeGreaterThanOrEqual(0);
    expect(html.indexOf('Live title')).toBeGreaterThan(own);
    expect(suggested).toBeGreaterThan(html.indexOf('Gone title'));
    expect(html.indexOf('First suggestion')).toBeGreaterThan(suggested);
    expect(html).toMatch(/<input[^>]*aria-label="[^"]+"/);
    expect(html.match(/aria-label="Remove [^"]*"/g)).toHaveLength(3);
    expect(html.match(/NO LONGER STORED/g)).toHaveLength(1);
    expect(html.replace(/<!-- -->/g, '')).toContain('7 MATCHES');
    expect(html).not.toMatch(/<img|<script/);
    expect(html).toContain('&lt;script&gt;');
    for (const s of SUGGESTIONS) expect(html).toContain(`aria-label="Pin ${s.title}"`);
    expectNoNestedButtons(html);

    expect(tab([])).toContain('WATCH &lt;TERM&gt;');
    expect(html).not.toContain('WATCH &lt;TERM&gt;');
  });

  it('user-watchlist-AC8 opens the inspector, removes entries and adds a typed term', async () => {
    const opened: string[] = [];
    const removed: string[] = [];
    const added: string[] = [];
    const render = mount(
      WatchlistTab,
      { suggestions: SUGGESTIONS, onInspectId: (id: string) => opened.push(id) },
      () =>
        api(ENTRIES, {
          remove: async (id) => void removed.push(id),
          addTerm: async (t) => added.push(t) > 0,
        })
    );
    for (const b of render().filter((e) => e.type === 'button' && e.props.onClick)) b.props.onClick();
    // The unavailable item has no way into the inspector.
    expect(opened).toEqual(['M-1', 'LIVE', 'SUG-1', 'SUG-2']);
    expect(removed).toEqual(['e1', 'e2', 'e3']);

    const field = () => render().find((e) => e.type === 'input')!;
    field().props.onChange({ target: { value: '  Okta ' } });
    render()
      .find((e) => e.type === 'form')!
      .props.onSubmit({ preventDefault: () => {} });
    expect(added).toEqual(['Okta']);
    await vi.waitFor(() => expect(field().props.value).toBe(''));
  });

  it('user-watchlist-AC8 the brief pane counts own entries and shows the list on the tab', () => {
    const brief = {
      headline: 'h',
      executive_summary: 's',
      threat_level: 'ELEVATED',
      provider: 'deterministic',
      model_label: 'm',
      generated_at: at,
      top_actions: [],
      board_talking_points: [],
      regulatory_alerts: [],
      watch_items: SUGGESTIONS,
    };
    const onInspectId = () => {};
    const render = mount(
      BisoBriefPane,
      {
        brief: brief as never,
        sectorName: 'S',
        mustRead: [],
        isMaximized: false,
        onToggleMaximize: () => {},
        onOpenImportModal: () => {},
        onInspectId,
      },
      () => api(ENTRIES)
    );
    const label = render().find((e) => e.type === 'button' && textOf(e).startsWith('WATCHLIST'))!;
    expect(textOf(label)).toBe('WATCHLIST (3)');
    label.props.onClick();
    const shown = render().find((e) => e.type === WatchlistTab)!;
    expect(shown.props).toMatchObject({ suggestions: SUGGESTIONS, onInspectId });
  });
});

// ---------------------------------------------------------------- AC9

describe('pin buttons', () => {
  /** The real shared list state, with the API behind fetch. */
  function store() {
    const state = { entries: [] as WatchlistEntry[], messages: [] as string[] };
    const slots: unknown[] = [];
    const use = () => {
      Object.assign(hooks, { slots, index: 0, active: true });
      try {
        return useWatchlist(
          state.entries,
          (e) => (state.entries = e),
          (m) => state.messages.push(m)
        );
      } finally {
        hooks.active = false;
      }
    };
    return { state, use };
  }
  type Store = ReturnType<typeof store>;

  function pin(s: Store, id: string, suggestion = false) {
    const button = mount(PinButton, { id, label: `L ${id}`, suggestion }, s.use)()[0];
    expect(button.type).toBe('button');
    expect(button.props['aria-label']).toBe(`Pin L ${id}`);
    return button.props;
  }

  /** Uses the button and returns the number of requests it made. */
  async function press(s: Store, id: string, suggestion = false) {
    const stub = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const calls = stub.mock.calls.length;
    pin(s, id, suggestion).onClick();
    await pause(); // the queued write
    return stub.mock.calls.length - calls;
  }

  it('user-watchlist-AC9 adds, shows pinned, and removes on the second use', async () => {
    seed(raw('ITEM-1'));
    serveApi();
    const s = store();
    expect(pin(s, 'ITEM-1')['aria-pressed']).toBe(false);
    await press(s, 'ITEM-1');
    expect(await list()).toMatchObject([{ kind: 'item', item_id: 'ITEM-1' }]);
    expect(pin(s, 'ITEM-1')['aria-pressed']).toBe(true);
    await press(s, 'ITEM-1');
    expect(await list()).toEqual([]);
    expect(pin(s, 'ITEM-1')['aria-pressed']).toBe(false);
    expect(s.state.messages).toEqual([]);
  });

  it('user-watchlist-AC9 adds a suggestion as an item, or as a term when not stored', async () => {
    seed(raw('ITEM-1'));
    serveApi();
    const s = store();
    await press(s, 'ITEM-1', true);
    await press(s, 'Volt Typhoon', true);
    expect(await list()).toMatchObject([
      { kind: 'term', term: 'Volt Typhoon' },
      { kind: 'item', item_id: 'ITEM-1' },
    ]);
    for (const id of ['ITEM-1', 'Volt Typhoon']) {
      expect(pin(s, id, true)['aria-pressed']).toBe(true);
      expect(await press(s, id, true)).toBe(0);
    }
    expect(await list()).toHaveLength(2);
    expect(s.state.messages).toEqual([]);
  });

  it('user-watchlist-AC9 reports an error or no connection and keeps the button state', async () => {
    seed(raw('ITEM-1'), raw('ITEM-2'));
    serveApi();
    const s = store();
    await press(s, 'ITEM-1');
    for (let i = 0; i < 99; i++) addWatchTerm(`term ${i}`);
    for (const suggestion of [false, true]) {
      s.state.messages = [];
      await press(s, 'ITEM-2', suggestion);
      expect(s.state.messages).toHaveLength(1);
      expect(s.state.messages[0]).toContain('100');
      expect(pin(s, 'ITEM-2', suggestion)['aria-pressed']).toBe(false);
    }
    const failures = [
      () => Promise.reject(new TypeError('offline')),
      () => Promise.resolve(new Response('<html>boom</html>', { status: 500 })),
      () => Promise.resolve(Response.json({}, { status: 200 })),
    ];
    for (const failure of failures) {
      vi.stubGlobal('fetch', vi.fn(failure));
      for (const [id, pinned] of [['ITEM-1', true], ['ITEM-2', false]] as const) {
        s.state.messages = [];
        await press(s, id);
        expect(s.state.messages).toHaveLength(1);
        expect(s.state.messages[0]).toMatch(/failed/i);
        expect(pin(s, id)['aria-pressed']).toBe(pinned);
      }
    }
  });

  it('user-watchlist-AC9 sits beside, not inside, every row and in the inspector', () => {
    seed(
      raw('PINNED', { title: 'Pinned story' }),
      raw('OTHER', { title: 'Other story' }),
      raw('CVE-2026-1', { item_type: 'cve', cve_id: 'CVE-2026-1' }),
      raw('ADV-1', { item_type: 'advisory' })
    );
    const data = buildDashboardPayload();
    const all = [...data.wire, ...data.vulns, ...data.advisories];
    const entries = ['PINNED', 'ADV-1'].map(
      (item_id): WatchlistEntry => ({
        id: `e-${item_id}`,
        kind: 'item',
        created_at: at,
        item_id,
        title: item_id,
        available: true,
      })
    );
    const noop = () => {};
    const base = { isMaximized: false, onToggleMaximize: noop, onSelectItem: noop, selectedId: null };
    const views: Array<[React.ReactElement, string[]]> = [
      [
        React.createElement(NewsWirePane, {
          ...base,
          wire: data.wire.filter((i) => i.item_type === 'news'),
          advisories: [],
          research: [],
          researchPublishers: [],
          onInspectId: noop,
          sectorCode: 'X',
          initialFilter: 'ALL',
        }),
        ['PINNED', 'OTHER'],
      ],
      [
        React.createElement(VulnMonitorPane, {
          ...base,
          vulns: data.vulns,
          advisories: data.advisories,
          externalFilterPreset: null,
        }),
        ['CVE-2026-1', 'ADV-1'],
      ],
      ...['PINNED', 'OTHER'].map((id): [React.ReactElement, string[]] => [
        React.createElement(IntelInspectorDrawer, {
          item: all.find((i) => i.id === id)!,
          sectorCode: 'X',
          onClose: noop,
        }),
        [id],
      ]),
    ];
    for (const [view, ids] of views) {
      const html = withList(entries, view);
      expectNoNestedButtons(html);
      for (const id of ids) {
        const title = all.find((i) => i.id === id)!.title;
        const tag = html.match(new RegExp(`<button[^>]*aria-label="Pin ${title}"[^>]*>`))?.[0];
        expect([id, tag]).toEqual([id, expect.stringContaining('type="button"')]);
        expect(tag).toContain(`aria-pressed="${entries.some((e) => e.id === `e-${id}`)}"`);
      }
    }
  });
});

// ---------------------------------------------------------------- AC10

describe('review follow-ups', () => {
  it('user-watchlist-AC8 an exact id wins over another item with the same CVE', () => {
    seed(raw('GHSA-first', { cve_id: 'CVE-2026-0001' }), raw('CVE-2026-0001', { cve_id: 'CVE-2026-0001' }));
    expect(getItemById('CVE-2026-0001')?.id).toBe('CVE-2026-0001');
    expect(getItemById('GHSA-first')?.id).toBe('GHSA-first');
  });

  it('user-watchlist-AC9 finds a suggestion that was stored with single spaces', () => {
    const entry: WatchlistEntry = {
      id: 'e1', created_at: '2026-12-25T00:00:00.000Z', kind: 'term', term: 'Volt Typhoon', match_count: 0, matches: [],
    };
    expect(findPin([entry], ' volt  Typhoon ', true)).toBe(entry);
    expect(findPin([entry], 'Volt Typhoon')).toBeUndefined();
  });
});

describe('WATCH command', () => {
  function workspace() {
    const data = buildDashboardPayload();
    const slots: unknown[] = [];
    const render = () => {
      Object.assign(hooks, { slots, index: 0, active: true });
      try {
        return elements(TerminalWorkspace({ initialData: data }));
      } finally {
        hooks.active = false;
      }
    };
    const bar = () => render().find((e) => e.type === TopCommandBar)!.props;
    return {
      run: (cmd: string) => bar().onExecuteCommand(cmd),
      label: () => bar().activeFilterLabel as string | null,
      footer: () => textOf(render().find((e) => e.type === 'footer')),
      shared: () =>
        render().find((e) => e.type === WatchlistContext.Provider)!.props.value as WatchlistApi,
    };
  }

  it('user-watchlist-AC10 parses the command', () => {
    for (const [input, term] of [
      ['WATCH Palo Alto', 'Palo Alto'],
      ['  wAtCh   Okta  ', 'Okta'],
      ['watch', ''],
      ['WATCH    ', ''],
      ['WATCHGUARD', null],
      ['WATCHLIST', null],
      ['stopwatch x', null],
      ['KEV', null],
      ['', null],
    ] as const) {
      expect([input, parseWatchCommand(input)]).toEqual([input, term]);
    }
  });

  it.each(['WATCH Palo Alto', 'watch Palo Alto', 'Watch   Palo   Alto'])(
    'user-watchlist-AC10 "%s" adds the term, confirms it and leaves the filter',
    async (cmd) => {
      serveApi();
      const app = workspace();
      app.run('Fortinet');
      app.run(cmd);
      await vi.waitFor(() =>
        expect(app.shared().entries).toMatchObject([{ kind: 'term', term: 'Palo Alto' }])
      );
      await vi.waitFor(() => expect(app.footer()).toMatch(/WATCHLIST.*Palo\s+Alto/));
      expect(app.label()).toBe('"FORTINET"');
      expect(await list()).toHaveLength(1);
    }
  );

  it('user-watchlist-AC10 WATCH alone shows usage and WATCHGUARD still filters', async () => {
    const stub = serveApi();
    const app = workspace();
    app.run('WATCH');
    expect(app.footer()).toContain('USAGE: WATCH <TERM>');
    expect(app.label()).toBeNull();
    app.run('WATCHGUARD');
    expect(app.label()).toBe('"WATCHGUARD"');
    await pause();
    expect(stub).not.toHaveBeenCalled();
    expect(await list()).toEqual([]);
  });
});
