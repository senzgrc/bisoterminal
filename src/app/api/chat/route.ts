import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createChatClient } from '@/lib/chat/client';
import { loadChatData } from '@/lib/chat/data';
import { askApi } from '@/lib/chat/engine';
import { answerLocal } from '@/lib/chat/local';
import { readChatSettings } from '@/lib/chat/settings';
import { readChatStatus } from '@/lib/chat/status';
import type { SaveResult, StoredTurn } from '@/lib/chat/types';
import { saveTurn, startConversation } from '@/lib/db/chat-history';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const QuestionSchema = z
  .string()
  .max(500)
  .refine((s) => s.trim().length > 0);

// Strict: the browser cannot send a model id, items, a price, a cap or an output limit.
const BodySchema = z
  .object({
    engine: z.enum(['LOCAL', 'API']),
    question: QuestionSchema,
    choice: z.enum(['AUTO', 'HAIKU', 'SONNET']).default('AUTO'),
    history: z
      .array(z.object({ question: QuestionSchema, answer: z.string().max(20_000) }).strict())
      .max(20)
      .default([]),
    analysis_locked: z.boolean().default(false),
    // Where to save the answer. `start` is set only while the conversation has no saved turn.
    conversation: z.object({ id: z.uuid(), start: z.boolean() }).strict().optional(),
  })
  .strict();

// Fixed texts only: errors never repeat the request, the key or a client message.
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

const NOT_SAVED = {
  GONE: 'This conversation was deleted or has expired',
  FULL: 'This conversation is full; start a new one',
  FAILED: 'The history could not be written',
};
const notSaved = (code: keyof typeof NOT_SAVED): SaveResult => ({
  ok: false,
  code,
  reason: NOT_SAVED[code],
});

/** The row exists before the answer does, so that a deleted conversation is not taken for a new one. */
function start(id: string, engine: StoredTurn['engine']): boolean {
  try {
    startConversation(id, engine);
    return true;
  } catch (err) {
    logError('start /api/chat', err);
    return false;
  }
}

/** A saving problem never stops the answer. */
function save(id: string, turn: StoredTurn, analysisUsed: boolean, started: boolean): SaveResult {
  try {
    const saved = saveTurn(id, turn, analysisUsed);
    if (saved.ok) return saved;
    return notSaved(saved.reason === 'GONE' && !started ? 'FAILED' : saved.reason);
  } catch (err) {
    logError('save /api/chat', err);
    return notSaved('FAILED');
  }
}

export async function GET() {
  try {
    return NextResponse.json(readChatStatus(loadChatData(), readChatSettings()));
  } catch (err) {
    logError('GET /api/chat', err);
    return fail(500, 'The chat status could not be read');
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = BodySchema.safeParse(await req.json().catch(() => undefined));
    if (!body.success) return fail(400, 'Invalid request: ask a question of 1 to 500 characters');
    const { engine, question, choice, history, analysis_locked: analysisLocked } = body.data;
    const { conversation } = body.data;
    const data = loadChatData();
    const settings = readChatSettings();
    const started = conversation?.start ? start(conversation.id, engine) : true;

    if (engine === 'LOCAL') {
      const answer = { engine, ...answerLocal(question, data) };
      return NextResponse.json({
        answer,
        save: conversation && save(conversation.id, { engine, question, answer }, false, started),
        status: readChatStatus(data, settings),
      });
    }

    const result = await askApi(
      { route: 'POST /api/chat', question, choice, history, analysisLocked },
      data,
      settings,
      createChatClient
    );
    // Saved after the cost is settled, and also when the page has been closed meanwhile.
    const saved =
      result.ok && conversation
        ? save(conversation.id, { engine, question, answer: result.answer }, result.analysisUsed, started)
        : undefined;
    const status = readChatStatus(data, settings);
    return result.ok
      ? NextResponse.json({
          answer: result.answer,
          analysis_used: result.analysisUsed,
          save: saved,
          status,
        })
      : NextResponse.json({ error: result.error, status }, { status: result.status });
  } catch (err) {
    logError('POST /api/chat', err);
    return fail(500, 'The question could not be answered');
  }
}
