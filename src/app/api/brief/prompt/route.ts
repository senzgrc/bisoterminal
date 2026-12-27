import { NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { ensureCurrentSectorScores, getAllIntelItems } from '@/lib/db/repository';
import { listChanges } from '@/lib/db/regulatory';
import { buildBisoBriefPrompt } from '@/lib/brief/prompt-builder';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const config = loadSectorConfig({ forceReload: true });
    ensureCurrentSectorScores(config);
    const items = getAllIntelItems();
    const prompt = buildBisoBriefPrompt(items, config, Date.now(), listChanges());

    return NextResponse.json({
      sector_code: config.profile.short_code,
      sector_name: config.profile.name,
      config_hash: config.configHash,
      item_count: items.length,
      prompt,
    });
  } catch (err) {
    return serverError('GET /api/brief/prompt', err);
  }
}
