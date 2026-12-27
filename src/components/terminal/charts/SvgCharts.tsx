'use client';

import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Maximize2 } from 'lucide-react';
import type {
  CvssEpssPoint,
  CvssEpssQuadrantData,
  CveYearComparison,
  CveYearSeries,
  RansomwareVelocityPoint,
  TechSurfaceBucket,
  TimeToExploitBucket,
} from '@/lib/types';
import { useText } from '../useText';

/** Compact 14-day inline sparkline for the Top Command Bar. */
export function MiniSparklineSvg({
  points,
  accent = '#ff9900',
}: Readonly<{
  points: Array<{ date: string; count: number }>;
  accent?: string;
}>) {
  const { t } = useText();
  const width = 68;
  const height = 18;
  if (points.length === 0) return null;

  const max = Math.max(1, ...points.map((p) => p.count));
  const stepX = points.length > 1 ? width / (points.length - 1) : width;

  const coords = points.map((p, i) => {
    const x = Math.round(i * stepX * 10) / 10;
    const y = Math.round((height - 2 - (p.count / max) * (height - 4)) * 10) / 10;
    return `${x},${y}`;
  });
  const areaPath = `M 0,${height} L ${coords.join(' L ')} L ${width},${height} Z`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="block shrink-0"
      role="img"
      aria-label={t('14-day sector threat velocity sparkline')}
    >
      <path d={areaPath} fill={accent} fillOpacity={0.18} />
      <polyline
        fill="none"
        stroke={accent}
        strokeWidth={1.5}
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
    </svg>
  );
}

/** Thin inline CVSS / EPSS / KEV proportion meter for Pane 03. */
export function VulnDistributionStrip({
  counts,
  onOpenCharts,
}: Readonly<{
  counts: CvssEpssQuadrantData['counts'];
  onOpenCharts?: () => void;
}>) {
  const { t, known } = useText();
  const total = counts.urgent + counts.stealth + counts.highCvssLowEpss + counts.low;
  if (total === 0) return null;

  const segs = [
    { id: 'urgent', label: 'URGENT (KEV/EPSS≥20% & CVSS≥7)', value: counts.urgent, color: '#ff3b30' },
    { id: 'stealth', label: 'STEALTH (EPSS≥20% & CVSS<7)', value: counts.stealth, color: '#a855f7' },
    { id: 'highcvss', label: 'HIGH CVSS / LOW EPSS', value: counts.highCvssLowEpss, color: '#ff9900' },
    { id: 'low', label: 'LOWER RISK', value: counts.low, color: '#2b394d' },
  ];

  return (
    <div className="px-2.5 py-1 bg-[#080c12] border-b border-[#19212d] flex items-center gap-2 text-[9.5px] shrink-0">
      <div className="flex-1 h-2 bg-black border border-[#1d2634] flex overflow-hidden">
        {segs.map((s) =>
          s.value > 0 ? (
            <div
              key={s.id}
              style={{ width: `${(s.value / total) * 100}%`, backgroundColor: s.color }}
              title={`${known(s.label)}${t(': ')}${s.value}`}
            />
          ) : null
        )}
      </div>
      <div className="hidden sm:flex items-center gap-2 text-[#8d9cb0] shrink-0">
        <span>
          <strong className="text-[#ff5c52]">{counts.urgent}</strong>{' '}{t('URG')}
        </span>
        <span>
          <strong className="text-[#c084fc]">{counts.stealth}</strong>{' '}{t('STLTH')}
        </span>
        <span>
          <strong className="text-[#ffb020]">{counts.highCvssLowEpss}</strong>{' '}{t('HI-CVSS')}
        </span>
      </div>
      {onOpenCharts && (
        <button
          type="button"
          onClick={onOpenCharts}
          className="text-[#00d4ff] hover:underline cursor-pointer font-bold shrink-0"
        >
          {t('QUADRANT →')}
        </button>
      )}
    </div>
  );
}

interface ChartFrameProps {
  title: string;
  subtitle: string;
  howToRead: string;
  badge?: string;
  onEnlarge?: () => void;
  children: React.ReactNode;
}

export function ChartFrame({
  title,
  subtitle,
  howToRead,
  badge,
  onEnlarge,
  children,
}: Readonly<ChartFrameProps>) {
  const { t, lang } = useText();
  const [showHelp, setShowHelp] = useState(false);

  return (
    <div className="bg-[#080b10] border border-[#1e2633] flex flex-col min-h-0">
      <div className="px-3 py-1.5 bg-[#0c1017] border-b border-[#19212d] flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className={`text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase ${lang === 'fr' ? '' : 'truncate'}`}>
              {title}
            </h3>
            {badge && (
              <span className="px-1.5 py-0.5 text-[9px] font-bold bg-[#141c28] border border-[#2d3849] text-[#00d4ff]">
                {badge}
              </span>
            )}
          </div>
          <p className={`text-[10px] text-[#7d8b9d] ${lang === 'fr' ? '' : 'truncate'}`}>{subtitle}</p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowHelp((v) => !v)}
            className="terminal-btn flex items-center gap-0.5 text-[9px] px-1.5 py-0.5"
            aria-expanded={showHelp}
          >
            {showHelp ? <ChevronDown className="w-2.5 h-2.5" /> : <ChevronRight className="w-2.5 h-2.5" />}
            <span>{t('HOW TO READ IT')}</span>
          </button>
          {onEnlarge && (
            <button
              type="button"
              onClick={onEnlarge}
              className="terminal-btn p-1"
              title={t('Enlarge chart')}
              aria-label={t('Enlarge {title}', { title })}
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {showHelp && (
        <div className="px-3 py-1.5 bg-[#0d131d] border-b border-[#19212d] font-prose text-[11px] text-[#b8c4d4] leading-snug">
          {howToRead}
        </div>
      )}

      <div className="flex-1 min-h-0 p-2.5">{children}</div>
    </div>
  );
}

/** Chart 1: CVSS (X) vs EPSS % (Y) Exploitation Quadrant Scatter. */
export function CvssEpssQuadrantChart({
  data,
  compact = false,
  onInspectId,
}: Readonly<{
  data: CvssEpssQuadrantData;
  compact?: boolean;
  onInspectId?: (id: string) => void;
}>) {
  const { t, num } = useText();
  const [hovered, setHovered] = useState<CvssEpssPoint | null>(null);
  const w = 440;
  const h = compact ? 165 : 220;
  const pad = { top: 14, right: 16, bottom: 26, left: 36 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const xOf = (cvss: number) => pad.left + (cvss / 10) * plotW;
  const yOf = (epss: number) => pad.top + plotH - (epss / 100) * plotH;

  const x7 = xOf(7);
  const y20 = yOf(20);

  return (
    <div className="space-y-1.5">
      <svg
        aria-label={t('CVSS score and EPSS probability of each CVE')}
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-auto block bg-black border border-[#17202d]"
      >
        {/* Urgent Quadrant Highlight (CVSS >= 7 & EPSS >= 20%) */}
        <rect
          x={x7}
          y={pad.top}
          width={pad.left + plotW - x7}
          height={y20 - pad.top}
          fill="#ff3b30"
          fillOpacity={0.08}
        />

        {/* Gridlines */}
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={`y-${v}`}>
            <line
              x1={pad.left}
              y1={yOf(v)}
              x2={w - pad.right}
              y2={yOf(v)}
              stroke="#161f2c"
              strokeWidth={1}
            />
            <text x={pad.left - 5} y={yOf(v) + 3} textAnchor="end" fontSize={8} fill="#6d7c90">
              {v}{t('%')}
            </text>
          </g>
        ))}
        {[0, 2, 4, 6, 7, 8, 10].map((v) => (
          <g key={`x-${v}`}>
            <line
              x1={xOf(v)}
              y1={pad.top}
              x2={xOf(v)}
              y2={h - pad.bottom}
              stroke={v === 7 ? '#ff9900' : '#161f2c'}
              strokeDasharray={v === 7 ? '3 3' : undefined}
              strokeOpacity={v === 7 ? 0.55 : 1}
              strokeWidth={1}
            />
            <text x={xOf(v)} y={h - 9} textAnchor="middle" fontSize={8} fill="#6d7c90">
              {v}
            </text>
          </g>
        ))}

        {/* EPSS 20% threshold hairline */}
        <line
          x1={pad.left}
          y1={y20}
          x2={w - pad.right}
          y2={y20}
          stroke="#ff3b30"
          strokeDasharray="3 3"
          strokeOpacity={0.55}
          strokeWidth={1}
        />

        {/* Data points */}
        {data.points.map((pt) => {
          const fill = pt.isKev ? '#ff3b30' : pt.isSector ? '#ff9900' : '#00d4ff';
          const r = pt.isKev ? 4.2 : pt.isSector ? 3.5 : 2.6;
          return (
            <circle
              key={pt.id}
              cx={xOf(pt.cvss)}
              cy={yOf(pt.epss)}
              r={hovered?.id === pt.id ? r + 1.8 : r}
              fill={fill}
              fillOpacity={0.85}
              stroke={pt.isKev ? '#ffffff' : 'none'}
              strokeWidth={pt.isKev ? 0.8 : 0}
              className="cursor-pointer"
              onMouseEnter={() => setHovered(pt)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onInspectId?.(pt.id)}
            >
              <title>{`${pt.id} | CVSS ${num(pt.cvss, 1)} | EPSS ${num(pt.epss, 1)}${t('%')}${pt.isKev ? ' | KEV' : ''}`}</title>
            </circle>
          );
        })}

        {/* Quadrant labels: above the dots, outlined, and never in the way of a click */}
        <g pointerEvents="none" stroke="#000000" strokeWidth={2.5} strokeLinejoin="round" paintOrder="stroke">
          <text x={w - pad.right - 4} y={pad.top + 11} textAnchor="end" fontSize={8} fill="#ff6b63" fontWeight="bold">
            {t('ACT NOW (')}{data.counts.urgent})
          </text>
          <text x={pad.left + 4} y={pad.top + 11} textAnchor="start" fontSize={8} fill="#c084fc">
            {t('STEALTH (')}{data.counts.stealth})
          </text>
          <text x={w - pad.right - 4} y={h - pad.bottom - 5} textAnchor="end" fontSize={8} fill="#ffb020">
            {t('HI-CVSS / LOW EPSS (')}{data.counts.highCvssLowEpss})
          </text>
        </g>

        {/* Axis titles */}
        <text x={w / 2} y={h - 1} textAnchor="middle" fontSize={8} fill="#8d9cb0">
          {t('CVSS BASE SEVERITY (0 - 10)')}
        </text>
      </svg>

      {/* Legend + Hover Inspection Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#8d9cb0]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[#ff3b30] inline-block" />{' '}{t('KEV')}
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[#ff9900] inline-block" />{' '}{t('SECTOR STACK')}
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[#00d4ff] inline-block" />{' '}{t('OTHER CVE')}
          </span>
        </div>
        {hovered ? (
          <span className="text-[#00d4ff] truncate max-w-[260px]">
            {hovered.id} · CVSS {num(hovered.cvss, 1)} · EPSS {num(hovered.epss, 1)}{t('%')} · {hovered.vendor}
          </span>
        ) : (
          <span className="text-[#5a697c]">{t('Click any dot to inspect CVE')}</span>
        )}
      </div>
      {data.stored !== undefined && (
        <div className="text-[9.5px] text-[#6d7c90]">
          {t('SHOWN {n} OF {stored} STORED CVEs · {unscored} WITH NO SCORE', {
            n: data.points.length,
            stored: data.stored,
            unscored: data.unscored ?? 0,
          })}
        </div>
      )}
    </div>
  );
}

const LAST_YEAR_PATTERN = 'repeating-linear-gradient(45deg, #8d9cb0 0 1px, transparent 1px 4px)';

const fmtUtc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

function seriesStatus(series: CveYearSeries, { t }: ReturnType<typeof useText>): string {
  const parts: string[] = [];
  if (series.loaded === 0 && series.failed_at) {
    parts.push(t('DATA UNAVAILABLE'));
  } else {
    if (series.loaded < series.expected) {
      parts.push(t('{n} OF {total} MONTHS LOADED', { n: series.loaded, total: series.expected }));
    }
    if (series.failed_at) parts.push(t('LAST REQUEST FAILED'));
  }
  parts.push(series.updated_at ? t('LAST UPDATE {time}', { time: fmtUtc(series.updated_at) }) : t('NEVER UPDATED'));
  return parts.join(' · ');
}

/** Chart 1: CVEs per month, this year against last year. */
export function CveYearChart({
  data,
  compact = false,
}: Readonly<{
  data?: CveYearComparison;
  compact?: boolean;
}>) {
  const text = useText();
  const { t, int, pct, monthName } = text;
  const [mode, setMode] = useState<'all' | 'exploited'>('all');
  const [selected, setSelected] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  if (!data) {
    return <span className="block text-[11px] text-[#6d7c90]">{t('Monthly CVE totals are not loaded yet.')}</span>;
  }

  const series = data[mode];
  const { ytd } = series;
  const thisLabel = String(data.year);
  const lastLabel = String(data.year - 1);
  const max = Math.max(1, ...series.months.map((m) => Math.max(m.this_year ?? 0, m.last_year ?? 0)));
  const month = selected ?? data.current_month;
  const row = series.months[month - 1];
  const exploitedRow = data.exploited.months[month - 1];
  const isCurrent = month === data.current_month;

  const bar = (value: number | null, thisYear: boolean) => (
    <span
      className={`block flex-1 ${thisYear ? 'bg-[#00d4ff]' : 'border border-[#8d9cb0]'}`}
      style={{
        height: value ? `${Math.max(2, (value / max) * 100)}%` : 0,
        backgroundImage: thisYear ? undefined : LAST_YEAR_PATTERN,
        borderWidth: value && !thisYear ? 1 : 0,
      }}
    />
  );

  const summary = (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#9aa8ba]">
      <span>
        {thisLabel}{' '}{t('YTD')}{' '}<strong className="text-[#00d4ff]">{int(ytd.this_year)}</strong>
      </span>
      <span>
        {lastLabel}{' '}{t('YTD')}{' '}<strong className="text-[#e6edf3]">{int(ytd.last_year)}</strong>
      </span>
      <span>
        {t('CHANGE')}{' '}<strong className="text-[#ff9900]">{pct(ytd.change_pct)}</strong>
      </span>
      {series.through && <span>{t('THROUGH')}{' '}{series.through}</span>}
      {ytd.incomplete && <strong className="text-[#ffb020]">{t('INCOMPLETE')}</strong>}
    </span>
  );

  const legend = (
    <span className="flex flex-wrap items-center gap-3 text-[9.5px] text-[#8d9cb0]">
      <span className="flex items-center gap-1">
        <span className="w-2.5 h-2.5 bg-[#00d4ff] inline-block" /> {thisLabel}{' '}{t('(SOLID)')}
      </span>
      <span className="flex items-center gap-1">
        <span
          className="w-2.5 h-2.5 border border-[#8d9cb0] inline-block"
          style={{ backgroundImage: LAST_YEAR_PATTERN }}
        />{' '}
        {lastLabel}{' '}{t('(HATCHED)')}
      </span>
      <span>{monthName(data.current_month)}{t('* = NOT FINISHED')}</span>
    </span>
  );

  const monthLabel = (m: number) => `${monthName(m)}${m === data.current_month ? '*' : ''}`;
  const columnClass = 'flex flex-col min-w-0 items-stretch';
  const columns = series.months.map((m) => {
    const content = (
      <>
        <span className={`flex items-end gap-px px-px ${compact ? 'h-14' : 'h-32'}`}>
          {bar(m.this_year, true)}
          {bar(m.last_year, false)}
        </span>
        <span className="block text-center text-[8px] text-[#6d7c90] overflow-hidden">
          {monthLabel(m.month)}
        </span>
      </>
    );
    if (compact) {
      return (
        <span key={m.month} className={columnClass}>
          {content}
        </span>
      );
    }
    const label = `${monthName(m.month)}${t(': ')}${thisLabel} ${int(m.this_year)}, ${lastLabel} ${int(m.last_year)}${
      m.month === data.current_month ? t(', not finished') : ''
    }`;
    return (
      <button
        key={m.month}
        type="button"
        onClick={() => setSelected(m.month)}
        aria-pressed={m.month === month}
        aria-label={label}
        title={label}
        className={`${columnClass} cursor-pointer hover:bg-[#121924] ${m.month === month ? 'bg-[#182233]' : ''}`}
      >
        {content}
      </button>
    );
  });
  const plot = <span className="grid grid-cols-12 gap-0.5 bg-black border border-[#17202d] p-1">{columns}</span>;

  if (compact) {
    return (
      <span className="block space-y-1.5">
        {summary}
        {plot}
        {legend}
        <span className="block text-[9.5px] text-[#6d7c90]">{seriesStatus(series, text)}</span>
      </span>
    );
  }

  const modeButton = (id: 'all' | 'exploited', label: string) => (
    <button
      type="button"
      onClick={() => setMode(id)}
      aria-pressed={mode === id}
      className={`terminal-btn text-[9.5px] px-1.5 py-0.5 ${mode === id ? 'terminal-btn-accent font-bold' : ''}`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {modeButton('all', t('ALL CVES'))}
          {modeButton('exploited', t('EXPLOITED'))}
        </div>
        {summary}
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          aria-pressed={showTable}
          className="terminal-btn text-[9.5px] px-1.5 py-0.5"
        >
          {t('VIEW AS TABLE')}
        </button>
      </div>

      {plot}
      {legend}

      <div aria-live="polite" className="text-[10.5px] text-[#b8c4d4]">
        <strong className="text-[#e6edf3]">
          {monthName(month)}
          {isCurrent ? ` ${t('(NOT FINISHED)')}` : ''}
        </strong>
        {' · '}
        {thisLabel}{t(': ')}{int(row.this_year)} · {lastLabel}
        {isCurrent ? ` ${t('TO SAME DATE')}` : ''}{t(': ')}{int(row.last_year)}
        {isCurrent ? ` · ${t('{year} WHOLE MONTH: {n}', { year: lastLabel, n: int(row.last_year_full) })}` : ''}{' '}{t('· CHANGE:')}{' '}
        {pct(row.change_pct)}{' '}{t('· EXPLOITED')}{' '}{thisLabel}{t(': ')}{int(exploitedRow.this_year)}, {lastLabel}
        {isCurrent ? ` ${t('TO SAME DATE')}` : ''}{t(': ')}{int(exploitedRow.last_year)}
      </div>
      <div className="text-[9.5px] text-[#6d7c90]">{seriesStatus(series, text)}</div>

      {showTable && (
        <div className="overflow-x-auto max-w-full">
          <table className="w-full text-[10px] text-right whitespace-nowrap">
            <thead className="text-[#6d7c90]">
              <tr>
                <th className="text-left px-1.5">{t('MONTH')}</th>
                {[t('ALL'), t('EXPLOITED')].map((name) => (
                  <React.Fragment key={name}>
                    <th className="px-1.5">
                      {name} {thisLabel}
                    </th>
                    <th className="px-1.5">
                      {name} {lastLabel}
                    </th>
                    <th className="px-1.5">{t('CHANGE')}</th>
                  </React.Fragment>
                ))}
              </tr>
            </thead>
            <tbody className="text-[#cfd9e6]">
              {data.all.months.map((m, i) => (
                <tr key={m.month} className="border-t border-[#19212d]">
                  <th className="text-left px-1.5">{monthLabel(m.month)}</th>
                  {[m, data.exploited.months[i]].map((v, j) => (
                    <React.Fragment key={j}>
                      <td className="px-1.5">{int(v.this_year)}</td>
                      <td className="px-1.5">{int(v.last_year)}</td>
                      <td className="px-1.5">{pct(v.change_pct)}</td>
                    </React.Fragment>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-[#2d3849] font-bold">
                <th className="text-left px-1.5">{t('YTD')}</th>
                {[data.all.ytd, data.exploited.ytd].map((v, j) => (
                  <React.Fragment key={j}>
                    <td className="px-1.5">
                      {int(v.this_year)}
                      {v.incomplete ? ` (${t('INCOMPLETE')})` : ''}
                    </td>
                    <td className="px-1.5">{int(v.last_year)}</td>
                    <td className="px-1.5">{pct(v.change_pct)}</td>
                  </React.Fragment>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Chart 3: Time-to-Exploit Distribution (CVE Published -> KEV Added). */
export function TimeToExploitChart({
  buckets,
  medianDays,
  measuredCount,
  notMeasuredCount,
  factsAt,
}: Readonly<{
  buckets: TimeToExploitBucket[];
  medianDays: number | null;
  measuredCount: number;
  notMeasuredCount?: number;
  factsAt?: string | null;
}>) {
  const { t, known, pct } = useText();
  const max = Math.max(1, ...buckets.map((b) => b.count));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[10px] text-[#9aa8ba]">
        <span>
          {t('MEASURED KEVs:')}{' '}<strong className="text-[#e6edf3]">{measuredCount}</strong>
        </span>
        <span>
          {t('MEDIAN DAYS TO KEV:')}{' '}
          <strong className="text-[#ff9900]">{medianDays !== null ? t('{n}d', { n: medianDays }) : '—'}</strong>
        </span>
      </div>

      {notMeasuredCount !== undefined && (
        <div className="text-[10px] text-[#6d7c90]">{t('NOT MEASURED (NO PUBLICATION DATE):')}{' '}{notMeasuredCount}</div>
      )}
      {factsAt === null && (
        <div className="text-[10px] text-[#ffb020]">
          {t('NVD publication dates for KEV entries are not available yet.')}
        </div>
      )}

      <div className="space-y-1.5">
        {measuredCount === 0 && (
          <div className="text-[11px] text-[#6d7c90]">{t('Time to exploit cannot be measured yet.')}</div>
        )}
        {measuredCount > 0 && buckets.map((b, idx) => {
          const pct = Math.round((b.count / max) * 100);
          const barColor =
            idx === 0 ? '#ff3b30' : idx === 1 ? '#ff6b35' : idx === 2 ? '#ff9900' : '#00d4ff';
          return (
            <div key={b.id} className="grid grid-cols-[88px_1fr_34px] gap-2 items-center text-[10.5px]">
              <span className="text-[#b8c4d4] truncate">{known(b.label)}</span>
              <div className="h-3.5 bg-black border border-[#1a222f] overflow-hidden">
                <div
                  className="h-full"
                  style={{ width: `${b.count > 0 ? Math.max(4, pct) : 0}%`, backgroundColor: barColor }}
                />
              </div>
              <span className="text-right font-bold text-[#e6edf3]">{b.count}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Chart 4: Technology Surface Exposure Breakdown (CVEs vs KEVs). */
export function TechSurfaceChart({
  buckets,
  onSelectSurface,
}: Readonly<{
  buckets: TechSurfaceBucket[];
  onSelectSurface?: (label: string) => void;
}>) {
  const { t, known } = useText();
  const maxCve = Math.max(1, ...buckets.map((b) => b.cves));

  if (buckets.length === 0) {
    return <div className="text-[11px] text-[#6d7c90]">{t('Sync CVE & KEV feeds to populate surface exposure.')}</div>;
  }

  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-[126px_1fr_40px_40px] gap-2 text-[9.5px] text-[#6d7c90] uppercase">
        <span>{t('TECH SURFACE')}</span>
        <span>{t('EXPOSURE (CVE / KEV)')}</span>
        <span className="text-right">{t('KEV')}</span>
        <span className="text-right">{t('CVE')}</span>
      </div>
      {buckets.map((b) => {
        const cvePct = Math.round((b.cves / maxCve) * 100);
        const kevPct = Math.round((b.kevs / maxCve) * 100);
        return (
          <button
            key={b.id}
            type="button"
            onClick={() => onSelectSurface?.(b.label.split(' ')[0])}
            className="w-full text-left grid grid-cols-[126px_1fr_40px_40px] gap-2 items-center text-[10.5px] hover:bg-[#121924] py-0.5 cursor-pointer"
          >
            <span className="text-[#e6edf3] truncate font-medium">{known(b.label)}</span>
            <div className="h-3.5 bg-black border border-[#1a222f] relative overflow-hidden">
              <div
                className="h-full bg-[#00d4ff]/45"
                style={{ width: `${b.cves > 0 ? Math.max(4, cvePct) : 0}%` }}
              />
              {b.kevs > 0 && (
                <div
                  className="h-full bg-[#ff3b30] absolute inset-y-0 left-0"
                  style={{ width: `${Math.max(4, kevPct)}%` }}
                />
              )}
            </div>
            <span className={`text-right font-bold ${b.kevs > 0 ? 'text-[#ff5c52]' : 'text-[#4a5768]'}`}>
              {b.kevs}
            </span>
            <span className="text-right text-[#cfd9e6]">{b.cves}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Chart 5: Ransomware & Extortion Velocity + Top Active Groups. */
export function RansomwareVelocityChart({
  series,
  topGroups,
  sectorCode,
  onSelectGroup,
}: Readonly<{
  series: RansomwareVelocityPoint[];
  topGroups: Array<{ name: string; count: number }>;
  sectorCode: string;
  onSelectGroup?: (group: string) => void;
}>) {
  const { t } = useText();
  const maxTotal = Math.max(1, ...series.map((d) => d.total));
  const w = 440;
  const h = 110;
  const barW = Math.max(6, (w - 20) / Math.max(1, series.length) - 4);

  return (
    <div className="space-y-2.5">
      <svg
        aria-label={t('Ransomware claims per day')}
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-auto block bg-black border border-[#17202d]"
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} y1={h * f} x2={w} y2={h * f} stroke="#141c28" strokeWidth={1} />
        ))}
        {series.map((pt, i) => {
          const x = 10 + i * ((w - 20) / Math.max(1, series.length));
          const totalH = pt.total > 0 ? Math.max(3, (pt.total / maxTotal) * (h - 22)) : 0;
          const sectorH = pt.sector > 0 ? Math.max(3, (pt.sector / maxTotal) * (h - 22)) : 0;
          return (
            <g key={pt.date}>
              <rect x={x} y={h - 16 - totalH} width={barW} height={totalH} fill="#a855f7" fillOpacity={0.5} />
              <rect x={x} y={h - 16 - sectorH} width={barW} height={sectorH} fill="#ff3b30" fillOpacity={0.9} />
              <title>{t('{date}: {n} total ({sector} {code})', { date: pt.date, n: pt.total, sector: pt.sector, code: sectorCode })}</title>
            </g>
          );
        })}
        {series.length > 0 && (
          <>
            <text x={10} y={h - 4} fontSize={8} fill="#6d7c90">
              {series[0].label}
            </text>
            <text x={w - 10} y={h - 4} textAnchor="end" fontSize={8} fill="#6d7c90">
              {series.at(-1)!.label}
            </text>
          </>
        )}
      </svg>

      <div className="flex items-center gap-3 text-[9.5px] text-[#8d9cb0]">
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 bg-[#ff3b30] inline-block" /> {sectorCode}{' '}{t('MATCHED')}
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 bg-[#a855f7]/60 inline-block" />{' '}{t('ALL RANSOMWARE / EXTORTION')}
        </span>
      </div>

      {topGroups.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {topGroups.map((g) => (
            <button
              key={g.name}
              type="button"
              onClick={() => onSelectGroup?.(g.name)}
              className="px-1.5 py-0.5 text-[10px] bg-[#120d1a] border border-[#3a264d] text-[#d8b4fe] hover:border-[#ff9900] cursor-pointer"
            >
              {g.name} <strong className="text-[#ff9900]">{g.count}</strong>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
