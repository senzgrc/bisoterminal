import { NextResponse } from 'next/server';
import { SectorConfigError } from '@/lib/config/sector-loader';

const TEXT = 'The terminal could not do this. The server log has the details.';

/** The message only: never the request, and not a JSON error, which quotes the text it could not read. */
export function logError(route: string, err: unknown): void {
  const message = err instanceof SyntaxError ? 'unreadable JSON' : err instanceof Error ? err.message : String(err);
  console.error(`[api] ${route} failed:`, message);
}

/** Logs an unexpected error and answers without internal details such as paths or SQL. */
export function serverError(route: string, err: unknown, status = 500, extra: object = {}): NextResponse {
  logError(route, err);
  const error = err instanceof SectorConfigError ? err.message : TEXT;
  return NextResponse.json({ ...extra, error }, { status });
}
