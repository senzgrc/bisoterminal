/**
 * Request checks for an app that has no login and is meant for this machine only.
 * - Host allowlist: stops DNS rebinding, where an attacker's domain resolves to 127.0.0.1.
 * - Origin / Sec-Fetch-Site: stops other websites from triggering state changes or loading data.
 * - JSON content type: stops cross-site HTML forms, which cannot send application/json.
 */

const ALLOWED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
// The Compose service name. A hostile network can point it anywhere, so it opens only what the
// sync container needs.
const SYNC_HOSTNAME = 'threatintel-web';
const SYNC_REQUESTS = new Set(['GET /api/health', 'POST /api/sync']);
const JSON_ONLY_PATHS = new Set([
  '/api/brief',
  '/api/sync',
  '/api/watchlist',
  '/api/notes',
  '/api/tasks',
  '/api/chat',
  '/api/chat/control',
  '/api/chat/history',
  '/api/search',
  '/api/dark/scan',
  '/api/dark/ail-sync',
  '/api/regulatory/explain',
]);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface RequestRejection {
  status: 403 | 415;
  error: string;
}

function hostnameOf(host: string): string {
  return host.trim().toLowerCase().replace(/:\d+$/, '');
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null; // includes the opaque origin "null"
  }
}

/** The router also matches encoded paths such as /api/%77atchlist. `null` when the encoding is broken. */
function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname).replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function checkRequest(method: string, pathname: string, headers: Headers): RequestRejection | null {
  const host = headers.get('host') ?? '';
  const hostname = hostnameOf(host);
  const path = decodePath(pathname);
  const verb = method.toUpperCase();
  const fromSync = hostname === SYNC_HOSTNAME && SYNC_REQUESTS.has(`${verb} ${path}`);
  if (!ALLOWED_HOSTNAMES.has(hostname) && !fromSync) {
    return { status: 403, error: 'Host not allowed' };
  }

  // Browsers send this header and pages cannot change it. Command-line clients do not send it.
  const site = headers.get('sec-fetch-site');
  const foreign = site !== null && site !== 'same-origin' && site !== 'none';
  if (SAFE_METHODS.has(verb)) {
    // Another site may link to the terminal, but not load it in an image, a frame or a script.
    const isVisit = headers.get('sec-fetch-dest') === 'document' && path !== null && !/^\/api(\/|$)/.test(path);
    return foreign && !isVisit ? { status: 403, error: 'Cross-site request blocked' } : null;
  }

  // Command-line clients (npm run brief, the sync daemon) send neither header.
  const origin = headers.get('origin');
  if (origin !== null && originHost(origin) !== host.trim().toLowerCase()) {
    return { status: 403, error: 'Cross-origin request blocked' };
  }
  if (foreign) {
    return { status: 403, error: 'Cross-site request blocked' };
  }

  if (path === null || JSON_ONLY_PATHS.has(path)) {
    const mediaType = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return { status: 415, error: 'Content-Type must be application/json' };
    }
  }
  return null;
}
