'use client';

import React, { useMemo, useState } from 'react';
import { ExternalLink, ShieldAlert, Skull } from 'lucide-react';
import type { AilBridgeStatus, DarkStats, IntelItem } from '@/lib/types';
import { useText } from './useText';

interface DarkRadarTabProps {
  leaks: IntelItem[];
  /** All leaks with country CA; no list limit applies to them. */
  caLeaks?: IntelItem[];
  withoutCountry?: number;
  stats?: DarkStats;
  ailBridge?: AilBridgeStatus;
  sectorCode: string;
  onInspectId: (id: string) => void;
  onOpenDarkDesk?: () => void;
}

export function DarkRadarTab({
  leaks,
  caLeaks = [],
  withoutCountry = 0,
  stats,
  ailBridge,
  sectorCode,
  onInspectId,
  onOpenDarkDesk,
}: Readonly<DarkRadarTabProps>) {
  const { t, age, en, say } = useText();
  const [sectorOnly, setSectorOnly] = useState(true);

  const [canada, setCanada] = useState(false);

  const visible = useMemo(() => {
    if (canada) return caLeaks;
    if (!sectorOnly) return leaks.slice(0, 40);
    const matched = leaks.filter((l) => l.leak_watch_hit || l.sector_fit_score >= 20);
    return (matched.length > 0 ? matched : leaks).slice(0, 40);
  }, [leaks, sectorOnly, canada, caLeaks]);

  return (
    <div className="space-y-2">
      {/* Compact Dark Telemetry Header */}
      <div className="bg-[#0d121a] border border-[#2d1e2e] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-1 font-bold text-[#ff5c52]">
            <Skull className="w-3.5 h-3.5" />
            <span>{t('DARK CTI')}</span>
          </span>
          <span className="text-[#9aa8ba]">
            {t('7D VICTIMS:')}{' '}
            <strong className="text-[#ff5c52]">{stats?.sector_victims_7d ?? 0}</strong>
            <span className="text-[#566375]">/{stats?.dark_leaks_7d ?? 0}</span>
          </span>
          <span className="text-[#9aa8ba]">
            {t('GANGS ON:')}{' '}<strong className="text-[#ffb020]">{stats?.online_gangs ?? 0}</strong>
          </span>
          <span className="text-[#9aa8ba]">
            {t('DARK PoC:')}{' '}<strong className="text-[#00d4ff]">{stats?.dark_poc_cves ?? 0}</strong>
          </span>
          {(stats?.leak_watch_hits ?? 0) > 0 && (
            <span className="px-1.5 py-0.5 bg-[#ff3b30] text-white font-bold">
              {stats!.leak_watch_hits}{' '}{t('DIRECT HIT')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setCanada(false);
              setSectorOnly((v) => (canada ? v : !v));
            }}
            className={`px-1.5 py-0.5 cursor-pointer ${
              sectorOnly && !canada ? 'bg-[var(--accent)] text-black font-bold' : 'bg-[#101620] text-[#8b9bb0]'
            }`}
          >
            {sectorOnly ? t('{sector} ONLY', { sector: sectorCode }) : t('ALL LEAKS')}
          </button>
          <button
            type="button"
            aria-pressed={canada}
            onClick={() => setCanada((v) => !v)}
            className={`px-1.5 py-0.5 cursor-pointer ${
              canada ? 'bg-[var(--accent)] text-black font-bold' : 'bg-[#101620] text-[#8b9bb0]'
            }`}
          >
            {t('CANADA')}
          </button>
          {onOpenDarkDesk && (
            <button
              type="button"
              onClick={onOpenDarkDesk}
              className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px] font-bold"
            >
              <span>{t('DARK DESK')}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Leak Rows */}
      {visible.length === 0 ? (
        <div className="p-3 bg-[#0a0e14] border border-[#1a222f] text-[11px] text-[#7d8b9d]">
          {canada
            ? t('No stored leak has country CA. {n} leaks have no known country.', { n: withoutCountry })
            : t('No dark-web ransomware or leak claims synced yet. Press F8 SYNC or open DARK DESK to run an on-demand leak triage scan.')}
        </div>
      ) : (
        <div className="space-y-1">
          <div className="grid grid-cols-[1fr_84px_76px_38px_46px] gap-2 pb-1 border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase">
            <span>{t('VICTIM / CLAIM')}</span>
            <span>{t('GROUP')}</span>
            <span>{t('SECTOR')}</span>
            <span className="text-right">{t('FIT')}</span>
            <span className="text-right">{t('AGE')}</span>
          </div>
          {visible.map((item) => {
            const artifactCount = item.artifacts?.length ?? 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onInspectId(item.id)}
                className={`w-full text-left grid grid-cols-[1fr_84px_76px_38px_46px] gap-2 py-1.5 px-1 hover:bg-[#141a26] items-center text-[11px] cursor-pointer ${
                  item.leak_watch_hit ? 'bg-[#ff3b30]/10 border-l-2 border-l-[#ff3b30]' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.leak_watch_hit && (
                      <span className="px-1 bg-[#ff3b30] text-white text-[9px] font-bold shrink-0">
                        {t('HIT')}
                      </span>
                    )}
                    <span className="text-[#e6edf3] font-medium truncate" lang={en} title={item.title}>
                      {item.title}
                    </span>
                  </div>
                  {artifactCount > 0 && (
                    <div className="text-[9px] text-[#00d4ff] mt-0.5 flex items-center gap-1">
                      <ShieldAlert className="w-2.5 h-2.5" />
                      <span>{t(artifactCount === 1 ? '{n} masked AIL artifact' : '{n} masked AIL artifacts', { n: artifactCount })}</span>
                    </div>
                  )}
                </div>
                <span className="text-[10px] text-[#ffbe42] font-semibold uppercase truncate">
                  {item.dark_group || t('UNKNOWN')}
                </span>
                <span className="text-[10px] text-[#9aa8ba] truncate">
                  {say(item.dark_sector || '—')}
                </span>
                <span
                  className={`text-right font-bold ${
                    item.sector_fit_score >= 45
                      ? 'text-[#ff5c52]'
                      : item.sector_fit_score >= 20
                        ? 'text-[#ff9900]'
                        : 'text-[#5a697c]'
                  }`}
                >
                  {Math.round(item.sector_fit_score)}
                </span>
                <span className="text-right text-[10px] text-[#7d8b9d]">
                  {age(item.published_at)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Bridge Status Footnote */}
      <div className="pt-1 border-t border-[#161e2a] flex items-center justify-between text-[10px] text-[#6d7c90]">
        <span>
          {t('AIL ENGINE:')}{' '}<strong className="text-[#00e676]">{t('NATIVE ACTIVE')}</strong>
          {' · '}
          {t('EXTERNAL AIL:')}{' '}
          <strong className={ailBridge?.configured ? 'text-[#00d4ff]' : 'text-[#7d8b9d]'}>
            {ailBridge?.configured ? say(ailBridge.status.toUpperCase()) : t('OPTIONAL')}
          </strong>
        </span>
        <span>{t('CMD: DARK / LEAKS / POC / SCAN')}</span>
      </div>
    </div>
  );
}
