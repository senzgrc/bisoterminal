'use client';

import React, { useCallback, useId, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { ThreatIndex, ThreatIndexComponent } from '@/lib/types';
import type { PlainKey } from '@/lib/i18n';
import { threatLevelColor } from './format';
import { useText } from './useText';
import { useDismiss } from './useDismiss';

const COMPONENT_TEXT: Record<ThreatIndexComponent['id'], { name: PlainKey; note?: PlainKey }> = {
  top_priority: {
    name: 'Average priority of the top 15 sector items',
    note: 'Average after age weighting. Items count fully for 7 days, then less each day, down to 40% after 90 days.',
  },
  recent_kev: {
    name: 'KEVs added in the last 7 days',
    note: 'Counts all new KEVs, not only those matching the sector.',
  },
  sector_kev: { name: 'KEVs matching the sector', note: 'Sector KEVs added in the last 30 days.' },
  sector_news: { name: 'Sector news in the last 24 hours' },
};

// Must match the level limits in computeThreatIndex.
const LEVELS = 'Levels: GUARDED below 40, ELEVATED from 40, HIGH from 62, CRITICAL from 80.';

const ARROW_NOTE = 'The arrow shows how much the score changed in the last 24 hours. It does not reflect changes to EPSS or CVSS values.';

export function RiskIndexPanel({ index }: Readonly<{ index: ThreatIndex }>) {
  const { t, num, known } = useText();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, wrapperRef, close);

  const deltaSign = index.delta_24h > 0 ? '▲' : index.delta_24h < 0 ? '▼' : '■';
  const deltaColor =
    index.delta_24h > 0 ? 'text-[#ff3b30]' : index.delta_24h < 0 ? 'text-[#00e676]' : 'text-[#7d8b9d]';
  const pointsSum = Math.round(index.components.reduce((sum, c) => sum + c.points, 0) * 10) / 10;

  return (
    <div ref={wrapperRef} className="sm:relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={t('How RISK IDX is calculated')}
        className={`flex items-center gap-1.5 px-2 py-0.5 border text-xs font-bold cursor-pointer ${threatLevelColor(index.level)}`}
      >
        <ShieldAlert className="w-3.5 h-3.5" />
        <span>{t('RISK IDX')} {num(index.score, 1)}</span>
        <span className={`text-[10px] ${deltaColor}`}>
          {deltaSign} {num(Math.abs(index.delta_24h), 1)}
        </span>
        <span className="text-[10px] opacity-90">[{t(index.level)}]</span>
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={t('How RISK IDX is calculated')}
          className="absolute top-full left-0 z-40 w-[380px] max-w-[calc(100vw-1.5rem)] max-h-[70vh] overflow-y-auto bg-[#0d121a] border border-[#2d3849] p-2.5 text-[11px] text-[#c9d4e0]"
        >
          <table className="w-full">
            <thead>
              <tr className="text-[10px] text-[#6d7c90] uppercase border-b border-[#19212d]">
                <th className="text-left font-normal">{t('Component')}</th>
                <th className="text-right font-normal pl-2">{t('Value')}</th>
                <th className="text-right font-normal pl-2">{t('Points')}</th>
                <th className="text-right font-normal pl-2">{t('Max')}</th>
              </tr>
            </thead>
            <tbody>
              {index.components.map((c) => {
                const { name, note } = COMPONENT_TEXT[c.id];
                const emptyNote =
                  c.points === 0
                    ? 'No items to score yet.'
                    : 'No item matches the sector, so a fixed average of 18 is used.';
                return (
                  <tr key={c.id} className="align-top">
                    <td className="py-0.5">
                      {t(name)}
                      {note && <div className="text-[10px] text-[#7d8b9d]">{t(note)}</div>}
                      {c.value === null && <div className="text-[10px] text-[#7d8b9d]">{t(emptyNote)}</div>}
                    </td>
                    <td className="text-right py-0.5 pl-2">{c.value === null ? '—' : known(String(c.value))}</td>
                    <td className="text-right py-0.5 pl-2 font-bold text-[#e6edf3]">{num(c.points, 1)}</td>
                    <td className="text-right py-0.5 pl-2 text-[#7d8b9d]">{c.max}</td>
                  </tr>
                );
              })}
              <tr className="border-t border-[#19212d] font-bold text-[#e6edf3]">
                <td className="py-0.5">{t('Total')}</td>
                <td />
                <td className="text-right py-0.5 pl-2">{num(index.score, 1)}</td>
                <td />
              </tr>
            </tbody>
          </table>
          {pointsSum > index.score && (
            <p className="mt-1.5 text-[#ffb020]">{t('The points add up to more than 100, so the total is cut to 100.')}</p>
          )}
          <p className="mt-1.5">{t(LEVELS)}</p>
          <p className="mt-1.5 text-[#7d8b9d]">{t(ARROW_NOTE)}</p>
        </div>
      )}
    </div>
  );
}
