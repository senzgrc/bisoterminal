import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getItemById } from '@/lib/db/repository';
import { searchItems } from '@/lib/db/search';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// The words travel in the body, so that no address or server log holds them.
const BodySchema = z.union([
  z
    .object({
      q: z.string().max(100).transform((s) => s.trim()).pipe(z.string().min(2)),
      scope: z.enum(['all', 'cve', 'kev', 'news', 'leaks']),
    })
    .strict(),
  z.object({ id: z.string().min(1).max(200) }).strict(),
]);

// Fixed texts only: errors never repeat the request or a database message.
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const readBody = (req: NextRequest): Promise<unknown> => req.json().catch(() => undefined);

export async function POST(req: NextRequest) {
  try {
    const body = BodySchema.safeParse(await readBody(req));
    if (!body.success) {
      return fail(400, 'Invalid request: send a text of 2 to 100 characters with a scope, or an item id');
    }
    if ('id' in body.data) {
      // The lookup also matches a CVE id, which can be another article than the one chosen.
      const item = getItemById(body.data.id);
      return NextResponse.json({ item: item?.id === body.data.id ? item : null });
    }
    return NextResponse.json({ results: searchItems(body.data.q, body.data.scope) });
  } catch (err) {
    logError('POST /api/search', err);
    return fail(500, 'Search failed');
  }
}
