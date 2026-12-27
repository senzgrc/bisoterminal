import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  deleteAllConversations,
  deleteConversation,
  listConversations,
  openConversation,
} from '@/lib/db/chat-history';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const IdSchema = z.uuid();
const RemoveSchema = z.union([
  z.object({ id: IdSchema }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
// Fixed texts only: errors never repeat the request or stored text.
const fail = (status: number, error: string) => reply({ error }, status);

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id');
  try {
    if (id === null) return reply({ conversations: listConversations() });
    if (!IdSchema.safeParse(id).success) return fail(400, 'Invalid request: not a conversation id');
    const conversation = openConversation(id);
    return conversation ? reply({ conversation }) : fail(404, 'This conversation no longer exists');
  } catch (err) {
    logError('GET /api/chat/history', err);
    return fail(
      500,
      id === null ? 'The history could not be read' : 'This conversation could not be read'
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const body = RemoveSchema.safeParse(await req.json().catch(() => undefined));
    if (!body.success) return fail(400, 'Invalid request: send the id of a conversation, or all');
    if ('id' in body.data) deleteConversation(body.data.id);
    else deleteAllConversations();
    return reply({ ok: true });
  } catch (err) {
    logError('DELETE /api/chat/history', err);
    return fail(500, 'The history could not be deleted');
  }
}
