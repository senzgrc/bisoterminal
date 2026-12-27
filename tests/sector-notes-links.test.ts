import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as sectorPost } from '@/app/api/sector/route';
import { NotesContext, type NotesApi } from '@/components/terminal/NotesProvider';
import { filterTasks } from '@/components/terminal/notes-logic';
import { NotesView } from '@/components/terminal/NotesView';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { TopCommandBar } from '@/components/terminal/TopCommandBar';
import { clearSectorConfigCache, loadSectorConfig } from '@/lib/config/sector-loader';
import { getDb } from '@/lib/db/client';
import { addManualTask, acceptAction, ARCHIVE_LIMIT, handledKeys, listTasks, setTaskDone } from '@/lib/db/tasks';
import { runSync } from '@/lib/ingest/orchestrator';
import type { Task } from '@/lib/types';
import { app, closeDb, openDb, tick } from './search-suggestions.helpers';

vi.mock('react', async (importOriginal) =>
  (await import('./search-suggestions.react')).patchReact(await importOriginal())
);

let file = '';
beforeEach(() => {
  openDb();
  // A copy: the real settings file is never written.
  file = path.join(process.env.DATA_DIR!, 'sector.yaml');
  fs.copyFileSync('sector.config.yaml', file);
  vi.stubEnv('SECTOR_CONFIG_PATH', file);
  clearSectorConfigCache();
});
afterEach(() => {
  closeDb();
  clearSectorConfigCache();
});

const choose = (body?: string) =>
  sectorPost(new NextRequest('http://localhost/api/sector', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }));
const active = () => loadSectorConfig().activeSectorKey;
const setFile = (key: string) =>
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^active_sector: .*/m, `active_sector: ${key}`));

describe('choosing a sector', () => {
  it('makes the sector active for every reader, also after a restart, and leaves the file alone', async () => {
    const before = fs.readFileSync(file, 'utf8');
    expect(active()).toBe('financial-pc-insurance');
    const res = await choose('{"sector":"healthcare"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, active_sector: 'healthcare', short_code: 'HLTH' });
    expect(active()).toBe('healthcare');
    clearSectorConfigCache();
    expect(active()).toBe('healthcare');
    // Reload without a body keeps the choice.
    expect(await (await choose()).json()).toMatchObject({ active_sector: 'healthcare' });
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('a later change in the file counts again', async () => {
    await choose('{"sector":"healthcare"}');
    setFile('energy-ot');
    clearSectorConfigCache();
    expect(active()).toBe('energy-ot');
  });

  it('falls back to the file when the choice is unreadable or no longer exists', () => {
    const put = getDb().prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)');
    for (const value of ['{', '5', '{"key":"gone","file":"financial-pc-insurance"}']) {
      put.run('chosen_sector', value);
      clearSectorConfigCache();
      expect(active(), value).toBe('financial-pc-insurance');
    }
  });

  it.each(['{"sector":"nope"}', '{"sector":"__proto__"}', '{"sector":5}', '{}', 'null', '{'])('refuses %s and changes nothing', async (body) => {
    const res = await choose(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'That sector does not exist' });
    expect(active()).toBe('financial-pc-insurance');
  });

  it('a running sync of the old sector does not count as the sync of the new one', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network in tests')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const old = runSync('dark');
    const same = runSync('dark');
    await choose('{"sector":"healthcare"}');
    const next = runSync('dark');
    const codes = (await Promise.all([old, same, next])).map((s) => s.sector_code);
    expect(codes[2]).toBe('HLTH');
    expect(await same).toBe(await old);
    expect(await next).not.toBe(await old);
  }, 30_000);

  it('a press sends the sector, shows its data and then starts a sync', async () => {
    const a = app();
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json(url === '/api/dashboard' ? a.props(TopCommandBar)!.data : { ok: true, sources: [] });
    });
    a.props(SectorRadarPane)!.onSelectSector('healthcare');
    for (let i = 0; i < 5; i++) await tick();
    expect(calls.slice(0, 3)).toEqual([
      { url: '/api/sector', body: { sector: 'healthcare' } },
      { url: '/api/dashboard', body: undefined },
      { url: '/api/sync', body: { scope: 'all' } },
    ]);
  });

  it('a refused choice starts no sync', async () => {
    const a = app();
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return Response.json({ error: 'That sector does not exist' }, { status: 400 });
    });
    a.props(SectorRadarPane)!.onSelectSector('gone');
    for (let i = 0; i < 5; i++) await tick();
    expect(urls).toEqual(['/api/sector']);
  });

  it('the sectors are buttons, and are blocked during a sync', () => {
    const a = app();
    const pane = (syncing: boolean) =>
      renderToStaticMarkup(React.createElement(SectorRadarPane, { ...a.props(SectorRadarPane)!, activeTab: 'CONFIG', syncing } as never));
    const buttons = (html: string) => html.match(/<button[^>]*aria-pressed="(?:true|false)"[^>]*title[^>]*>/g) ?? [];
    expect(buttons(pane(false))).toHaveLength(5);
    expect(buttons(pane(false)).filter((b) => b.includes('aria-pressed="true"'))).toHaveLength(1);
    expect(buttons(pane(false)).some((b) => b.includes('disabled=""'))).toBe(false);
    expect(buttons(pane(true)).every((b) => b.includes('disabled=""'))).toBe(true);
  });
});

describe('task archive', () => {
  it('keeps the 50 tasks finished last; an accepted suggestion that goes is not suggested again', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T00:00:00Z') });
    const action = { priority: 'P1' as const, action: 'from a suggestion', owner: 'o', timeline: 't', related_ids: [] };
    acceptAction(action);
    for (let i = 0; i < ARCHIVE_LIMIT + 1; i++) addManualTask({ text: `task ${i}` });
    addManualTask({ text: 'still open' });
    const open = listTasks([]).tasks.filter((t) => t.text !== 'still open').reverse();
    for (const task of open) {
      vi.advanceTimersByTime(1000);
      setTaskDone(task.id, true);
    }
    const { tasks, suggestions } = listTasks([action]);
    const done = tasks.filter((t) => t.done);
    expect(done).toHaveLength(50);
    expect(done[0].text).toBe('task 50');
    expect(done.at(-1)!.text).toBe('task 1');
    expect(tasks.filter((t) => !t.done).map((t) => t.text)).toEqual(['still open']);
    expect(suggestions).toEqual([]);
    expect(handledKeys().has('from a suggestion')).toBe(true);
  });
});

describe('notes screen', () => {
  const task = (over: Partial<Task>): Task => ({
    id: 'x', text: 't', priority: null, owner: null, timeline: null, related_ids: null, done: false,
    created_at: '2026-12-01T00:00:00Z', done_at: null, ...over,
  });
  const noop = () => {};
  const base = {
    entries: [], suggestions: [], openId: null, query: '', newTask: '', setQuery: noop, setNewTask: noop, open: noop, addNote: noop,
    setText: noop, deleteNote: noop, keepSaved: noop, replaceWithDraft: noop, saveAsNew: noop, discard: noop, addTask: noop,
    acceptSuggestion: noop, dismissSuggestion: noop, setDone: noop, deleteTask: noop,
    tasks: [task({ id: '1', text: 'Patch Citrix' }), task({ id: '2', text: 'Call the bank', owner: 'Ann', done: true })],
  } satisfies NotesApi;
  const draw = (over: Partial<NotesApi> = {}) =>
    renderToStaticMarkup(
      React.createElement(NotesContext.Provider, { value: { ...base, ...over } }, React.createElement(NotesView, { onInspectId: noop }))
    );

  it('shows search, suggestions, tasks, archive, quick note and notes in that order', () => {
    const html = draw();
    const places = ['aria-label="Search notes and tasks"', '>SUGGESTED<', '>MY TASKS<', 'Patch Citrix', '>TASK ARCHIVE (1)<', 'Call the bank', '>QUICK NOTE<', 'aria-label="Quick note"', '>NOTES<'].map((part) => html.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(html).toContain('0 of 1,000 characters');
  });

  it('the search also finds tasks, and opens the archive for a match there', () => {
    expect(draw()).not.toMatch(/<details[^>]*open=""/);
    const html = draw({ query: 'ann' });
    expect(html).toMatch(/<details[^>]*open=""[^>]*><summary[^>]*>TASK ARCHIVE/);
    expect(html).toContain('Call the bank');
    expect(html).not.toContain('Patch Citrix');
    expect(filterTasks([{ owner: null, related_ids: ['CVE-2026-1'] }], 'cve-2026', () => '')).toHaveLength(1);
  });
});

describe('links', () => {
  it('the top bar links to the website and the docs, in a new tab without access to this one', () => {
    const html = renderToStaticMarkup(React.createElement(TopCommandBar, app().props(TopCommandBar) as never));
    for (const [url, label] of [['https://bisoterminal.pages.dev/', 'WEBSITE'], ['https://bisoterminal.pages.dev/docs/', 'DOCS']]) {
      const link = html.match(new RegExp(`<a [^>]*href="${url}"[^>]*>${label}</a>`))?.[0] ?? '';
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener noreferrer"');
    }
  });
});
