'use client';

import React, { useMemo, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import type { IntelItem, ResearchReport } from '@/lib/types';
import { filterByPublisher } from '@/lib/research';
import { fmtDateShort, fmtTimeShort } from './format';
import { useBrowserZone } from './useBrowserZone';
import { ResearchTab } from './ResearchTab';
import { PinButton } from './PinButton';
import { NoteMark } from './NoteMark';
import { useText } from './useText';

interface NewsWirePaneProps {
  wire: IntelItem[];
  advisories: IntelItem[];
  research: ResearchReport[];
  researchPublishers: string[];
  onInspectId: (id: string) => void;
  sectorCode: string;
  selectedId: string | null;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onSelectItem: (item: IntelItem) => void;
  initialFilter?: WireFilter;
}

type WireFilter = 'SECTOR' | 'ALL' | 'RANSOMWARE' | 'REGULATORY' | 'ADVISORIES' | 'RESEARCH';

export function NewsWirePane({
  wire,
  advisories,
  research,
  researchPublishers,
  onInspectId,
  sectorCode,
  selectedId,
  isMaximized,
  onToggleMaximize,
  onSelectItem,
  initialFilter = 'SECTOR',
}: Readonly<NewsWirePaneProps>) {
  const { t, lang, en, known } = useText();
  const [filter, setFilter] = useState<WireFilter>(initialFilter);
  const timeZone = useBrowserZone();

  const [chosenPublisher, setChosenPublisher] = useState('ALL');
  // A publisher that has left the list no longer filters.
  const publisher = researchPublishers.includes(chosenPublisher) ? chosenPublisher : 'ALL';
  const isResearch = filter === 'RESEARCH';

  const rows = useMemo(() => {
    if (filter === 'ADVISORIES') {
      return [...advisories].sort((a, b) => b.published_at.localeCompare(a.published_at));
    }
    if (filter === 'SECTOR') {
      const matched = wire.filter((i) => i.sector_fit_score >= 15);
      // If initial feed has few sector matches, fall back gracefully to top prioritized wire
      return matched.length > 0 ? matched : wire;
    }
    if (filter === 'RANSOMWARE') {
      return wire.filter((i) => i.tags.includes('RANSOMWARE'));
    }
    if (filter === 'REGULATORY') {
      return wire.filter((i) => i.matched_regulations.length > 0);
    }
    return wire;
  }, [wire, advisories, filter]);

  return (
    <section className="terminal-pane">
      <div className="terminal-pane-header">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-bold tracking-wider text-[var(--accent)]">
            {t('02 // CYBER NEWS WIRE')}
          </span>
          <span className="text-[10px] text-[#7d8b9d]">
            {isResearch
              ? t('({n} REPORTS)', { n: filterByPublisher(research, publisher).length })
              : t('({n} STORIES)', { n: rows.length })}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1">
          {(
            [
              ['SECTOR', t('{sector} FOCUS', { sector: sectorCode })],
              ['ALL', t('ALL WIRE')],
              ['RANSOMWARE', t('RANSOM')],
              ['REGULATORY', t('REG')],
              ['ADVISORIES', t('ADVISORIES')],
              ['RESEARCH', t('RESEARCH')],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-1.5 py-0.5 text-[10px] cursor-pointer tracking-wide ${
                filter === key
                  ? 'bg-[var(--accent)] text-black font-bold'
                  : 'bg-[#101620] text-[#8b9bb0] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={onToggleMaximize}
            className="terminal-btn p-1 ml-1"
            title={isMaximized ? t('Restore 4-pane grid') : t('Maximize pane')}
          >
            {isMaximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {isResearch ? (
        <ResearchTab
          reports={research}
          publishers={researchPublishers}
          publisher={publisher}
          onPublisherChange={setChosenPublisher}
          selectedId={selectedId}
          onInspectId={onInspectId}
        />
      ) : (
        <>
          {/* Column Header */}
          <div className="grid grid-cols-[66px_112px_1fr_44px] gap-2 pl-2.5 pr-[62px] py-1 bg-[#0a0e15] border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase tracking-wider shrink-0">
            <span>{t('TIME')}</span>
            <span>{t('SOURCE')}</span>
            <span>{t('HEADLINE / SECTOR TAGS')}</span>
            <span className="text-right">{t('FIT')}</span>
          </div>

          {/* Wire Rows */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#131a24]">
            {rows.length === 0 ? (
              <div className="p-4 text-xs text-[#6d7c90]">
                {t('No wire items match this filter. Click [F8 SYNC] or switch to ALL WIRE.')}
              </div>
            ) : (
              rows.map((item) => {
                const isSelected = selectedId === item.id;
                const highFit = item.sector_fit_score >= 30;
                return (
                  <div key={item.id} className="relative flex">
                    <button
                      type="button"
                      onClick={() => onSelectItem(item)}
                      className={`flex-1 min-w-0 text-left grid grid-cols-[66px_112px_1fr_44px] gap-2 px-2.5 py-1.5 text-[11px] items-start cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-[#1a2433] border-l-2 border-l-[var(--accent)]'
                          : 'hover:bg-[#101722]'
                      }`}
                    >
                      <div className="text-[10px] leading-tight">
                        <div className="text-[#ff9900] font-semibold">{fmtTimeShort(item.published_at, timeZone, lang)}</div>
                        <div className="text-[#5e6d80]">{fmtDateShort(item.published_at, timeZone, lang)}</div>
                      </div>

                      <div className="text-[10px] text-[#00d4ff] truncate font-medium pt-0.5" title={item.source_name}>
                        {item.source_name}
                      </div>

                      <div className="min-w-0">
                        <div
                          className={`leading-snug truncate ${
                            highFit ? 'text-[#f2f6fa] font-medium' : 'text-[#c3cedc]'
                          }`}
                          lang={en}
                          title={item.title}
                        >
                          {item.title}
                        </div>
                        {(item.tags.length > 0 || item.matched_vendors.length > 0) && (
                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                            {item.tags.slice(0, 4).map((tag) => (
                              <span
                                key={tag}
                                className={`px-1 text-[9px] font-bold tracking-wide ${
                                  tag === 'RANSOMWARE' || tag === '0-DAY' || tag === 'KEV'
                                    ? 'bg-[#ff3b30]/20 text-[#ff6b63]'
                                    : tag === sectorCode
                                      ? 'bg-[#ff9900]/20 text-[#ffb020]'
                                      : 'bg-[#17202d] text-[#8da1b8]'
                                }`}
                              >
                                {known(tag)}
                              </span>
                            ))}
                            {item.matched_vendors.slice(0, 2).map((v) => (
                              <span
                                key={v}
                                className="px-1 text-[9px] bg-[#00d4ff]/10 text-[#00d4ff] uppercase"
                              >
                                {v}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="text-right pt-0.5">
                        <span
                          className={`text-[11px] font-bold ${
                            item.sector_fit_score >= 45
                              ? 'text-[#ff9900]'
                              : item.sector_fit_score >= 20
                                ? 'text-[#00e676]'
                                : 'text-[#5a697c]'
                          }`}
                        >
                          {Math.round(item.sector_fit_score)}
                        </span>
                      </div>
                    </button>
                    <NoteMark id={item.id} className="absolute left-0.5 top-0.5" />
                    <PinButton id={item.id} label={item.title} />
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </section>
  );
}
