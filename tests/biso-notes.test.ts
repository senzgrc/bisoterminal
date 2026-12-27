import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import * as notesRoute from '@/app/api/notes/route';
import * as tasksRoute from '@/app/api/tasks/route';
import { GET as getPrompt } from '@/app/api/brief/prompt/route';
import { GET as getCve } from '@/app/api/cve/[id]/route';
import { GET as getDashboard } from '@/app/api/dashboard/route';
import { buildFallbackMemoPrompt, buildSingleItemMemoPrompt } from '@/lib/brief/prompt-builder';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { createDatabase, getDb, resetSingletonDbForTests, resolveDbPath } from '@/lib/db/client';
import { createNote } from '@/lib/db/notes';
import { getItemById, saveBrief, setMeta, upsertIntelItems } from '@/lib/db/repository';
import { addManualTask } from '@/lib/db/tasks';
import { runSync } from '@/lib/ingest/orchestrator';
import { BisoBriefPane } from '@/components/terminal/BisoBriefPane';
import { exportBriefToMarkdown } from '@/components/terminal/format';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { NewsWirePane } from '@/components/terminal/NewsWirePane';
import { NoteEditor } from '@/components/terminal/NoteEditor';
import { NotesPanel } from '@/components/terminal/NotesPanel';
import { NotesContext, NotesProvider, type NotesApi } from '@/components/terminal/NotesProvider';
import { NotesView } from '@/components/terminal/NotesView';
import {
  applySaveResult,
  DRAFT_PREFIX,
  draftEntries,
  exportNotesMarkdown,
  filterNotes,
  mergeNotes,
  noteState,
  parseDraft,
  validateNote,
  type NoteEntry,
  type NoteSaveResult,
} from '@/components/terminal/notes-logic';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { VulnMonitorPane } from '@/components/terminal/VulnMonitorPane';
import type { BisoBrief, BriefActionItem, Note, RawIntelItem, Task } from '@/lib/types';

// Lets a test call components and hooks without a DOM. Outside hooks mode, React is untouched.
const hooks = vi.hoisted(() => ({
  active: false,
  slots: [] as unknown[],
  index: 0,
  context: null as unknown,
  effects: [] as Array<() => void | (() => void)>,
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
    useEffect: (fn: never, deps: never) =>
      hooks.active ? void hooks.effects.push(fn) : actual.useEffect(fn, deps),
    useContext: (ctx: never) => (hooks.active ? hooks.context : actual.useContext(ctx)),
  };
  return { ...actual, ...patched, default: { ...actual, ...patched } };
});

/* eslint-disable @typescript-eslint/no-explicit-any */
type Doc = Record<string, any>;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  vi.stubEnv('DATA_DIR', path.join(dir, 'data'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  resetSingletonDbForTests();
});

afterEach(() => {
  hooks.active = false;
  hooks.context = null;
  hooks.effects = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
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

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function call(route: 'notes' | 'tasks', method: Method, body?: unknown) {
  const req = new NextRequest(`http://localhost:3000/api/${route}`, {
    method,
    headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const handler = (route === 'notes' ? notesRoute : tasksRoute)[method] as (r: NextRequest) => Promise<Response>;
  const res = await handler(req);
  return { status: res.status, body: (await res.json()) as Doc };
}

const notes = async () => (await call('notes', 'GET')).body.notes as Note[];
const post = (body: string, id: string = randomUUID(), item_id?: string) =>
  call('notes', 'POST', { id, body, ...(item_id === undefined ? {} : { item_id }) });
const patch = (id: string, body: string, revision: number) => call('notes', 'PATCH', { id, body, revision });
/** SUGGESTED also holds the monthly AMF check (regulatory-watch); handled here, it stays away. */
const withoutMonthlyCheck = async () => {
  for (const a of (await taskList()).suggestions) if (/AMF/.test(a.action)) await dismiss(a);
};
const taskList = async () => (await call('tasks', 'GET')).body as { tasks: Task[]; suggestions: BriefActionItem[] };
const manual = (text: unknown, extra: Doc = {}) => call('tasks', 'POST', { kind: 'manual', text, ...extra });
const accept = (action: unknown) => call('tasks', 'POST', { kind: 'accept', action });
const dismiss = (action: unknown) => call('tasks', 'POST', { kind: 'dismiss', action });

const action = (text: string, over: Partial<BriefActionItem> = {}): BriefActionItem => ({
  priority: 'P1',
  action: text,
  owner: 'SOC',
  timeline: 'This Week',
  related_ids: ['CVE-2026-1'],
  ...over,
});

let briefNumber = 0;
/** Stores a brief that wins over the built-in one and over earlier ones. */
function brief(actions: BriefActionItem[], over: Partial<BisoBrief> = {}): BisoBrief {
  const config = loadSectorConfig();
  const value: BisoBrief = {
    id: `b-${++briefNumber}`,
    sector_code: config.profile.short_code,
    sector_hash: config.configHash,
    provider: 'manual-import',
    model_label: 'm',
    // Recent: an imported brief only wins for 24 hours.
    generated_at: new Date(Date.now() - 3_600_000 + briefNumber * 1000).toISOString(),
    headline: 'Headline',
    threat_level: 'ELEVATED',
    executive_summary: 'Summary',
    top_actions: actions,
    board_talking_points: [],
    regulatory_alerts: [],
    watch_items: [],
    ...over,
  };
  saveBrief(value);
  return value;
}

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

/** Calls a component in hooks mode; `context` answers useContext. */
function mount<P>(Component: (props: P) => React.ReactNode, props: P, context: () => unknown = () => null) {
  const slots: unknown[] = [];
  return () => {
    const value = context();
    Object.assign(hooks, { slots, index: 0, context: value, active: true, effects: [] });
    try {
      return elements(Component(props));
    } finally {
      hooks.active = false;
    }
  };
}

const NOOP_API: NotesApi = {
  entries: [],
  tasks: [],
  suggestions: [],
  openId: null,
  query: '',
  newTask: '',
  setQuery: () => {},
  setNewTask: () => {},
  open: () => {},
  addNote: () => {},
  setText: () => {},
  deleteNote: () => {},
  keepSaved: () => {},
  replaceWithDraft: () => {},
  saveAsNew: () => {},
  discard: () => {},
  addTask: () => {},
  acceptSuggestion: () => {},
  dismissSuggestion: () => {},
  setDone: () => {},
  deleteTask: () => {},
};

const withNotes = (over: Partial<NotesApi>, el: React.ReactElement) =>
  renderToStaticMarkup(React.createElement(NotesContext.Provider, { value: { ...NOOP_API, ...over } }, el));

function expectNoNestedButtons(html: string) {
  let depth = 0;
  for (const [tag] of html.matchAll(/<\/?button\b/g)) {
    depth += tag.startsWith('</') ? -1 : 1;
    expect(depth).toBeLessThanOrEqual(1);
  }
}

const AT = '2026-12-25T00:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';
const note = (over: Partial<Note> = {}): Note => ({
  id: ID,
  body: 'saved',
  revision: 2,
  created_at: AT,
  updated_at: AT,
  item_id: null,
  item_title: null,
  available: null,
  ...over,
});
const task = (over: Partial<Task> = {}): Task => ({
  id: 't1',
  text: 'Task text',
  priority: null,
  owner: null,
  timeline: null,
  related_ids: null,
  done: false,
  created_at: AT,
  done_at: null,
  ...over,
});
const entry = (over: Partial<NoteEntry> = {}): NoteEntry => ({
  id: ID,
  saved: note(),
  text: 'saved',
  base: 2,
  item: null,
  sent: null,
  problem: null,
  draftKept: true,
  ...over,
});

// ---------------------------------------------------------------- AC1

describe('notes API', () => {
  it.each([
    ['one character', 'a'],
    ['5,000 characters', 'x'.repeat(5000)],
    ['line breaks and padding', '  first\r\n\n\tsecond  \n'],
    ['markup', '<img src=x onerror=alert(1)>'],
    ['SQL', "x'); DROP TABLE notes;--"],
    ['unicode', 'héllo \u{1F600} 中'],
  ])('biso-notes-AC1 stores %s exactly as typed', async (_name, body) => {
    const id = randomUUID();
    const res = await post(body, id);
    expect(res.status).toBe(200);
    expect(res.body.note).toMatchObject({
      id, body, revision: 1, item_id: null, item_title: null, available: null,
    });
    expect(Date.parse(res.body.note.created_at)).not.toBeNaN();
    expect(Date.parse(res.body.note.updated_at)).not.toBeNaN();
    expect(await notes()).toEqual([res.body.note]);
  });

  it('biso-notes-AC1 returns 400 for bad bodies on POST and PATCH and changes nothing', async () => {
    await post('keep', ID);
    const before = await notes();
    const badText: unknown[] = ['', ' \n\t ', 'x'.repeat(5001), 5, null, undefined, ['a']];
    const bad: Array<['POST' | 'PATCH' | 'DELETE', unknown]> = [
      ...badText.flatMap((body): Array<['POST' | 'PATCH', unknown]> => [
        ['POST', { id: randomUUID(), body }],
        ['PATCH', { id: ID, body, revision: 1 }],
      ]),
      ['POST', { body: 'no id' }],
      ['POST', { id: 'not-a-uuid', body: 'x' }],
      ['PATCH', { id: ID, body: 'x' }],
      ['PATCH', { body: 'x', revision: 1 }],
      ['DELETE', {}],
      ...(['POST', 'PATCH', 'DELETE'] as const).flatMap((m): Array<[typeof m, unknown]> => [
        [m, '{"id":'], [m, ''], [m, 'null'], [m, '[]'],
      ]),
    ];
    for (const [method, body] of bad) {
      const res = await call('notes', method, body);
      expect([method, body, res.status, Object.keys(res.body)]).toEqual([method, body, 400, ['error']]);
    }
    expect(await notes()).toEqual(before);
  });

  it('biso-notes-AC1 refuses note 501 and names the limit', async () => {
    for (let i = 0; i < 500; i++) createNote({ id: randomUUID(), body: `n${i}` });
    const res = await post('one more');
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('500');
    expect(await notes()).toHaveLength(500);
    // A retry of a stored note is not a new one.
    const first = (await notes())[0];
    expect((await post(first.body, first.id)).status).toBe(200);
  });

  // -------------------------------------------------------------- AC2

  it('biso-notes-AC2 takes id and title from the stored item and keeps them after deletion', async () => {
    seed(raw('ITEM-1', { title: 'Stored <b>title</b> & co' }));
    const title = getItemById('ITEM-1')!.title;
    const res = await call('notes', 'POST', {
      id: ID, body: 'on item', item_id: 'ITEM-1', item_title: 'Forged', available: false,
    });
    expect(res.status).toBe(200);
    expect(res.body.note).toMatchObject({ item_id: 'ITEM-1', item_title: title, available: true });
    getDb().prepare('DELETE FROM intel_items WHERE id = ?').run('ITEM-1');
    expect(await notes()).toMatchObject([{ item_id: 'ITEM-1', item_title: title, available: false }]);
    const changed = await patch(ID, 'still editable', 1);
    expect(changed.body.note).toMatchObject({ item_id: 'ITEM-1', item_title: title, available: false });
  });

  it('biso-notes-AC2 returns 404 for an item id that matches nothing', async () => {
    seed(raw('ITEM-1'));
    for (const id of ['NOPE', 'ITEM-%', 'ITEM-_', "' OR 1=1 --"]) {
      const res = await post('x', randomUUID(), id);
      expect([id, res.status, Object.keys(res.body)]).toEqual([id, 404, ['error']]);
    }
    expect(await notes()).toEqual([]);
  });

  // -------------------------------------------------------------- AC3

  it('biso-notes-AC3 counts revisions, refuses stale changes and ignores repeats', async () => {
    await post('one', ID);
    expect((await patch(ID, 'two', 1)).body.note.revision).toBe(2);
    const third = await patch(ID, 'three', 2);
    expect(third).toMatchObject({ status: 200, body: { note: { body: 'three', revision: 3 } } });

    for (const stale of [1, 2, 99]) {
      const res = await patch(ID, 'other', stale);
      expect(res.status).toBe(409);
      expect(typeof res.body.error).toBe('string');
      expect(res.body.note).toEqual(third.body.note);
    }
    for (const res of [await patch(ID, 'three', 3), await patch(ID, 'three', 1), await post('three', ID)]) {
      expect(res).toEqual({ status: 200, body: { note: third.body.note } });
    }
    const clash = await post('different', ID);
    expect(clash.status).toBe(409);
    expect(clash.body.note).toEqual(third.body.note);
    expect(await notes()).toEqual([third.body.note]);
  });

  it('biso-notes-AC3 lists the last changed note first, also within one millisecond', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, body] of [[a, 'a'], [b, 'b'], [c, 'c']]) createNote({ id, body });
    expect((await notes()).map((n) => n.id)).toEqual([c, b, a]);
    await patch(a, 'a2', 1);
    expect((await notes()).map((n) => n.id)).toEqual([a, c, b]);
    await patch(c, 'c', 1); // unchanged text is not a change
    expect((await notes()).map((n) => n.id)).toEqual([a, c, b]);
  });

  // -------------------------------------------------------------- AC4

  it('biso-notes-AC4 deletes one note, accepts unknown ids and never revives a note', async () => {
    const other = randomUUID();
    await post('first', ID);
    await post('second', other);
    expect(await call('notes', 'DELETE', { id: ID })).toEqual({ status: 200, body: { ok: true } });
    expect((await notes()).map((n) => n.id)).toEqual([other]);
    for (const id of [ID, randomUUID(), '%', "' OR 1=1 --"]) {
      expect((await call('notes', 'DELETE', { id })).status).toBe(200);
    }
    const late = await patch(ID, 'late save', 1);
    expect([late.status, Object.keys(late.body)]).toEqual([404, ['error']]);
    expect((await notes()).map((n) => n.id)).toEqual([other]);

    await manual('one');
    const before = await taskList();
    const gone = await call('tasks', 'DELETE', { id: 'unknown' });
    expect(gone.status).toBe(200);
    expect(gone.body.tasks).toEqual(before.tasks);
    const changed = await call('tasks', 'PATCH', { id: 'unknown', done: true });
    expect([changed.status, Object.keys(changed.body)]).toEqual([404, ['error']]);
    expect((await taskList()).tasks).toEqual(before.tasks);
  });
});

// ---------------------------------------------------------------- AC5, AC6

describe('tasks API', () => {
  const A = action('Patch the Citrix gateway', { priority: 'P0', related_ids: ['CVE-2026-1', 'X-2'] });
  const B = action('Brief the board');
  const C = action('Review vendors');

  it('biso-notes-AC5 copies an accepted action and remembers dismissed ones', async () => {
    await withoutMonthlyCheck();
    brief([A, B, C]);
    expect((await taskList()).suggestions).toEqual([A, B, C]);
    const accepted = await accept(A);
    expect(accepted.status).toBe(200);
    const res = await dismiss(B);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(await taskList());
    expect(res.body.suggestions).toEqual([C]);
    expect(res.body.tasks).toHaveLength(1);
    const [t] = res.body.tasks;
    expect(t).toMatchObject({
      text: A.action, priority: 'P0', owner: 'SOC', timeline: 'This Week',
      related_ids: ['CVE-2026-1', 'X-2'], done: false, done_at: null,
    });

    brief([C]);
    expect((await taskList()).tasks).toEqual([t]);

    const respaced = action('  PATCH   the\ncitrix\tGateway ', { owner: 'Other' });
    brief([respaced, B, C]);
    expect((await taskList()).suggestions).toEqual([C]);
    for (const again of [A, respaced]) {
      const dup = await accept(again);
      expect([dup.status, Object.keys(dup.body)]).toEqual([409, ['error']]);
    }
    expect((await taskList()).tasks).toEqual([t]);

    await call('tasks', 'PATCH', { id: t.id, done: true });
    expect((await taskList()).suggestions).toEqual([C]);
    await call('tasks', 'DELETE', { id: t.id });
    expect(await taskList()).toEqual({ tasks: [], suggestions: [C] });
    expect((await accept(A)).status).toBe(409);

    const changed = action('Patch the Citrix gateway today');
    brief([changed, A, B]);
    expect((await taskList()).suggestions).toEqual([changed]);
  });

  it('biso-notes-AC5 accepts every action of the built-in and of an imported brief, within the limits', async () => {
    seed(
      raw('CVE-2026-100', { item_type: 'cve', cve_id: 'CVE-2026-100', is_kev: true, vendors: ['Citrix'] }),
      raw('N'.repeat(300), { title: `Ransomware ${'t'.repeat(400)}`, vendors: ['Citrix'] })
    );
    buildDashboardPayload();
    const built = (await taskList()).suggestions;
    expect(built.length).toBeGreaterThan(0);
    for (const a of built) expect([a.action, (await accept(a)).status]).toEqual([a.action, 200]);

    const ids = Array.from({ length: 30 }, (_, i) => `R-${i}`);
    const big = action('y'.repeat(1000), { owner: 'o'.repeat(200), timeline: 't'.repeat(200), related_ids: ids });
    brief([big]);
    const res = await accept(big);
    expect(res.status).toBe(200);
    expect(res.body.tasks[0]).toMatchObject({
      text: big.action, owner: big.owner, timeline: big.timeline, related_ids: ids.slice(0, 20),
    });
    for (const over of [
      { ...big, action: 'y'.repeat(1001) },
      { ...big, action: '   ' },
      { ...big, action: 'z', owner: 'o'.repeat(201) },
      { ...big, action: 'z', timeline: 't'.repeat(201) },
      { ...big, action: 'z', priority: 'P9' },
    ]) {
      for (const send of [accept, dismiss]) expect((await send(over)).status).toBe(400);
    }
  });

  it('biso-notes-AC6 toggles done and done_at', async () => {
    const added = await manual('Call vendor', { owner: 'Me', timeline: 'Friday' });
    expect(added.status).toBe(200);
    const [t] = added.body.tasks;
    expect(t).toMatchObject({
      text: 'Call vendor', owner: 'Me', timeline: 'Friday',
      priority: null, related_ids: null, done: false, done_at: null,
    });
    const done = await call('tasks', 'PATCH', { id: t.id, done: true });
    expect(done.body.tasks[0].done).toBe(true);
    expect(Date.parse(done.body.tasks[0].done_at)).not.toBeNaN();
    const open = await call('tasks', 'PATCH', { id: t.id, done: false });
    expect(open.body.tasks[0]).toEqual(t);
    const bare = await manual('No details');
    expect(bare.body.tasks.find((x: Task) => x.text === 'No details')).toMatchObject({ owner: null, timeline: null });
  });

  it('biso-notes-AC6 checks text length and body shape', async () => {
    for (const text of ['a', 'x'.repeat(1000)]) expect((await manual(text)).status).toBe(200);
    const before = await taskList();
    const bad: Array<['POST' | 'PATCH' | 'DELETE', unknown]> = [
      ...['', '   ', 'x'.repeat(1001), 7, undefined].map(
        (text): ['POST', unknown] => ['POST', { kind: 'manual', text }]
      ),
      ['POST', { kind: 'other', text: 'x' }],
      ['POST', { kind: 'accept' }],
      ['POST', '{"kind":'],
      ['PATCH', { id: before.tasks[0].id }],
      ['PATCH', { id: before.tasks[0].id, done: 'yes' }],
      ['PATCH', 'nope'],
      ['DELETE', {}],
    ];
    for (const [method, body] of bad) {
      const res = await call('tasks', method, body);
      expect([method, body, res.status, Object.keys(res.body)]).toEqual([method, body, 400, ['error']]);
    }
    expect(await taskList()).toEqual(before);
  });

  it('biso-notes-AC6 stops at 200 open tasks; done and dismissed ones do not count', async () => {
    for (let i = 0; i < 5; i++) await dismiss(action(`dismissed ${i}`));
    for (let i = 0; i < 199; i++) expect(addManualTask({ text: `t${i}` })).toBe('ok');
    const first = (await manual('number 200')).body.tasks[0] as Task;
    expect((await taskList()).tasks).toHaveLength(200);

    for (const res of [await manual('over'), await accept(action('over too'))]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toContain('200');
    }
    expect((await dismiss(action('still possible'))).status).toBe(200);

    await call('tasks', 'PATCH', { id: first.id, done: true });
    expect((await manual('replacement')).status).toBe(200);
    const reopen = await call('tasks', 'PATCH', { id: first.id, done: false });
    expect(reopen.status).toBe(409);
    expect(reopen.body.error).toContain('200');
    expect((await taskList()).tasks.find((t) => t.id === first.id)!.done).toBe(true);
    // Marking a done task done again is not a new open task.
    expect((await call('tasks', 'PATCH', { id: first.id, done: true })).status).toBe(200);
  });
});

// ---------------------------------------------------------------- simultaneous requests

describe('limits under simultaneous requests', () => {
  it('biso-notes-AC1 and biso-notes-AC6 hold within one process', async () => {
    for (let i = 0; i < 499; i++) createNote({ id: randomUUID(), body: 'n' });
    for (let i = 0; i < 199; i++) addManualTask({ text: 't' });
    const n = await Promise.all([post('left'), post('right')]);
    expect(n.map((r) => r.status).sort()).toEqual([200, 409]);
    const t = await Promise.all([manual('left'), manual('right')]);
    expect(t.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  /** Runs one expression per child process while another connection holds the write lock. */
  async function race(expressions: string[]): Promise<string[]> {
    getDb();
    const url = (file: string) => JSON.stringify(pathToFileURL(path.resolve(file)).href);
    const ready = expressions.map((_, i) => path.join(dir, `ready-${i}`));
    const lock = createDatabase(resolveDbPath());
    const scripts = expressions.map((expression, i) => {
      const script = path.join(dir, `race-${i}.mjs`);
      fs.writeFileSync(
        script,
        `import fs from 'node:fs';
         const load = async (u) => { const m = await import(u); return m.default ?? m; };
         const n = await load(${url('src/lib/db/notes.ts')});
         const t = await load(${url('src/lib/db/tasks.ts')});
         const c = await load(${url('src/lib/db/client.ts')});
         const db = c.createDatabase(${JSON.stringify(resolveDbPath())});
         fs.writeFileSync(${JSON.stringify(ready[i])}, '');
         const out = ${expression};
         process.stdout.write(typeof out === 'string' ? out : out.status);
         db.close();`
      );
      return script;
    });
    lock.exec('BEGIN IMMEDIATE');
    const runs = scripts.map(
      (script) =>
        new Promise<string>((resolve, reject) => {
          const child = spawn(process.execPath, ['--import', 'tsx', script]);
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
    return (await Promise.all(runs)).sort();
  }

  it('biso-notes-AC1 gives the last note place to one of two connections', async () => {
    for (let i = 0; i < 499; i++) createNote({ id: randomUUID(), body: 'n' });
    const out = await race(['left', 'right'].map((b) => `n.createNote({ id: '${randomUUID()}', body: '${b}' }, db)`));
    expect(out).toEqual(['limit', 'ok']);
    expect(await notes()).toHaveLength(500);
  }, 30_000);

  it('biso-notes-AC3 stores one of two racing creates with the same id', async () => {
    const out = await race(['left', 'right'].map((b) => `n.createNote({ id: '${ID}', body: '${b}' }, db)`));
    expect(out).toEqual(['conflict', 'ok']);
    expect(await notes()).toHaveLength(1);
  }, 30_000);

  it('biso-notes-AC3 saves one of two racing changes of the same revision', async () => {
    createNote({ id: ID, body: 'start' });
    const out = await race(['left', 'right'].map((b) => `n.updateNote('${ID}', '${b}', 1, db)`));
    expect(out).toEqual(['conflict', 'ok']);
    expect((await notes())[0].revision).toBe(2);
  }, 30_000);

  it('biso-notes-AC5 keeps one task when two connections accept the same action', async () => {
    const out = await race(Array(2).fill(`t.acceptAction(${JSON.stringify(action('same'))}, db)`));
    expect(out).toEqual(['duplicate', 'ok']);
    expect((await taskList()).tasks).toHaveLength(1);
  }, 30_000);

  it('biso-notes-AC6 gives the last open place to one of two connections', async () => {
    for (let i = 0; i < 199; i++) addManualTask({ text: 't' });
    const out = await race(['left', 'right'].map((b) => `t.addManualTask({ text: '${b}' }, db)`));
    expect(out).toEqual(['limit', 'ok']);
    expect((await taskList()).tasks).toHaveLength(200);
  }, 30_000);
});

// ---------------------------------------------------------------- AC7

describe('an existing database', () => {
  it('biso-notes-AC7 gets the two tables, keeps old rows, and keeps notes and tasks', async () => {
    const config = loadSectorConfig();
    seed(raw('ITEM-1', { title: 'Old row' }));
    brief([action('old')]);
    setMeta('k', 'v');
    getDb().prepare('INSERT INTO feed_status (source_id, source_name, source_type) VALUES (?, ?, ?)').run('f', 'F', 'rss');
    getDb()
      .prepare("INSERT INTO watchlist_entries (id, kind, term, dedupe_key, created_at) VALUES ('w','term','x','x',?)")
      .run(AT);
    getDb().exec('DROP TABLE notes; DROP TABLE tasks'); // the file as it was before this change
    const old = ['intel_items', 'feed_status', 'biso_briefs', 'app_meta', 'watchlist_entries'];
    const snapshot = () =>
      old.map((t) => ({
        schema: getDb().prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(t),
        rows: getDb().prepare(`SELECT * FROM ${t}`).all(),
      }));
    const before = snapshot();
    for (const table of before) expect(table.rows).toHaveLength(1);

    resetSingletonDbForTests();
    expect(await notes()).toEqual([]);
    expect(snapshot()).toEqual(before);

    expect((await post('note', ID, 'ITEM-1')).status).toBe(200);
    expect((await manual('task')).status).toBe(200);
    expect((await dismiss(action('old'))).status).toBe(200);
    const kept = { notes: await notes(), tasks: (await taskList()).tasks };
    const same = async () => expect({ notes: await notes(), tasks: (await taskList()).tasks }).toEqual(kept);

    resetSingletonDbForTests();
    await same();
    await runSync();
    await same();
    buildDashboardPayload();
    brief([action('new')]);
    await same();

    const configPath = path.join(dir, 'sector.config.yaml');
    const shipped = fs.readFileSync('sector.config.yaml', 'utf-8');
    fs.writeFileSync(configPath, shipped.replace(/^active_sector:.*$/m, 'active_sector: healthcare'));
    vi.stubEnv('SECTOR_CONFIG_PATH', configPath);
    const changed = buildDashboardPayload({ forceReloadSector: true });
    expect(changed.sector.short_code).not.toBe(config.profile.short_code);
    await same();
  }, 60_000);
});

// ---------------------------------------------------------------- AC8

describe('privacy', () => {
  const MARKER = 'ZZPRIVATEMARKER7391';

  function captureOutput() {
    const logged: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
      vi.spyOn(console, m).mockImplementation((...args) => void logged.push(args.map(String).join(' ')));
    }
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream);
      vi.spyOn(stream, 'write').mockImplementation((chunk: any, ...rest: any[]) => {
        logged.push(String(chunk));
        return (write as any)(chunk, ...rest);
      });
    }
    return () => logged.join('\n');
  }

  it('biso-notes-AC8 keeps note and task text out of prompts, dashboard, export and logs', async () => {
    const logs = captureOutput();
    seed(raw('CVE-2026-9', { item_type: 'cve', cve_id: 'CVE-2026-9', is_kev: true }), raw('ITEM-1'));
    expect((await post(`note ${MARKER}`, ID, 'CVE-2026-9')).status).toBe(200);
    expect((await patch(ID, `changed ${MARKER}`, 1)).status).toBe(200);
    expect((await manual(`task ${MARKER}`, { owner: MARKER, timeline: MARKER })).status).toBe(200);

    const config = loadSectorConfig();
    const item = getItemById('CVE-2026-9')!;
    const dashboard = await (await getDashboard()).json();
    const cve = await getCve(new NextRequest('http://localhost:3000/api/cve/CVE-2026-9'), {
      params: Promise.resolve({ id: 'CVE-2026-9' }),
    });
    const outputs = {
      prompt: JSON.stringify(await (await getPrompt()).json()),
      memo: buildSingleItemMemoPrompt(item, config),
      fallback: buildFallbackMemoPrompt(item, config.profile.short_code),
      cveRoute: JSON.stringify(await cve.json()),
      dashboard: JSON.stringify(dashboard),
      export: exportBriefToMarkdown(dashboard.brief, config.profile.name, dashboard.must_read),
    };
    for (const [name, text] of Object.entries(outputs)) {
      expect(text.length, name).toBeGreaterThan(50);
      expect(text, name).not.toContain(MARKER);
    }
    expect(logs()).not.toContain(MARKER);
  });

  it('biso-notes-AC8 never quotes a request in an error or a log line', async () => {
    const logs = captureOutput();
    for (const route of ['notes', 'tasks'] as const) {
      for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
        for (const body of [`${MARKER}`, `{"id":"${ID}","body":"${MARKER}`, `{"body":"a" ${MARKER}}`,
          JSON.stringify({ kind: MARKER, body: MARKER.repeat(400), text: MARKER.repeat(100) })]) {
          const res = await call(route, method, body);
          expect(res.status).toBe(400);
          expect(JSON.stringify(res.body)).not.toContain('ZZPRIVATE');
        }
      }
    }
    // A failing database must not leak the text either.
    getDb().exec('DROP TABLE notes; DROP TABLE tasks');
    for (const res of [await post(MARKER), await manual(MARKER)]) {
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    }
    expect(logs()).not.toContain('ZZPRIVATE');
  });
});

// ---------------------------------------------------------------- AC9, AC10: logic tables

describe('draft, save and refresh logic', () => {
  const draft = (body: string, base: number) => draftEntries([{ id: ID, body, base, item: null }]);
  const stored = note(); // body 'saved', revision 2

  it.each([
    ['equal to the saved text, current base', 'saved', 2, 'clean'],
    ['equal to the saved text, older base', 'saved', 1, 'clean'],
    ['based on the current revision', 'draft', 2, 'restored'],
    ['based on an older revision', 'draft', 1, 'conflict'],
  ])('biso-notes-AC10 a loaded draft %s', (_name, body, base, expected) => {
    const [merged] = mergeNotes(draft(body, base), [stored], null);
    expect(merged.saved).toEqual(stored);
    if (expected === 'clean') {
      expect(merged).toMatchObject({ text: 'saved', base: 2, problem: null });
      expect(noteState(merged).label).toBe('SAVED');
    } else {
      expect(merged.text).toBe('draft');
      expect(merged.problem?.kind ?? null).toBe(expected === 'conflict' ? 'conflict' : null);
      expect(noteState(merged).label).toBe('NOT SAVED');
    }
  });

  it.each([
    ['a saved note that was deleted', draft('draft', 2), 'deleted'],
    ['a note never saved', draft('draft', 0), null],
  ])('biso-notes-AC10 a loaded draft of %s', (_name, entries, problem) => {
    const [merged] = mergeNotes(entries, [], null);
    expect(merged.text).toBe('draft');
    expect(merged.problem?.kind ?? null).toBe(problem);
  });

  it.each<[string, NoteEntry, Note[], string | null, Array<Partial<NoteEntry>>]>([
    ['a clean closed note follows the server', entry(), [note({ body: 'new', revision: 3 })], null, [{ text: 'new', base: 3, problem: null }]],
    ['typed text is never replaced', entry({ text: 'typing' }), [note({ body: 'new', revision: 3 })], ID, [{ text: 'typing' }]],
    ['typed text survives an unchanged refresh', entry({ text: 'typing' }), [note()], ID, [{ text: 'typing', base: 2, problem: null }]],
    ['an open note is not replaced', entry(), [note({ body: 'new', revision: 3 })], ID, [{ text: 'saved' }]],
    ['an open note deleted elsewhere stays', entry(), [], ID, [{ text: 'saved', saved: null }]],
    ['typed text of a deleted note stays', entry({ text: 'typing' }), [], null, [{ text: 'typing' }]],
    ['a clean closed deleted note goes', entry(), [], null, []],
    ['a save that arrived without answer is no conflict', entry({ text: 'sent more', sent: 'sent' }), [note({ body: 'sent', revision: 3 })], ID, [{ text: 'sent more', base: 3, problem: null }]],
  ])('biso-notes-AC9 refresh: %s', (_name, local, server, openId, expected) => {
    const merged = mergeNotes([local], server, openId);
    expect(merged).toHaveLength(expected.length);
    expected.forEach((e, i) => expect(merged[i]).toMatchObject(e));
  });

  const ok = (n: Note): NoteSaveResult => ({ ok: true, note: n });
  const fail = (status: number, error: string, n?: Note): NoteSaveResult => ({ ok: false, status, error, note: n });

  it.each<[string, NoteEntry, string, NoteSaveResult, Partial<NoteEntry>, 'SAVED' | 'NOT SAVED']>([
    ['success', entry({ text: 'v3' }), 'v3', ok(note({ body: 'v3', revision: 3 })), { text: 'v3', base: 3, problem: null }, 'SAVED'],
    ['success after typing on', entry({ text: 'v3 more' }), 'v3', ok(note({ body: 'v3', revision: 3 })), { text: 'v3 more', base: 3 }, 'NOT SAVED'],
    ['server down', entry({ text: 'v3' }), 'v3', fail(0, 'DOWN'), { text: 'v3', sent: 'v3' }, 'NOT SAVED'],
    ['server error', entry({ text: 'v3' }), 'v3', fail(500, 'BOOM'), { text: 'v3' }, 'NOT SAVED'],
    ['rejected', entry({ text: 'v3' }), 'v3', fail(400, 'BAD'), { text: 'v3' }, 'NOT SAVED'],
    ['limit', entry({ saved: null, base: 0, text: 'v3' }), 'v3', fail(409, 'Notes are limited to 500'), { text: 'v3' }, 'NOT SAVED'],
    ['conflict', entry({ text: 'mine' }), 'mine', fail(409, 'x', note({ body: 'theirs', revision: 3 })), { text: 'mine' }, 'NOT SAVED'],
    ['conflict with equal text', entry({ text: 'same' }), 'same', fail(409, 'x', note({ body: 'same', revision: 3 })), { text: 'same', base: 3, problem: null }, 'SAVED'],
    ['deleted', entry({ text: 'mine' }), 'mine', fail(404, 'gone'), { text: 'mine', saved: null }, 'NOT SAVED'],
  ])('biso-notes-AC9 save result: %s', (_name, local, sent, result, expected, label) => {
    const next = applySaveResult(local, sent, result);
    expect(next).toMatchObject(expected);
    const state = noteState(next);
    expect(state.label).toBe(label);
    if (label === 'NOT SAVED' && !(result.ok)) expect(state.reason).toBeTruthy();
  });

  it('biso-notes-AC10 a 409 and a 404 on saving become a conflict and a deleted note', () => {
    const mine = entry({ text: 'mine' });
    const theirs = note({ body: 'theirs', revision: 3 });
    const conflict = applySaveResult(mine, 'mine', fail(409, 'x', theirs));
    expect(conflict.problem?.kind).toBe('conflict');
    expect(conflict.saved).toEqual(theirs);
    expect(conflict.base).toBe(2);
    expect(applySaveResult(mine, 'mine', fail(404, 'gone')).problem?.kind).toBe('deleted');
  });

  it.each([
    ['empty', '', /EMPTY/],
    ['only whitespace', ' \n\t', /EMPTY/],
    ['over the limit', 'x'.repeat(5001), /LIMIT/],
  ])('biso-notes-AC9 %s text is NOT SAVED with the reason and not cut', (_name, text, reason) => {
    const e = entry({ text });
    expect(validateNote(text)).toMatch(reason);
    expect(noteState(e)).toMatchObject({ label: 'NOT SAVED' });
    expect(noteState(e).reason).toMatch(reason);
    expect(e.text).toBe(text);
  });

  it('biso-notes-AC9 accepts text at the limit and says when the draft is not kept', () => {
    expect(validateNote('x'.repeat(5000))).toBeNull();
    expect(noteState(entry({ text: 'x', draftKept: false })).reason).toMatch(/DRAFT IS NOT KEPT/);
  });

  it.each([
    ['another app', 'theme', '{"body":"a","base":0}'],
    ['bad id', `${DRAFT_PREFIX}nope`, '{"body":"a","base":0}'],
    ['broken JSON', DRAFT_PREFIX + ID, '{'],
    ['no body', DRAFT_PREFIX + ID, '{"base":0}'],
    ['negative base', DRAFT_PREFIX + ID, '{"body":"a","base":-1}'],
    ['bad item', DRAFT_PREFIX + ID, '{"body":"a","base":0,"item":{"id":1}}'],
    ['nothing', DRAFT_PREFIX + ID, null],
    ['null', DRAFT_PREFIX + ID, 'null'],
  ])('biso-notes-AC10 ignores stored data from %s', (_name, key, value) => {
    expect(parseDraft(key, value)).toBeNull();
  });
});

// ---------------------------------------------------------------- AC9-AC11: the provider, API behind fetch

describe('autosave in the app', () => {
  let storage: Record<string, string>;
  let server: 'up' | 'down' | 'error' | 'lost';
  let requests: Array<{ url: string; method: string; body?: Doc }>;
  let blocked: boolean;
  /** Holds back the answer to a POST until it resolves. */
  let hold: Promise<void> | null;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    server = 'up';
    blocked = false;
    hold = null;
    requests = [];
    storage = Object.create({
      getItem(this: Record<string, string>, k: string) {
        return Object.hasOwn(this, k) ? this[k] : null;
      },
      setItem(this: Record<string, string>, k: string, v: string) {
        if (blocked) throw new Error('quota');
        this[k] = v;
      },
      removeItem(this: Record<string, string>, k: string) {
        delete this[k];
      },
    });
    vi.stubGlobal('window', { localStorage: storage });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method: Method; body?: string }) => {
      requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      if (server === 'down') throw new TypeError('offline');
      if (server === 'error') return Response.json({ error: 'Disk is full' }, { status: 500 });
      const { status, body } = await call(url.split('/').pop() as 'notes' | 'tasks', init.method, init.body);
      if (hold && init.method === 'POST') await hold;
      // The server did the work, but the answer never arrived.
      if (server === 'lost' && init.method !== 'GET') throw new TypeError('connection reset');
      return Response.json(body, { status });
    }));
  });

  async function settle() {
    for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r));
  }
  const wait = async (ms: number) => {
    await settle();
    await vi.advanceTimersByTimeAsync(ms);
    await settle();
  };

  /** One browser tab. */
  async function load() {
    const slots: unknown[] = [];
    const messages: string[] = [];
    const render = () => {
      Object.assign(hooks, { slots, index: 0, active: true, effects: [] });
      try {
        return (NotesProvider({ refreshKey: 1, notify: (m) => messages.push(m), children: null }) as React.ReactElement<Doc>)
          .props.value as NotesApi;
      } finally {
        hooks.active = false;
      }
    };
    render();
    const effects = [...hooks.effects];
    const cleanups = effects.map((f) => f());
    await settle();
    return {
      api: render,
      messages,
      refresh: async () => {
        effects[1]();
        await settle();
      },
      close: () => cleanups.forEach((c) => typeof c === 'function' && c()),
      only: () => {
        expect(render().entries).toHaveLength(1);
        return render().entries[0];
      },
    };
  }
  const writes = () => requests.filter((r) => r.method !== 'GET');
  const drafts = () => Object.entries(storage).map(([k, v]) => [k, JSON.parse(v).body]);

  it('biso-notes-AC9 saves after a pause of about a second, without a button', async () => {
    const tab = await load();
    tab.api().addNote(null);
    const { id } = tab.only();
    for (const text of ['h', 'he', 'hello']) {
      tab.api().setText(id, text);
      expect(noteState(tab.only()).label).toBe('NOT SAVED');
      expect(drafts()).toEqual([[DRAFT_PREFIX + id, text]]);
      await wait(500);
    }
    expect(writes()).toEqual([]);
    await wait(700);
    expect(writes()).toHaveLength(1);
    expect(await notes()).toMatchObject([{ id, body: 'hello', revision: 1 }]);
    expect(noteState(tab.only()).label).toBe('SAVED');
    expect(drafts()).toEqual([]);

    tab.api().setText(id, 'hello again');
    await wait(1200);
    expect(await notes()).toMatchObject([{ body: 'hello again', revision: 2 }]);
    expect(drafts()).toEqual([]);
  });

  it.each([
    ['is down', 'down', /REACH/],
    ['returns an error', 'error', /Disk is full/],
  ] as const)('biso-notes-AC9 keeps the text across a reload while the server %s', async (_n, mode, reason) => {
    createNote({ id: ID, body: 'old' });
    const first = await load();
    server = mode;
    first.api().open(ID);
    first.api().setText(ID, 'edited offline');
    first.api().addNote(null);
    const fresh = first.api().entries[0].id;
    first.api().setText(fresh, 'new offline');
    await wait(1200);
    for (const e of first.api().entries) {
      expect(noteState(e).label).toBe('NOT SAVED');
      expect(noteState(e).reason).toMatch(reason);
    }
    first.close();

    const second = await load();
    expect(second.api().entries.map((e) => e.text).sort()).toEqual(['edited offline', 'new offline']);
    server = 'up';
    await wait(21_000);
    expect((await notes()).map((n) => n.body).sort()).toEqual(['edited offline', 'new offline']);
    expect(second.api().entries.map((e) => noteState(e).label)).toEqual(['SAVED', 'SAVED']);
    expect(drafts()).toEqual([]);
    second.close();
  });

  it.each([
    ['emptying a note', ''],
    ['text over the limit', 'x'.repeat(5001)],
  ])('biso-notes-AC9 %s sends nothing and keeps note and text', async (_name, text) => {
    createNote({ id: ID, body: 'old' });
    const tab = await load();
    tab.api().open(ID);
    tab.api().setText(ID, text);
    await wait(25_000);
    expect(writes()).toEqual([]);
    expect(tab.only().text).toBe(text);
    expect(noteState(tab.only()).reason).toBeTruthy();
    expect(await notes()).toMatchObject([{ body: 'old' }]);
    expect(drafts()).toEqual([[DRAFT_PREFIX + ID, text]]);
  });

  it('biso-notes-AC9 still saves when browser storage is full, and says so while unsaved', async () => {
    blocked = true;
    const tab = await load();
    tab.api().addNote(null);
    const { id } = tab.only();
    tab.api().setText(id, 'no storage');
    expect(noteState(tab.only()).reason).toMatch(/DRAFT IS NOT KEPT/);
    await wait(1200);
    expect(await notes()).toMatchObject([{ body: 'no storage' }]);
    expect(noteState(tab.only()).label).toBe('SAVED');
  });

  it('biso-notes-AC11 a refresh never replaces the text being edited', async () => {
    createNote({ id: ID, body: 'old' });
    const tab = await load();
    tab.api().open(ID);
    tab.api().setText(ID, 'typing');
    await tab.refresh();
    expect(tab.only().text).toBe('typing');
    await wait(1200);
    expect(await notes()).toMatchObject([{ body: 'typing' }]);
  });

  /** A draft of revision 1 while the server is at revision 2. */
  async function conflicted() {
    createNote({ id: ID, body: 'first' });
    await patch(ID, 'their text', 1);
    storage[DRAFT_PREFIX + ID] = JSON.stringify({ body: 'my draft', base: 1, item: null });
    const tab = await load();
    await wait(25_000);
    expect(writes()).toEqual([]);
    expect(tab.only().problem?.kind).toBe('conflict');
    const html = withNotes(tab.api(), React.createElement(NoteEditor, { entry: tab.only() }));
    for (const text of ['their text', 'my draft', 'KEEP SAVED', 'REPLACE WITH DRAFT', 'SAVE DRAFT AS NEW']) {
      expect(html).toContain(text);
    }
    return tab;
  }

  it.each([
    ['keepSaved', ['their text']],
    ['replaceWithDraft', ['my draft']],
    ['saveAsNew', ['my draft', 'their text']],
  ] as const)('biso-notes-AC10 conflict choice %s', async (choice, bodies) => {
    const tab = await conflicted();
    tab.api()[choice](ID);
    await wait(2000);
    expect((await notes()).map((n) => n.body).sort()).toEqual([...bodies].sort());
    expect(tab.api().entries.map((e) => noteState(e).label)).toEqual(bodies.map(() => 'SAVED'));
    expect(drafts()).toEqual([]);
  });

  it('biso-notes-AC10 a 409 while saving shows both texts and overwrites nothing', async () => {
    createNote({ id: ID, body: 'first' });
    const tab = await load();
    await patch(ID, 'their text', 1);
    tab.api().open(ID);
    tab.api().setText(ID, 'my text');
    await wait(25_000);
    expect(tab.only()).toMatchObject({ text: 'my text', problem: { kind: 'conflict' }, saved: { body: 'their text' } });
    expect(await notes()).toMatchObject([{ body: 'their text', revision: 2 }]);
  });

  it.each([
    ['saveAsNew', ['lost draft']],
    ['discard', []],
  ] as const)('biso-notes-AC10 a draft of a deleted note: %s', async (choice, bodies) => {
    storage[DRAFT_PREFIX + ID] = JSON.stringify({ body: 'lost draft', base: 1, item: null });
    const tab = await load();
    await wait(25_000);
    expect(writes()).toEqual([]);
    expect(tab.only().problem?.kind).toBe('deleted');
    tab.api()[choice](ID);
    await wait(2000);
    expect((await notes()).map((n) => n.body)).toEqual([...bodies]);
    expect(tab.api().entries.map((e) => e.text)).toEqual([...bodies]);
    expect(drafts()).toEqual([]);
  });

  it('biso-notes-AC11 deleting removes the note and its draft, also during a running save', async () => {
    const tab = await load();
    tab.api().addNote(null);
    const { id } = tab.only();
    tab.api().setText(id, 'short lived');
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    await wait(1000);
    expect(await notes()).toHaveLength(1); // stored, but the answer is still on its way
    tab.api().deleteNote(id);
    await wait(100);
    release();
    await wait(25_000);
    await tab.refresh();
    expect(await notes()).toEqual([]);
    expect(tab.api().entries).toEqual([]);
    expect(drafts()).toEqual([]);
  });

  it('biso-notes-AC12 a search never hides the note being written', async () => {
    createNote({ id: ID, body: 'citrix gateway' });
    const tab = await load();
    tab.api().setQuery('citrix');
    tab.api().open(ID);
    tab.api().setText(ID, 'citrix gateway, patched');
    expect(tab.api().query).toBe('citrix');
    tab.api().setText(ID, 'gateway, patched');
    expect(tab.api().query).toBe('');
    tab.api().setQuery('citrix');
    tab.api().addNote(null);
    expect(tab.api().query).toBe('');
  });

  it('biso-notes-AC11 a failed delete keeps the note and reports it', async () => {
    createNote({ id: ID, body: 'keep me' });
    const tab = await load();
    server = 'down';
    tab.api().deleteNote(ID);
    await wait(100);
    expect(tab.only().text).toBe('keep me');
    expect(tab.messages).toHaveLength(1);
  });

  it('biso-notes-AC11 deleting a conflicted note whose first save got no answer deletes it on the server', async () => {
    const first = await load();
    first.api().addNote(null);
    const { id } = first.only();
    server = 'lost';
    first.api().setText(id, 'arrived');
    await wait(1200);
    first.api().setText(id, 'arrived, then typed on');
    await wait(100);
    first.close(); // reload before any answer got through

    server = 'up';
    const second = await load();
    await wait(100);
    expect(await notes()).toMatchObject([{ id, body: 'arrived' }]);
    second.api().deleteNote(id);
    await wait(25_000);
    await second.refresh();
    expect(await notes()).toEqual([]);
    expect(second.api().entries).toEqual([]);
  });

  it('biso-notes-AC11 tasks and suggestions: add, accept, dismiss, tick and delete', async () => {
    await withoutMonthlyCheck();
    brief([action('take me'), action('not me')]);
    const tab = await load();
    expect(tab.api().suggestions.map((s) => s.action)).toEqual(['take me', 'not me']);
    tab.api().acceptSuggestion(tab.api().suggestions[0]);
    await wait(10);
    tab.api().dismissSuggestion(tab.api().suggestions[0]);
    await wait(10);
    expect(tab.api().suggestions).toEqual([]);
    tab.api().setNewTask('my own');
    tab.api().addTask();
    await wait(10);
    expect(tab.api().newTask).toBe('');
    expect(tab.api().tasks.map((t) => t.text)).toEqual(['my own', 'take me']);
    tab.api().setDone(tab.api().tasks[0].id, true);
    await wait(10);
    expect(tab.api().tasks.find((t) => t.text === 'my own')!.done).toBe(true);
    tab.api().deleteTask(tab.api().tasks[0].id);
    await wait(10);
    expect((await taskList()).tasks).toHaveLength(1);

    server = 'down';
    tab.api().setNewTask('kept');
    tab.api().addTask();
    await wait(10);
    expect(tab.api().newTask).toBe('kept');
    expect(tab.messages).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- AC11: screen

describe('notes screen', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const data = {
    entries: [
      entry({ saved: note({ body: hostile, item_id: 'ITEM-1', item_title: 'T', available: true }), text: hostile, item: { id: 'ITEM-1', title: 'T' } }),
    ],
    tasks: [task({ text: '<script>alert(2)</script>', owner: 'Ann', timeline: 'Friday', related_ids: ['REL-1'] })],
    suggestions: [action('**bold** <b>suggestion</b>')],
  };

  const expectAllParts = (html: string) => {
    for (const part of ['SUGGESTED', 'MY TASKS', 'NOTES', 'ITEM-1', 'REL-1', 'Ann', 'Friday']) expect(html).toContain(part);
    expect(html).toMatch(/aria-label="Accept /);
    expect(html).toMatch(/aria-label="Dismiss /);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*aria-label="Done: /);
    expect(html).toMatch(/aria-label="Delete task /);
    expect(html).toMatch(/aria-label="New task"/);
    expect(html).not.toMatch(/<img|<script|<b>/);
    expect(html).toContain('&lt;img');
    expect(html).toContain('**bold**');
    expectNoNestedButtons(html);
  };

  const paneProps = {
    brief: {
      headline: 'h', executive_summary: 's', threat_level: 'ELEVATED', provider: 'deterministic', model_label: 'm',
      generated_at: AT, top_actions: [], board_talking_points: [], regulatory_alerts: [], watch_items: [],
    } as never,
    sectorName: 'S', mustRead: [], isMaximized: false, onToggleMaximize: () => {},
    onOpenImportModal: () => {}, onInspectId: () => {},
  };

  it('biso-notes-AC11 the panel and the NOTES tab show the same parts as plain text', () => {
    expectAllParts(withNotes(data, React.createElement(NotesPanel, { open: true, onClose: () => {}, onInspectId: () => {} })));
    for (const isMaximized of [false, true]) {
      expectAllParts(withNotes(data, React.createElement(BisoBriefPane, { ...paneProps, isMaximized, initialTab: 'NOTES' })));
    }
    expect(withNotes(data, React.createElement(NotesPanel, { open: false, onClose: () => {}, onInspectId: () => {} }))).toBe('');
  });

  it('biso-notes-AC11 a note is one line that expands into the editor', () => {
    const view = React.createElement(NotesView, { onInspectId: () => {} });
    const closed = withNotes(data, view);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain('aria-label="Note text"');
    const open = withNotes({ ...data, openId: ID }, view);
    expect(open).toContain('aria-expanded="true"');
    expect(open).toMatch(/<textarea[^>]*aria-label="Note text"/);
    expect(open).not.toMatch(/maxlength/i);
  });

  it('biso-notes-AC11 F9 and the NOTES button toggle the panel, which stays open across views', () => {
    let onKey: (e: Doc) => void = () => {};
    vi.useFakeTimers();
    vi.stubGlobal('window', { addEventListener: (_: string, f: typeof onKey) => (onKey = f), removeEventListener: () => {} });
    const initialData = buildDashboardPayload();
    const slots: unknown[] = [];
    const render = () => {
      Object.assign(hooks, { slots, index: 0, active: true, effects: [] });
      try {
        return elements(TerminalWorkspace({ initialData }));
      } finally {
        hooks.active = false;
      }
    };
    const press = (key: string, repeat = false) => {
      render();
      for (const effect of hooks.effects) {
        if (String(effect).includes('keydown')) effect();
      }
      onKey({ key, repeat, target: { tagName: 'TEXTAREA' }, preventDefault: () => {} });
    };
    const panel = () => render().find((e) => e.type === NotesPanel)!.props;
    const bar = () => render().find((e) => e.type === TopCommandBar)!.props;

    expect(panel().open).toBe(false);
    press('F9');
    expect(panel().open).toBe(true);
    for (const key of ['F2', 'F3', 'F4', 'F1', 'Escape']) {
      press(key);
      expect([key, panel().open]).toEqual([key, true]);
    }
    press('F9');
    expect(panel().open).toBe(false);
    bar().onToggleNotes();
    expect(panel().open).toBe(true);
    // One provider holds the panel and every view of pane 01.
    const provider = render().find((e) => e.type === NotesProvider)!;
    expect(elements(provider).some((e) => e.type === NotesPanel)).toBe(true);
    expect(elements(provider).some((e) => e.type === BisoBriefPane)).toBe(true);
    bar().onSelectView('BRIEF');
    expect(elements(render().find((e) => e.type === NotesProvider)!).some((e) => e.type === BisoBriefPane)).toBe(true);
    bar().onToggleNotes();
    expect(panel().open).toBe(false);
    // The bar itself has the button, labelled for F9.
    const html = withNotes({}, React.createElement(TopCommandBar, bar() as never));
    expect(html).toMatch(/<button[^>]*>(?:(?!<\/button>).)*NOTES/);

  });

  it('biso-notes-AC11 Escape inside the panel closes only the panel', () => {
    let closed = 0;
    const render = mount(NotesPanel, { open: true, onClose: () => closed++, onInspectId: () => {} });
    const aside = render().find((e) => e.type === 'aside')!;
    const stop = vi.fn();
    aside.props.onKeyDown({ key: 'a', preventDefault: () => {}, stopPropagation: stop });
    expect([closed, stop.mock.calls.length]).toEqual([0, 0]);
    aside.props.onKeyDown({ key: 'Escape', preventDefault: () => {}, stopPropagation: stop });
    expect([closed, stop.mock.calls.length]).toEqual([1, 1]);
  });

  it.each([true, false])('biso-notes-AC11 deleting a note or task asks first (answer %s)', (answer) => {
    const confirm = vi.fn(() => answer);
    vi.stubGlobal('window', { confirm });
    const deleted: string[] = [];
    const api = { ...NOOP_API, ...data, deleteNote: (id: string) => void deleted.push(id), deleteTask: (id: string) => void deleted.push(id) };
    const editor = mount(NoteEditor, { entry: data.entries[0] }, () => api)();
    editor.find((e) => e.type === 'button' && e.props['aria-label'] === 'Delete note')!.props.onClick();
    const view = mount(NotesView, { onInspectId: () => {} }, () => api)();
    view.find((e) => e.type === 'button' && String(e.props['aria-label']).startsWith('Delete task'))!.props.onClick();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(deleted).toEqual(answer ? [ID, 't1'] : []);
  });

  it('biso-notes-AC11 the inspector and the rows mark items with notes and take new ones', () => {
    seed(
      raw('WITH', { title: 'Has one' }),
      raw('WITHOUT'),
      raw('CVE-2026-1', { item_type: 'cve', cve_id: 'CVE-2026-1' })
    );
    const payload = buildDashboardPayload();
    const all = [...payload.wire, ...payload.vulns];
    const entries = ['WITH', 'CVE-2026-1'].map((id, i) => {
      const body = `body of ${id}`;
      const saved = note({ id: `${i}`, body, item_id: id, item_title: id, available: true });
      return entry({ id: `${i}`, saved, text: body, item: { id, title: id } });
    });
    const noop = () => {};
    const base = { isMaximized: false, onToggleMaximize: noop, onSelectItem: noop, selectedId: null };
    const inspector = (id: string) =>
      React.createElement(IntelInspectorDrawer, { item: all.find((i) => i.id === id)!, sectorCode: 'X', onClose: noop });
    const wire = React.createElement(NewsWirePane, {
      ...base, wire: payload.wire, advisories: [], research: [], researchPublishers: [],
      onInspectId: noop, sectorCode: 'X', initialFilter: 'ALL',
    });
    const vuln = React.createElement(VulnMonitorPane, {
      ...base, vulns: payload.vulns, advisories: [], externalFilterPreset: null,
    });
    for (const [view, marks] of [[wire, 1], [vuln, 1], [inspector('WITHOUT'), 0]] as const) {
      const html = withNotes({ entries }, view);
      expect(html.match(/aria-label="Has notes"/g)?.length ?? 0).toBe(marks);
      expectNoNestedButtons(html);
    }
    const own = withNotes({ entries }, inspector('WITH'));
    expect(own).toContain('aria-label="Has notes"');
    expect(own).toContain('body of WITH');
    expect(own).not.toContain('body of CVE-2026-1');
    expect(own).toContain('ADD NOTE');
  });
});

// ---------------------------------------------------------------- AC12

describe('search and export', () => {
  const make = (id: string, text: string, item: [string, string] | null = null) =>
    entry({ id, text, item: item && { id: item[0], title: item[1] } });
  const all = [
    make('body', 'patch CiTrIx now'),
    make('itemid', 'x', ['CITRIX-1', 'y']),
    make('title', 'x', ['A', 'Citrix flaw']),
    make('dot', 'glob .* used'),
    make('pct', '100% sure'),
    make('none', 'other'),
  ];

  it.each([
    ['citrix', ['body', 'itemid', 'title']],
    ['CITRIX', ['body', 'itemid', 'title']],
    ['.*', ['dot']],
    ['%', ['pct']],
    ['(', []],
    ['absent', []],
    ['', all.map((e) => e.id)],
  ])('biso-notes-AC12 search "%s"', (query, ids) => {
    expect(filterNotes(all, query).map((e) => e.id)).toEqual(ids);
  });

  it('biso-notes-AC12 says when nothing matches', () => {
    const view = React.createElement(NotesView, { onInspectId: () => {} });
    expect(withNotes({ entries: all, query: 'absent' }, view)).toContain('No notes match');
    expect(withNotes({ entries: all, query: 'citrix' }, view)).not.toContain('No notes match');
  });

  /** What a Markdown viewer shows for one escaped line. */
  const shown = (line: string) => line.replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/&nbsp;/g, ' ');

  it.each([
    '# not a heading',
    '**bold** _it_ `code` ~~no~~',
    '[link](javascript:alert(1)) ![img](x)',
    '<img src=x onerror=alert(1)><script>alert(2)</script>',
    '1. one\n- two\n+ three\n> quote\n---\n===',
    '| a | b |\n|---|---|',
    '    indented  code   spaces',
    'a &amp; &#60; &lt; b',
    'back\\slash at end\\',
    '```\nfence\n```',
    'first\r\nsecond\rthird\n\nfifth',
  ])('biso-notes-AC12 escapes %j so it shows as typed', (body) => {
    const md = exportNotesMarkdown([note({ body })], []);
    const lines = body.split(/\r\n|\r|\n/);
    const out = md.split('\n## Tasks')[0].split('\n').slice(6).filter((l, i, a) => i < a.length - 1);
    expect(out.map((l) => shown(l.replace(/(?<!\\)((?:\\\\)*)\\$/, '$1')))).toEqual(
      lines.map((l) => (l === '' ? ' ' : l))
    );
    // Nothing is left that a viewer could read as markup.
    for (const line of out) {
      const bare = line.replace(/\\[!-/:-@[-`{-~]/g, '').replace(/&nbsp;/g, '').replace(/\\$/, '');
      expect(bare).not.toMatch(/[!-/:-@[-`{-~]/);
      expect(line).not.toMatch(/^[ \t]| {2}|\t/);
    }
  });

  it('biso-notes-AC12 lists all notes and tasks with their details', () => {
    const md = exportNotesMarkdown(
      [
        note({ body: 'free', updated_at: '2026-12-20T10:00:00.000Z' }),
        note({ id: 'n2', body: 'linked', item_id: 'ITEM-1', item_title: '<i>T</i>', available: false }),
      ],
      [
        task({ text: 'open one', owner: '*Ann*', timeline: 'Friday', related_ids: ['R-1', 'R-2'] }),
        task({ id: 't2', text: 'done one', done: true, done_at: AT, owner: '<b>', priority: 'P0' }),
      ]
    );
    for (const part of [
      '### 2026-12-20', 'free', 'linked', 'Item: ITEM\\-1', '\\<i\\>T\\<\\/i\\>',
      '### Open', '### Done', 'open one', 'done one', 'Owner: \\*Ann\\*', 'Timeline: Friday',
      'Related: R\\-1\\, R\\-2', 'Owner: \\<b\\>',
    ]) {
      expect(md).toContain(part);
    }
    expect(md).not.toMatch(/(?<!\\)<(i|b)>/);
  });

  it('biso-notes-AC12 the export button downloads everything, whatever the search says', async () => {
    let blob: Blob | undefined;
    const link = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => link });
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => ((blob = b as Blob), 'blob:x'));
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const api = {
      ...NOOP_API,
      query: 'alpha',
      entries: [
        entry({ id: 'a', saved: note({ id: 'a', body: 'alpha' }), text: 'alpha' }),
        entry({ id: 'b', saved: note({ id: 'b', body: 'beta' }), text: 'beta unsaved words' }),
        entry({ id: 'c', saved: null, base: 0, text: 'never saved' }),
      ],
      tasks: [task({ text: 'gamma' })],
    };
    mount(NotesView, { onInspectId: () => {} }, () => api)()
      .find((e) => e.type === 'button' && textOf(e) === 'EXPORT')!
      .props.onClick();
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.download).toMatch(/\.md$/);
    const md = await blob!.text();
    for (const part of ['alpha', 'beta', 'gamma']) expect(md).toContain(part);
    for (const part of ['unsaved words', 'never saved']) expect(md).not.toContain(part);
  });
});
