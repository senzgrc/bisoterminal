'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Minimize2, X } from 'lucide-react';
import type { TerminalChartsData } from '@/lib/types';
import {
  computeLandscapeView,
  computeMonthlyLandscape,
  LANDSCAPE_CATEGORIES,
  type LandscapeApiResponse,
} from '@/lib/landscape';
import {
  ChartFrame,
  CvssEpssQuadrantChart,
  CveYearChart,
  RansomwareVelocityChart,
  TechSurfaceChart,
  TimeToExploitChart,
} from './charts/SvgCharts';
import {
  buildDefaultLandscapeState,
  GlobalLandscapeSection,
  MonthlySeverityBreakdownChart,
  MultiYearTrajectoryChart,
  PairedComparisonChart,
  type LandscapeChartKey,
  type LandscapeControllerState,
} from './charts/LandscapeCharts';
import { useText } from './useText';

interface ChartsObservatoryViewProps {
  charts?: TerminalChartsData;
  sectorCode: string;
  sectorName: string;
  onCloseToGrid: () => void;
  onInspectId: (id: string) => void;
  onFilterQuery: (q: string) => void;
  initialLandscape?: LandscapeApiResponse | null;
  refreshKey?: string;
}

type LiveChartKey = 'MONTHLY' | 'QUADRANT' | 'TTE' | 'SURFACE' | 'RANSOM';
type ChartKey = LiveChartKey | LandscapeChartKey;
type ObservatoryTab = 'ALL' | 'LIVE_OPS' | 'GLOBAL_LANDSCAPE';

export function ChartsObservatoryView({
  charts,
  sectorCode,
  sectorName,
  onCloseToGrid,
  onInspectId,
  onFilterQuery,
  initialLandscape,
  refreshKey,
}: Readonly<ChartsObservatoryViewProps>) {
  const { t } = useText();
  const [enlarged, setEnlarged] = useState<ChartKey | null>(null);
  const [activeTab, setActiveTab] = useState<ObservatoryTab>('ALL');
  const [landscape, setLandscape] = useState<LandscapeApiResponse | null>(initialLandscape ?? null);
  const [landscapeLoading, setLandscapeLoading] = useState<boolean>(initialLandscape === undefined);
  const [landscapeRefreshing, setLandscapeRefreshing] = useState<boolean>(false);
  const [landscapeState, setLandscapeState] = useState<LandscapeControllerState | null>(() =>
    initialLandscape?.snapshot
      ? buildDefaultLandscapeState(initialLandscape.snapshot, initialLandscape.sector_publishers)
      : null
  );

  const loadLandscape = useCallback(async (forceRefresh = false, signal?: AbortSignal) => {
    if (forceRefresh) setLandscapeRefreshing(true);
    else setLandscapeLoading(true);
    try {
      const url = forceRefresh ? '/api/charts/landscape?refresh=1' : '/api/charts/landscape';
      const res = await fetch(url, { signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as LandscapeApiResponse;
      if (signal?.aborted) return;
      setLandscape(data);
      if (data.snapshot) {
        setLandscapeState((prev) => prev ?? buildDefaultLandscapeState(data.snapshot!, data.sector_publishers));
      }
    } catch {
      if (signal?.aborted) return;
      // A new object, so that the next question to a counting server follows also after a failure.
      setLandscape((prev) =>
        prev ? { ...prev } : {
          available: false,
          status: 'unavailable',
          snapshot: null,
          sector_publishers: [],
          sector_code: sectorCode,
          sector_name: sectorName,
          stale: true,
          last_error_at: new Date().toISOString(),
        }
      );
    } finally {
      if (!signal?.aborted) {
        setLandscapeLoading(false);
        setLandscapeRefreshing(false);
      }
    }
  }, [sectorCode, sectorName]);

  useEffect(() => {
    if (initialLandscape !== undefined) return;
    const controller = new AbortController();
    void loadLandscape(false, controller.signal);
    return () => controller.abort();
  }, [initialLandscape, refreshKey, loadLandscape]);

  // The server is still counting: ask again until the numbers are there.
  useEffect(() => {
    if (landscape?.status !== 'loading') return;
    const controller = new AbortController();
    const timer = setTimeout(() => void loadLandscape(false, controller.signal), 5000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [landscape, loadLandscape]);

  if (!charts) {
    return (
      <div className="terminal-pane p-4 text-xs text-[#7d8b9d]">
        {t('No telemetry loaded yet. Run F8 SYNC to populate Bloomberg & Zero-Day Clock charts.')}
      </div>
    );
  }

  const renderChartBody = (key: ChartKey) => {
    switch (key) {
      case 'QUADRANT':
        return <CvssEpssQuadrantChart data={charts.cvss_epss} onInspectId={onInspectId} />;
      case 'MONTHLY':
        return <CveYearChart data={charts.cve_year} />;
      case 'TTE':
        return (
          <TimeToExploitChart
            buckets={charts.time_to_exploit.buckets}
            medianDays={charts.time_to_exploit.median_days}
            measuredCount={charts.time_to_exploit.measured_count}
            notMeasuredCount={charts.time_to_exploit.not_measured_count}
            factsAt={charts.kev_facts_at}
          />
        );
      case 'SURFACE':
        return (
          <TechSurfaceChart
            buckets={charts.tech_surface}
            onSelectSurface={(term) => {
              onFilterQuery(term);
              onCloseToGrid();
            }}
          />
        );
      case 'RANSOM':
        return (
          <RansomwareVelocityChart
            series={charts.ransomware_velocity.series}
            topGroups={charts.ransomware_velocity.top_groups}
            sectorCode={sectorCode}
            onSelectGroup={(group) => {
              onFilterQuery(group);
              onCloseToGrid();
            }}
          />
        );
      case 'L_YEAR_TREND':
      case 'L_CAT_TREND':
      case 'L_MONTHLY':
      case 'L_SEVERITY':
      case 'L_CATEGORY': {
        if (!landscape?.snapshot || !landscapeState) return null;
        const snapshot = landscape.snapshot;
        const view = computeLandscapeView(snapshot, {
          year: landscapeState.year,
          comparison: landscapeState.comparison,
          severities: landscapeState.severities,
          catTrendMetric: landscapeState.catTrendMetric,
        });
        if (key === 'L_YEAR_TREND') {
          return (
            <MultiYearTrajectoryChart
              years={view.year_trend.years}
              series={view.year_trend.series}
              highlightYear={view.year}
              dualScaleForKev={true}
            />
          );
        }
        if (key === 'L_CAT_TREND') {
          return (
            <MultiYearTrajectoryChart
              years={view.category_trend.years}
              series={view.category_trend.series}
              highlightYear={view.year}
            />
          );
        }
        if (key === 'L_SEVERITY') {
          return (
            <PairedComparisonChart
              rows={view.severity_comparison}
              year={view.year}
              comparison={view.comparison}
              colorBySeverity={true}
            />
          );
        }
        if (key === 'L_CATEGORY') {
          return (
            <PairedComparisonChart
              rows={view.category_comparison}
              year={view.year}
              comparison={view.comparison}
            />
          );
        }
        const allPublishers = Object.keys(snapshot.monthly.publishers);
        const monthlySubject =
          landscapeState.monthlyScope === 'category'
            ? (LANDSCAPE_CATEGORIES.includes(
                landscapeState.monthlySubject as (typeof LANDSCAPE_CATEGORIES)[number]
              )
                ? landscapeState.monthlySubject
                : LANDSCAPE_CATEGORIES[0])
            : landscapeState.monthlyScope === 'publisher'
              ? (snapshot.monthly.publishers[landscapeState.monthlySubject]
                  ? landscapeState.monthlySubject
                  : (landscape.sector_publishers[0] ?? allPublishers[0] ?? ''))
              : '';
        const monthlyModel = computeMonthlyLandscape(snapshot, {
          year: view.year,
          comparison: view.comparison,
          severities: landscapeState.severities,
          scope: landscapeState.monthlyScope,
          subject: monthlySubject,
        });
        return (
          <MonthlySeverityBreakdownChart
            model={monthlyModel}
            severities={landscapeState.severities}
            scope={landscapeState.monthlyScope}
            subject={monthlySubject}
            onScopeChange={(nextScope) => {
              const nextSubject =
                nextScope === 'category'
                  ? LANDSCAPE_CATEGORIES[0]
                  : nextScope === 'publisher'
                    ? (landscape.sector_publishers[0] ?? allPublishers[0] ?? '')
                    : '';
              setLandscapeState({ ...landscapeState, monthlyScope: nextScope, monthlySubject: nextSubject });
            }}
            onSubjectChange={(nextSubject) =>
              setLandscapeState({ ...landscapeState, monthlySubject: nextSubject })
            }
            allPublishers={allPublishers}
            sectorPublishers={landscape.sector_publishers}
            onFilterPublisher={(term) => {
              onFilterQuery(term);
              onCloseToGrid();
            }}
          />
        );
      }
    }
  };

  const showLiveOps = activeTab === 'ALL' || activeTab === 'LIVE_OPS';
  const renderLandscape = (part?: 'LEAD' | 'REST') => (
    <GlobalLandscapeSection
      part={part}
      response={landscape}
      loading={landscapeLoading}
      refreshing={landscapeRefreshing}
      state={landscapeState}
      onStateChange={setLandscapeState}
      onRefresh={() => void loadLandscape(true)}
      onEnlarge={(key) => setEnlarged(key)}
      onFilterQuery={(term) => {
        onFilterQuery(term);
        onCloseToGrid();
      }}
    />
  );

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      {/* Header Banner */}
      <div className="bg-[#0c1017] border border-[#1e2633] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="flex items-center gap-1.5 font-bold tracking-wider text-[var(--accent)]">
            <BarChart3 className="w-4 h-4" />
            <span>{t('THREAT ANALYTICS OBSERVATORY //')}{' '}{sectorCode} ({sectorName})</span>
          </span>
          <div className="flex items-center gap-1" role="tablist" aria-label={t('Observatory chart layers')}>
            {(
              [
                ['ALL', t('ALL')],
                ['LIVE_OPS', t('LIVE OPS (5)')],
                ['GLOBAL_LANDSCAPE', t('GLOBAL LANDSCAPE')],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={activeTab === tabId}
                onClick={() => setActiveTab(tabId)}
                className={`terminal-btn text-[9.5px] px-2 py-0.5 ${
                  activeTab === tabId ? 'terminal-btn-accent font-bold' : ''
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={onCloseToGrid}
          className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px] font-bold"
        >
          <Minimize2 className="w-3 h-3" />
          <span>{t('F1 GRID')}</span>
        </button>
      </div>

      {/* Scrollable Bloomberg Observatory Canvas */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pb-1">
        {activeTab === 'GLOBAL_LANDSCAPE' && renderLandscape()}
        {activeTab === 'ALL' && renderLandscape('LEAD')}
        {showLiveOps && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-1.5">
            <div className="lg:col-span-12 min-w-0">
              <ChartFrame
                title={t('01 // CVEs per Month: This Year vs. Last Year')}
                subtitle={t('All CVEs published (NVD) or exploited CVEs added to CISA KEV, by UTC month')}
                badge={t('YEAR ON YEAR')}
                howToRead={t('Solid bars are this year, hatched bars last year. Year-to-date totals compare the same dates, and so does the current month. Today is only a part day for this year but a full day for last year. Select a month for its exact figures.')}
                onEnlarge={() => setEnlarged('MONTHLY')}
              >
                {renderChartBody('MONTHLY')}
              </ChartFrame>
            </div>

            <div className="lg:col-span-6 min-w-0">
              <ChartFrame
                title={t('02 // Prioritise Patching by Exploitation, Not Severity')}
                subtitle={t('CVSS Base Severity (X) vs. FIRST EPSS 30-Day Exploitation Probability (Y)')}
                badge={`${charts.cvss_epss.points.length} ${t('CVEs')}`}
                howToRead={t('Every dot is a scored CVE. Dots above the 20% EPSS line or marked red (CISA KEV) represent real-world exploitation pressure. Prioritize the top-right red ACT NOW quadrant and top-left STEALTH exploits ahead of high-CVSS flaws with near-zero EPSS.')}
                onEnlarge={() => setEnlarged('QUADRANT')}
              >
                {renderChartBody('QUADRANT')}
              </ChartFrame>
            </div>

            <div className="lg:col-span-6 min-w-0">
              <ChartFrame
                title={t('03 // Time-to-Exploit Compression')}
                subtitle={t('Days elapsed from CVE publication to confirmed CISA KEV listing')}
                badge={
                  charts.time_to_exploit.median_days !== null
                    ? t('MEDIAN {n}d', { n: charts.time_to_exploit.median_days })
                    : t('KEV TIMING')
                }
                howToRead={t('Measures how quickly disclosed vulnerabilities enter confirmed exploitation. Concentration in 0d and 1-7d buckets shows why legacy 30-day patch SLAs fail for internet-facing assets.')}
                onEnlarge={() => setEnlarged('TTE')}
              >
                {renderChartBody('TTE')}
              </ChartFrame>
            </div>

            <div className="lg:col-span-6 min-w-0">
              <ChartFrame
                title={t('04 // Technology Exposure Surface')}
                subtitle={t('Where CVEs (cyan) and confirmed KEVs (red) concentrate across enterprise layers')}
                badge={t('CLICK TO FILTER')}
                howToRead={t('Groups vulnerabilities by enterprise surface (Network Appliances, Cloud & SaaS, Enterprise Apps, OS, Browsers, Dev Platforms, OT/ICS). Edge/network appliances typically carry a disproportionate share of confirmed KEVs.')}
                onEnlarge={() => setEnlarged('SURFACE')}
              >
                {renderChartBody('SURFACE')}
              </ChartFrame>
            </div>

            <div className="lg:col-span-6 min-w-0">
              <ChartFrame
                title={t('05 // Ransomware & Extortion Velocity (14D)')}
                subtitle={t('Daily ransomware & extortion signals ({sector} matched vs. global)', { sector: sectorCode })}
                badge={t('14D PULSE')}
                howToRead={t('Tracks daily volume of ransomware-linked KEVs, wire alerts, and dark-web extortion claims. Click any active actor badge to cross-filter the entire terminal.')}
                onEnlarge={() => setEnlarged('RANSOM')}
              >
                {renderChartBody('RANSOM')}
              </ChartFrame>
            </div>
          </div>
        )}

        {activeTab === 'ALL' && renderLandscape('REST')}
      </div>

      {/* Full-Screen Enlarge Modal */}
      {enlarged && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setEnlarged(null)}
        >
          <div
            className="w-full max-w-[920px] max-h-[90vh] overflow-y-auto bg-[#080c12] border border-[var(--accent)] p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#1e2633] pb-2">
              <span className="text-xs font-bold text-[var(--accent)] uppercase tracking-wider">
                {t('ENLARGED ANALYTICS VIEW //')}{' '}{enlarged}
              </span>
              <button
                type="button"
                onClick={() => setEnlarged(null)}
                className="terminal-btn p-1"
                aria-label={t('Close enlarged chart')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>{renderChartBody(enlarged)}</div>
          </div>
        </div>
      )}
    </div>
  );
}
