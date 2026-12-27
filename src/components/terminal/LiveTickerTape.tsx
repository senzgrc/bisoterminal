'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { IntelItem } from '@/lib/types';
import { tickerDurationSeconds } from './format';
import { useText } from './useText';

interface LiveTickerTapeProps {
  items: IntelItem[];
  sectorCode: string;
  onSelectItem: (item: IntelItem) => void;
}

export function LiveTickerTape({ items, sectorCode, onSelectItem }: Readonly<LiveTickerTapeProps>) {
  const { t, num, en } = useText();
  const trackRef = useRef<HTMLDivElement>(null);
  const [duration, setDuration] = useState(0);
  const isEmpty = items.length === 0;

  // Re-measures only when the track changes size, so an unchanged refresh cannot make it jump.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const observer = new ResizeObserver(() => {
      setDuration(tickerDurationSeconds(track.getBoundingClientRect().width / 2));
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, [isEmpty]);

  if (isEmpty) {
    return (
      <div className="bg-black border-b border-[#1e2633] px-3 py-1 text-[11px] text-[#7d8b9d] flex items-center justify-between shrink-0">
        <span className="text-[#ff9900] font-bold mr-3">{t('LIVE WIRE')}{' // '}{sectorCode}</span>
        <span>
          {t('Awaiting initial feed ingestion — click [F8 SYNC] to pull live CISA KEV, NVD CVE & RSS feeds.')}
        </span>
      </div>
    );
  }

  // Duplicate list once for seamless infinite CSS marquee
  const stream = [...items, ...items];

  return (
    <div className="ticker-container relative bg-black border-b border-[#1e2633] h-7 flex items-center overflow-hidden shrink-0">
      <div className="z-10 bg-[#ff9900] text-black font-bold text-[10px] tracking-widest px-2.5 h-full flex items-center shrink-0">
        {t('LIVE {sector}', { sector: sectorCode })}
      </div>

      <div
        className="ticker-viewport overflow-hidden flex-1"
        onBlur={(e) => {
          // Focusing an off-screen item scrolls this box; undo that once focus leaves.
          if (e.currentTarget.contains(e.relatedTarget)) return;
          if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
          e.currentTarget.scrollLeft = 0;
        }}
      >
        <div
          ref={trackRef}
          className="ticker-track items-center"
          style={{ animationDuration: `${duration}s` }}
        >
          {stream.map((item, idx) => {
            const isDark = item.item_type === 'dark_leak';
            const isCrit = item.is_kev || item.severity === 'CRITICAL';
            const badgeColor = isDark
              ? 'text-[#ff4560]'
              : item.is_kev
                ? 'text-[#ff3b30]'
                : item.severity === 'CRITICAL'
                  ? 'text-[#ff5c52]'
                  : item.item_type === 'advisory'
                    ? 'text-[#00d4ff]'
                    : 'text-[#ff9900]';

            return (
              <button
                key={`${item.id}-${idx}`}
                type="button"
                onClick={(e) => {
                  // A mouse click must not leave focus behind, which could keep the ticker paused.
                  if (e.detail > 0) e.currentTarget.blur();
                  onSelectItem(item);
                }}
                className="flex items-center gap-2 mx-3 text-[11px] hover:bg-[#141b26] px-1.5 py-0.5 cursor-pointer whitespace-nowrap"
              >
                <span className={`font-bold ${badgeColor}`}>
                  {t(isDark ? '▲ LEAK' : item.is_kev ? '▲ KEV' : isCrit ? '▲ CRIT' : '● WIRE')}
                </span>
                <span className="text-[#00d4ff] font-semibold">
                  {item.cve_id || item.source_name.toUpperCase()}
                </span>
                {typeof item.cvss_score === 'number' && (
                  <span className="text-[#ffb020]">{t('CVSS')}{' '}{num(item.cvss_score, 1)}</span>
                )}
                {typeof item.epss_score === 'number' && item.epss_score >= 0.1 && (
                  <span className="text-[#00e676]">{t('EPSS')}{' '}{num(item.epss_score * 100)}{t('%')}</span>
                )}
                <span className="text-[#dce4ee] max-w-[340px] truncate" lang={en}>{item.title}</span>
                <span className="text-[#394659]">|</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
