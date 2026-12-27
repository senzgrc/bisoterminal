'use client';

import React, { useContext, useState } from 'react';
import type { BriefWatchItem } from '@/lib/types';
import { PinButton } from './PinButton';
import { WatchlistContext } from './useWatchlist';
import { useText } from './useText';

interface WatchlistTabProps {
  suggestions: BriefWatchItem[];
  onInspectId: (id: string) => void;
}

const HEADING = 'text-[10px] uppercase tracking-widest text-[#7d8b9d]';
const LINK =
  'block w-full text-left text-[12px] text-[#00d4ff] hover:underline cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]';

export function WatchlistTab({ suggestions, onInspectId }: Readonly<WatchlistTabProps>) {
  const { t, en } = useText();
  const { entries, addTerm, remove } = useContext(WatchlistContext);
  const [term, setTerm] = useState('');

  const handleSubmit = (e: React.SubmitEvent) => {
    e.preventDefault();
    if (!term.trim()) return;
    void addTerm(term.trim()).then((ok) => {
      if (ok) setTerm((current) => (current === term ? '' : current));
    });
  };

  return (
    <div className="space-y-1.5 [overflow-wrap:anywhere]">
      <div className={HEADING}>{t('MY WATCHLIST')}</div>
      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <input
          type="text"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          aria-label={t('Add a watchlist term')}
          placeholder={t('VENDOR, PRODUCT OR CVE ID')}
          className="flex-1 min-w-0 bg-black border border-[#2d3849] focus:border-[var(--accent)] px-2 py-1 text-xs text-[#ffb020] placeholder-[#566375] focus:outline-none"
        />
        <button type="submit" className="terminal-btn text-[10px] shrink-0">
          {t('ADD')}
        </button>
      </form>

      {entries.length === 0 && (
        <p className="font-prose text-[12px] text-[#8d9cb0]">
          {t('Nothing watched yet. Add a term above, use a PIN button, or type WATCH <TERM> in the command bar.')}
        </p>
      )}

      {entries.map((entry) => {
        const name = entry.kind === 'item' ? entry.title : entry.term;
        return (
          <div key={entry.id} className="flex items-start gap-2 bg-[#0d121a] border border-[#1e2633] px-2.5 py-2">
            <div className="min-w-0 flex-1">
              {entry.kind === 'term' ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-bold text-[#e6edf3]">{entry.term}</span>
                    <span className="text-[10px] text-[#ff9900]">
                      {entry.match_count} {entry.match_count === 1 ? t('MATCH') : t('MATCHES')}
                    </span>
                  </div>
                  {entry.matches.map((m) => (
                    <button key={m.id} type="button" onClick={() => onInspectId(m.id)} className={LINK}>
                      <span lang={en}>{m.title}</span>
                    </button>
                  ))}
                </>
              ) : entry.available ? (
                <button type="button" onClick={() => onInspectId(entry.item_id)} className={LINK}>
                  <span lang={en}>{entry.title}</span>
                </button>
              ) : (
                <>
                  <div lang={en} className="text-[12px] text-[#e6edf3]">{entry.title}</div>
                  <div className="text-[10px] text-[#7d8b9d]">{t('NO LONGER STORED')}</div>
                </>
              )}
            </div>
            <button
              type="button"
              aria-label={t('Remove {name}', { name })}
              onClick={() => void remove(entry.id)}
              className="terminal-btn text-[10px] shrink-0"
            >
              {t('REMOVE')}
            </button>
          </div>
        );
      })}

      <div className={`${HEADING} pt-2`}>{t('SUGGESTED')}</div>
      {suggestions.map((w, i) => (
        <div
          key={i}
          className="flex bg-[#0d121a] border border-[#1e2633] hover:border-[var(--accent)] transition-colors"
        >
          <button
            type="button"
            onClick={() => onInspectId(w.id)}
            className="flex-1 min-w-0 text-left hover:bg-[#141c28] px-2.5 py-2 cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[#00d4ff]">{w.id}</span>
              <span className="text-[10px] text-[#ff9900]">{t('INSPECT →')}</span>
            </div>
            <div className="text-[12px] text-[#e6edf3] font-medium truncate mt-0.5" lang={en}>{w.title}</div>
            <div className="font-prose text-[11px] text-[#8d9cb0] mt-0.5" lang={en}>{w.why_it_matters}</div>
          </button>
          <PinButton id={w.id} label={w.title} suggestion />
        </div>
      ))}
    </div>
  );
}
