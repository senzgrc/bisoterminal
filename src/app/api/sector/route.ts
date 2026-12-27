import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { chooseSector, loadSectorConfig } from '@/lib/config/sector-loader';
import { getAllIntelItems, rescoreAllItems, saveBrief } from '@/lib/db/repository';
import { listChanges } from '@/lib/db/regulatory';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const config = loadSectorConfig({ forceReload: true });
    return NextResponse.json({
      active_sector: config.activeSectorKey,
      available_sectors: config.availableSectors,
      config_hash: config.configHash,
      profile: config.profile,
    });
  } catch (err) {
    return serverError('GET /api/sector', err);
  }
}

const ChoiceSchema = z.object({ sector: z.string().min(1).max(200) });

/** Without a body: read the settings again. With `sector`: also make that one active. */
export async function POST(req?: NextRequest) {
  try {
    const text = (await req?.text()) ?? '';
    if (text) {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      const choice = ChoiceSchema.safeParse(body);
      if (!choice.success || !chooseSector(choice.data.sector)) {
        return NextResponse.json({ error: 'That sector does not exist' }, { status: 400 });
      }
    }
    const config = loadSectorConfig({ forceReload: true });
    const rescoredCount = rescoreAllItems(config.profile, config.configHash);
    const items = getAllIntelItems();
    const brief = generateDeterministicBrief(items, config, Date.now(), listChanges());
    saveBrief(brief);

    return NextResponse.json({
      ok: true,
      active_sector: config.activeSectorKey,
      short_code: config.profile.short_code,
      config_hash: config.configHash,
      rescored_count: rescoredCount,
    });
  } catch (err) {
    return serverError('POST /api/sector', err);
  }
}
