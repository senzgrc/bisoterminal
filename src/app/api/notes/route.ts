import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createNote,
  deleteNote,
  listNotes,
  NOTE_LIMIT,
  updateNote,
  type NoteResult,
} from '@/lib/db/notes';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Stored as typed. NUL and lone surrogates are refused: SQLite would not return them unchanged.
const BodySchema = z
  .string()
  .max(5000)
  .regex(/^[^\0\p{Cs}]*$/u)
  .refine((s) => s.trim().length > 0);

const CreateSchema = z.object({
  id: z.uuid(),
  body: BodySchema,
  item_id: z.string().min(1).optional(),
});
const UpdateSchema = z.object({
  id: z.uuid(),
  body: BodySchema,
  revision: z.number().int().positive(),
});
const RemoveSchema = z.object({ id: z.string().min(1) });

// Fixed texts only: errors never repeat the request or a parser message.
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const readBody = (req: NextRequest): Promise<unknown> => req.json().catch(() => undefined);
const invalid = () => fail(400, 'Invalid request: a note needs an id and 1 to 5,000 characters of text');

function answer(result: NoteResult, missing: string) {
  if (result.status === 'ok') return NextResponse.json({ note: result.note });
  if (result.status === 'conflict') {
    return NextResponse.json(
      { error: 'The note was changed elsewhere', note: result.note },
      { status: 409 }
    );
  }
  if (result.status === 'limit') return fail(409, `Notes are limited to ${NOTE_LIMIT}`);
  return fail(404, missing);
}

export async function GET() {
  try {
    return NextResponse.json({ notes: listNotes() });
  } catch (err) {
    logError('GET /api/notes', err);
    return fail(500, 'Notes could not be read');
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = CreateSchema.safeParse(await readBody(req));
    if (!body.success) return invalid();
    return answer(createNote(body.data), 'No stored item has that id');
  } catch (err) {
    logError('POST /api/notes', err);
    return fail(500, 'The note could not be saved');
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = UpdateSchema.safeParse(await readBody(req));
    if (!body.success) return invalid();
    const { id, body: text, revision } = body.data;
    return answer(updateNote(id, text, revision), 'No note has that id');
  } catch (err) {
    logError('PATCH /api/notes', err);
    return fail(500, 'The note could not be saved');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const body = RemoveSchema.safeParse(await readBody(req));
    if (!body.success) return fail(400, 'Invalid request: send the id of a note');
    deleteNote(body.data.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    logError('DELETE /api/notes', err);
    return fail(500, 'The note could not be deleted');
  }
}
