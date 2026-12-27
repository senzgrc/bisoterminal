'use client';

import React from 'react';
import { BarChart3, ExternalLink } from 'lucide-react';
import type { TerminalChartsData } from '@/lib/types';
import { CveYearChart, CvssEpssQuadrantChart, TimeToExploitChart } from './charts/SvgCharts';
import { useText } from './useText';

interface ChartsRadarTabProps {
  charts?: TerminalChartsData;
  onInspectId: (id: string) => void;
  onOpenCharts?: () => void;
}

export function ChartsRadarTab({ charts, onInspectId, onOpenCharts }: Readonly<ChartsRadarTabProps>) {
  const { t } = useText();
  if (!charts) {
    return (
      <div className="p-3 text-[11px] text-[#7d8b9d]">
        {t('Analytics data is not loaded yet. Press F8 SYNC to populate charts.')}
      </div>
    );
  }

  const monthly = (
    <>
      <span className="block text-[10px] font-bold text-[#00d4ff] uppercase">{t('CVEs PER MONTH')}</span>
      <CveYearChart data={charts.cve_year} compact />
    </>
  );
  const monthlyClass = 'block w-full text-left bg-[#0a0e14] border border-[#19212d] p-2 space-y-1.5';

  return (
    <div className="space-y-2.5">
      <div className="bg-[#0d121a] border border-[#1e2633] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10px]">
        <span className="flex items-center gap-1.5 font-bold text-[var(--accent)]">
          <BarChart3 className="w-3.5 h-3.5" />
          <span>{t('ZERO-DAY CLOCK & EXPOSURE CHARTS')}</span>
        </span>
        {onOpenCharts && (
          <button
            type="button"
            onClick={onOpenCharts}
            className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px] font-bold"
          >
            <span>{t('FULL OBSERVATORY')}</span>
            <ExternalLink className="w-3 h-3" />
          </button>
        )}
      </div>

      {onOpenCharts ? (
        <button
          type="button"
          onClick={onOpenCharts}
          className={`${monthlyClass} cursor-pointer hover:border-[var(--accent)]`}
        >
          {monthly}
        </button>
      ) : (
        <div className={monthlyClass}>{monthly}</div>
      )}

      <div className="bg-[#0a0e14] border border-[#19212d] p-2 space-y-1">
        <div className="text-[10px] font-bold text-[#00d4ff] uppercase">
          {t('CVSS × EPSS EXPLOITATION QUADRANT')}
        </div>
        <CvssEpssQuadrantChart data={charts.cvss_epss} compact onInspectId={onInspectId} />
      </div>

      <div className="bg-[#0a0e14] border border-[#19212d] p-2 space-y-1.5">
        <div className="text-[10px] font-bold text-[#ff9900] uppercase">
          {t('TIME-TO-EXPLOIT COMPRESSION (CVE → KEV)')}
        </div>
        <TimeToExploitChart
          buckets={charts.time_to_exploit.buckets}
          medianDays={charts.time_to_exploit.median_days}
          measuredCount={charts.time_to_exploit.measured_count}
          notMeasuredCount={charts.time_to_exploit.not_measured_count}
          factsAt={charts.kev_facts_at}
        />
      </div>
    </div>
  );
}
