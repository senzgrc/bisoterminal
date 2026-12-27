'use client';

import React, { useMemo, useState } from 'react';
import { Filter, RefreshCw } from 'lucide-react';
import {
  computeLandscapeView,
  computeMonthlyLandscape,
  computeSectorOverlay,
  formatPublisherLabel,
  landscapeAgeDays,
  LANDSCAPE_CATEGORIES,
  LANDSCAPE_SEVERITIES,
  type LandscapeApiResponse,
  type LandscapeMetric,
  type LandscapeSeverity,
  type LandscapeSnapshot,
  type MonthlyLandscapeModel,
  type MonthlyScope,
  type PairedComparisonRow,
  type YearTrendSeries,
} from '@/lib/landscape';
import { ChartFrame } from './SvgCharts';
import { useText } from '../useText';

export type LandscapeChartKey =
  | 'L_YEAR_TREND'
  | 'L_CAT_TREND'
  | 'L_MONTHLY'
  | 'L_SEVERITY'
  | 'L_CATEGORY';

const HATCH_BG = 'repeating-linear-gradient(45deg, #8d9cb0 0 1px, transparent 1px 4px)';

const SEVERITY_COLORS: Record<LandscapeSeverity, string> = {
  Critical: '#ff3b30',
  High: '#ff9900',
  Medium: '#00d4ff',
  Low: '#38bdf8',
  Unknown: '#4a5768',
};

const SEVERITY_SHORT: Record<LandscapeSeverity, string> = {
  Critical: 'CRIT',
  High: 'HIGH',
  Medium: 'MED',
  Low: 'LOW',
  Unknown: 'UNK',
};

const TRAJECTORY_STYLES: Record<
  string,
  { stroke: string; dash?: string; marker: 'circle' | 'square' | 'diamond' | 'triangle' }
> = {
  all: { stroke: '#00d4ff', marker: 'circle' },
  crit: { stroke: '#ff9900', dash: '5 3', marker: 'square' },
  kev: { stroke: '#ff3b30', dash: '2 2', marker: 'diamond' },
  OS: { stroke: '#00d4ff', marker: 'circle' },
  Application: { stroke: '#ff9900', dash: '5 3', marker: 'square' },
  Hardware: { stroke: '#ff3b30', dash: '2 2', marker: 'diamond' },
  Unknown: { stroke: '#8d9cb0', dash: '7 3 2 3', marker: 'triangle' },
};

const fmtUtc = (iso: string) => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : '—');

function deltaClass(d: number | null): string {
  if (d === null || d === 0) return 'text-[#8d9cb0]';
  return d > 0 ? 'text-[#ff5c52]' : 'text-[#4ade80]';
}

function renderMarker(
  shape: 'circle' | 'square' | 'diamond' | 'triangle',
  x: number,
  y: number,
  fill: string,
  active: boolean
) {
  const s = active ? 3.8 : 2.6;
  if (shape === 'square') {
    return <rect x={x - s} y={y - s} width={s * 2} height={s * 2} fill={fill} stroke="#000" strokeWidth={0.7} />;
  }
  if (shape === 'diamond') {
    return (
      <polygon
        points={`${x},${y - s - 0.6} ${x + s + 0.6},${y} ${x},${y + s + 0.6} ${x - s - 0.6},${y}`}
        fill={fill}
        stroke="#000"
        strokeWidth={0.7}
      />
    );
  }
  if (shape === 'triangle') {
    return (
      <polygon
        points={`${x},${y - s - 0.5} ${x + s + 0.4},${y + s} ${x - s - 0.4},${y + s}`}
        fill={fill}
        stroke="#000"
        strokeWidth={0.7}
      />
    );
  }
  return <circle cx={x} cy={y} r={s} fill={fill} stroke="#000" strokeWidth={0.7} />;
}

/** Multi-year line trajectory SVG chart (used by Chart 06 & Chart 07). */
export function MultiYearTrajectoryChart({
  years,
  series,
  highlightYear,
  dualScaleForKev = false,
}: Readonly<{
  years: number[];
  series: YearTrendSeries[];
  highlightYear: number;
  dualScaleForKev?: boolean;
}>) {
  const { t, num, known, int } = useText();
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const activeYear = selectedYear && years.includes(selectedYear) ? selectedYear : highlightYear;
  const activeIdx = Math.max(0, years.indexOf(activeYear));

  if (years.length === 0) {
    return <div className="text-[11px] text-[#6d7c90]">{t('No multi-year series available.')}</div>;
  }

  const w = 440;
  const h = 195;
  const pad = { top: 14, right: dualScaleForKev ? 42 : 16, bottom: 24, left: 44 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const primarySeries = dualScaleForKev ? series.filter((s) => s.id !== 'kev') : series;
  const kevSeries = dualScaleForKev ? series.find((s) => s.id === 'kev') : undefined;

  const maxPrimary = Math.max(1, ...primarySeries.flatMap((s) => s.values));
  const maxKev = Math.max(1, ...(kevSeries?.values ?? [0]));

  const xOf = (idx: number) =>
    years.length > 1 ? pad.left + (idx / (years.length - 1)) * plotW : pad.left + plotW / 2;
  const yPrimary = (v: number) => pad.top + plotH - (v / maxPrimary) * plotH;
  const yKev = (v: number) => pad.top + plotH - (v / maxKev) * plotH;

  const formatAxis = (v: number) => (v >= 1000 ? `${num(v / 1000, v >= 10000 ? 0 : 1)}k` : String(Math.round(v)));

  return (
    <div className="space-y-2 min-w-0">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-auto block bg-black border border-[#17202d]"
        role="img"
        aria-label={t('Multi-year vulnerability trajectory chart')}
      >
        {/* Horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = pad.top + plotH - f * plotH;
          return (
            <g key={`grid-${f}`}>
              <line x1={pad.left} y1={y} x2={w - pad.right} y2={y} stroke="#161f2c" strokeWidth={1} />
              <text x={pad.left - 5} y={y + 3} textAnchor="end" fontSize={8} fill="#6d7c90">
                {formatAxis(maxPrimary * f)}
              </text>
              {dualScaleForKev && (
                <text x={w - pad.right + 5} y={y + 3} textAnchor="start" fontSize={8} fill="#ff5c52">
                  {formatAxis(maxKev * f)}
                </text>
              )}
            </g>
          );
        })}

        {/* Active year vertical highlight band */}
        <line
          x1={xOf(activeIdx)}
          y1={pad.top}
          x2={xOf(activeIdx)}
          y2={h - pad.bottom}
          stroke="#ff9900"
          strokeOpacity={0.35}
          strokeWidth={14}
        />

        {/* Lines & markers */}
        {series.map((s) => {
          const style = TRAJECTORY_STYLES[s.id] ?? { stroke: '#00d4ff', marker: 'circle' as const };
          const yFn = dualScaleForKev && s.id === 'kev' ? yKev : yPrimary;
          const pts = s.values.map((v, i) => `${xOf(i).toFixed(1)},${yFn(v).toFixed(1)}`).join(' ');
          return (
            <g key={s.id}>
              <polyline
                fill="none"
                stroke={style.stroke}
                strokeWidth={s.id === 'all' || s.id === 'OS' ? 2 : 1.7}
                strokeDasharray={style.dash}
                strokeLinejoin="round"
                points={pts}
              />
              {s.values.map((v, i) => (
                <g
                  key={`${s.id}-${years[i]}`}
                  className="cursor-pointer"
                  onClick={() => setSelectedYear(years[i])}
                >
                  {renderMarker(style.marker, xOf(i), yFn(v), style.stroke, i === activeIdx)}
                  <title>{`${known(s.label)} (${years[i]})${t(': ')}${int(v)}`}</title>
                </g>
              ))}
            </g>
          );
        })}

        {/* X axis year labels */}
        {years.map((yr, i) => (
          <text
            key={yr}
            x={xOf(i)}
            y={h - 7}
            textAnchor="middle"
            fontSize={8.5}
            fontWeight={yr === activeYear ? 'bold' : 'normal'}
            fill={yr === activeYear ? '#ff9900' : '#7d8b9d'}
            className="cursor-pointer"
            onClick={() => setSelectedYear(yr)}
          >
            {yr}
          </text>
        ))}
      </svg>

      {/* Accessible legend + selected year readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[9.5px] text-[#8d9cb0]">
        <div className="flex flex-wrap items-center gap-3">
          {series.map((s) => {
            const style = TRAJECTORY_STYLES[s.id] ?? { stroke: '#00d4ff', marker: 'circle' as const };
            return (
              <span key={s.id} className="flex items-center gap-1.5">
                <svg width={14} height={8} viewBox="0 0 14 8" aria-hidden="true">
                  <line
                    x1={0}
                    y1={4}
                    x2={14}
                    y2={4}
                    stroke={style.stroke}
                    strokeWidth={2}
                    strokeDasharray={style.dash}
                  />
                </svg>
                <span>{known(s.label)}{dualScaleForKev && s.id === 'kev' ? t(' (R)') : ''}</span>
              </span>
            );
          })}
        </div>
        <div aria-live="polite" className="text-[#cfd9e6] font-mono">
          <strong className="text-[var(--accent)]">{activeYear}</strong>
          {series.map((s) => (
            <span key={s.id} className="ml-2">
              {known(s.label)}{t(': ')}<strong>{int(s.values[activeIdx] ?? 0)}</strong>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Paired horizontal Bloomberg comparison bars (used by Chart 09 Severity & Chart 10 Category). */
export function PairedComparisonChart({
  rows,
  year,
  comparison,
  colorBySeverity = false,
}: Readonly<{
  rows: PairedComparisonRow[];
  year: number;
  comparison: number;
  colorBySeverity?: boolean;
}>) {
  const { t, num, known, int, pct } = useText();
  if (rows.length === 0) {
    return <div className="text-[11px] text-[#6d7c90]">{t('No comparison rows for the selected severities.')}</div>;
  }

  const maxVal = Math.max(1, ...rows.flatMap((r) => [r.current, r.comparison]));

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[9.5px] text-[#8d9cb0]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 bg-[#00d4ff] inline-block" /> {year}{' '}{t('(SOLID)')}
          </span>
          <span className="flex items-center gap-1">
            <span
              className="w-2.5 h-2.5 border border-[#8d9cb0] inline-block"
              style={{ backgroundImage: HATCH_BG }}
            />{' '}
            {comparison}{' '}{t('(HATCHED)')}
          </span>
        </div>
        <span>{t('COUNT · SHARE · YOY')}</span>
      </div>

      <div className="space-y-2">
        {rows.map((row) => {
          const currPct = Math.round((row.current / maxVal) * 100);
          const compPct = Math.round((row.comparison / maxVal) * 100);
          const barColor = colorBySeverity
            ? (SEVERITY_COLORS[row.id as LandscapeSeverity] ?? '#00d4ff')
            : '#00d4ff';

          return (
            <div key={row.id} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                <span className="font-bold text-[#e6edf3] truncate">{known(row.label)}</span>
                <span className="font-mono text-[10px] text-[#b8c4d4] shrink-0">
                  <strong className="text-[#e6edf3]">{int(row.current)}</strong>
                  <span className="text-[#6d7c90]"> ({num(row.share_pct, 1)}{t('%')})</span>
                  <span className={`ml-1.5 font-bold ${deltaClass(row.delta_pct)}`}>
                    {pct(row.delta_pct)}
                  </span>
                </span>
              </div>
              <div className="space-y-0.5">
                <div className="h-2.5 bg-black border border-[#17202d] overflow-hidden">
                  <div
                    className="h-full"
                    style={{
                      width: `${row.current > 0 ? Math.max(2, currPct) : 0}%`,
                      backgroundColor: barColor,
                    }}
                    title={`${known(row.label)} ${year}${t(': ')}${int(row.current)}`}
                  />
                </div>
                <div className="h-2 bg-black border border-[#17202d] overflow-hidden">
                  <div
                    className="h-full border-r border-[#8d9cb0]"
                    style={{
                      width: `${row.comparison > 0 ? Math.max(2, compPct) : 0}%`,
                      backgroundImage: HATCH_BG,
                    }}
                    title={`${known(row.label)} ${comparison}${t(': ')}${int(row.comparison)}`}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Chart 08: Severity-Stacked Monthly Breakdown with Scope, Sector Pinned Publishers & Linear Trendline. */
export function MonthlySeverityBreakdownChart({
  model,
  severities,
  scope,
  subject,
  onScopeChange,
  onSubjectChange,
  allPublishers,
  sectorPublishers,
  onFilterPublisher,
}: Readonly<{
  model: MonthlyLandscapeModel;
  severities: ReadonlySet<LandscapeSeverity>;
  scope: MonthlyScope;
  subject: string;
  onScopeChange: (scope: MonthlyScope) => void;
  onSubjectChange: (subject: string) => void;
  allPublishers: string[];
  sectorPublishers: string[];
  onFilterPublisher?: (publisher: string) => void;
}>) {
  const { t, num, known, int, pct, monthName } = useText();
  const [selectedMonth, setSelectedMonth] = useState<number>(1);
  const [showTable, setShowTable] = useState(false);

  const sectorSet = useMemo(() => new Set(sectorPublishers), [sectorPublishers]);
  const sortedPublishers = useMemo(() => {
    const pinned = sectorPublishers.filter((p) => allPublishers.includes(p));
    const rest = allPublishers
      .filter((p) => !sectorSet.has(p))
      .sort((a, b) => a.localeCompare(b));
    return { pinned, rest };
  }, [allPublishers, sectorPublishers, sectorSet]);

  const activeSeverities = LANDSCAPE_SEVERITIES.filter((s) => severities.has(s));
  const maxMonth = Math.max(
    1,
    ...model.months.flatMap((m) => [m.current_total, m.comparison_total]),
    ...(model.trendline?.points.map((p) => p.value) ?? [0])
  );

  const activeRow = model.months[Math.min(11, Math.max(0, selectedMonth - 1))];

  const svgW = 720;
  const svgH = 178;
  const pad = { top: 14, right: 12, bottom: 24, left: 42 };
  const plotW = svgW - pad.left - pad.right;
  const plotH = svgH - pad.top - pad.bottom;
  const colW = plotW / 12;
  const barW = Math.max(8, colW * 0.34);
  const yOf = (v: number) => pad.top + plotH - (v / maxMonth) * plotH;
  const formatAxis = (v: number) => (v >= 1000 ? `${num(v / 1000, v >= 10000 ? 0 : 1)}k` : String(Math.round(v)));

  const trendPath = model.trendline
    ? model.trendline.points
        .map((p) => `${(pad.left + (p.month - 0.5) * colW).toFixed(1)},${yOf(p.value).toFixed(1)}`)
        .join(' ')
    : null;

  return (
    <div className="space-y-2 min-w-0">
      {/* Scope controls + publisher/category selector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1" role="group" aria-label={t('Monthly breakdown scope')}>
            {(['all', 'publisher', 'category'] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => onScopeChange(sc)}
                aria-pressed={scope === sc}
                className={`terminal-btn text-[9.5px] px-1.5 py-0.5 ${
                  scope === sc ? 'terminal-btn-accent font-bold' : ''
                }`}
              >
                {t(sc === 'all' ? 'ALL' : sc === 'publisher' ? 'PUBLISHER' : 'CATEGORY')}
              </button>
            ))}
          </div>

          {scope === 'category' && (
            <select
              aria-label={t('Monthly breakdown category')}
              value={subject}
              onChange={(e) => onSubjectChange(e.target.value)}
              className="bg-black border border-[#2d3849] text-[10px] text-[#e6edf3] px-1.5 py-0.5"
            >
              {LANDSCAPE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {known(c.toUpperCase())}
                </option>
              ))}
            </select>
          )}

          {scope === 'publisher' && (
            <div className="flex items-center gap-1">
              <select
                aria-label={t('Monthly breakdown publisher')}
                value={subject}
                onChange={(e) => onSubjectChange(e.target.value)}
                className="bg-black border border-[#2d3849] text-[10px] text-[#e6edf3] px-1.5 py-0.5 max-w-[200px]"
              >
                {sortedPublishers.pinned.length > 0 && (
                  <optgroup label={t('SECTOR TRACKED PUBLISHERS')}>
                    {sortedPublishers.pinned.map((p) => (
                      <option key={p} value={p}>
                        {t('[SECTOR]')}{' '}{formatPublisherLabel(p).toUpperCase()}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label={t('ALL PUBLISHERS')}>
                  {sortedPublishers.rest.map((p) => (
                    <option key={p} value={p}>
                      {formatPublisherLabel(p).toUpperCase()}
                    </option>
                  ))}
                </optgroup>
              </select>
              {onFilterPublisher && subject && (
                <button
                  type="button"
                  onClick={() => onFilterPublisher(formatPublisherLabel(subject))}
                  className="terminal-btn text-[9px] px-1.5 py-0.5 flex items-center gap-1"
                  title={t('Filter terminal grid by this publisher')}
                >
                  <Filter className="w-2.5 h-2.5" />
                  <span>{t('GRID')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#9aa8ba]">
          <span>
            {model.year}{t(': ')}<strong className="text-[#00d4ff]">{int(model.current_total)}</strong>
          </span>
          <span>
            {model.comparison}{t(': ')}<strong className="text-[#e6edf3]">{int(model.comparison_total)}</strong>
          </span>
          {model.trendline && (
            <span className="px-1.5 py-0.5 bg-[#121822] border border-[#2d3849] text-[9.5px]">
              {t('TREND:')}{' '}
              <strong className={model.trendline.slope >= 0 ? 'text-[#ff9900]' : 'text-[#4ade80]'}>
                {model.trendline.slope >= 0 ? '+' : ''}
                {num(model.trendline.slope, 1)}{t('/MO')}
              </strong>
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-pressed={showTable}
            className="terminal-btn text-[9.5px] px-1.5 py-0.5"
          >
            {t('VIEW AS TABLE')}
          </button>
        </div>
      </div>

      {/* Stacked SVG Plot */}
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="w-full h-auto block bg-black border border-[#17202d]"
        role="img"
        aria-label={t('Monthly severity breakdown for {subject}, {year} versus {other}', {
          subject: known(model.subject_label),
          year: model.year,
          other: model.comparison,
        })}
      >
        <defs>
          <pattern id="landscape-comp-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" stroke="#8d9cb0" strokeWidth="1.4" />
          </pattern>
        </defs>

        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = pad.top + plotH - f * plotH;
          return (
            <g key={`mgrid-${f}`}>
              <line x1={pad.left} y1={y} x2={svgW - pad.right} y2={y} stroke="#151e2b" strokeWidth={1} />
              <text x={pad.left - 5} y={y + 3} textAnchor="end" fontSize={8.5} fill="#6d7c90">
                {formatAxis(maxMonth * f)}
              </text>
            </g>
          );
        })}

        {model.months.map((m, idx) => {
          const colX = pad.left + idx * colW;
          const xCurr = colX + colW * 0.14;
          const xPrev = xCurr + barW + 2;
          const isSelected = m.month === selectedMonth;

          // Stack severities bottom-up (Critical at bottom -> Unknown at top)
          let stackY = pad.top + plotH;
          const stackRects = activeSeverities.map((sev) => {
            const val = m.current_by_severity[sev] ?? 0;
            const segH = val > 0 ? Math.max(1, (val / maxMonth) * plotH) : 0;
            stackY -= segH;
            return { sev, y: stackY, h: segH, val };
          });

          const prevH = m.comparison_total > 0 ? Math.max(2, (m.comparison_total / maxMonth) * plotH) : 0;

          return (
            <g
              key={m.month}
              className="cursor-pointer"
              onClick={() => setSelectedMonth(m.month)}
            >
              {isSelected && (
                <rect x={colX + 1} y={pad.top} width={colW - 2} height={plotH} fill="#182233" fillOpacity={0.65} />
              )}

              {!m.is_future &&
                stackRects.map((seg) =>
                  seg.h > 0 ? (
                    <rect
                      key={seg.sev}
                      x={xCurr}
                      y={seg.y}
                      width={barW}
                      height={seg.h}
                      fill={SEVERITY_COLORS[seg.sev]}
                      fillOpacity={m.is_partial ? 0.65 : 0.92}
                    />
                  ) : null
                )}

              {prevH > 0 && (
                <rect
                  x={xPrev}
                  y={pad.top + plotH - prevH}
                  width={barW}
                  height={prevH}
                  fill="url(#landscape-comp-hatch)"
                  stroke="#8d9cb0"
                  strokeWidth={0.8}
                />
              )}

              <text
                x={colX + colW / 2}
                y={svgH - 7}
                textAnchor="middle"
                fontSize={8.5}
                fontWeight={isSelected ? 'bold' : 'normal'}
                fill={isSelected ? '#ff9900' : '#7d8b9d'}
              >
                {monthName(idx + 1)}
                {m.is_partial ? '*' : ''}
              </text>
              <title>{`${monthName(idx + 1)}${t(': ')}${model.year} ${int(m.current_total)}${
                m.is_partial ? ` ${t('(partial)')}` : ''
              } | ${model.comparison} ${int(m.comparison_total)}`}</title>
            </g>
          );
        })}

        {/* Linear trendline overlay across completed months */}
        {trendPath && (
          <polyline
            fill="none"
            stroke="#f8fafc"
            strokeWidth={1.6}
            strokeDasharray="4 3"
            pointerEvents="none"
            points={trendPath}
          />
        )}
      </svg>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-3 text-[9.5px] text-[#8d9cb0]">
        {activeSeverities.map((sev) => (
          <span key={sev} className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 inline-block" style={{ backgroundColor: SEVERITY_COLORS[sev] }} />
            {known(SEVERITY_SHORT[sev])}
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span
            className="w-2.5 h-2.5 border border-[#8d9cb0] inline-block"
            style={{ backgroundImage: HATCH_BG }}
          />
          {model.comparison}{' '}{t('(HATCHED)')}
        </span>
        {model.trendline && (
          <span className="flex items-center gap-1">
            <span className="w-3 border-t border-dashed border-[#f8fafc] inline-block" />
            {model.year}{' '}{t('TREND')}
          </span>
        )}
        {model.partial_month && (
          <span className="text-[#ffb020]">{monthName(model.partial_month)}{t('* = PARTIAL MONTH')}</span>
        )}
      </div>

      {/* Selected month readout */}
      <div aria-live="polite" className="text-[10.5px] text-[#b8c4d4] font-mono">
        <strong className="text-[#e6edf3]">
          {monthName(activeRow.month)}
          {activeRow.is_partial ? ` ${t('(PARTIAL)')}` : ''}
        </strong>
        {' · '}
        {model.year}{t(': ')}<strong className="text-[#00d4ff]">{int(activeRow.current_total)}</strong>
        {' · '}
        {model.comparison}{t(': ')}<strong className="text-[#e6edf3]">{int(activeRow.comparison_total)}</strong>
        {' · '}
        {t('YOY:')}{' '}<strong className={deltaClass(activeRow.delta_pct)}>{pct(activeRow.delta_pct)}</strong>
        {' · '}
        {t('CRIT')}{' '}{int(activeRow.current_by_severity.Critical)}{' '}{t('/ HIGH')}{' '}{int(activeRow.current_by_severity.High)}{' '}{t('/ MED')}{' '}
        {int(activeRow.current_by_severity.Medium)}
      </div>

      {/* Optional data table */}
      {showTable && (
        <div className="overflow-x-auto max-w-full">
          <table className="w-full text-[10px] text-right whitespace-nowrap">
            <thead className="text-[#6d7c90]">
              <tr>
                <th className="text-left px-1.5">{t('MONTH')}</th>
                <th className="px-1.5">{model.year}</th>
                <th className="px-1.5">{model.comparison}</th>
                <th className="px-1.5">{t('YOY')}</th>
                <th className="px-1.5">{t('CRIT')}</th>
                <th className="px-1.5">{t('HIGH')}</th>
                <th className="px-1.5">{t('MED')}</th>
                <th className="px-1.5">{t('LOW')}</th>
              </tr>
            </thead>
            <tbody className="text-[#cfd9e6]">
              {model.months.map((m) => (
                <tr key={m.month} className="border-t border-[#19212d]">
                  <th className="text-left px-1.5">
                    {monthName(m.month)}
                    {m.is_partial ? '*' : ''}
                  </th>
                  <td className="px-1.5">{m.is_future ? '—' : int(m.current_total)}</td>
                  <td className="px-1.5">{int(m.comparison_total)}</td>
                  <td className={`px-1.5 ${deltaClass(m.delta_pct)}`}>{pct(m.delta_pct)}</td>
                  <td className="px-1.5">{int(m.current_by_severity.Critical)}</td>
                  <td className="px-1.5">{int(m.current_by_severity.High)}</td>
                  <td className="px-1.5">{int(m.current_by_severity.Medium)}</td>
                  <td className="px-1.5">{int(m.current_by_severity.Low)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export interface LandscapeControllerState {
  year: number;
  comparison: number;
  severities: Set<LandscapeSeverity>;
  catTrendMetric: LandscapeMetric;
  monthlyScope: MonthlyScope;
  monthlySubject: string;
}

export function buildDefaultLandscapeState(
  snapshot: LandscapeSnapshot,
  sectorPublishers: string[]
): LandscapeControllerState {
  const years = snapshot.years.map((y) => y.year).sort((a, b) => a - b);
  const latest = years.at(-1) ?? 2026;
  const prev = years.length >= 2 ? years.at(-2)! : latest;
  const defaultPub = sectorPublishers[0] ?? Object.keys(snapshot.monthly.publishers)[0] ?? '';
  return {
    year: latest,
    comparison: prev,
    severities: new Set<LandscapeSeverity>(LANDSCAPE_SEVERITIES),
    catTrendMetric: 'all',
    monthlyScope: 'all',
    monthlySubject: defaultPub,
  };
}

export function GlobalLandscapeSection({
  response,
  loading,
  refreshing,
  state,
  onStateChange,
  onRefresh,
  onEnlarge,
  onFilterQuery,
  part,
}: Readonly<{
  response: LandscapeApiResponse | null;
  loading: boolean;
  refreshing: boolean;
  state: LandscapeControllerState | null;
  onStateChange: (next: LandscapeControllerState) => void;
  onRefresh: () => void;
  onEnlarge: (key: LandscapeChartKey) => void;
  onFilterQuery: (term: string) => void;
  /** The view with all charts puts LEAD (bar, figures, 08, 09) first and REST (06, 07, 10) last. */
  part?: 'LEAD' | 'REST';
}>) {
  const { t, en, known, say, int, pct } = useText();
  const showLead = part !== 'REST';
  const showRest = part !== 'LEAD';
  // The first part already says that there is no data yet.
  if (part === 'REST' && (!response?.snapshot || !state)) return null;

  if ((loading || response?.status === 'loading') && !response?.snapshot) {
    return (
      <div className="bg-[#080b10] border border-[#1e2633] p-4 text-[11px] text-[#8d9cb0]">
        {t('Loading global vulnerability landscape snapshot (2020–2026)...')}
        {response?.status === 'loading' && ` ${t('Counting all CVEs of the NVD. The first time takes about 3 minutes.')}`}
      </div>
    );
  }

  if (!response?.snapshot || !state) {
    return (
      <div className="bg-[#080b10] border border-[#1e2633] p-4 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="text-[#9aa8ba]">
          <strong className="text-[#ffb020]">{t('GLOBAL LANDSCAPE SNAPSHOT UNAVAILABLE')}</strong>
          {' · '}
          {t('Live operational charts continue working normally.')}
          {response?.last_error_at ? ` ${t('Last attempt: {time}.', { time: fmtUtc(response.last_error_at) })}` : ''}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px]"
        >
          <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? t('SYNCING...') : t('RETRY LANDSCAPE')}</span>
        </button>
      </div>
    );
  }

  const snapshot = response.snapshot;
  const view = computeLandscapeView(snapshot, {
    year: state.year,
    comparison: state.comparison,
    severities: state.severities,
    catTrendMetric: state.catTrendMetric,
  });

  const allPublishers = Object.keys(snapshot.monthly.publishers);
  const monthlySubject =
    state.monthlyScope === 'category'
      ? (LANDSCAPE_CATEGORIES.includes(state.monthlySubject as (typeof LANDSCAPE_CATEGORIES)[number])
          ? state.monthlySubject
          : LANDSCAPE_CATEGORIES[0])
      : state.monthlyScope === 'publisher'
        ? (snapshot.monthly.publishers[state.monthlySubject]
            ? state.monthlySubject
            : (response.sector_publishers[0] ?? allPublishers[0] ?? ''))
        : '';

  const monthlyModel = computeMonthlyLandscape(snapshot, {
    year: view.year,
    comparison: view.comparison,
    severities: state.severities,
    scope: state.monthlyScope,
    subject: monthlySubject,
  });

  const ageDays = landscapeAgeDays(snapshot, Date.now());
  const sectorOverlay = computeSectorOverlay(snapshot, response.sector_publishers, {
    year: view.year,
    comparison: view.comparison,
    severities: state.severities,
  });

  const toggleSeverity = (sev: LandscapeSeverity) => {
    const next = new Set(state.severities);
    if (next.has(sev)) {
      if (next.size <= 1) return; // Keep at least one severity selected
      next.delete(sev);
    } else {
      next.add(sev);
    }
    onStateChange({ ...state, severities: next });
  };

  return (
    <div className="space-y-2 min-w-0">
      {showLead && (
        <>
          {/* Global Landscape Control Toolbar */}
          <div className="bg-[#0c1017] border border-[#1e2633] px-3 py-2 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
                <span className="font-bold tracking-wider text-[var(--accent)] uppercase">
                  {t('GLOBAL VULNERABILITY LANDSCAPE // 2020–{year}', { year: view.years.at(-1)! })}
                </span>

                <label className="flex items-center gap-1 text-[#8d9cb0]">
                  <span>{t('YEAR')}</span>
                  <select
                    aria-label={t('Landscape primary year')}
                    value={view.year}
                    onChange={(e) => onStateChange({ ...state, year: Number(e.target.value) })}
                    className="bg-black border border-[#2d3849] text-[#e6edf3] px-1.5 py-0.5 text-[10px]"
                  >
                    {view.years.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1 text-[#8d9cb0]">
                  <span>{t('VS')}</span>
                  <select
                    aria-label={t('Landscape comparison year')}
                    value={view.comparison}
                    onChange={(e) => onStateChange({ ...state, comparison: Number(e.target.value) })}
                    className="bg-black border border-[#2d3849] text-[#e6edf3] px-1.5 py-0.5 text-[10px]"
                  >
                    {view.years.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('Landscape severity filter')}>
                  {LANDSCAPE_SEVERITIES.map((sev) => {
                    const active = state.severities.has(sev);
                    return (
                      <button
                        key={sev}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleSeverity(sev)}
                        className={`terminal-btn text-[9.5px] px-1.5 py-0.5 ${
                          active ? 'terminal-btn-accent font-bold' : 'opacity-50'
                        }`}
                      >
                        {known(SEVERITY_SHORT[sev])}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="terminal-btn flex items-center gap-1 text-[9.5px] px-2 py-0.5"
              >
                <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
                <span>{refreshing ? t('REFRESHING...') : t('REFRESH')}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[9.5px] text-[#7d8b9d]">
              <span role="status" className="text-[#00d4ff] font-medium">
                {say(view.period_note)}
              </span>
              <span>
                {t('SNAPSHOT:')}{' '}{fmtUtc(snapshot.generated_at)}
                {ageDays !== null && <strong className="text-[#ffb020]"> {t('({n} DAYS OLD)', { n: ageDays })}</strong>} · {int(snapshot.total_cves)}{' '}{t('TRACKED CVES')}
              </span>
            </div>
          </div>

          {/* Row A: 4 Headline KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
            {view.kpis.map((kpi) => {
              const borderAccent =
                kpi.id === 'critical'
                  ? 'border-t-2 border-t-[#ff3b30]'
                  : kpi.id === 'kev'
                    ? 'border-t-2 border-t-[#ff9900]'
                    : kpi.id === 'catalog'
                      ? 'border-t-2 border-t-[#00d4ff]'
                      : 'border-t-2 border-t-[#2d3849]';
              return (
                <article
                  key={kpi.id}
                  className={`bg-[#080b10] border border-[#1e2633] ${borderAccent} px-3 py-2 space-y-0.5 min-w-0`}
                >
                  <p className="text-[9.5px] font-bold tracking-wider text-[#8d9cb0] uppercase truncate">{known(kpi.label)}</p>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-lg font-bold font-mono text-[#e6edf3] tabular-nums">{int(kpi.value)}</span>
                    {kpi.delta_pct !== null && (
                      <span className={`text-[10.5px] font-bold font-mono ${deltaClass(kpi.delta_pct)}`}>
                        {pct(kpi.delta_pct)}
                      </span>
                    )}
                  </div>
                  <p className="text-[9.5px] text-[#6d7c90] truncate">{known(kpi.foot)}</p>
                </article>
              );
            })}
          </div>

          {/* Row B: 4 Signal Insight Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
            {view.signals.map((sig) => (
              <article
                key={sig.id}
                className="bg-[#0a0f17] border border-[#1a2331] px-3 py-2 space-y-0.5 min-w-0"
              >
                <p className="text-[9.5px] font-bold tracking-wider text-[#00d4ff] uppercase truncate">{known(sig.label)}</p>
                <p className="text-sm font-bold font-mono text-[var(--accent)] truncate">{known(sig.value)}</p>
                <p className="text-[9.5px] text-[#8d9cb0] leading-snug line-clamp-2">{sig.note.split(' · ').length === 2 && sig.id === 'top_cwe' ? (
                    <>
                      <span lang={en}>{sig.note.split(' · ')[0]}</span> · {known(sig.note.split(' · ')[1])}
                    </>
                  ) : (
                    say(sig.note)
                  )}</p>
              </article>
            ))}
          </div>

          {/* Row B2: BISO Sector Publishers Overlay Strip */}
          {sectorOverlay.matched_count > 0 && (
            <div className="bg-[#0c111a] border border-[#2a3647] px-3 py-2 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <span className="font-bold tracking-wider text-[var(--accent)] uppercase">
                  {t('{sector} TRACKED PUBLISHERS IN GLOBAL LANDSCAPE ({n} MATCHED)', {
                    sector: response.sector_code ?? '',
                    n: sectorOverlay.matched_count,
                  })}
                </span>
                <span className="font-mono text-[#b8c4d4]">
                  {sectorOverlay.months_label && `${known(sectorOverlay.months_label)} · `}
                  {view.year}{t(': ')}<strong className="text-[#00d4ff]">{int(sectorOverlay.total_current)}</strong>
                  {' · '}
                  {view.comparison}{t(': ')}<strong className="text-[#e6edf3]">{int(sectorOverlay.total_comparison)}</strong>
                  {' · '}
                  <strong className={deltaClass(sectorOverlay.delta_pct)}>{pct(sectorOverlay.delta_pct)}</strong>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {sectorOverlay.publishers.slice(0, 12).map((pub) => {
                  const isScoped = state.monthlyScope === 'publisher' && monthlySubject === pub.publisher;
                  return (
                    <button
                      key={pub.publisher}
                      type="button"
                      onClick={() =>
                        onStateChange({
                          ...state,
                          monthlyScope: 'publisher',
                          monthlySubject: pub.publisher,
                        })
                      }
                      className={`px-1.5 py-0.5 text-[9.5px] border cursor-pointer transition-colors ${
                        isScoped
                          ? 'bg-[#1f1608] border-[var(--accent)] text-[var(--accent)] font-bold'
                          : 'bg-black border-[#263244] text-[#cfd9e6] hover:border-[#00d4ff]'
                      }`}
                      title={t('Inspect {publisher} monthly breakdown ({period}{year}: {n} vs {other}: {m})', {
                        publisher: pub.label,
                        period: sectorOverlay.months_label ? `${known(sectorOverlay.months_label)}, ` : '',
                        year: view.year,
                        n: int(pub.current),
                        other: view.comparison,
                        m: int(pub.comparison),
                      })}
                    >
                      {pub.label}{' '}
                      <strong className="text-[#00d4ff]">{int(pub.current)}</strong>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* Charts 06 - 10 Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-1.5">
        {showRest && (
          <div className="lg:col-span-6 min-w-0">
            <ChartFrame
              title={t('06 // Multi-Year Vulnerability Trajectory')}
              subtitle={t('Published CVEs, Critical, and CISA KEV across {from}–{to}', { from: view.years[0], to: view.years.at(-1)! })}
              badge={t('MULTI-YEAR')}
              howToRead={t('Tracks macro CVE growth alongside Critical CVEs (left scale) and CISA KEV entries (right red scale). Click any year point to inspect exact counts. When comparing a partial current year, every prior year uses the same matched YTD cutoff.')}
              onEnlarge={() => onEnlarge('L_YEAR_TREND')}
            >
              <MultiYearTrajectoryChart
                years={view.year_trend.years}
                series={view.year_trend.series}
                highlightYear={view.year}
                dualScaleForKev={true}
              />
            </ChartFrame>
          </div>
        )}

        {showRest && (
          <div className="lg:col-span-6 min-w-0">
            <ChartFrame
              title={t('07 // Category Trajectory by Year')}
              subtitle={t('OS, Application, Hardware, and Unknown CVE trends across publication years')}
              badge={known(state.catTrendMetric.toUpperCase())}
              howToRead={t('Shows how disclosure volume shifts across OS, Application, Hardware, and Unknown CPE categories over time. Switch between ALL, CRITICAL, and KEV to compare volume versus confirmed exploitation.')}
              onEnlarge={() => onEnlarge('L_CAT_TREND')}
            >
              <div className="space-y-2">
                <div className="flex items-center gap-1" role="group" aria-label={t('Category trajectory metric')}>
                  {(
                    [
                      ['all', 'ALL'],
                      ['crit', 'CRITICAL'],
                      ['kev', 'KEV'],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={state.catTrendMetric === m}
                      onClick={() => onStateChange({ ...state, catTrendMetric: m })}
                      className={`terminal-btn text-[9.5px] px-1.5 py-0.5 ${
                        state.catTrendMetric === m ? 'terminal-btn-accent font-bold' : ''
                      }`}
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
                <MultiYearTrajectoryChart
                  years={view.category_trend.years}
                  series={view.category_trend.series}
                  highlightYear={view.year}
                />
              </div>
            </ChartFrame>
          </div>
        )}

        {showLead && (
          <div className="lg:col-span-12 min-w-0">
            <ChartFrame
              title={t('08 // Monthly Breakdown by Severity & Scope')}
              subtitle={t('{subject} · {year} stacked severities vs. {other} with linear trendline', {
                subject: known(monthlyModel.subject_label),
                year: view.year,
                other: view.comparison,
              })}
              badge={known(state.monthlyScope.toUpperCase())}
              howToRead={t('Each month pairs solid severity-stacked bars for the selected year against hatched bars for the comparison year, overlaid with a linear trendline across completed months. Switch scope to PUBLISHER to inspect tracked sector vendors pinned at the top.')}
              onEnlarge={() => onEnlarge('L_MONTHLY')}
            >
              <MonthlySeverityBreakdownChart
                model={monthlyModel}
                severities={state.severities}
                scope={state.monthlyScope}
                subject={monthlySubject}
                onScopeChange={(nextScope) => {
                  const nextSubject =
                    nextScope === 'category'
                      ? LANDSCAPE_CATEGORIES[0]
                      : nextScope === 'publisher'
                        ? (response.sector_publishers[0] ?? allPublishers[0] ?? '')
                        : '';
                  onStateChange({ ...state, monthlyScope: nextScope, monthlySubject: nextSubject });
                }}
                onSubjectChange={(nextSubject) => onStateChange({ ...state, monthlySubject: nextSubject })}
                allPublishers={allPublishers}
                sectorPublishers={response.sector_publishers}
                onFilterPublisher={onFilterQuery}
              />
            </ChartFrame>
          </div>
        )}

        {showLead && (
          <div className={`${part ? 'lg:col-span-12' : 'lg:col-span-6'} min-w-0`}>
            <ChartFrame
              title={t('09 // Severity Distribution (Year vs. Comparison)')}
              subtitle={t('{year} (solid) vs. {other} (hatched) across selected severities', { year: view.year, other: view.comparison })}
              badge={`${view.year} ${t('VS')} ${view.comparison}`}
              howToRead={t('Compares CVSS severity tiers side by side for the chosen years. High Unknown counts in recent months often reflect NVD enrichment lag rather than benign vulnerabilities.')}
              onEnlarge={() => onEnlarge('L_SEVERITY')}
            >
              <PairedComparisonChart
                rows={view.severity_comparison}
                year={view.year}
                comparison={view.comparison}
                colorBySeverity={true}
              />
            </ChartFrame>
          </div>
        )}

        {showRest && (
          <div className={`${part ? 'lg:col-span-12' : 'lg:col-span-6'} min-w-0`}>
            <ChartFrame
              title={t('10 // Product Category Breakdown (Year vs. Comparison)')}
              subtitle={t('CPE-classified & inferred exposure across Application, OS, Hardware, and Unknown')}
              badge={t('CPE SURFACE')}
              howToRead={t('Shows where CVEs concentrate by CPE product type. A single CVE can affect multiple categories (for example, both OS and Hardware). Compare solid bars (primary year) against hatched bars (comparison year).')}
              onEnlarge={() => onEnlarge('L_CATEGORY')}
            >
              <PairedComparisonChart
                rows={view.category_comparison}
                year={view.year}
                comparison={view.comparison}
              />
            </ChartFrame>
          </div>
        )}
      </div>
    </div>
  );
}
