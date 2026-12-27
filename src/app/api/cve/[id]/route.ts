import { NextRequest, NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { getChange } from '@/lib/db/regulatory';
import { matchingRule, viewChange } from '@/lib/regulatory';
import type { LoadedSectorConfig } from '@/lib/types';
import { getItemById } from '@/lib/db/repository';
import { fetchCveListV5Detail } from '@/lib/ingest/cve-detail';
import { buildSingleItemMemoPrompt } from '@/lib/brief/prompt-builder';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function changeDetail(id: string, config: LoadedSectorConfig) {
  const change = getChange(id);
  if (!change) return null;
  const rules = config.regulatory_watch;
  return { change: viewChange(change, Date.now()), rule: rules ? matchingRule(change, rules) : null };
}

function decodeId(id: string): string | null {
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const decodedId = decodeId(id);
    if (decodedId === null) return NextResponse.json({ error: 'Invalid request: the id is not readable' }, { status: 400 });
    const config = loadSectorConfig();
    const item = getItemById(decodedId);

    const cveId = item?.cve_id ?? (/^CVE-\d{4}-\d{4,7}$/i.test(decodedId) ? decodedId.toUpperCase() : null);
    const cveV5 = cveId ? await fetchCveListV5Detail(cveId) : null;

    if (!item && !cveV5) {
      return NextResponse.json({ error: `Item ${decodedId} not found` }, { status: 404 });
    }

    const memo_prompt = item ? buildSingleItemMemoPrompt(item, config) : null;
    return NextResponse.json({
      item,
      cve_v5: cveV5,
      memo_prompt,
      ...(item?.item_type === 'regulation' ? { regulatory: changeDetail(item.id, config) } : {}),
    });
  } catch (err) {
    return serverError('GET /api/cve/[id]', err);
  }
}
