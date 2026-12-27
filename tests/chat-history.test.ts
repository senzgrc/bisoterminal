import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { GET as PROMPT } from '@/app/api/brief/prompt/route';
import { DELETE, GET as HISTORY } from '@/app/api/chat/history/route';
import { POST } from '@/app/api/chat/route';
import { POST as SEARCH } from '@/app/api/search/route';
import { AskPanel } from '@/components/terminal/AskPanel';
import { ChatTab } from '@/components/terminal/ChatTab';
import { API_NOTICE } from '@/components/terminal/chat-logic';
import { initialChatState } from '@/components/terminal/chat-store';
import { ChatContext, type ChatApi } from '@/components/terminal/useChat';
import { buildFallbackMemoPrompt, buildSingleItemMemoPrompt } from '@/lib/brief/prompt-builder';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { saveTurn, startConversation } from '@/lib/db/chat-history';
import { createDatabase, getDb, resetSingletonDbForTests, resolveDbPath } from '@/lib/db/client';
import { getAllIntelItems, upsertIntelItems } from '@/lib/db/repository';
import { runSync } from '@/lib/ingest/orchestrator';
import { middleware } from '@/middleware';
import { browser, insert, request, rows, storedQuestions, storedTurn, uuid, type Doc } from './chat-history.helpers';
import * as fresh from './fresh-data.helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
// The fake client replaces only the Claude client; routes, engine and database are real.
const fake = vi.hoisted(() => ({
  calls: [] as any[],
  keys: [] as string[],
  reply: null as null | ((params: any) => unknown),
}));
vi.mock('@/lib/chat/client', () => ({
  createChatClient: (key: string) => {
    fake.keys.push(key);
    return {
      messages: {
        create: async (params: any) => {
          fake.calls.push(structuredClone(params));
          return fake.reply!(params);
        },
      },
    };
  },
}));

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-6';
const DAY = 86_400_000;

const message = (text = 'Fine.', stop_reason = 'end_turn') => ({
  content: [{ type: 'text', text }],
  stop_reason,
  usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 },
});
/** Claude answers only when released. */
function slowClaude() {
  let release!: (m?: unknown) => void;
  fake.reply = () => new Promise((r) => (release = (m = message('LATE')) => r(m)));
  const called = () => vi.waitFor(() => expect(fake.calls.length).toBeGreaterThan(0));
  return { release: (m?: unknown) => release(m), called };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-history-'));
  vi.stubEnv('DATA_DIR', path.join(dir, 'data'));
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-history');
  for (const name of ['CHAT_MODEL_SIMPLE', 'CHAT_MODEL_ANALYSIS', 'CHAT_BUDGET_USD']) vi.stubEnv(name, '');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  resetSingletonDbForTests();
  fake.calls.length = 0;
  fake.keys.length = 0;
  fake.reply = () => message();
});
afterEach(() => {
  resetSingletonDbForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

const spent = () =>
  Number(getDb().prepare("SELECT value FROM app_meta WHERE key = 'chat_spent_micros'").get()?.value ?? 0);
const read = async (res: Response) => ({ status: res.status, body: (await res.json()) as Doc });
const open = async (id: string) => read(await HISTORY(request(`/api/chat/history?id=${id}`)));
const remove = async (body: unknown) => read(await DELETE(request('/api/chat/history', 'DELETE', body)));
const post = async (body: unknown) => read(await POST(request('/api/chat', 'POST', body)));

const chatHtml = (value: ChatApi, el: React.ReactElement) =>
  renderToStaticMarkup(React.createElement(ChatContext.Provider, { value }, el));
const tabHtml = (value: ChatApi) =>
  chatHtml(value, React.createElement(ChatTab, { refreshKey: 1, onInspectId: () => {} }));

function seed(id: string, title: string) {
  const config = loadSectorConfig();
  const at = new Date(Date.now() - DAY).toISOString();
  upsertIntelItems(
    [{ id, item_type: 'news', source_id: 't', source_name: 'T', title, summary: '', url: 'https://example.com/a', published_at: at, updated_at: at }],
    config.profile,
    config.configHash
  );
}

// ---------------------------------------------------------------- the table

describe('the new table', () => {
  it('chat-history-AC2 is created in an existing database, which keeps its data', async () => {
    getDb().exec("DROP TABLE chat_conversations; INSERT INTO app_meta VALUES ('old', 'kept')");
    resetSingletonDbForTests();
    const b = browser();
    await b.ask('top news');
    expect(await b.list()).toHaveLength(1);
    expect(getDb().prepare("SELECT value FROM app_meta WHERE key = 'old'").get()!.value).toBe('kept');
  });

  it('chat-history-AC8 chat-history-AC9 two connections add to one row and do not revive a deleted one', () => {
    getDb();
    const a = createDatabase(resolveDbPath());
    const b = createDatabase(resolveDbPath());
    try {
      startConversation(uuid(1), 'LOCAL', a);
      expect(saveTurn(uuid(1), storedTurn('one'), false, a)).toEqual({ ok: true, position: 1 });
      expect(saveTurn(uuid(1), storedTurn('two', 'API'), false, b)).toEqual({ ok: true, position: 2 });
      expect(saveTurn(uuid(1), storedTurn('three'), false, a)).toEqual({ ok: true, position: 3 });
      expect(storedQuestions()).toEqual([['one', 'two', 'three']]);
      expect(rows()[0].engine).toBe('BOTH');
      b.prepare('DELETE FROM chat_conversations').run();
      expect(saveTurn(uuid(1), storedTurn('late'), false, a)).toEqual({ ok: false, reason: 'GONE' });
      expect(rows()).toEqual([]);
    } finally {
      a.close();
      b.close();
    }
  });
});

// ---------------------------------------------------------------- AC1-AC3

describe('list, save and open', () => {
  it('chat-history-AC1 lists newest activity first with first question, time, engine and turns', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 20, 10) });
    const b = browser();
    expect(await b.list()).toEqual([]);
    await b.ask('first of A');
    b.chat.newConversation();
    vi.setSystemTime(Date.UTC(2026, 11, 21, 10));
    await b.ask('first of B', 'API');
    b.chat.newConversation();
    vi.setSystemTime(Date.UTC(2026, 11, 22, 10));
    await b.ask('first of C');
    await b.ask('second of C', 'API');
    const listed = await b.list();
    expect(listed.map((c) => [c.first_question, c.engine, c.turn_count, c.updated_at])).toEqual([
      ['first of C', 'BOTH', 2, '2026-12-22T10:00:00.000Z'],
      ['first of B', 'API', 1, '2026-12-21T10:00:00.000Z'],
      ['first of A', 'LOCAL', 1, '2026-12-20T10:00:00.000Z'],
    ]);
    expect(listed[0]).not.toHaveProperty('turns_json');
    // Continuing the oldest puts it first.
    vi.setSystemTime(Date.UTC(2026, 11, 23, 10));
    expect(await b.chat.openConversation(listed[2].id)).toBeNull();
    await b.ask('again in A');
    expect((await b.list())[0]).toMatchObject({ first_question: 'first of A', turn_count: 2 });
  });

  it('chat-history-AC1 both places have HISTORY, and a list that cannot be read leaves the chat working', async () => {
    const value: ChatApi = { state: initialChatState, chat: browser().chat };
    expect(tabHtml(value)).toContain('>HISTORY</button>');
    const panel = chatHtml(
      value,
      React.createElement(AskPanel, { open: true, onClose: () => {}, onInspectId: () => {}, refreshKey: 1 })
    );
    expect(panel).toContain('>HISTORY</button>');

    const b = browser();
    getDb().exec('ALTER TABLE chat_conversations RENAME TO broken');
    expect(await b.chat.listHistory()).toEqual({ error: 'The history could not be read' });
    await b.ask('top news');
    expect(b.state().turns[0].answer).toBeDefined();
    expect(b.state().turns[0].notSaved).toBe('The history could not be written');
  });

  it('chat-history-AC2 saves each answer by itself, with INCOMPLETE, through reload and restart', async () => {
    const storage = { setItem: vi.fn(), getItem: vi.fn(() => null), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    const b = browser();
    await b.ask('local one');
    fake.reply = () => message('Cut', 'max_tokens');
    await b.ask('cut off', 'API');
    fake.reply = () => {
      throw new Error('boom');
    };
    await b.ask('failed one', 'API');
    expect(b.state().turns[2].error).toBeTruthy();
    b.chat.setDraft('UNSENT-DRAFT-PHRASE');
    expect(b.questions()).toHaveLength(3);
    expect(b.sent.every((s) => s.url === '/api/chat')).toBe(true);

    resetSingletonDbForTests();
    const reloaded = browser();
    const [entry] = await reloaded.list();
    await reloaded.chat.openConversation(entry.id);
    expect(reloaded.shown()).toEqual(['local one', 'cut off']);
    expect(reloaded.state().turns[1].answer!.incomplete).toBeTruthy();
    expect(reloaded.state().draft).toBe('');
    expect(JSON.stringify(rows())).not.toMatch(/UNSENT-DRAFT-PHRASE|failed one/);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('chat-history-AC2 a conversation with only failures is not listed', async () => {
    fake.reply = () => {
      throw new Error('boom');
    };
    const b = browser();
    await b.ask('fails once', 'API');
    await b.ask('fails twice', 'API');
    expect(b.state().turns).toHaveLength(2);
    expect(await b.list()).toEqual([]);
    expect((await open(b.questions()[0].body!.conversation.id)).status).toBe(404);
    // A later success is saved as the first turn.
    fake.reply = () => message();
    await b.ask('works', 'API');
    expect(await b.list()).toMatchObject([{ first_question: 'works', turn_count: 1 }]);
  });

  it('chat-history-AC3 shows the same turns, links, model, cost and marks, then LOCAL and AUTO', async () => {
    seed('F-1', 'Fortinet flaw');
    const a = browser();
    await a.ask('Fortinet news');
    fake.reply = () => message('See [F-1] now', 'max_tokens');
    a.chat.setChoice('SONNET');
    await a.ask('second', 'API');
    const original = a.state().turns;
    expect(original[1].answer).toMatchObject({ model: SONNET, ids: ['F-1'] });

    const b = browser();
    const [entry] = await b.list();
    b.chat.setEngine('API');
    b.chat.setChoice('HAIKU');
    b.chat.setDraft('not sent yet');
    expect(await b.chat.openConversation(entry.id)).toBeNull();
    expect(b.state().turns).toEqual(JSON.parse(JSON.stringify(original)));
    expect(b.state()).toMatchObject({ engine: 'LOCAL', choice: 'AUTO', draft: 'not sent yet' });
    const value: ChatApi = { state: b.state(), chat: b.chat };
    const html = tabHtml(value);
    expect(html.indexOf('Fortinet news')).toBeLessThan(html.indexOf('second'));
    expect(html).toContain('>F-1</button>');
    expect(html).toContain(original[1].answer!.incomplete!);
    expect(html).toContain(SONNET);
    expect(html).toContain(`$${original[1].answer!.cost_usd!.toFixed(6)}`);
  });

  it.each([
    ['gone', (id: string) => getDb().prepare('DELETE FROM chat_conversations WHERE id = ?').run(id), /no longer exists/],
    ['not JSON', (id: string) => getDb().prepare("UPDATE chat_conversations SET turns_json = '{oops' WHERE id = ?").run(id), /could not be read/],
    ['wrong shape', (id: string) => getDb().prepare(`UPDATE chat_conversations SET turns_json = '[{"question":1}]' WHERE id = ?`).run(id), /could not be read/],
  ])('chat-history-AC3 %s: a message, the current conversation stays, others open', async (_n, damage, text) => {
    insert(uuid(1), 1000);
    insert(uuid(2), 2000);
    const b = browser();
    await b.ask('current');
    damage(uuid(1));
    expect(await b.chat.openConversation(uuid(1))).toMatch(text);
    expect(b.shown()).toEqual(['current']);
    expect((await b.list()).map((c) => c.id)).toContain(uuid(2));
    expect(await b.chat.openConversation(uuid(2))).toBeNull();
    expect(b.shown()).toEqual([`Q ${uuid(2)}`]);
  });
});

// ---------------------------------------------------------------- AC4-AC6

describe('nothing is sent or spent by history', () => {
  it.each(['ACTIVE', 'STOPPED', 'UNAVAILABLE'])('chat-history-AC4 with the API %s', async (apiState) => {
    const a = browser();
    a.chat.setChoice('SONNET');
    await a.ask('why though', 'API');
    if (apiState === 'STOPPED') await a.chat.control('stop');
    if (apiState === 'UNAVAILABLE') vi.stubEnv('ANTHROPIC_API_KEY', '');
    const before = spent();
    expect(before).toBeGreaterThan(0);
    fake.calls.length = 0;
    fake.keys.length = 0;

    const b = browser();
    await b.chat.refresh();
    expect(b.state().status!.api.state).toBe(apiState);
    expect(b.sent.map((s) => s.url)).toEqual(['/api/chat']); // no history read on load
    const [entry] = await b.list();
    for (const engine of ['LOCAL', 'API'] as const) {
      b.chat.setEngine(engine);
      await b.chat.openConversation(entry.id);
      b.chat.newConversation();
    }
    await b.chat.openConversation(entry.id);
    await b.chat.removeHistory(entry.id);
    await b.chat.removeHistory('all');
    expect(b.questions()).toEqual([]);
    expect(fake.calls).toEqual([]);
    expect(fake.keys).toEqual([]);
    expect(spent()).toBe(before);
  });

  it('chat-history-AC4 the budget stop still refuses a question in an opened conversation', async () => {
    const a = browser();
    await a.ask('paid', 'API');
    vi.stubEnv('CHAT_BUDGET_USD', '0.000001');
    const before = spent();
    fake.calls.length = 0;
    const b = browser();
    await b.chat.openConversation((await b.list())[0].id);
    await b.ask('more', 'API');
    expect(b.state().turns.at(-1)!.error).toBeTruthy();
    expect(fake.calls).toEqual([]);
    expect(spent()).toBe(before);
    expect(storedQuestions()).toEqual([['paid']]);
  });

  it('chat-history-AC5 continues with the notice, one call, 6 successful API turns, same conversation', async () => {
    const a = browser();
    for (let i = 1; i <= 8; i++) await a.ask(`APIQ0${i}`, 'API');
    await a.ask('LOCALQ');
    fake.reply = () => message('half', 'max_tokens');
    await a.ask('CUTQ', 'API');
    fake.reply = () => {
      throw new Error('boom');
    };
    await a.ask('FAILQ', 'API');
    fake.reply = () => message();

    const b = browser();
    await b.chat.refresh();
    const [entry] = await b.list();
    await b.chat.openConversation(entry.id);
    fake.calls.length = 0;
    b.chat.setEngine('API');
    expect(tabHtml({ state: b.state(), chat: b.chat })).toContain(API_NOTICE);
    expect(fake.calls).toEqual([]);
    b.chat.setDraft('NEWQ');
    await b.chat.submit();
    expect(fake.calls).toHaveLength(1);
    expect(b.questions()).toHaveLength(1);
    const sent = JSON.stringify(fake.calls[0].messages);
    expect([...sent.matchAll(/APIQ0(\d)/g)].map((m) => Number(m[1]))).toEqual([3, 4, 5, 6, 7, 8]);
    expect(sent).not.toMatch(/LOCALQ|CUTQ|FAILQ/);
    expect(await b.list()).toMatchObject([{ id: entry.id, turn_count: 11 }]);
    expect(storedQuestions()[0].at(-1)).toBe('NEWQ');
  });

  it.each([
    ['why is that', SONNET],
    ['what are the top news items', HAIKU],
  ])('chat-history-AC5 after "%s" AUTO uses %s in the reopened conversation', async (first, model) => {
    const a = browser();
    await a.ask(first, 'API');
    const b = browser();
    await b.chat.openConversation((await b.list())[0].id);
    await b.ask('what are the top news items', 'API');
    expect(fake.calls.at(-1).model).toBe(model);
  });

  it('chat-history-AC6 NEW CONVERSATION and reload give an empty LOCAL chat and keep the earlier one', async () => {
    const b = browser();
    b.chat.newConversation();
    expect(await b.list()).toEqual([]);
    await b.ask('earlier', 'API');
    b.chat.newConversation();
    b.chat.newConversation();
    expect(b.state().turns).toEqual([]);
    expect(await b.list()).toMatchObject([{ first_question: 'earlier' }]);
    await b.ask('later');
    expect(await b.list()).toHaveLength(2);
    const reloaded = browser();
    expect(reloaded.state()).toMatchObject({ turns: [], engine: 'LOCAL', draft: '' });
    expect(await reloaded.list()).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- AC7

describe('an answer that is on its way', () => {
  it.each(['new', 'other'])('chat-history-AC7 after switching to a %s conversation it is saved where asked', async (to) => {
    insert(uuid(1), 1000);
    const b = browser();
    await b.ask('A1');
    const claude = slowClaude();
    const asking = b.ask('A2', 'API');
    await claude.called();
    if (to === 'new') b.chat.newConversation();
    else await b.chat.openConversation(uuid(1));
    const there = b.shown();
    claude.release();
    await asking;
    expect(b.shown()).toEqual(there);
    expect(b.questions()).toHaveLength(2);
    expect(storedQuestions(b.questions()[0].body!.conversation.id)).toEqual([['A1', 'A2']]);
    expect(storedQuestions(uuid(1))).toEqual([[`Q ${uuid(1)}`]]);
  });

  it('chat-history-AC7 an answer paid for after the page closed is saved, one POST', async () => {
    const claude = slowClaude();
    const b = browser();
    const asking = b.ask('closing', 'API');
    await claude.called();
    // The page is gone: nothing reads the reply.
    claude.release();
    await asking;
    expect(storedQuestions()).toEqual([['closing']]);
    expect(b.questions()).toHaveLength(1);
    expect(fake.calls).toHaveLength(1);
  });

  // Which of the open reply and the answer the browser gets first, and whether the list was read
  // before or after the save.
  it.each([
    ['reopened before the save, open reply first', 'before', 'open'],
    ['reopened before the save, answer first', 'before', 'ask'],
    ['reopened after the save, open reply first', 'after', 'open'],
    ['reopened after the save, answer first', 'after', 'ask'],
  ])('chat-history-AC7 %s: shown exactly once', async (_n, readWhen, firstHome) => {
    const b = browser();
    await b.ask('A1');
    const id = (await b.list())[0].id;
    const answer = b.hold('ask', readWhen === 'before' ? 'request' : 'reply');
    const asking = b.ask('A2', 'API');
    await answer.there;
    b.chat.newConversation();
    const opened = b.hold('open', 'reply');
    const opening = b.chat.openConversation(id);
    await opened.there;
    if (firstHome === 'open') {
      opened.release();
      await opening;
      answer.release();
      await asking;
    } else {
      answer.release();
      await asking;
      opened.release();
      await opening;
    }
    expect(b.shown()).toEqual(['A1', 'A2']);
    expect(storedQuestions(id)).toEqual([['A1', 'A2']]);
  });

  it('chat-history-AC7 a first question in flight, and a second one, both end up in its conversation', async () => {
    const claude = slowClaude();
    const b = browser();
    const asking = b.ask('slow first', 'API');
    await claude.called();
    await b.ask('quick second');
    expect(b.state().turns[0].notSaved).toBeUndefined();
    b.chat.newConversation();
    claude.release();
    await asking;
    expect(b.shown()).toEqual([]);
    expect(storedQuestions()).toEqual([['quick second', 'slow first']]);
  });
});

// ---------------------------------------------------------------- AC8, AC9

describe('two tabs', () => {
  it('chat-history-AC8 both turns are kept in answer order and seen on reopening', async () => {
    const one = browser();
    await one.ask('start');
    const id = (await one.list())[0].id;
    const two = browser();
    await two.chat.openConversation(id);
    const claude = slowClaude();
    const slow = one.ask('asked first, answered last', 'API');
    await claude.called();
    await two.ask('from two');
    claude.release();
    await slow;
    expect(storedQuestions()).toEqual([['start', 'from two', 'asked first, answered last']]);
    for (const tab of [one, two]) {
      await tab.chat.openConversation(id);
      expect(tab.shown()).toEqual(['start', 'from two', 'asked first, answered last']);
    }
    expect(await two.list()).toMatchObject([{ turn_count: 3 }]);
  });

  it.each(['one', 'all'])('chat-history-AC9 deleting %s: gone after restart, the other tab marks NOT SAVED', async (how) => {
    insert(uuid(1), 1000);
    const a = browser();
    await a.ask('doomed');
    const id = (await a.list())[0].id;
    const other = browser();
    await other.chat.openConversation(id);
    a.chat.setDraft('keep me');
    expect(await a.chat.removeHistory(how === 'all' ? 'all' : id)).toBeNull();
    expect(a.state()).toMatchObject({ turns: [], draft: 'keep me' });
    resetSingletonDbForTests();
    expect((await a.list()).map((c) => c.id)).toEqual(how === 'all' ? [] : [uuid(1)]);
    for (const engine of ['LOCAL', 'API'] as const) {
      await other.ask(`after ${engine}`, engine);
      expect(other.state().turns.at(-1)!.answer).toBeDefined();
      expect(other.state().turns.at(-1)!.notSaved).toBeTruthy();
    }
    expect(rows().map((r) => r.id)).not.toContain(id);
    await a.ask('fresh');
    expect(await a.list()).toHaveLength(how === 'all' ? 1 : 2);
    expect(rows().map((r) => r.id)).not.toContain(id);
  });

  it('chat-history-AC9 deleting another conversation leaves the open one', async () => {
    insert(uuid(1), 1000);
    const b = browser();
    await b.ask('mine');
    await b.chat.removeHistory(uuid(1));
    expect(b.shown()).toEqual(['mine']);
    await b.ask('mine too');
    expect(storedQuestions()).toEqual([['mine', 'mine too']]);
  });

  it.each([
    ['saved', true],
    ['first', false],
  ])('chat-history-AC9 a late answer to a deleted %s question does not bring it back', async (_n, saved) => {
    const b = browser();
    if (saved) await b.ask('A1');
    const claude = slowClaude();
    const asking = b.ask('late', 'API');
    await claude.called();
    expect((await remove({ all: true })).status).toBe(200);
    claude.release();
    await asking;
    expect(rows()).toEqual([]);
    expect(b.state().turns.at(-1)!.notSaved).toBeTruthy();
    await b.ask('next');
    expect(b.state().turns.at(-1)!.notSaved).toBeTruthy();
    expect(rows()).toEqual([]);
  });

  it('chat-history-AC9 a late answer after deleting the open conversation stays out of the empty chat', async () => {
    const b = browser();
    await b.ask('A1');
    const claude = slowClaude();
    b.chat.setEngine('API');
    b.chat.setDraft('on its way');
    const asking = b.chat.submit();
    await claude.called();
    await b.chat.removeHistory((await b.list())[0].id);
    expect(b.state()).toMatchObject({ turns: [], draft: '' });
    claude.release();
    await asking;
    expect(b.shown()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it('chat-history-AC9 a failed delete keeps the entries and reports an error', async () => {
    const b = browser();
    await b.ask('stays');
    const id = (await b.list())[0].id;
    getDb().exec("CREATE TRIGGER no_delete BEFORE DELETE ON chat_conversations BEGIN SELECT RAISE(ABORT, 'no'); END");
    for (const target of [id, 'all']) {
      expect(await b.chat.removeHistory(target)).toBe('The history could not be deleted');
    }
    expect(b.shown()).toEqual(['stays']);
    expect(await b.list()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- AC10

describe('30 days', () => {
  const KEEP = 30 * DAY;

  it.each([
    ['list', async () => void (await HISTORY(request('/api/chat/history')))],
    ['open', async () => expect((await open(uuid(1))).status).toBe(404)],
    ['delete', async () => void (await remove({ id: uuid(9) }))],
    ['write', async () => void (await post({ engine: 'LOCAL', question: 'x', conversation: { id: uuid(5), start: true } }))],
  ])('chat-history-AC10 an expired conversation is deleted at the next %s', async (_n, act) => {
    insert(uuid(1), KEEP + 60_000);
    insert(uuid(2), KEEP - 60_000);
    insert(uuid(3), 29 * DAY);
    await act();
    const left = rows().map((r) => r.id);
    expect(left).not.toContain(uuid(1));
    expect(left).toEqual(expect.arrayContaining([uuid(2), uuid(3)]));
  });

  it('chat-history-AC10 continuing restarts the 30 days, opening does not', async () => {
    insert(uuid(1), 29 * DAY);
    insert(uuid(2), 29 * DAY);
    const b = browser();
    await b.chat.openConversation(uuid(1));
    await b.chat.openConversation(uuid(2));
    await b.ask('continued');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY });
    expect((await b.list()).map((c) => c.id)).toEqual([uuid(2)]);
    expect((await open(uuid(1))).status).toBe(404);
  });

  it('chat-history-AC10 an expired conversation still shown in a tab is not created again', async () => {
    const b = browser();
    await b.ask('old');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * DAY });
    await b.ask('after a month');
    expect(b.state().turns.at(-1)!.notSaved).toBeTruthy();
    expect(rows()).toEqual([]);
  });

  it('chat-history-AC10 the sync deletes, and a failed cleanup does not fail it', async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetSingletonDbForTests();
    fresh.setUp();
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      insert(uuid(1), KEEP + 60_000);
      insert(uuid(2), 29 * DAY);
      await fresh.settle(runSync('rss'));
      expect(rows().map((r) => r.id)).toEqual([uuid(2)]);
      insert(uuid(3), KEEP + 60_000);
      getDb().exec("CREATE TRIGGER no_delete BEFORE DELETE ON chat_conversations BEGIN SELECT RAISE(ABORT, 'no'); END");
      const summary = await fresh.settle(runSync('rss'));
      expect(summary.sources.some((s) => s.ok)).toBe(true);
      // Still hidden although it could not be deleted.
      const listed = await read(await HISTORY(request('/api/chat/history')));
      expect(listed.body.conversations.map((c: Doc) => c.id)).toEqual([uuid(2)]);
      expect((await open(uuid(3))).status).toBe(404);
    } finally {
      await fresh.tearDown();
    }
  });
});

// ---------------------------------------------------------------- AC11

describe('limits', () => {
  it('chat-history-AC11 the 501st conversation deletes the one with the oldest activity', async () => {
    getDb().exec('BEGIN');
    for (let n = 1; n <= 500; n++) insert(uuid(n), (600 - n) * 1000);
    getDb().exec('COMMIT');
    const b = browser();
    // Continuing one of the 500 deletes nothing.
    await b.chat.openConversation(uuid(1));
    await b.ask('again');
    expect(rows()).toHaveLength(500);
    b.chat.newConversation();
    await b.ask('newest');
    const ids = rows().map((r) => r.id);
    expect(ids).toHaveLength(500);
    expect(ids).toContain(uuid(1));
    expect(ids).not.toContain(uuid(2));
    expect((await b.list())[0].first_question).toBe('newest');
  });

  it.each([
    ['100 turns', Array.from({ length: 100 }, (_, i) => storedTurn(`t${i}`))],
    ['500,000 characters', [storedTurn('big', 'LOCAL', 'x'.repeat(499_900))]],
  ])('chat-history-AC11 at %s the answer is shown, NOT SAVED, and the cost is as usual', async (_n, turns) => {
    insert(uuid(1), 1000, turns);
    const b = browser();
    await b.chat.openConversation(uuid(1));
    const before = spent();
    fake.calls.length = 0;
    await b.ask('paid question', 'API');
    const turn = b.state().turns.at(-1)!;
    expect(turn.answer!.text).toBe('Fine.');
    expect(turn.notSaved).toMatch(/full/);
    expect(tabHtml({ state: b.state(), chat: b.chat })).toContain('NOT SAVED');
    expect(fake.calls).toHaveLength(1);
    expect(b.questions()).toHaveLength(1);
    expect(spent() - before).toBe(Math.round(turn.answer!.cost_usd! * 1e6));
    expect(JSON.parse(rows().find((r) => r.id === uuid(1))!.turns_json)).toHaveLength(turns.length);
  });

  it('chat-history-AC11 turn 100 is still saved', async () => {
    insert(uuid(1), 1000, Array.from({ length: 99 }, (_, i) => storedTurn(`t${i}`)));
    const b = browser();
    await b.chat.openConversation(uuid(1));
    await b.ask('hundredth');
    expect(b.state().turns.at(-1)!.notSaved).toBeUndefined();
  });

  it('chat-history-AC11 a database that cannot be written: shown, NOT SAVED, one call, same cost', async () => {
    getDb().exec(`
      CREATE TRIGGER no_insert BEFORE INSERT ON chat_conversations BEGIN SELECT RAISE(ABORT, 'disk'); END;
      CREATE TRIGGER no_update BEFORE UPDATE ON chat_conversations BEGIN SELECT RAISE(ABORT, 'disk'); END;`);
    const b = browser();
    await b.ask('paid', 'API');
    expect(b.state().turns[0]).toMatchObject({ answer: { text: 'Fine.' }, notSaved: 'The history could not be written' });
    expect(spent()).toBe(Math.round(b.state().turns[0].answer!.cost_usd! * 1e6));
    expect(fake.calls).toHaveLength(1);
    expect(b.questions()).toHaveLength(1);
    await b.ask('top news');
    expect(b.state().turns[1].answer).toBeDefined();
    expect(b.state().turns[1].notSaved).toBeTruthy();
  });

  it('chat-history-AC11 a read-only database still answers LOCAL', async () => {
    seed('F-1', 'Fortinet flaw');
    const b = browser();
    await b.ask('top news');
    getDb().exec('PRAGMA query_only = ON');
    await b.ask('Fortinet news');
    expect(b.state().turns[1].answer!.ids).toEqual(['F-1']);
    expect(b.state().turns[1].notSaved).toBeTruthy();
  });
});

// ---------------------------------------------------------------- AC12

describe('privacy and stored text', () => {
  const SECRET = 'ZEBRAQUARTZ-PRIVATE';

  it('chat-history-AC12 the private phrase appears nowhere else', async () => {
    const logged: unknown[] = [];
    for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, name).mockImplementation((...args) => void logged.push(args.map(String)));
    }
    seed('F-1', 'Fortinet flaw');
    fake.reply = () => message(`answer ${SECRET}`);
    const b = browser();
    await b.ask(`Fortinet ${SECRET}`, 'API');
    const id = (await b.list())[0].id;
    expect(JSON.stringify(rows())).toContain(SECRET);

    fake.reply = () => message();
    fake.calls.length = 0;
    b.chat.newConversation();
    await b.ask('a different one', 'API');
    expect(JSON.stringify(fake.calls)).not.toContain(SECRET);

    const config = loadSectorConfig();
    const search = await read(await SEARCH(request('/api/search', 'POST', { q: 'ZEBRAQUARTZ', scope: 'all' })));
    const outside = [
      buildDashboardPayload(),
      search.body,
      (await read(await PROMPT())).body,
      getAllIntelItems().map((i) => [buildSingleItemMemoPrompt(i, config), buildFallbackMemoPrompt(i, 'X')]),
    ];
    expect(search.status).toBe(200);
    expect(JSON.stringify(outside)).not.toContain(SECRET);

    // Error messages, with the phrase in the request and in damaged data.
    getDb().prepare('UPDATE chat_conversations SET turns_json = ? WHERE id = ?').run(`{${SECRET}`, id);
    const errors = [
      await open(id),
      await open(SECRET),
      await remove({ id: SECRET }),
      await remove(`{${SECRET}`),
      await post({ engine: 'LOCAL', question: SECRET, conversation: { id: SECRET, start: true } }),
    ];
    getDb().exec('ALTER TABLE chat_conversations RENAME TO broken');
    errors.push(await read(await HISTORY(request('/api/chat/history'))), await remove({ all: true }));
    expect(errors.every((e) => e.status >= 400)).toBe(true);
    expect(JSON.stringify(errors)).not.toContain('ZEBRAQUARTZ');
    await b.ask(`unsaveable ${SECRET}`);
    expect(JSON.stringify(logged)).not.toContain('ZEBRAQUARTZ');
  });

  it('chat-history-AC12 stored markup stays literal and deleted ids stay clickable', async () => {
    const text = '<script>alert(1)</script> [x](https://evil.example) see CVE-2020-0001 and <b>';
    insert(uuid(1), 1000, [
      { engine: 'API', question: '<img src=x onerror=y>', answer: { engine: 'API', text, ids: ['CVE-2020-0001'] } },
    ]);
    const b = browser();
    expect(await b.chat.openConversation(uuid(1))).toBeNull();
    expect(b.state().turns[0].answer!.text).toBe(text);
    const html = tabHtml({ state: b.state(), chat: b.chat });
    expect(html).not.toMatch(/<script|<img|<b>|<a /);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; [x](https://evil.example)');
    expect(html).toContain('>CVE-2020-0001</button>');
  });
});

// ---------------------------------------------------------------- AC13

describe('the history route', () => {
  const guard = (method: string, headers: Record<string, string>, url = '/api/chat/history') =>
    middleware(new NextRequest(`http://localhost:3000${url}`, { method, headers })).status;
  const LOCAL = { host: 'localhost:3000', 'content-type': 'application/json' };

  it('chat-history-AC13 refuses a foreign Host or Origin and a delete without JSON', () => {
    expect(guard('GET', LOCAL)).toBe(200);
    expect(guard('DELETE', LOCAL)).toBe(200);
    expect(guard('GET', { host: 'evil.example' })).toBe(403);
    expect(guard('GET', { host: 'evil.example' }, `/api/chat/history?id=${uuid(1)}`)).toBe(403);
    expect(guard('DELETE', { ...LOCAL, host: 'evil.example' })).toBe(403);
    expect(guard('DELETE', { ...LOCAL, origin: 'https://evil.example' })).toBe(403);
    expect(guard('DELETE', { ...LOCAL, 'sec-fetch-site': 'cross-site' })).toBe(403);
    for (const url of ['/api/chat/history', '/api/chat/history/', '/api/chat/%68istory']) {
      expect(guard('DELETE', { host: 'localhost:3000', 'content-type': 'text/plain' }, url)).toBe(415);
      expect(guard('DELETE', { host: 'localhost:3000' }, url)).toBe(415);
    }
  });

  it('chat-history-AC13 answers 400 and 404 with fixed texts, changes nothing, is not cached', async () => {
    insert(uuid(1), 1000);
    for (const id of ['', 'nope', `${uuid(1)}x`, "' OR 1=1 --"]) {
      expect((await open(encodeURIComponent(id))).status).toBe(400);
    }
    const bad = [undefined, '{', {}, [], { id: 'nope' }, { id: 1 }, { all: false }, { all: 'true' }, { id: uuid(1), all: true }, { id: uuid(1), extra: 1 }];
    const texts = new Set<string>();
    for (const body of bad) {
      const res = await remove(body);
      expect(res.status).toBe(400);
      texts.add(res.body.error);
    }
    expect(texts.size).toBe(1);
    expect((await open(uuid(2))).status).toBe(404);
    expect((await post({ engine: 'LOCAL', question: 'q', conversation: { id: 'nope', start: true } })).status).toBe(400);
    expect((await post({ engine: 'LOCAL', question: 'q', conversation: { id: uuid(1), start: true, x: 1 } })).status).toBe(400);
    expect(storedQuestions()).toEqual([[`Q ${uuid(1)}`]]);
    for (const url of ['/api/chat/history', `/api/chat/history?id=${uuid(1)}`, `/api/chat/history?id=${uuid(2)}`]) {
      expect((await HISTORY(request(url))).headers.get('cache-control')).toBe('no-store');
    }
  });

  it('chat-history-AC13 a question without a conversation is answered and not saved', async () => {
    const res = await post({ engine: 'LOCAL', question: 'top news' });
    expect(res.status).toBe(200);
    expect(res.body.answer).toBeDefined();
    expect(rows()).toEqual([]);
  });
});
