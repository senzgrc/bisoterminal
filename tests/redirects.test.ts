import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup, default: { lookup } }));

import { fetchConditional, fetchTextWithTimeout } from '@/lib/ingest/http';
import { isLocalAddress } from '@/lib/ingest/redirects';

const START = 'https://feed.example/rss';
const to = (location: string) => new Response(null, { status: 302, headers: { location } });
const fetchMock = vi.fn<typeof fetch>();
const sent = (call: number) => fetchMock.mock.calls[call][1]!.headers as Record<string, string>;

beforeEach(() => {
  fetchMock.mockReset();
  lookup.mockReset().mockResolvedValue([{ address: '93.184.215.14', family: 4 }]);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('redirects of feeds', () => {
  it('follows a redirect to a public address, also a relative one', async () => {
    fetchMock.mockResolvedValueOnce(to('/new')).mockResolvedValueOnce(to('https://www.feed.example/new')).mockResolvedValueOnce(new Response('ok'));
    expect(await fetchTextWithTimeout(START)).toBe('ok');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([START, 'https://feed.example/new', 'https://www.feed.example/new']);
  });

  it.each([
    'http://127.0.0.1:3000/api/notes', 'http://192.168.1.1/', 'http://169.254.169.254/latest', 'http://2130706433/',
    'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://[fd00::1]/', 'file:///etc/passwd',
  ])('refuses %s without a request', async (target) => {
    fetchMock.mockResolvedValueOnce(to(target));
    await expect(fetchTextWithTimeout(START)).rejects.toThrow(/Redirect to/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a public name when one of its addresses is local', async () => {
    lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }, { address: '10.1.2.3', family: 4 }]);
    fetchMock.mockResolvedValueOnce(to('https://inside.example/'));
    await expect(fetchTextWithTimeout(START)).rejects.toThrow('local address');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives a token only to the site it is meant for', async () => {
    fetchMock.mockResolvedValueOnce(to('/b')).mockResolvedValueOnce(to('https://other.example/')).mockResolvedValueOnce(new Response('ok'));
    await fetchTextWithTimeout(START, { headers: { Authorization: 'Bearer made-up' } });
    expect([sent(0).Authorization, sent(1).Authorization, sent(2).Authorization]).toEqual(['Bearer made-up', 'Bearer made-up', undefined]);
  });

  it('stops after five redirects and still understands "not modified"', async () => {
    fetchMock.mockImplementation(async () => to('/again'));
    await expect(fetchTextWithTimeout(START)).rejects.toThrow('Too many redirects');
    expect(fetchMock).toHaveBeenCalledTimes(6);
    fetchMock.mockReset().mockResolvedValueOnce(new Response(null, { status: 304 }));
    expect(await fetchConditional(START, { validators: { etag: '"a"' } })).toEqual({ notModified: true });
  });

  it('knows public from local addresses', () => {
    for (const a of ['8.8.8.8', '2606:4700::1111']) expect(isLocalAddress(a), a).toBe(false);
    for (const a of ['0.0.0.0', '172.31.0.1', '100.64.0.1', '::', 'fe80::1', 'no address']) expect(isLocalAddress(a), a).toBe(true);
  });
});
