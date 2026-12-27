import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  addWatchItem,
  addWatchTerm,
  listWatchlist,
  normalizeTerm,
  removeWatchEntry,
  WATCHLIST_LIMIT,
} from '@/lib/db/watchlist';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// No control characters or lone surrogates: SQLite would not return them unchanged.
const TermSchema = z
  .string()
  .transform(normalizeTerm)
  .pipe(z.string().min(2).max(80).regex(/^[^\p{Cc}\p{Cs}]*$/u));

const AddSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('item'), item_id: z.string().min(1) }),
  z.object({ kind: z.literal('term'), term: TermSchema }),
]);

const RemoveSchema = z.object({ id: z.string().min(1) });

// Fixed texts only: errors never repeat the request or a parser message.
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const list = () => NextResponse.json({ entries: listWatchlist() });
const readBody = (req: NextRequest): Promise<unknown> => req.json().catch(() => undefined);

export async function GET() {
  try {
    return list();
  } catch (err) {
    logError('GET /api/watchlist', err);
    return fail(500, 'Watchlist could not be read');
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = AddSchema.safeParse(await readBody(req));
    if (!body.success) {
      return fail(400, 'Invalid request: send an item id, or a term of 2 to 80 characters');
    }
    const result =
      body.data.kind === 'item' ? addWatchItem(body.data.item_id) : addWatchTerm(body.data.term);
    if (result === 'not_found') return fail(404, 'No stored item has that id');
    if (result === 'duplicate') return fail(409, 'Already on the watchlist');
    if (result === 'limit') return fail(409, `The watchlist is limited to ${WATCHLIST_LIMIT} entries`);
    return list();
  } catch (err) {
    logError('POST /api/watchlist', err);
    return fail(500, 'Watchlist could not be saved');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const body = RemoveSchema.safeParse(await readBody(req));
    if (!body.success) return fail(400, 'Invalid request: send the id of an entry');
    removeWatchEntry(body.data.id);
    return list();
  } catch (err) {
    logError('DELETE /api/watchlist', err);
    return fail(500, 'Watchlist could not be saved');
  }
}
