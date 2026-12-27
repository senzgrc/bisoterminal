import { NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { getMeta } from '@/lib/db/repository';
import { getDb } from '@/lib/db/client';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const db = getDb();
    const row = db.prepare("SELECT COUNT(*) AS cnt FROM intel_items WHERE item_type <> 'regulation'").get();
    const config = loadSectorConfig();
    return NextResponse.json({
      ok: true,
      sector: config.profile.short_code,
      sector_name: config.profile.name,
      config_hash: config.configHash,
      items_count: Number(row?.cnt ?? 0),
      last_sync_at: getMeta('last_sync_at'),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return serverError('GET /api/health', err, 500, { ok: false });
  }
}
