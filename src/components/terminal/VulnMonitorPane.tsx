'use client';

import React, { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, Maximize2, Minimize2 } from 'lucide-react';
import type { CvssEpssQuadrantData, IntelItem, Severity } from '@/lib/types';
import { isUnscored, NOT_SCORED, severityText } from '@/lib/scoring/score-text';
import { fmtDueCountdown, severityBadgeClass } from './format';
import { VulnDistributionStrip } from './charts/SvgCharts';
import { PinButton } from './PinButton';
import { NoteMark } from './NoteMark';
import { useText } from './useText';

/** French names are cut by meaning, not after four letters. */
const SHORT_SEVERITY: Record<Severity, string> = {
  CRITICAL: 'CRIT',
  HIGH: 'HIGH',
  MEDIUM: 'MED',
  LOW: 'LOW',
  INFO: 'INFO',
};

interface VulnMonitorPaneProps {
  vulns: IntelItem[];
  /** The most recently published CVEs, added when sorting by NEWEST. */
  newestVulns?: IntelItem[];
  advisories: IntelItem[];
  selectedId: string | null;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onSelectItem: (item: IntelItem) => void;
  externalFilterPreset?: 'ALL' | 'KEV' | 'SECTOR' | 'CRIT' | 'EPSS' | 'ADV' | 'POC' | null;
  quadrantCounts?: CvssEpssQuadrantData['counts'];
  onOpenCharts?: () => void;
}

type VulnFilter = 'ALL' | 'KEV' | 'SECTOR' | 'CRIT' | 'EPSS' | 'ADV' | 'POC';
type VulnSort = 'PRIORITY' | 'CVSS' | 'EPSS' | 'NEWEST' | 'FIT';

export function VulnMonitorPane({
  vulns: topVulns,
  newestVulns,
  advisories,
  selectedId,
  isMaximized,
  onToggleMaximize,
  onSelectItem,
  externalFilterPreset,
  quadrantCounts,
  onOpenCharts,
}: Readonly<VulnMonitorPaneProps>) {
  const { t, lang, num, ago, en, known } = useText();
  const [filter, setFilter] = useState<VulnFilter>('ALL');
  const [sort, setSort] = useState<VulnSort>('PRIORITY');

  const activeFilter = externalFilterPreset ?? filter;

  const rows = useMemo(() => {
    let vulns = topVulns;
    if (sort === 'NEWEST' && newestVulns) {
      const shown = new Set(topVulns.map((i) => i.id));
      vulns = [...topVulns, ...newestVulns.filter((i) => !shown.has(i.id))];
    }
    let base = activeFilter === 'ADV' ? advisories : [...vulns, ...advisories];

    if (activeFilter === 'KEV') base = vulns.filter((i) => i.is_kev);
    else if (activeFilter === 'POC') base = vulns.filter((i) => Boolean(i.has_dark_poc));
    else if (activeFilter === 'SECTOR') base = base.filter((i) => i.sector_fit_score >= 20);
    else if (activeFilter === 'CRIT') base = base.filter((i) => (i.cvss_score ?? 0) >= 9.0 || i.severity === 'CRITICAL');
    else if (activeFilter === 'EPSS') base = vulns.filter((i) => (i.epss_score ?? 0) >= 0.3);

    return [...base].sort((a, b) => {
      switch (sort) {
        case 'CVSS':
          return (b.cvss_score ?? -1) - (a.cvss_score ?? -1) || b.biso_priority_score - a.biso_priority_score;
        case 'EPSS':
          return (b.epss_score ?? -1) - (a.epss_score ?? -1) || b.biso_priority_score - a.biso_priority_score;
        case 'NEWEST':
          return b.published_at.localeCompare(a.published_at);
        case 'FIT':
          return b.sector_fit_score - a.sector_fit_score || b.biso_priority_score - a.biso_priority_score;
        default:
          return b.biso_priority_score - a.biso_priority_score || b.published_at.localeCompare(a.published_at);
      }
    });
  }, [topVulns, newestVulns, advisories, activeFilter, sort]);

  return (
    <section className="terminal-pane">
      <div className="terminal-pane-header">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-bold tracking-wider text-[var(--accent)]">
            {t('03 // CVE · CISA KEV · ADVISORY MONITOR')}
          </span>
          <span className="text-[10px] text-[#7d8b9d]">({rows.length})</span>
        </div>

        <div className="flex items-center gap-1 flex-wrap justify-end">
          {(
            [
              ['ALL', t('ALL')],
              ['KEV', t('KEV ONLY')],
              ['POC', t('DARK PoC')],
              ['SECTOR', t('STACK')],
              ['CRIT', t('CRIT 9+')],
              ['EPSS', t('EPSS≥30%')],
              ['ADV', t('ADVISORIES')],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-1.5 py-0.5 text-[10px] cursor-pointer tracking-wide ${
                activeFilter === key
                  ? key === 'KEV'
                    ? 'bg-[#ff3b30] text-white font-bold'
                    : 'bg-[var(--accent)] text-black font-bold'
                  : 'bg-[#101620] text-[#8b9bb0] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}

          <div className="flex items-center gap-1 ml-1 pl-1 border-l border-[#232d3d] text-[10px] text-[#7d8b9d]">
            <ArrowDownWideNarrow className="w-3 h-3 text-[#ff9900]" />
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as VulnSort)}
              className="bg-[#0e141d] border border-[#232d3d] text-[#e6edf3] text-[10px] px-1 py-0.5 focus:outline-none focus:border-[var(--accent)]"
              aria-label={t('Sort vulnerabilities')}
            >
              <option value="PRIORITY">{t('BISO PRI')}</option>
              <option value="CVSS">{t('CVSS')}</option>
              <option value="EPSS">{t('EPSS%')}</option>
              <option value="FIT">{t('SECTOR FIT')}</option>
              <option value="NEWEST">{t('NEWEST')}</option>
            </select>
          </div>

          <button
            type="button"
            onClick={onToggleMaximize}
            className="terminal-btn p-1 ml-0.5"
            title={isMaximized ? t('Restore 4-pane grid') : t('Maximize pane')}
          >
            {isMaximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Inline CVSS/EPSS/KEV Distribution Strip */}
      {quadrantCounts && (
        <VulnDistributionStrip counts={quadrantCounts} onOpenCharts={onOpenCharts} />
      )}

      {/* In a narrow window the French labels need the table to scroll sideways. */}
      <div className={`contents ${lang === 'fr' ? 'max-sm:flex max-sm:flex-col max-sm:flex-1 max-sm:min-h-0 max-sm:overflow-x-auto max-sm:[&>*]:min-w-[640px]' : ''}`}>
      {/* Table Header */}
      <div className="grid grid-cols-[126px_54px_46px_54px_40px_1fr_76px] gap-2 pl-2.5 pr-[62px] py-1 bg-[#0a0e15] border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase tracking-wider shrink-0">
        <span>{t('IDENTIFIER')}</span>
        <span>{t('SEV')}</span>
        <span className="text-right">{t('CVSS')}</span>
        <span className="text-right">{t('EPSS')}</span>
        <span className="text-right">{t('PRI')}</span>
        <span>{t('VENDOR / SUMMARY')}</span>
        <span className="text-right">{t('SLA / AGE')}</span>
      </div>

      {/* Rows */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#131a24]">
        {rows.length === 0 ? (
          <div className="p-4 text-xs text-[#6d7c90]">
            {t('No vulnerabilities match this filter. Click [F8 SYNC] to fetch live CISA KEV, NVD CVE, EPSS & Advisories.')}
          </div>
        ) : (
          rows.map((item) => {
            const isSelected = selectedId === item.id;
            const due = item.is_kev ? fmtDueCountdown(item.kev_due_date, lang) : null;
            const vendorHeadline =
              item.matched_vendors.length > 0
                ? item.matched_vendors.slice(0, 2).join(' · ').toUpperCase()
                : item.vendors.length > 0
                  ? item.vendors.slice(0, 2).join(' · ').toUpperCase()
                  : item.source_name.toUpperCase();

            return (
              <div key={item.id} className="relative flex">
                <button
                  type="button"
                  onClick={() => onSelectItem(item)}
                  className={`flex-1 min-w-0 text-left grid grid-cols-[126px_54px_46px_54px_40px_1fr_76px] gap-2 px-2.5 py-1.5 text-[11px] items-center cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#1a2433] border-l-2 border-l-[var(--accent)]'
                      : 'hover:bg-[#101722]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[#00d4ff] font-semibold truncate">{item.id}</div>
                    <div className="flex items-center gap-1 mt-0.5">
                      {item.is_kev && (
                        <span className="px-1 bg-[#ff3b30] text-white text-[9px] font-bold">{t('KEV')}</span>
                      )}
                      {item.has_dark_poc && (
                        <span className="px-1 bg-[#a855f7] text-white text-[9px] font-bold">{t('PoC')}</span>
                      )}
                      {item.item_type === 'advisory' && (
                        <span className="px-1 bg-[#1e2c40] text-[#7cc4fa] text-[9px] font-bold">{t('ADV')}</span>
                      )}
                      {(item.kev_ransomware_use ?? '').toLowerCase() === 'known' && (
                        <span className="px-1 bg-[#ff9900]/25 text-[#ffb020] text-[9px] font-bold">{t('RANSOM')}</span>
                      )}
                    </div>
                  </div>

                  <div>
                    {severityText(item) === NOT_SCORED ? (
                      <span className="text-[#4a5768]" title={known(NOT_SCORED)}>
                        —
                      </span>
                    ) : (
                      <span className={`px-1 py-0.5 text-[9px] font-bold ${severityBadgeClass(item.severity)}`}>
                        {lang === 'fr' ? known(SHORT_SEVERITY[item.severity]) : item.severity.slice(0, 4)}
                      </span>
                    )}
                  </div>

                  <div className="text-right font-semibold">
                    {typeof item.cvss_score === 'number' ? (
                      <span
                        className={
                          item.cvss_score >= 9
                            ? 'text-[#ff5c52]'
                            : item.cvss_score >= 7
                              ? 'text-[#ffb020]'
                              : 'text-[#cfd9e6]'
                        }
                      >
                        {num(item.cvss_score, 1)}
                      </span>
                    ) : (
                      <span className="text-[#4a5768]" title={isUnscored(item) ? known(NOT_SCORED) : undefined}>
                        —
                      </span>
                    )}
                  </div>

                  <div className="text-right font-semibold">
                    {typeof item.epss_score === 'number' ? (
                      <span
                        className={
                          item.epss_score >= 0.5
                            ? 'text-[#ff5c52]'
                            : item.epss_score >= 0.15
                              ? 'text-[#ffd60a]'
                              : 'text-[#8da1b8]'
                        }
                      >
                        {num(item.epss_score * 100, 1)}{t('%')}
                      </span>
                    ) : (
                      <span className="text-[#4a5768]">—</span>
                    )}
                  </div>

                  <div className="text-right">
                    <span
                      className={`font-bold ${
                        item.biso_priority_score >= 75
                          ? 'text-[#ff3b30]'
                          : item.biso_priority_score >= 55
                            ? 'text-[#ff9900]'
                            : 'text-[#9aa8ba]'
                      }`}
                    >
                      {Math.round(item.biso_priority_score)}
                    </span>
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-bold text-[#ffbe42] shrink-0">{vendorHeadline}</span>
                      {item.matched_regulations.slice(0, 1).map((r) => (
                        <span
                          key={r}
                          className="px-1 text-[9px] bg-[#00d4ff]/15 text-[#00d4ff] shrink-0"
                        >
                          {r}
                        </span>
                      ))}
                    </div>
                    <div lang={en} className="text-[11px] text-[#cfd9e6] truncate" title={item.title}>
                      {item.title}
                    </div>
                  </div>

                  <div className="text-right text-[10px]">
                    {due ? (
                      <span
                        suppressHydrationWarning
                        className={`font-bold ${
                          due.overdue
                            ? 'text-[#ff3b30]'
                            : due.urgent
                              ? 'text-[#ffb020]'
                              : 'text-[#9aa8ba]'
                        }`}
                      >
                        {due.label}
                      </span>
                    ) : (
                      <span className="text-[#7d8b9d]" suppressHydrationWarning>
                        {ago(item.published_at)}
                      </span>
                    )}
                  </div>
                </button>
                <NoteMark id={item.id} className="absolute left-0.5 top-0.5" />
                <PinButton id={item.id} label={item.title} />
              </div>
            );
          })
        )}
      </div>
      </div>
    </section>
  );
}
