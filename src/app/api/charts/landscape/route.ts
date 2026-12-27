import { NextRequest, NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import {
  getLandscapeLastErrorAt,
  isLandscapeRefreshing,
  isLandscapeStale,
  readLandscapeSnapshot,
  refreshLandscapeSnapshot,
} from '@/lib/ingest/nvd-landscape';
import { matchSectorPublishers, type LandscapeApiResponse } from '@/lib/landscape';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';

const FIRST_WAIT_MS = 1000;
const FORCED_WAIT_MS = 25_000;

export async function GET(request?: NextRequest) {
  try {
    const config = loadSectorConfig();
    const forceRefresh = request?.nextUrl?.searchParams?.get('refresh') === '1';

    let snapshot = readLandscapeSnapshot();
    if (forceRefresh || isLandscapeStale(snapshot)) {
      const refresh = refreshLandscapeSnapshot({ force: forceRefresh });
      // The first count takes minutes and goes on without this request.
      if (forceRefresh || !snapshot) {
        const wait = new Promise((resolve) => setTimeout(resolve, forceRefresh ? FORCED_WAIT_MS : FIRST_WAIT_MS));
        await Promise.race([refresh, wait]);
        snapshot = readLandscapeSnapshot();
      }
    }

    const sectorVendors = [
      ...config.profile.vendors_and_tech.critical,
      ...config.profile.vendors_and_tech.high,
    ];
    const sector_publishers = snapshot ? matchSectorPublishers(snapshot, sectorVendors) : [];

    const payload: LandscapeApiResponse = {
      available: snapshot !== null,
      status: snapshot !== null ? 'ready' : isLandscapeRefreshing() ? 'loading' : 'unavailable',
      snapshot,
      sector_publishers,
      sector_code: config.profile.short_code,
      sector_name: config.profile.name,
      stale: isLandscapeStale(snapshot),
      last_error_at: getLandscapeLastErrorAt(),
    };

    return NextResponse.json(payload);
  } catch (err) {
    return serverError('GET /api/charts/landscape', err);
  }
}
