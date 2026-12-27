import { NextRequest, NextResponse } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { ensureCurrentSectorScores, getAllIntelItems, getLatestBrief, saveBrief } from '@/lib/db/repository';
import { listChanges } from '@/lib/db/regulatory';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { extractJsonFromLlmOutput, ImportedBriefPayloadSchema } from '@/lib/brief/brief-schema';
import type { BisoBrief, BriefProvider } from '@/lib/types';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const config = loadSectorConfig();
    ensureCurrentSectorScores(config);
    let brief = getLatestBrief(config.profile.short_code, config.configHash);
    if (!brief) {
      brief = generateDeterministicBrief(getAllIntelItems(), config, Date.now(), listChanges());
      saveBrief(brief);
    }
    return NextResponse.json({ brief });
  } catch (err) {
    return serverError('GET /api/brief', err);
  }
}

interface ImportBody {
  raw_text?: string;
  brief?: unknown;
  provider?: string;
  model_label?: string;
}

export async function POST(req: NextRequest) {
  let body: ImportBody;
  let rawCandidate: unknown;
  try {
    body = (await req.json()) as ImportBody;
    rawCandidate =
      typeof body.raw_text === 'string' && body.raw_text.trim()
        ? extractJsonFromLlmOutput(body.raw_text)
        : body.brief;
  } catch (err) {
    // The person who pastes a brief needs to know what is wrong with it.
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }

  try {
    const config = loadSectorConfig({ forceReload: true });

    const validated = ImportedBriefPayloadSchema.safeParse(rawCandidate);
    if (!validated.success) {
      return NextResponse.json(
        {
          error: 'Brief JSON did not match required BISO brief schema',
          issues: validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        },
        { status: 400 }
      );
    }

    const provider: BriefProvider =
      body.provider === 'claude-cli' ||
      body.provider === 'gemini-cli' ||
      body.provider === 'manual-import'
        ? body.provider
        : 'manual-import';

    const model_label =
      body.model_label?.trim() ||
      (provider === 'claude-cli'
        ? 'CLAUDE PRO CLI ($0)'
        : provider === 'gemini-cli'
          ? 'GEMINI PRO CLI ($0)'
          : 'PRO WEB IMPORT ($0)');

    const brief: BisoBrief = {
      id: `${provider}-${config.profile.short_code}-${Date.now()}`,
      sector_code: config.profile.short_code,
      sector_hash: config.configHash,
      provider,
      model_label,
      generated_at: new Date().toISOString(),
      ...validated.data,
    };

    saveBrief(brief);
    return NextResponse.json({ ok: true, brief });
  } catch (err) {
    return serverError('POST /api/brief', err);
  }
}
