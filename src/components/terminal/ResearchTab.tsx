'use client';

import React from 'react';
import { filterByPublisher } from '@/lib/research';
import type { ResearchReport } from '@/lib/types';
import { fmtDateShort } from './format';
import { useText } from './useText';

interface ResearchTabProps {
  reports: ResearchReport[];
  publishers: string[];
  publisher: string;
  onPublisherChange: (publisher: string) => void;
  selectedId: string | null;
  onInspectId: (id: string) => void;
}

export function ResearchTab({
  reports,
  publishers,
  publisher,
  onPublisherChange,
  selectedId,
  onInspectId,
}: Readonly<ResearchTabProps>) {
  const { t, lang, en } = useText();
  const rows = filterByPublisher(reports, publisher);

  return (
    <>
      <div className="flex items-center gap-2 px-2.5 py-1 bg-[#0a0e15] border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase tracking-wider shrink-0">
        <label className="flex items-center gap-2">
          {t('PUBLISHER')}
          <select
            value={publisher}
            onChange={(e) => onPublisherChange(e.target.value)}
            className="bg-[#101620] text-[#c3cedc] border border-[#1d2634] px-1 py-0.5 text-[10px]"
          >
            {[t('ALL'), ...publishers].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[#131a24]">
        {rows.length === 0 ? (
          <div className="p-4 text-xs text-[#6d7c90]">{t('No research reports match this filter.')}</div>
        ) : (
          rows.map((r) => (
            <article
              key={r.id}
              className={`flex items-start gap-2 px-2.5 py-1.5 ${
                selectedId === r.id ? 'bg-[#1a2433] border-l-2 border-l-[var(--accent)]' : ''
              }`}
            >
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#7d8b9d]">
                  <span className="text-[#00d4ff] font-medium">{r.publisher}</span>
                  <span>{fmtDateShort(r.published_at, undefined, lang)}</span>
                  {r.is_new && <span className="px-1 font-bold bg-[#ff9900]/20 text-[#ffb020]">{t('NEW')}</span>}
                  {r.threat_research && (
                    <span className="px-1 font-bold bg-[#17202d] text-[#8da1b8]">{t('THREAT RESEARCH')}</span>
                  )}
                </div>
                {r.url ? (
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-prose text-[12px] text-[#00d4ff] leading-snug hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
                  >
                    <span lang={en}>{r.title}</span>
                  </a>
                ) : (
                  <div lang={en} className="font-prose text-[12px] text-[#e6edf3] leading-snug">{r.title}</div>
                )}
                <p lang={en} className="font-prose text-[12px] text-[#c3cedc] leading-snug mt-0.5">{r.summary}</p>
                <div className="flex flex-wrap items-center gap-1 mt-1 text-[10px] text-[#7d8b9d]">
                  <span>{t('FIT')}{' '}{Math.round(r.sector_fit_score)}</span>
                  {r.matched_vendors.map((v) => (
                    <span key={v} className="px-1 text-[9px] bg-[#00d4ff]/10 text-[#00d4ff] uppercase">
                      {v}
                    </span>
                  ))}
                  {r.matched_regulations.map((reg) => (
                    <span key={reg} className="px-1 text-[9px] bg-[#17202d] text-[#8da1b8]">
                      {reg}
                    </span>
                  ))}
                </div>
              </div>
              <button
                type="button"
                aria-label={t('Inspect {title}', { title: r.title })}
                onClick={() => onInspectId(r.id)}
                className="terminal-btn text-[10px] shrink-0"
              >
                {t('INSPECT')}
              </button>
            </article>
          ))
        )}
      </div>
    </>
  );
}
