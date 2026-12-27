import { NextResponse } from 'next/server';
import { buildDashboardPayload } from '@/lib/dashboard';
import { serverError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const payload = buildDashboardPayload();
    return NextResponse.json(payload);
  } catch (err) {
    return serverError('GET /api/dashboard', err);
  }
}
