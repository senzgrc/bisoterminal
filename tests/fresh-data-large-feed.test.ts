import { afterEach, expect, it, vi } from 'vitest';
import { parseFeedDate } from '@/lib/ingest/feed-text';
import { fetchRssFeed } from '@/lib/ingest/rss';
import type { FeedDefinition } from '@/lib/types';

const feed: FeedDefinition = { id: 'big', name: 'Big', url: 'https://example.test/rss', category: 'news' };
const entry = (n: number, size: number) =>
  `<item><title>Story ${n}</title><link>https://example.test/${n}</link>` +
  `<pubDate>Sat, 26 Dec 2026 0${9 - n}:00:00 GMT</pubDate><description>${'x'.repeat(size)}</description></item>`;

afterEach(() => vi.unstubAllGlobals());

it.each([['stream', false], ['plain text', true]])(
  'fresh-data-constraint a feed over 5 MB (%s) keeps its newest complete entries',
  async (_kind, plain) => {
    const xml = `<?xml version="1.0"?><rss><channel><title>Big</title>${[1, 2, 3, 4].map((n) => entry(n, 1_800_000)).join('')}</channel></rss>`;
    vi.stubGlobal('fetch', async () => (plain ? { ok: true, status: 200, text: async () => xml } : new Response(xml)));
    const items = await fetchRssFeed(feed);
    expect(items.map((i) => i.title)).toEqual(['Story 1', 'Story 2']);
  }
);

it('fresh-data-constraint a feed within the limit is not cut', async () => {
  const xml = `<rss><channel>${[1, 2, 3].map((n) => entry(n, 10)).join('')}</channel></rss>`;
  vi.stubGlobal('fetch', async () => new Response(xml));
  expect(await fetchRssFeed(feed)).toHaveLength(3);
});

it('fresh-data-constraint a very long date is read in no time', () => {
  const start = performance.now();
  expect(parseFeedDate(`2026-12-26${' '.repeat(2_000_000)}x`)).toBe('2026-12-26T00:00:00.000Z');
  expect(parseFeedDate(`x${' '.repeat(2_000_000)}(a)`)).toBeNull();
  expect(performance.now() - start).toBeLessThan(200);
});
