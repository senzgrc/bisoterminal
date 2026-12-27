import { NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { getAilBridgeStatus, pushSectorTrackersToAil } from '@/lib/ingest/ail-bridge';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST() {
  try {
    const status = getAilBridgeStatus();
    if (!status.configured) {
      return NextResponse.json(
        { ok: false, error: 'External AIL bridge is not configured (set AIL_API_URL and AIL_API_KEY)' },
        { status: 400 }
      );
    }

    const config = loadSectorConfig();
    const result = await pushSectorTrackersToAil(config.profile);
    return NextResponse.json({
      ok: true,
      sector_code: config.profile.short_code,
      pushed: result.pushed,
      failed: result.failed,
    });
  } catch {
    // The bridge's own errors can hold its address.
    logError('POST /api/dark/ail-sync', 'request failed');
    return NextResponse.json(
      { ok: false, error: 'AIL tracker sync failed' },
      { status: 500 }
    );
  }
}
