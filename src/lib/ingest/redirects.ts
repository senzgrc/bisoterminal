import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** Addresses of this computer and of local networks: no public feed lives there. */
const local = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) local.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  local.addSubnet(net, bits, 'ipv6');
}

export function isLocalAddress(address: string): boolean {
  const family = isIP(address);
  return family === 0 || local.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Redirect to an unsupported protocol');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.length === 0 || addresses.some(isLocalAddress)) throw new Error('Redirect to a local address');
}

/**
 * Follows redirects one by one, so that a feed cannot send this server to an address on the
 * local network. Another site never gets the caller's own headers: they can hold a token.
 */
export async function fetchFollowingPublic(
  url: string,
  init: Omit<RequestInit, 'headers' | 'redirect'>,
  headers: Record<string, string>,
  ownHeaders: Record<string, string> = {}
): Promise<Response> {
  let target = url;
  let own = ownHeaders;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(target, { ...init, headers: { ...headers, ...own }, redirect: 'manual' });
    const location = REDIRECT_STATUS.has(res.status) ? res.headers?.get('location') : null;
    if (!location) return res;
    await res.body?.cancel();
    const next = new URL(location, target);
    await assertPublic(next);
    if (next.origin !== new URL(target).origin) own = {};
    target = next.href;
  }
  throw new Error('Too many redirects');
}
