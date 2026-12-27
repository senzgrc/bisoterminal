import { NextRequest, NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { ensureCurrentSectorScores, queryIntelItems, type ItemQueryFilters } from '@/lib/db/repository';
import type { ItemType } from '@/lib/types';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** `undefined` when absent or blank, `null` when it is not a usable number. */
function readNumber(sp: URLSearchParams, name: string, whole = false): number | undefined | null {
  const raw = sp.get(name)?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return (whole ? Number.isSafeInteger(value) : Number.isFinite(value)) ? value : null;
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const minCvss = readNumber(sp, 'minCvss');
    const minEpss = readNumber(sp, 'minEpss');
    const limit = readNumber(sp, 'limit', true);
    const offset = readNumber(sp, 'offset', true);
    if (minCvss === null || minEpss === null || limit === null || offset === null) {
      return NextResponse.json(
        { error: 'Invalid request: limit and offset are whole numbers, minCvss and minEpss numbers' },
        { status: 400 }
      );
    }

    const config = loadSectorConfig();
    ensureCurrentSectorScores(config);

    const rawType = sp.get('type');
    const type: ItemType | 'all' =
      rawType === 'cve' || rawType === 'advisory' || rawType === 'news' || rawType === 'dark_leak'
        ? rawType
        : 'all';

    const rawSort = sp.get('sort');
    const sort: ItemQueryFilters['sort'] =
      rawSort === 'newest' || rawSort === 'cvss' || rawSort === 'epss' || rawSort === 'fit'
        ? rawSort
        : 'priority';

    const filters: ItemQueryFilters = {
      type,
      kevOnly: sp.get('kev') === '1' || sp.get('kev') === 'true',
      sectorOnly: sp.get('sectorOnly') === '1' || sp.get('sectorOnly') === 'true',
      ransomwareOnly: sp.get('ransomware') === '1',
      vendor: sp.get('vendor') || undefined,
      regulation: sp.get('regulation') || undefined,
      actor: sp.get('actor') || undefined,
      minCvss,
      minEpss,
      q: sp.get('q') || undefined,
      sort,
      limit: limit ?? 100,
      offset: offset ?? 0,
    };

    const items = queryIntelItems(filters);
    return NextResponse.json({
      count: items.length,
      sector_code: config.profile.short_code,
      items,
    });
  } catch (err) {
    return serverError('GET /api/items', err);
  }
}
