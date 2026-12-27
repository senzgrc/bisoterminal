import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { analyzeLeakText, leakRegulations } from '@/lib/dark/ail-analyzer';
import { buildDarkScanMemoPrompt } from '@/lib/brief/prompt-builder';
import { saveDarkTriageScan } from '@/lib/db/repository';
import type { DarkTriageScanRecord } from '@/lib/types';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ScanRequestSchema = z.object({
  text: z.string().min(1).max(120_000),
  label: z.string().trim().min(1).max(120).optional(),
  save: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  try {
    // A broken body is not logged: it holds the text to scan.
    const raw = await req.json().catch(() => undefined);
    const parsed = ScanRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Provide non-empty text (up to 120,000 characters) to scan' },
        { status: 400 }
      );
    }

    const config = loadSectorConfig();
    const { text, save } = parsed.data;
    const label = parsed.data.label
      ? analyzeLeakText(parsed.data.label).redacted_excerpt
      : `Triage Scan ${new Date().toISOString().slice(11, 19)} UTC`;

    const result = analyzeLeakText(text, {
      leakWatch: config.profile.dark_intel?.leak_watch,
      regulations: leakRegulations(config.profile),
      maxArtifacts: 50,
    });

    const memo_prompt = buildDarkScanMemoPrompt(result, label, config);
    let saved_scan: DarkTriageScanRecord | null = null;

    if (save) {
      saved_scan = {
        id: `SCAN-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
        label,
        scanned_at: new Date().toISOString(),
        char_count: text.length,
        risk_level: result.risk_level,
        artifacts: result.artifacts,
        leak_watch_hits: result.leak_watch_hits,
        matched_regulations: result.matched_regulations,
        redacted_excerpt: result.redacted_excerpt,
      };
      saveDarkTriageScan(saved_scan);
    }

    return NextResponse.json({
      ok: true,
      result,
      memo_prompt,
      saved_scan,
    });
  } catch (err) {
    return serverError('POST /api/dark/scan', err);
  }
}
