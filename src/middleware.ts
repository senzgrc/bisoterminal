import { NextRequest, NextResponse } from 'next/server';
import { checkRequest } from '@/lib/security/request-guard';
import { addSecurityHeaders, contentSecurityPolicy } from '@/lib/security/response-headers';

// No matcher: every page and API route goes through the check.
export function middleware(req: NextRequest) {
  const csp = contentSecurityPolicy(btoa(crypto.randomUUID()));
  const rejection = checkRequest(req.method, req.nextUrl.pathname, req.headers);
  let res: NextResponse;
  if (rejection) {
    res = NextResponse.json({ error: rejection.error }, { status: rejection.status });
  } else {
    // Next.js reads the nonce from this request header and puts it on its own script tags.
    const headers = new Headers(req.headers);
    headers.set('Content-Security-Policy', csp);
    res = NextResponse.next({ request: { headers } });
  }
  addSecurityHeaders(res.headers, csp);
  return res;
}
