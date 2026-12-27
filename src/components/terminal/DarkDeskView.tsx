'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Minimize2,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  Skull,
  Upload,
} from 'lucide-react';
import type {
  AilScanResult,
  DarkDeskPayload,
  DarkSourceCategory,
  DarkTriageScanRecord,
  IntelItem,
} from '@/lib/types';
import { useText } from './useText';

interface DarkDeskViewProps {
  sectorCode: string;
  sectorName: string;
  initialLeaks?: IntelItem[];
  /** The desk loads again when this changes. */
  refreshKey?: string | null;
  onCloseToGrid: () => void;
  onSelectItem: (item: IntelItem) => void;
  onNotify?: (msg: string) => void;
  /** Read when the desk appears: the leaks then start on ALL with this search text. */
  initialLeakSearch?: string;
}

type LeakFilter = 'SECTOR' | 'ALL' | 'DIRECT' | 'ARTIFACTS' | 'CANADA';
type DirTab =
  | 'ransomware_gang'
  | 'cve_poc'
  | 'telegram_actor'
  | 'telegram_infostealer'
  | 'forum'
  | 'market'
  | 'exploit'
  | 'maas';

const DIR_TABS: Array<{ id: DirTab; label: string }> = [
  { id: 'ransomware_gang', label: 'GANGS' },
  { id: 'cve_poc', label: 'CVE PoCs' },
  { id: 'telegram_actor', label: 'TG ACTORS' },
  { id: 'telegram_infostealer', label: 'STEALERS' },
  { id: 'forum', label: 'FORUMS' },
  { id: 'market', label: 'MARKETS' },
  { id: 'exploit', label: 'EXPLOITS' },
  { id: 'maas', label: 'MaaS' },
];

export function DarkDeskView({
  sectorCode,
  sectorName,
  initialLeaks = [],
  refreshKey,
  onCloseToGrid,
  onSelectItem,
  onNotify,
  initialLeakSearch,
}: Readonly<DarkDeskViewProps>) {
  const { t, ago, en, known, say } = useText();
  const [desk, setDesk] = useState<DarkDeskPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [leakFilter, setLeakFilter] = useState<LeakFilter>(initialLeakSearch === undefined ? 'SECTOR' : 'ALL');
  const [leakSearch, setLeakSearch] = useState(initialLeakSearch ?? '');
  const [dirTab, setDirTab] = useState<DirTab>('ransomware_gang');
  const [dirActiveOnly, setDirActiveOnly] = useState(true);
  const [dirSearch, setDirSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Interactive AIL Triage Scanner state
  const [scanLabel, setScanLabel] = useState('');
  const [scanText, setScanText] = useState('');
  const [saveScan, setSaveScan] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<AilScanResult | null>(null);
  const [scanMemoPrompt, setScanMemoPrompt] = useState<string | null>(null);
  const [copiedMemo, setCopiedMemo] = useState(false);
  const [syncingAil, setSyncingAil] = useState(false);

  const loadDesk = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/dark', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as DarkDeskPayload;
        setDesk(json);
      }
    } catch {
      // keep existing state
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDesk();
  }, [loadDesk, refreshKey]);

  const leaks = desk?.leaks ?? initialLeaks;

  const filteredLeaks = useMemo(() => {
    let base = leakFilter === 'CANADA' ? (desk?.ca_leaks ?? []) : leaks;
    if (leakFilter === 'SECTOR') {
      const matched = base.filter((i) => i.leak_watch_hit || i.sector_fit_score >= 20);
      base = matched.length > 0 ? matched : base;
    } else if (leakFilter === 'DIRECT') {
      base = base.filter((i) => i.leak_watch_hit);
    } else if (leakFilter === 'ARTIFACTS') {
      base = base.filter((i) => (i.artifacts?.length ?? 0) > 0);
    }
    if (leakSearch.trim()) {
      const q = leakSearch.trim().toLowerCase();
      base = base.filter((i) =>
        // "Country: CA" also finds a leak whose summary lost that line.
        `${i.title} ${i.summary} ${i.dark_group ?? ''} ${i.dark_sector ?? ''} ${i.dark_country ? `Country: ${i.dark_country}` : ''}`
          .toLowerCase()
          .includes(q)
      );
    }
    return base;
  }, [desk, leaks, leakFilter, leakSearch]);

  const filteredSources = useMemo(() => {
    const all = desk?.sources ?? [];
    const q = dirSearch.trim().toLowerCase();
    return all.filter((s) => {
      if (s.category !== (dirTab as DarkSourceCategory)) return false;
      if (dirActiveOnly && s.status !== 'ONLINE' && s.status !== 'VALID') return false;
      if (q) {
        const blob = `${s.name} ${s.actor_name ?? ''} ${s.cve_id ?? ''} ${s.vendor ?? ''} ${s.description}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
  }, [desk, dirTab, dirActiveOnly, dirSearch]);

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRunScan = async (e: React.SubmitEvent) => {
    e.preventDefault();
    if (!scanText.trim() || scanning) return;
    setScanning(true);
    setScanError(null);
    try {
      const res = await fetch('/api/dark/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: scanText,
          label: scanLabel.trim() || undefined,
          save: saveScan,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        result?: AilScanResult;
        memo_prompt?: string;
        saved_scan?: DarkTriageScanRecord | null;
        error?: string;
      };
      if (!res.ok || !json.result) {
        setScanError(json.error || 'Triage scan failed');
        return;
      }
      setScanResult(json.result);
      setScanMemoPrompt(json.memo_prompt ?? null);
      if (json.saved_scan) {
        setDesk((prev) =>
          prev ? { ...prev, recent_scans: [json.saved_scan!, ...prev.recent_scans].slice(0, 20) } : prev
        );
      }
      onNotify?.(t('AIL SCAN COMPLETE: {level} ({n} ARTIFACTS)', { level: known(json.result.risk_level), n: json.result.artifacts.length }));
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setScanLabel(file.name.slice(0, 100));
    setScanText(text.slice(0, 120_000));
  };

  const handlePushTrackersToAil = async () => {
    if (syncingAil) return;
    setSyncingAil(true);
    try {
      const res = await fetch('/api/dark/ail-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as { ok?: boolean; pushed?: number; failed?: number; error?: string };
      if (!res.ok) {
        onNotify?.(t('AIL SYNC: {error}', { error: known(json.error || 'Not configured') }));
      } else {
        onNotify?.(t('AIL TRACKERS PUSHED: {ok} OK ({failed} FAILED)', { ok: json.pushed ?? 0, failed: json.failed ?? 0 }));
      }
    } catch (err) {
      onNotify?.(t('AIL SYNC FAILED: {error}', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setSyncingAil(false);
    }
  };

  const stats = desk?.stats;
  const ailBridge = desk?.ail_bridge_status;

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      {/* Dark Desk Top Banner */}
      <div className="bg-[#0c1017] border border-[#2d1e2e] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="flex items-center gap-1.5 font-bold tracking-wider text-[#ff5c52]">
            <Skull className="w-4 h-4" />
            <span>{t('DARK DESK //')}{' '}{sectorCode} ({sectorName})</span>
          </span>
          <span className="text-[#9aa8ba]">
            {t('SECTOR VICTIMS 7D:')}{' '}<strong className="text-[#ff5c52]">{stats?.sector_victims_7d ?? 0}</strong>
            <span className="text-[#566375]">/{stats?.dark_leaks_7d ?? 0}</span>
          </span>
          <span className="text-[#9aa8ba]">
            {t('GANGS ONLINE:')}{' '}<strong className="text-[#ffb020]">{stats?.online_gangs ?? 0}</strong>
          </span>
          <span className="text-[#9aa8ba]">
            {t('CATALOG ENTRIES:')}{' '}<strong className="text-[#00d4ff]">{stats?.total_sources ?? 0}</strong>
          </span>
          <span className="text-[#9aa8ba]">
            {t('WEAPONIZED PoCs:')}{' '}<strong className="text-[#ff9900]">{stats?.dark_poc_cves ?? 0}</strong>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadDesk()}
            disabled={loading}
            className="terminal-btn flex items-center gap-1 text-[10px]"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('REFRESH')}</span>
          </button>
          <button
            type="button"
            onClick={onCloseToGrid}
            className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px] font-bold"
          >
            <Minimize2 className="w-3 h-3" />
            <span>{t('F1 GRID')}</span>
          </button>
        </div>
      </div>

      {/* 3-Column Dark Intelligence Desk */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-1.5 overflow-y-auto lg:overflow-hidden">
        {/* Panel A: Live Ransomware Victims & Dark Leak Tape */}
        <section className="terminal-pane lg:col-span-4 min-h-[320px] lg:min-h-0">
          <div className="terminal-pane-header">
            <span className="text-[11px] font-bold text-[#ff5c52] tracking-wider">
              {t('A // RANSOMWARE & LEAK TAPE')} ({filteredLeaks.length})
            </span>
            <div className="flex items-center gap-1">
              {(
                [
                  ['SECTOR', sectorCode],
                  ['ALL', t('ALL')],
                  ['DIRECT', t('HITS')],
                  ['ARTIFACTS', t('AIL')],
                  ['CANADA', t('CANADA')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLeakFilter(id)}
                  className={`px-1.5 py-0.5 text-[10px] cursor-pointer ${
                    leakFilter === id
                      ? 'bg-[#ff3b30] text-white font-bold'
                      : 'bg-[#101620] text-[#8b9bb0] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-2 border-b border-[#19212d] bg-[#0a0e14] shrink-0">
            <input
              type="text"
              value={leakSearch}
              onChange={(e) => setLeakSearch(e.target.value)}
              placeholder={t('Filter victims, gangs, sectors, countries...')}
              className="w-full bg-black border border-[#232d3d] px-2 py-1 text-[11px] text-[#e6edf3] placeholder-[#566375] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#131a24]">
            {filteredLeaks.length === 0 ? (
              <div className="p-3 text-[11px] text-[#7d8b9d]">
                {leakFilter === 'CANADA' && !leakSearch.trim()
                  ? t('No stored leak has country CA. {n} leaks have no known country.', { n: desk?.leaks_without_country ?? 0 })
                  : t('No leak records match this filter. Run F8 SYNC to fetch live ransomware victim monitors.')}
              </div>
            ) : (
              filteredLeaks.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectItem(item)}
                  className={`w-full text-left px-2.5 py-2 hover:bg-[#121926] cursor-pointer space-y-1 ${
                    item.leak_watch_hit ? 'bg-[#ff3b30]/10 border-l-2 border-l-[#ff3b30]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="font-bold text-[#ffbe42] uppercase">
                      {item.dark_group || item.source_name}
                    </span>
                    <div className="flex items-center gap-1.5 text-[#7d8b9d]">
                      {item.dark_country && <span>{item.dark_country}</span>}
                      <span>{ago(item.published_at)}</span>
                    </div>
                  </div>
                  <div lang={en} className="text-[11.5px] font-medium text-[#e6edf3] leading-snug">
                    {item.title}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {item.leak_watch_hit && (
                      <span className="px-1 bg-[#ff3b30] text-white text-[9px] font-bold">
                        {t('DIRECT HIT')}
                      </span>
                    )}
                    {item.dark_sector && (
                      <span className="px-1 bg-[#182230] text-[#9eb0c7] text-[9px]">
                        {say(item.dark_sector)}
                      </span>
                    )}
                    {(item.artifacts ?? []).slice(0, 3).map((a, idx) => (
                      <span
                        key={`${a.type}-${idx}`}
                        className="px-1 bg-[#00d4ff]/15 text-[#00d4ff] text-[9px] uppercase"
                      >
                        {say(a.type)}
                      </span>
                    ))}
                    <span className="ml-auto text-[10px] font-bold text-[#ff9900]">
                      {t('FIT')}{' '}{Math.round(item.sector_fit_score)}
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        {/* Panel B: deepdarkCTI OpSec-Safe Underground Directory */}
        <section className="terminal-pane lg:col-span-4 min-h-[320px] lg:min-h-0">
          <div className="terminal-pane-header">
            <span className="text-[11px] font-bold text-[var(--accent)] tracking-wider">
              {t('B // DEEPDARKCTI DIRECTORY')} ({filteredSources.length})
            </span>
            <button
              type="button"
              onClick={() => setDirActiveOnly((v) => !v)}
              className={`px-1.5 py-0.5 text-[10px] cursor-pointer ${
                dirActiveOnly ? 'bg-[#00e676] text-black font-bold' : 'bg-[#101620] text-[#8b9bb0]'
              }`}
            >
              {dirActiveOnly ? t('ONLINE / VALID') : t('ALL STATUS')}
            </button>
          </div>

          <div className="px-2 py-1.5 bg-[#0a0e14] border-b border-[#19212d] space-y-1.5 shrink-0">
            <div className="flex flex-wrap gap-1">
              {DIR_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDirTab(tab.id)}
                  className={`px-1.5 py-0.5 text-[10px] cursor-pointer ${
                    dirTab === tab.id
                      ? 'bg-[var(--accent)] text-black font-bold'
                      : 'bg-[#101620] text-[#8b9bb0] hover:text-white'
                  }`}
                >
                  {known(tab.label)}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={dirSearch}
              onChange={(e) => setDirSearch(e.target.value)}
              placeholder={t('Search gangs, CVEs, vendors, Telegram actors, forums...')}
              className="w-full bg-black border border-[#232d3d] px-2 py-1 text-[11px] text-[#e6edf3] placeholder-[#566375] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#131a24]">
            {filteredSources.length === 0 ? (
              <div className="p-3 text-[11px] text-[#7d8b9d]">
                {t('No entries in this category yet. Press F8 SYNC or toggle ALL STATUS.')}
              </div>
            ) : (
              filteredSources.map((s) => (
                <div key={s.id} className="px-2.5 py-2 hover:bg-[#101722] space-y-1 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#e6edf3] truncate" lang={en}>{s.name}</span>
                    <span
                      className={`px-1 py-0.5 text-[9px] font-bold shrink-0 ${
                        s.status === 'ONLINE' || s.status === 'VALID'
                          ? 'bg-[#00e676]/15 text-[#00e676] border border-[#00e676]/40'
                          : s.status === 'OFFLINE' || s.status === 'EXPIRED'
                            ? 'bg-[#ff3b30]/15 text-[#ff6b63] border border-[#ff3b30]/40'
                            : 'bg-[#1e2633] text-[#9aa8ba]'
                      }`}
                    >
                      {known(s.status)}
                    </span>
                  </div>

                  {s.description && (
                    <div className="text-[10px] text-[#8d9cb0] truncate" lang={en}>{s.description}</div>
                  )}

                  {s.url_defanged && (
                    <div className="flex items-center justify-between gap-1.5 text-[10px]">
                      {s.clickable_url ? (
                        <a
                          href={s.clickable_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#00d4ff] hover:underline truncate flex items-center gap-1"
                        >
                          <span className="truncate">{s.clickable_url}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ) : (
                        <span
                          className="text-[#ffb020] truncate select-all"
                          title={t('Defanged underground indicator (copy only)')}
                        >
                          {s.url_defanged}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleCopyText(s.id, s.url_defanged)}
                        className="terminal-btn px-1.5 py-0.5 text-[9px] flex items-center gap-1 shrink-0"
                        title={t('Copy defanged indicator')}
                      >
                        {copiedId === s.id ? (
                          <>
                            <Check className="w-2.5 h-2.5 text-[#00e676]" />
                            <span className="text-[#00e676]">{t('COPIED')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-2.5 h-2.5" />
                            <span>{t('COPY')}</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        {/* Panel C: Native AIL Leak & Artifact Triage Scanner + Optional External AIL Bridge */}
        <section className="terminal-pane lg:col-span-4 min-h-[340px] lg:min-h-0">
          <div className="terminal-pane-header">
            <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#00d4ff] tracking-wider">
              <ScanSearch className="w-3.5 h-3.5" />
              <span>{t('C // AIL LEAK TRIAGE SCANNER')}</span>
            </span>
            <label className="terminal-btn flex items-center gap-1 text-[10px] cursor-pointer">
              <Upload className="w-3 h-3" />
              <span>{t('LOAD FILE')}</span>
              <input
                type="file"
                accept=".txt,.log,.csv,.json,.md"
                onChange={(e) => void handleFileUpload(e)}
                className="hidden"
              />
            </label>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
            <form onSubmit={(e) => void handleRunScan(e)} className="space-y-2">
              <input
                type="text"
                value={scanLabel}
                onChange={(e) => setScanLabel(e.target.value)}
                placeholder={t('Incident / paste label (optional)')}
                className="w-full bg-black border border-[#232d3d] px-2 py-1 text-[11px] text-[#e6edf3] placeholder-[#566375] focus:outline-none focus:border-[#00d4ff]"
              />
              <textarea
                value={scanText}
                onChange={(e) => setScanText(e.target.value)}
                rows={5}
                placeholder={t('Paste suspect leak excerpt, breach notice, paste dump, or alert text. Credentials, API keys, cards, bank accounts, SIN and RAMQ numbers, labelled birth dates, emails and phone numbers are masked.')}
                className="w-full bg-black border border-[#232d3d] p-2 text-[11px] text-[#e6edf3] placeholder-[#566375] focus:outline-none focus:border-[#00d4ff]"
              />
              <p className="text-[10px] text-[#ffb020]">
                {t('Names and postal addresses are not masked. Read the result before you save or share it.')}
              </p>
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <label className="flex items-center gap-1.5 text-[#9aa8ba] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveScan}
                    onChange={(e) => setSaveScan(e.target.checked)}
                    className="accent-[#ff9900]"
                  />
                  <span>{t('Save masked result')}</span>
                </label>
                <button
                  type="submit"
                  disabled={scanning || !scanText.trim()}
                  className="terminal-btn terminal-btn-accent px-3 py-1 font-bold disabled:opacity-50"
                >
                  {scanning ? t('SCANNING...') : t('RUN AIL SCAN')}
                </button>
              </div>
              {scanError && (
                <div className="p-2 bg-[#ff3b30]/15 border border-[#ff3b30]/50 text-[11px] text-[#ff6b63]">
                  {say(scanError)}
                </div>
              )}
            </form>

            {scanResult && (
              <div className="bg-[#0d121a] border border-[#232d3d] p-2.5 space-y-2 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-bold border ${
                      scanResult.risk_level === 'CRITICAL'
                        ? 'bg-[#ff3b30]/20 text-[#ff5c52] border-[#ff3b30]/60'
                        : scanResult.risk_level === 'HIGH'
                          ? 'bg-[#ff9900]/20 text-[#ffb020] border-[#ff9900]/60'
                          : scanResult.risk_level === 'MEDIUM'
                            ? 'bg-[#ffd60a]/15 text-[#ffd60a] border-[#ffd60a]/40'
                            : 'bg-[#00e676]/15 text-[#00e676] border-[#00e676]/40'
                    }`}
                  >
                    {t('RISK:')}{' '}{known(scanResult.risk_level)}
                  </span>

                  {scanMemoPrompt && (
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(scanMemoPrompt);
                        setCopiedMemo(true);
                        setTimeout(() => setCopiedMemo(false), 2000);
                      }}
                      className="terminal-btn flex items-center gap-1 text-[10px]"
                    >
                      {copiedMemo ? (
                        <>
                          <Check className="w-3 h-3 text-[#00e676]" />
                          <span className="text-[#00e676]">{t('MEMO COPIED')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-[#ff9900]" />
                          <span>{t('COPY INCIDENT MEMO PROMPT')}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {scanResult.leak_watch_hits.length > 0 && (
                  <div className="p-2 bg-[#ff3b30]/15 border border-[#ff3b30]/60 text-[10px] text-[#ff6b63] flex items-center gap-1.5 font-bold">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('DIRECT WATCH HIT:')}{' '}{scanResult.leak_watch_hits.join(', ')}</span>
                  </div>
                )}

                {scanResult.matched_regulations.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="text-[#7d8b9d] mr-1">{t('REG CLOCKS:')}</span>
                    {scanResult.matched_regulations.map((r) => (
                      <span
                        key={r}
                        className="px-1.5 py-0.5 bg-[#00d4ff]/15 text-[#00d4ff] font-semibold"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                )}

                {scanResult.artifacts.length === 0 ? (
                  <div className="text-[10px] text-[#7d8b9d]">
                    {t('No credentials, secrets, payment cards, bank accounts, personal numbers, crypto wallets, or dark indicators detected.')}
                  </div>
                ) : (
                  <div className="space-y-1 max-h-[180px] overflow-y-auto">
                    {scanResult.artifacts.map((a, idx) => (
                      <div
                        key={`${a.type}-${idx}`}
                        className="flex items-center justify-between gap-2 bg-black border border-[#1a222f] px-2 py-1 text-[10px]"
                      >
                        <span className="text-[#ffbe42] font-bold shrink-0">{say(a.label)}</span>
                        <span className="text-[#e6edf3] truncate">{a.masked_value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Recent Masked Scans */}
            {(desk?.recent_scans.length ?? 0) > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] text-[#6d7c90] uppercase tracking-wider">
                  {t('RECENT MASKED TRIAGE SCANS')}
                </div>
                {desk!.recent_scans.slice(0, 6).map((s) => (
                  <div
                    key={s.id}
                    className="bg-[#0a0e14] border border-[#19212d] px-2 py-1.5 text-[10px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-[#dce4ee] truncate font-medium">{s.label.startsWith('Triage Scan ') ? known(s.label) : s.label}</div>
                      <div className="text-[#6d7c90]">
                        {t('{n} artifacts', { n: s.artifacts.length })} · {ago(s.scanned_at)}
                      </div>
                    </div>
                    <span className="font-bold text-[#ffbe42] shrink-0">{known(s.risk_level)}</span>
                  </div>
                ))}
              </div>
            )}

            {/* External CIRCL AIL Framework Bridge Status */}
            <div className="bg-[#0a0e14] border border-[#1e2633] p-2.5 text-[10px] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#9eb0c7]">{t('OPTIONAL CIRCL AIL BRIDGE')}</span>
                <span
                  className={`px-1.5 py-0.5 font-bold ${
                    ailBridge?.status === 'connected'
                      ? 'bg-[#00e676]/15 text-[#00e676]'
                      : ailBridge?.status === 'error'
                        ? 'bg-[#ff3b30]/15 text-[#ff6b63]'
                        : 'bg-[#1a222f] text-[#7d8b9d]'
                  }`}
                >
                  {ailBridge?.configured ? say(ailBridge.status.toUpperCase()) : t('NOT CONFIGURED')}
                </span>
              </div>
              <p className="text-[#7d8b9d] leading-snug">
                {t('Native AIL leak detectors run locally at $0. Set AIL_API_URL and AIL_API_KEY in your environment to connect an external CIRCL AIL instance.')}
              </p>
              {ailBridge?.configured && (
                <button
                  type="button"
                  onClick={() => void handlePushTrackersToAil()}
                  disabled={syncingAil}
                  className="terminal-btn terminal-btn-accent text-[10px] font-bold"
                >
                  {syncingAil ? t('PUSHING...') : t('PUSH SECTOR TRACKERS TO AIL')}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
