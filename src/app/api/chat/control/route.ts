import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { stopApi } from '@/lib/chat/budget';
import { loadChatData } from '@/lib/chat/data';
import { readChatSettings } from '@/lib/chat/settings';
import { readChatStatus, resumeChat } from '@/lib/chat/status';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BodySchema = z.object({ action: z.enum(['stop', 'resume']) }).strict();

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  try {
    const body = BodySchema.safeParse(await req.json().catch(() => undefined));
    if (!body.success) return fail(400, 'Invalid request: the action is stop or resume');
    const settings = readChatSettings();
    let refused: string | null = null;
    if (body.data.action === 'stop') stopApi('user');
    else refused = resumeChat(settings);
    const status = readChatStatus(loadChatData(), settings);
    return refused
      ? NextResponse.json({ error: refused, status }, { status: 409 })
      : NextResponse.json({ status });
  } catch (err) {
    logError('POST /api/chat/control', err);
    return fail(500, 'The API state could not be changed');
  }
}
