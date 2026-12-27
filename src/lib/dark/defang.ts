import { safeHttpUrl } from '../ingest/text';
import type { DarkSourceCategory } from '../types';

const SAFE_CLEARWEB_HOSTS = new Set([
  'github.com',
  'raw.githubusercontent.com',
  'gist.github.com',
  'nvd.nist.gov',
  'cve.mitre.org',
  'www.cve.org',
  'cve.org',
  'cisa.gov',
  'www.cisa.gov',
  'ransomware.live',
  'www.ransomware.live',
  'api.ransomware.live',
  'ransomlook.io',
  'www.ransomlook.io',
  'exploit-db.com',
  'www.exploit-db.com',
  'packetstormsecurity.com',
  'ransomwatch.telemetry.ltd',
]);

export function isOnionUrl(raw: string): boolean {
  return /\.onion(?:\/|$|:|\?|#)/i.test(raw);
}

/**
 * OpSec defanging for underground URLs (.onion, Telegram, forums, markets, MaaS).
 * Prevents accidental navigation while keeping the indicator readable and copyable.
 */
export function defangUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let out = trimmed
    .replace(/^https:\/\//i, 'hxxps://')
    .replace(/^http:\/\//i, 'hxxp://');

  if (isOnionUrl(trimmed)) {
    out = out.replace(/\.onion\b/gi, '[.]onion');
    return out;
  }

  // Defang host dots while leaving path readable
  const match = /^(hxxps?:\/\/)([^/?#]+)(.*)$/i.exec(out);
  if (match) {
    const [, scheme, host, rest] = match;
    return `${scheme}${host.replaceAll('.', '[.]')}${rest}`;
  }

  return out.replaceAll('.', '[.]');
}

/**
 * Only vetted clearweb reference hosts (e.g. GitHub PoCs, NVD, ransomware.live, ransomlook.io)
 * become clickable hrefs. Underground forums, markets, Telegram, MaaS, and .onion links return ''.
 */
export function clickableDarkUrl(raw: string, category: DarkSourceCategory): string {
  const safe = safeHttpUrl(raw);
  if (!safe || isOnionUrl(safe)) return '';
  if (
    category === 'telegram_actor' ||
    category === 'telegram_infostealer' ||
    category === 'forum' ||
    category === 'market' ||
    category === 'maas'
  ) {
    return '';
  }

  try {
    const host = new URL(safe).hostname.toLowerCase();
    if (SAFE_CLEARWEB_HOSTS.has(host)) return safe;
  } catch {
    return '';
  }
  return '';
}
