'use client';

import React, { useContext } from 'react';
import { WatchlistContext } from './useWatchlist';
import { findPin } from './watchlist-client';
import { useText } from './useText';

interface PinButtonProps {
  id: string;
  label: string;
  /** A suggestion can only be added here; it is removed in the list above it. */
  suggestion?: boolean;
}

export function PinButton({ id, label, suggestion = false }: Readonly<PinButtonProps>) {
  const { t } = useText();
  const { entries, toggleItem, addSuggestion } = useContext(WatchlistContext);
  const pinned = Boolean(findPin(entries, id, suggestion));

  return (
    <button
      type="button"
      aria-pressed={pinned}
      aria-label={t('Pin {label}', { label })}
      aria-disabled={suggestion && pinned ? true : undefined}
      title={pinned ? t('On your watchlist') : t('Add to your watchlist')}
      onClick={() => {
        if (!suggestion) void toggleItem(id);
        else if (!pinned) void addSuggestion(id);
      }}
      className={`w-[52px] shrink-0 text-[9px] font-bold tracking-wide cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${
        pinned ? 'text-[var(--accent)]' : 'text-[#6d7c90] hover:text-white'
      }`}
    >
      {pinned ? t('PINNED') : t('PIN')}
    </button>
  );
}
