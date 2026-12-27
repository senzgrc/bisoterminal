import { NextRequest, NextResponse } from 'next/server';
import { backupWhenDue } from '@/lib/db/backup';
import { runSync, type SyncOptions, type SyncScope } from '@/lib/ingest/orchestrator';
import { cleanIntervals } from '@/lib/sources/schedule';
import { checkSupport } from '@/lib/support';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    let scope: SyncScope = 'all';
    let options: SyncOptions = {};
    try {
      const body = (await req.json()) as { scope?: string; scheduled?: unknown; intervals?: unknown };
      if (body?.scheduled === true) {
        options = { scheduled: true, intervals: cleanIntervals(body.intervals) };
      }
      if (
        body?.scope === 'rss' ||
        body?.scope === 'vuln' ||
        body?.scope === 'dark' ||
        body?.scope === 'all'
      ) {
        scope = body.scope;
      }
    } catch {
      // allow empty body -> defaults to 'all'
    }

    if (options.scheduled) {
      backupWhenDue();
      void checkSupport();
    }
    const summary = await runSync(scope, options);
    return NextResponse.json(summary);
  } catch (err) {
    return serverError('POST /api/sync', err);
  }
}
