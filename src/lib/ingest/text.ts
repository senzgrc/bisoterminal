import type { RawIntelItem } from '../types';

/** Returns the link if it is http(s), otherwise ''. Feed links are untrusted and end up in href. */
export function safeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? value : '';
  } catch {
    return '';
  }
}

/** Limits for the text and link of any feed entry: stored items are read on every dashboard load. */
export const MAX_FEED_TITLE = 300;
const MAX_FEED_LINK = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function feedLink(raw: string): string {
  return raw.length > MAX_FEED_LINK ? '' : safeHttpUrl(raw);
}

/** `null` for a date in the future: it would keep the entry on top of its list. */
export function pastDate(iso: string | null): string | null {
  return iso !== null && Date.parse(iso) > Date.now() + DAY_MS ? null : iso;
}

/** The limits for every source, whatever its parser does. A future date counts as no date. */
export function withinLimits(item: RawIntelItem): RawIntelItem {
  const nowIso = new Date().toISOString();
  const published = pastDate(item.published_at);
  return {
    ...item,
    title: capText(item.title, MAX_FEED_TITLE),
    url: feedLink(item.url),
    published_at: published ?? nowIso,
    updated_at: pastDate(item.updated_at) ?? published ?? nowIso,
    ...(published === null ? { date_missing: true } : {}),
  };
}

/**
 * A match ends with `close`, so nothing after the last one is searched. Without
 * that, every unclosed opener scans to the end of the text (quadratic time).
 */
export function replaceUpToLast(text: string, close: RegExp, pattern: RegExp, by: string): string {
  let end = 0;
  for (const m of text.matchAll(close)) end = m.index + m[0].length;
  return text.slice(0, end).replace(pattern, by) + text.slice(end);
}

/** Half of a pair or a number out of range is not a character, and breaks encodeURIComponent. */
function characterOf(code: number): string {
  return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? ' ' : String.fromCodePoint(code);
}

export function stripHtml(input: string): string {
  let out = replaceUpToLast(input, /\]\]>/g, /<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  out = replaceUpToLast(out, /<\/script>/gi, /<script[\s\S]*?<\/script>/gi, ' ');
  out = replaceUpToLast(out, /<\/style>/gi, /<style[\s\S]*?<\/style>/gi, ' ');
  out = replaceUpToLast(out, />/g, /<[^>]+>/g, ' ');
  return out
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replace(/&#39;|&apos;/g, "'")
    .replaceAll('&nbsp;', ' ')
    .replace(/&#(\d+);/g, (_, code) => characterOf(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cuts an untrusted field to a length, before any pattern runs on it. */
export function capText(raw: unknown, max: number): string {
  // A cut can split a surrogate pair, and a lone surrogate makes encodeURIComponent throw.
  return String(raw ?? '')
    .slice(0, max)
    .replace(/\p{Surrogate}/gu, '');
}

export function parseIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function normalizeIsoDate(raw: unknown): string {
  return parseIsoDate(raw) ?? new Date().toISOString();
}

export function extractFirstCveId(text: string): string | null {
  const match = /\bCVE-\d{4}-\d{4,7}\b/i.exec(text);
  return match ? match[0].toUpperCase() : null;
}
