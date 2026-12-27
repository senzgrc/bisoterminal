import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createChatClient } from '@/lib/chat/client';
import { loadChatData } from '@/lib/chat/data';
import { askApi } from '@/lib/chat/engine';
import { readChatSettings } from '@/lib/chat/settings';
import { readChatStatus } from '@/lib/chat/status';
import { getChange } from '@/lib/db/regulatory';
import { changeLine, matchingRule, ruleLine } from '@/lib/regulatory';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BodySchema = z.object({ id: z.string().min(1).max(64) }).strict();
const QUESTION = 'What does this legal change mean for this sector, and what should be checked next?';

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

/** One paid call about one stored change, within the chat budget. Nothing is saved. */
export async function POST(req: NextRequest) {
  try {
    const body = BodySchema.safeParse(await req.json().catch(() => undefined));
    if (!body.success) return fail(400, 'Invalid request: send the id of a change');
    const change = getChange(body.data.id);
    if (!change) return fail(404, 'No change has that id');

    const data = loadChatData();
    const settings = readChatSettings();
    const rules = data.config.regulatory_watch;
    if (!rules) return fail(404, 'No change has that id');
    const rule = matchingRule(change, rules);
    data.only = [
      `SECTOR: ${data.config.profile.name}`,
      changeLine(change),
      `SUMMARY: ${change.summary}`,
      `SOURCE: ${change.source_name}`,
      ...(rule ? [ruleLine(rule)] : []),
    ];

    const result = await askApi(
      { route: 'POST /api/regulatory/explain', question: QUESTION, choice: 'SONNET', history: [], analysisLocked: false },
      data,
      settings,
      createChatClient
    );
    const status = readChatStatus(data, settings);
    return result.ok
      ? NextResponse.json({ answer: result.answer, status })
      : NextResponse.json({ error: result.error, status }, { status: result.status });
  } catch (err) {
    logError('POST /api/regulatory/explain', err);
    return fail(500, 'The question could not be answered');
  }
}
