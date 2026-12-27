import type { WatchlistEntry } from '@/lib/types';

/** `null` when the text is not a WATCH command, `''` when it names no term. */
export function parseWatchCommand(raw: string): string | null {
  const match = /^watch(?:\s+([\s\S]+))?$/i.exec(raw.trim());
  return match ? (match[1] ?? '') : null;
}

export type WatchResult =
  | { ok: true; entries: WatchlistEntry[] }
  | { ok: false; status: number; error: string };

const FAILED = 'WATCHLIST REQUEST FAILED';

export async function sendWatchlist(method: 'POST' | 'DELETE', body: object): Promise<WatchResult> {
  try {
    const res = await fetch('/api/watchlist', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json()) as { entries?: WatchlistEntry[]; error?: unknown };
    if (res.ok && Array.isArray(json.entries)) return { ok: true, entries: json.entries };
    const error = !res.ok && typeof json.error === 'string' ? json.error : FAILED;
    return { ok: false, status: res.status, error };
  } catch {
    return { ok: false, status: 0, error: FAILED };
  }
}

/** A suggestion id is not always a stored item; then it is watched as a term. */
export async function sendSuggestion(id: string): Promise<WatchResult> {
  const asItem = await sendWatchlist('POST', { kind: 'item', item_id: id });
  if (asItem.ok || asItem.status !== 404) return asItem;
  return sendWatchlist('POST', { kind: 'term', term: id });
}

export function findPin(
  entries: WatchlistEntry[],
  id: string,
  orTerm = false
): WatchlistEntry | undefined {
  // Terms are stored with single spaces.
  const term = id.trim().replace(/\s+/g, ' ').toLowerCase();
  return entries.find((e) =>
    e.kind === 'item' ? e.item_id === id : orTerm && e.term.toLowerCase() === term
  );
}
