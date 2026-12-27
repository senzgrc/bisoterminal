'use client';

import React from 'react';
import { Maximize2, Minimize2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { DashboardPayload } from '@/lib/types';
import { AiRadarTab } from './AiRadarTab';
import { ChartsRadarTab } from './ChartsRadarTab';
import { DarkRadarTab } from './DarkRadarTab';
import { RegulatoryWatch } from './RegulatoryWatch';
import { useText } from './useText';

export type RadarSubTab = 'VENDORS' | 'REGULATORS' | 'ACTORS' | 'CONFIG' | 'FEEDS' | 'AI' | 'CHARTS' | 'DARK';

interface SectorRadarPaneProps {
  data: DashboardPayload;
  activeTab: RadarSubTab;
  onSelectTab: (tab: RadarSubTab) => void;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onFilterByVendor: (vendor: string) => void;
  onFilterByRegulator: (code: string) => void;
  onFilterByActor: (actor: string) => void;
  onReloadSector: () => void;
  reloadingSector: boolean;
  onSelectSector?: (key: string) => void;
  syncing?: boolean;
  onInspectId: (id: string) => void;
  onOpenCharts?: () => void;
  onOpenDarkDesk?: () => void;
}

export function SectorRadarPane({
  data,
  activeTab,
  onSelectTab,
  isMaximized,
  onToggleMaximize,
  onFilterByVendor,
  onFilterByRegulator,
  onFilterByActor,
  onReloadSector,
  reloadingSector,
  onSelectSector,
  syncing,
  onInspectId,
  onOpenCharts,
  onOpenDarkDesk,
}: Readonly<SectorRadarPaneProps>) {
  const { t, age, ago, en, known, say, pct } = useText();
  const maxVendorCount = Math.max(1, ...data.vendors.map((v) => v.total_count));
  const okFeeds = data.feeds.filter((f) => f.status === 'ok' && !f.warning).length;

  const regulatorCards = (list: DashboardPayload['regulators']) =>
    list.map((r) => (
      <button
        key={r.code}
        type="button"
        onClick={() => onFilterByRegulator(r.code)}
        className="w-full text-left bg-[#0d121a] hover:bg-[#141d2b] border border-[#1d2634] hover:border-[#00d4ff] p-2 cursor-pointer transition-colors"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-bold text-[#00d4ff]">{r.code}</span>
            <span className="text-[11px] text-[#e6edf3] truncate" lang={en}>{r.name}</span>
          </div>
          <span className="px-1.5 py-0.5 text-[10px] bg-[#ff3b30]/15 border border-[#ff3b30]/40 text-[#ff6b63] whitespace-nowrap">
            {t('CLOCK:')}{' '}{say(r.reporting_window)}
          </span>
        </div>
        {r.description && (
          <p lang={en} className="font-prose text-[11px] text-[#7d8b9d] mt-1">{r.description}</p>
        )}
        <div className="flex items-center gap-4 mt-1.5 text-[10px]">
          <span className="text-[#9aa8ba]">
            {t('MATCHED:')}{' '}<strong className="text-[#e6edf3]">{r.match_count}</strong>
          </span>
          <span className="text-[#9aa8ba]">
            {t('KEV HITS:')}{' '}<strong className={r.kev_count > 0 ? 'text-[#ff5c52]' : 'text-[#6d7c90]'}>{r.kev_count}</strong>
          </span>
          <span className="text-[#9aa8ba]">
            {t('24H SIGNALS:')}{' '}<strong className={r.recent_24h > 0 ? 'text-[#ff9900]' : 'text-[#6d7c90]'}>{r.recent_24h}</strong>
          </span>
        </div>
      </button>
    ));

  return (
    <section className="terminal-pane">
      <div className="terminal-pane-header">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-bold tracking-wider text-[var(--accent)]">
            {t('04 // SECTOR RADAR')} ({data.sector.short_code})
          </span>
        </div>

        <div className="flex items-center gap-1 flex-wrap justify-end">
          {(
            [
              ['VENDORS', t('VENDORS')],
              ['REGULATORS', t('REGULATORS')],
              ['ACTORS', t('ACTORS')],
              ['AI', t('AI')],
              ['CHARTS', t('CHARTS')],
              ['DARK', t('DARK')],
              ['CONFIG', t('SECTOR CFG')],
              ['FEEDS', `${t('FEEDS')} ${okFeeds}/${data.feeds.length}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              className={`px-1.5 py-0.5 text-[10px] cursor-pointer tracking-wide ${
                activeTab === id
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
            className="terminal-btn p-1 ml-0.5"
            title={isMaximized ? t('Restore 4-pane grid') : t('Maximize pane')}
          >
            {isMaximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5">
        {activeTab === 'VENDORS' && (
          <div className="space-y-1">
            <div className="grid grid-cols-[132px_48px_1fr_44px_44px_44px] gap-2 pb-1 border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase">
              <span>{t('WATCHED VENDOR')}</span>
              <span>{t('TIER')}</span>
              <span>{t('EXPOSURE BAR')}</span>
              <span className="text-right">{t('KEV')}</span>
              <span className="text-right">{t('CRIT')}</span>
              <span className="text-right">{t('TOT')}</span>
            </div>
            {data.vendors.slice(0, 26).map((v) => {
              const pct = Math.min(100, Math.round((v.total_count / maxVendorCount) * 100));
              return (
                <button
                  key={v.vendor}
                  type="button"
                  onClick={() => onFilterByVendor(v.vendor)}
                  className="w-full text-left grid grid-cols-[132px_48px_1fr_44px_44px_44px] gap-2 py-1 px-1 hover:bg-[#121924] items-center text-[11px] cursor-pointer"
                  title={t('Click to filter terminal by {vendor}', { vendor: v.vendor })}
                >
                  <span className="text-[#e6edf3] font-semibold uppercase truncate">{v.vendor}</span>
                  <span
                    className={`text-[9px] font-bold uppercase ${
                      v.tier === 'critical' ? 'text-[#ff9900]' : 'text-[#7d8b9d]'
                    }`}
                  >
                    {v.tier === 'critical' ? t('CRIT') : t('HIGH')}
                  </span>
                  <div className="h-2.5 bg-[#0e141d] border border-[#1d2634] overflow-hidden">
                    <div
                      className="h-full"
                      style={{
                        width: `${v.total_count > 0 ? Math.max(6, pct) : 0}%`,
                        backgroundColor:
                          v.kev_count > 0 ? '#ff3b30' : v.critical_cve_count > 0 ? '#ff9900' : '#00d4ff',
                      }}
                    />
                  </div>
                  <span className={`text-right font-bold ${v.kev_count > 0 ? 'text-[#ff5c52]' : 'text-[#4a5768]'}`}>
                    {v.kev_count}
                  </span>
                  <span
                    className={`text-right font-semibold ${
                      v.critical_cve_count > 0 ? 'text-[#ffb020]' : 'text-[#4a5768]'
                    }`}
                  >
                    {v.critical_cve_count}
                  </span>
                  <span className={`text-right ${v.total_count > 0 ? 'text-[#e6edf3]' : 'text-[#4a5768]'}`}>
                    {v.total_count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {activeTab === 'REGULATORS' &&
          (data.regulatory ? (
            <RegulatoryWatch
              view={data.regulatory}
              regulators={data.regulators}
              renderCards={regulatorCards}
              onInspectId={onInspectId}
            />
          ) : (
            <div className="space-y-1.5">{regulatorCards(data.regulators)}</div>
          ))}

        {activeTab === 'ACTORS' && (
          <div className="space-y-1">
            <div className="grid grid-cols-[1fr_54px_46px_54px_76px] gap-2 pb-1 border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase">
              <span>{t('TRACKED THREAT ACTOR / GROUP')}</span>
              <span className="text-center">{t('DLS')}</span>
              <span className="text-right">{t('7D')}</span>
              <span className="text-right">{t('VIC 30D')}</span>
              <span className="text-right">{t('LAST SEEN')}</span>
            </div>
            {data.actors.map((a) => (
              <button
                key={a.actor}
                type="button"
                onClick={() => onFilterByActor(a.actor)}
                className="w-full text-left grid grid-cols-[1fr_54px_46px_54px_76px] gap-2 py-1.5 px-1 hover:bg-[#121924] text-[11px] cursor-pointer items-center"
              >
                <div className="min-w-0 flex items-center gap-1.5">
                  <span className={`truncate ${a.count > 0 || (a.victims_30d ?? 0) > 0 ? 'text-[#ffbe42] font-semibold' : 'text-[#7d8b9d]'}`}>
                    {a.actor}
                  </span>
                  {(a.telegram_active ?? 0) > 0 && (
                    <span className="px-1 bg-[#00d4ff]/15 text-[#00d4ff] text-[9px] shrink-0">
                      TG:{a.telegram_active}
                    </span>
                  )}
                </div>
                <span className="text-center text-[9px] font-bold">
                  {a.dls_status === 'ONLINE' ? (
                    <span className="px-1 py-0.5 bg-[#ff3b30]/20 text-[#ff5c52] border border-[#ff3b30]/50">
                      {t('ON')}
                    </span>
                  ) : a.dls_status === 'OFFLINE' ? (
                    <span className="px-1 py-0.5 bg-[#1e2633] text-[#7d8b9d]">{t('OFF')}</span>
                  ) : (
                    <span className="text-[#4a5768]">—</span>
                  )}
                </span>
                <span className={`text-right font-bold ${a.recent_7d > 0 ? 'text-[#ff5c52]' : 'text-[#4a5768]'}`}>
                  {a.recent_7d}
                </span>
                <span className={`text-right font-semibold ${(a.victims_30d ?? 0) > 0 ? 'text-[#ff9900]' : 'text-[#4a5768]'}`}>
                  {a.victims_30d ?? 0}
                </span>
                <span className="text-right text-[10px] text-[#7d8b9d]">
                  {a.latest_at ? `${ago(a.latest_at)}` : '—'}
                </span>
              </button>
            ))}
          </div>
        )}

        {activeTab === 'AI' && <AiRadarTab radar={data.ai_radar} onInspectId={onInspectId} />}

        {activeTab === 'CHARTS' && (
          <ChartsRadarTab
            charts={data.charts}
            onInspectId={onInspectId}
            onOpenCharts={onOpenCharts}
          />
        )}
        {activeTab === 'DARK' && (
          <DarkRadarTab
            leaks={data.dark_leaks ?? []}
            caLeaks={data.ca_leaks}
            withoutCountry={data.leaks_without_country}
            stats={data.dark_stats}
            ailBridge={data.ail_bridge_status}
            sectorCode={data.sector.short_code}
            onInspectId={onInspectId}
            onOpenDarkDesk={onOpenDarkDesk}
          />
        )}

        {activeTab === 'CONFIG' && (
          <div className="space-y-2.5 text-[11px]">
            <div className="bg-[#0d121a] border border-[#232d3d] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[var(--accent)] font-bold">
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>{t('SECTOR SETTINGS')}</span>
                </div>
                <button
                  type="button"
                  onClick={onReloadSector}
                  disabled={reloadingSector}
                  className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px]"
                >
                  <RotateCcw className={`w-3 h-3 ${reloadingSector ? 'animate-spin' : ''}`} />
                  <span>{t('RELOAD & RESCORE')}</span>
                </button>
              </div>
              <p className="text-[#e6edf3] font-semibold mt-1.5" lang={en}>{data.sector.name}</p>
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 mt-1.5 text-[#9aa8ba]">
                {(
                  [
                    [t('KEV SLA'), t('{n} days', { n: data.sector.sla_targets.kev_days })],
                    [t('CRITICAL SLA'), t('{n} days', { n: data.sector.sla_targets.critical_days })],
                    [t('HIGH SLA'), t('{n} days', { n: data.sector.sla_targets.high_days })],
                    [t('VENDORS'), data.vendors.length],
                    [t('REGULATIONS'), data.regulators.length],
                    [t('THREAT ACTORS'), data.actors.length],
                    [t('FEEDS'), data.feeds.length],
                  ] as const
                ).map(([label, value]) => (
                  <React.Fragment key={label}>
                    <dt>{label}</dt>
                    <dd className="text-right text-[#e6edf3] font-semibold">{value}</dd>
                  </React.Fragment>
                ))}
              </dl>
              <p className="text-[10px] text-[#9aa8ba] mt-2">
                {syncing || reloadingSector
                  ? t('Sync in progress. Another sector can be chosen when it ends.')
                  : t('Choose a sector. The terminal adapts and a sync starts.')}
              </p>
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {data.sector.available_sectors.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={s.key === data.sector.key}
                    title={s.name}
                    disabled={syncing || reloadingSector}
                    onClick={() => {
                      if (s.key !== data.sector.key) onSelectSector?.(s.key);
                    }}
                    className={`px-1.5 py-0.5 text-[10px] border cursor-pointer disabled:cursor-not-allowed ${
                      s.key === data.sector.key
                        ? 'border-[var(--accent)] bg-[var(--accent-dim)] text-[var(--accent)] font-bold'
                        : 'border-[#232d3d] bg-black text-[#7d8b9d] enabled:hover:border-[var(--accent)] enabled:hover:text-[#e6edf3] disabled:opacity-50'
                    }`}
                  >
                    {s.key === data.sector.key ? '● ' : ''}
                    {s.key} ({s.short_code})
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'FEEDS' && (
          <div className="space-y-1">
            {data.health && (
              <div
                className={`text-[11px] pb-1 ${data.health.backup?.failing ? 'text-[#ff6b63]' : 'text-[#9aa8ba]'}`}
                suppressHydrationWarning
              >
                {data.health.backup?.last_at
                  ? t('Last good backup: {age} ago.', { age: age(data.health.backup.last_at) })
                  : t('No backup yet.')}
                {data.health.backup?.failing && ` ${t('Backups are failing: check that the backups folder exists and can be written.')}`}
              </div>
            )}
            {data.health?.sync_stopped_since ? (
              <div className="text-[11px] pb-1 text-[#ff6b63]" suppressHydrationWarning>
                {t('No source was checked for')}{' '}{age(data.health.sync_stopped_since)}{t('. Press F8 SYNC, and check that the threatintel-sync container runs.')}
              </div>
            ) : (
              data.health &&
              data.health.stopped_feeds.length > 0 && (
                <div className="text-[11px] pb-1 text-[#ff6b63]">
                  {t('Stopped:')}{' '}{data.health.stopped_feeds.join(', ')}{t('. The reason is in the list below.')}
                </div>
              )
            )}
            <div className="grid grid-cols-[16px_1fr_64px_50px_58px_62px_62px] gap-2 pb-1 border-b border-[#19212d] text-[10px] text-[#6d7c90] uppercase">
              <span>{t('ST')}</span>
              <span>{t('PUBLIC SOURCE')}</span>
              <span>{t('TYPE')}</span>
              <span className="text-right">{t('ITEMS')}</span>
              <span className="text-right">{t('MS')}</span>
              <span className="text-right">{t('LAST OK')}</span>
              <span className="text-right">{t('NEWEST')}</span>
            </div>
            {data.feeds.length === 0 ? (
              <div className="text-xs text-[#6d7c90] py-2">{t('No sync telemetry recorded yet. Press F8 SYNC.')}</div>
            ) : (
              data.feeds.map((f) => (
                <div
                  key={f.source_id}
                  className="grid grid-cols-[16px_1fr_64px_50px_58px_62px_62px] gap-2 py-1 text-[11px] items-center border-b border-[#101620]"
                  title={known(f.warning || f.error_message || '') || `${f.source_name} (${known(f.status)})`}
                >
                  <span
                    className={`w-2 h-2 inline-block ${
                      f.status === 'ok' && !f.warning
                        ? 'bg-[#00e676]'
                        : f.status === 'error'
                          ? 'bg-[#ff3b30]'
                          : 'bg-[#ffd60a]'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-[#dce4ee] truncate">{f.source_name}</div>
                    {(f.warning || f.error_message) && (
                      <div className="text-[9px] text-[#ff6b63] truncate">{say(f.warning || f.error_message)}</div>
                    )}
                  </div>
                  <span className="text-[10px] text-[#7d8b9d] uppercase">{known(f.source_type)}</span>
                  <span className="text-right text-[#00d4ff]">{f.items_fetched}</span>
                  <span className="text-right text-[#7d8b9d]">{f.duration_ms}</span>
                  <span className="text-right text-[10px] text-[#9aa8ba]">
                    {f.last_success_at ? age(f.last_success_at) : '—'}
                  </span>
                  <span className="text-right text-[10px] text-[#9aa8ba]">
                    {f.newest_at ? age(f.newest_at) : t('unknown')}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
}
