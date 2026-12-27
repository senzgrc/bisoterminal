/** Shared by the chat-history tests: a browser whose fetch is the real route handlers. */
import { NextRequest } from 'next/server';
import { DELETE, GET as HISTORY } from '@/app/api/chat/history/route';
import { GET, POST } from '@/app/api/chat/route';
import { POST as CONTROL } from '@/app/api/chat/control/route';
import { createChat, initialChatState, type ChatState } from '@/components/terminal/chat-store';
import { getDb } from '@/lib/db/client';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Doc = Record<string, any>;
export type Kind = 'ask' | 'list' | 'open' | 'delete';

export const request = (url: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

export function browser() {
  const sent: { url: string; method: string; body?: Doc }[] = [];
  let state: ChatState = initialChatState;
  const gates: { kind: Kind; stage: 'request' | 'reply'; wait: Promise<void>; arrived: () => void }[] = [];
  const send = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    sent.push({ url, method, body });
    const kind: Kind | null =
      url === '/api/chat' && method === 'POST'
        ? 'ask'
        : url.startsWith('/api/chat/history')
          ? method === 'DELETE'
            ? 'delete'
            : url.includes('?')
              ? 'open'
              : 'list'
          : null;
    const at = gates.findIndex((g) => g.kind === kind);
    const gate = at < 0 ? undefined : gates.splice(at, 1)[0];
    const pause = async () => {
      gate!.arrived();
      await gate!.wait;
    };
    if (gate?.stage === 'request') await pause();
    let res: Response;
    if (url.startsWith('/api/chat/history')) {
      res = method === 'DELETE' ? await DELETE(request(url, method, body)) : await HISTORY(request(url));
    } else if (url === '/api/chat/control') res = await CONTROL(request(url, method, body));
    else res = method === 'POST' ? await POST(request(url, method, body)) : await GET();
    if (gate?.stage === 'reply') await pause();
    return res;
  };
  const chat = createChat((s) => (state = s), send);
  /** Holds the next such request before the server sees it, or its reply after the server made it. */
  const hold = (kind: Kind, stage: 'request' | 'reply') => {
    let release!: () => void;
    let arrived!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const there = new Promise<void>((r) => (arrived = r));
    gates.push({ kind, stage, wait, arrived });
    return { there, release };
  };
  const questions = () => sent.filter((s) => s.url === '/api/chat' && s.body);
  const ask = async (question: string, engine: 'LOCAL' | 'API' = 'LOCAL') => {
    chat.setEngine(engine);
    await chat.ask(question);
  };
  const list = async () => (await chat.listHistory()).conversations!;
  const shown = () => state.turns.map((t) => t.question);
  return { chat, sent, questions, hold, ask, list, shown, state: () => state };
}

export const rows = () =>
  getDb().prepare('SELECT * FROM chat_conversations ORDER BY updated_at, rowid').all() as Doc[];
export const storedQuestions = (id?: string) =>
  rows()
    .filter((r) => !id || r.id === id)
    .map((r) => (JSON.parse(r.turns_json) as Doc[]).map((t) => t.question as string));

export const storedTurn = (question: string, engine: 'LOCAL' | 'API' = 'LOCAL', text = 'A') => ({
  engine,
  question,
  answer: { engine, text, ids: [] as string[] },
});

/** A row written directly, `ageMs` old. */
export function insert(id: string, ageMs: number, turns: unknown[] = [storedTurn(`Q ${id}`)]) {
  const at = new Date(Date.now() - ageMs).toISOString();
  getDb()
    .prepare(
      `INSERT INTO chat_conversations
       (id, first_question, engine, turn_count, analysis_locked, created_at, updated_at, turns_json)
       VALUES (?, ?, 'LOCAL', ?, 0, ?, ?, ?)`
    )
    .run(id, `Q ${id}`, turns.length, at, at, JSON.stringify(turns));
}
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
