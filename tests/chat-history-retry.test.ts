import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteOldConversations, openConversation, saveTurn, startConversation } from '@/lib/db/chat-history';
import { getDb, resetSingletonDbForTests } from '@/lib/db/client';
import { storedTurn, uuid } from './chat-history.helpers';

const MINUTE = 60_000;
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-retry-'));
  vi.stubEnv('DATA_DIR', dir);
  resetSingletonDbForTests();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T08:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  resetSingletonDbForTests();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('chat-history-AC2 a question asked again over an hour after the first one failed is saved', () => {
  startConversation(uuid(1), 'API'); // The answer failed, so nothing was saved.
  vi.setSystemTime(Date.now() + 90 * MINUTE);
  startConversation(uuid(1), 'LOCAL');
  expect(saveTurn(uuid(1), storedTurn('again'), false)).toEqual({ ok: true, position: 1 });
  expect(openConversation(uuid(1))!.turns).toHaveLength(1);
});

it('chat-history-AC2 starting again never changes a conversation that has turns', () => {
  startConversation(uuid(2), 'LOCAL');
  saveTurn(uuid(2), storedTurn('first'), false);
  const row = () => getDb().prepare('SELECT * FROM chat_conversations WHERE id = ?').get(uuid(2));
  const before = row();
  vi.setSystemTime(Date.now() + 90 * MINUTE);
  startConversation(uuid(2), 'API');
  expect(row()).toEqual(before);
});

it('chat-history-AC10 an unanswered conversation still goes after an hour', () => {
  startConversation(uuid(3), 'LOCAL');
  deleteOldConversations(Date.now() + 61 * MINUTE);
  expect(getDb().prepare('SELECT count(*) AS n FROM chat_conversations').get()!.n).toBe(0);
});
