'use client';

import { useEffect, useState } from 'react';
import type { SearchRow, SearchScope } from '@/lib/db/search';

const WAIT_MS = 200;
const LIMIT_MS = 5000;

/**
 * Asks the server for rows after a pause in typing. `rows` is null while the answer for this
 * request is missing, so that an older answer never shows.
 */
export function useCommandSearch(request: { q: string; scope: SearchScope } | null) {
  const key = request ? `${request.scope}|${request.q}` : null;
  const [result, setResult] = useState<{ key: string; rows: SearchRow[] | null } | null>(null);

  useEffect(() => {
    // A good answer for the same request is used again; a failed one is asked again.
    if (key === null || (result?.key === key && result.rows)) return;
    setResult(null);
    const bar = key.indexOf('|');
    const controller = new AbortController();
    let live = true;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const wait = setTimeout(async () => {
      limit = setTimeout(() => controller.abort(), LIMIT_MS);
      let rows: SearchRow[] | null = null;
      try {
        const res = await fetch('/api/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: key.slice(bar + 1), scope: key.slice(0, bar) }),
          signal: controller.signal,
        });
        if (res.ok) rows = ((await res.json()) as { results: SearchRow[] }).results;
      } catch {
        // shown as a failed search
      }
      clearTimeout(limit);
      if (live) setResult({ key, rows });
    }, WAIT_MS);
    return () => {
      live = false;
      clearTimeout(wait);
      clearTimeout(limit);
      controller.abort();
    };
    // Only a new request matters, not the answer stored by this effect.
  }, [key]);

  const current = key !== null && result?.key === key ? result : null;
  return { rows: current?.rows ?? null, failed: current !== null && current.rows === null };
}
