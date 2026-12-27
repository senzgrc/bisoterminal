'use client';

import { createContext, useCallback, useRef } from 'react';
import type { WatchlistEntry } from '@/lib/types';
import { findPin, sendSuggestion, sendWatchlist, type WatchResult } from './watchlist-client';

export interface WatchlistApi {
  entries: WatchlistEntry[];
  addTerm: (term: string) => Promise<boolean>;
  toggleItem: (id: string) => Promise<void>;
  addSuggestion: (id: string) => Promise<void>;
  remove: (entryId: string) => Promise<void>;
}

export const WatchlistContext = createContext<WatchlistApi>({
  entries: [],
  addTerm: async () => false,
  toggleItem: async () => {},
  addSuggestion: async () => {},
  remove: async () => {},
});

export function useWatchlist(
  entries: WatchlistEntry[],
  onEntries: (entries: WatchlistEntry[]) => void,
  notify: (msg: string) => void
) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(new Set<string>());
  /** Changes when a write starts and ends, so that an older poll can be recognised. */
  const revision = useRef(0);

  // One write at a time, so that an earlier answer never replaces a later list.
  const run = useCallback(
    (key: string, send: () => Promise<WatchResult>): Promise<boolean> => {
      if (pending.current.has(key)) return Promise.resolve(false);
      pending.current.add(key);
      const done = queue.current.then(async () => {
        revision.current += 1;
        const result = await send();
        revision.current += 1;
        pending.current.delete(key);
        if (result.ok) onEntries(result.entries);
        else notify(result.error);
        return result.ok;
      });
      queue.current = done;
      return done;
    },
    [onEntries, notify]
  );

  const addTerm = useCallback(
    (term: string) =>
      run(`term:${term.toLowerCase()}`, () => sendWatchlist('POST', { kind: 'term', term })),
    [run]
  );
  const remove = useCallback(
    async (entryId: string) => {
      await run(`entry:${entryId}`, () => sendWatchlist('DELETE', { id: entryId }));
    },
    [run]
  );
  const toggleItem = useCallback(
    async (id: string) => {
      const pin = findPin(entries, id);
      await run(`item:${id}`, () =>
        pin
          ? sendWatchlist('DELETE', { id: pin.id })
          : sendWatchlist('POST', { kind: 'item', item_id: id })
      );
    },
    [entries, run]
  );
  const addSuggestion = useCallback(
    async (id: string) => {
      await run(`item:${id}`, () => sendSuggestion(id));
    },
    [run]
  );

  return { entries, revision, addTerm, toggleItem, addSuggestion, remove };
}
