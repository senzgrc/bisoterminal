'use client';

import React, { useContext, useState } from 'react';
import { Check, Copy, Download, Maximize2, Minimize2, Sparkles, Upload } from 'lucide-react';
import type { BisoBrief, MustReadItem } from '@/lib/types';
import {
  exportBriefToMarkdown, MUST_READ_EMPTY,
  threatLevelColor,
} from './format';
import { WatchlistContext } from './useWatchlist';
import { WatchlistTab } from './WatchlistTab';
import { NotesView } from './NotesView';
import { ChatTab } from './ChatTab';
import { useText } from './useText';

interface BisoBriefPaneProps {
  brief: BisoBrief;
  sectorName: string;
  mustRead: MustReadItem[];
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onOpenImportModal: () => void;
  onInspectId: (id: string) => void;
  initialTab?: BriefTab;
  onTabChange?: (tab: BriefTab) => void;
}

export type BriefTab = 'EXEC' | 'ACTIONS' | 'BOARD' | 'WATCH' | 'NOTES' | 'ASK';

export function BisoBriefPane({
  brief,
  sectorName,
  mustRead,
  isMaximized,
  onToggleMaximize,
  onOpenImportModal,
  onInspectId,
  initialTab = 'EXEC',
  onTabChange,
}: Readonly<BisoBriefPaneProps>) {
  const { t, lang, ago, en, say } = useText();
  const [tab, setTab] = useState<BriefTab>(initialTab);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const watched = useContext(WatchlistContext).entries.length;

  const handleCopyPrompt = async () => {
    try {
      const res = await fetch('/api/brief/prompt');
      if (!res.ok) return;
      const json = (await res.json()) as { prompt: string };
      await navigator.clipboard.writeText(json.prompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch {
      onOpenImportModal();
    }
  };

  const handleDownloadMd = () => {
    const md = exportBriefToMarkdown(brief, sectorName, mustRead);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `biso-brief-${brief.sector_code.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isAiProvider = brief.provider !== 'deterministic';

  return (
    <section className="terminal-pane">
      <div className={`terminal-pane-header ${lang === 'fr' ? 'max-sm:flex-wrap' : ''}`}>
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-bold tracking-wider text-[var(--accent)]">
            {t('01 // BISO DAILY BRIEF')}
          </span>
          <span
            className={`px-1.5 py-0.5 text-[10px] font-bold border ${
              isAiProvider
                ? 'border-[#00e676]/60 bg-[#00e676]/15 text-[#00e676]'
                : 'border-[#2d3849] bg-[#101620] text-[#9aa8ba]'
            }`}
          >
            {say(brief.model_label)}
          </span>
          <span className="text-[10px] text-[#6d7c90] hidden sm:inline" suppressHydrationWarning>
            {ago(brief.generated_at)}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCopyPrompt}
            title={t('Copy structured prompt for Claude Pro / Gemini Pro web chat ($0 extra)')}
            className="terminal-btn flex items-center gap-1 text-[10px]"
          >
            {copiedPrompt ? (
              <>
                <Check className="w-3 h-3 text-[#00e676]" />
                <span className="text-[#00e676]">{t('COPIED')}</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3 text-[#ff9900]" />
                <span>{t('AI PROMPT')}</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onOpenImportModal}
            title={t('Paste Claude Pro / Gemini Pro brief output ($0 extra)')}
            className="terminal-btn terminal-btn-accent flex items-center gap-1 text-[10px]"
          >
            <Upload className="w-3 h-3" />
            <span>{t('IMPORT AI')}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadMd}
            title={t('Export Daily Brief as Markdown')}
            className="terminal-btn p-1"
            aria-label={t('Export Markdown')}
          >
            <Download className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={onToggleMaximize}
            className="terminal-btn p-1"
            title={isMaximized ? t('Restore 4-pane grid') : t('Maximize pane')}
          >
            {isMaximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center justify-between px-2.5 py-1 bg-[#0a0e14] border-b border-[#19212d] text-[10px] shrink-0">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ['EXEC', t('SITREP')],
              ['ACTIONS', `${t('ACTIONS')} (${brief.top_actions.length})`],
              ['BOARD', `${t('BOARD & REGS')} (${brief.regulatory_alerts.length})`],
              ['WATCH', `${t('WATCHLIST')} (${watched})`],
              ['NOTES', t('NOTES')],
              ['ASK', t('ASK')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                onTabChange?.(id);
              }}
              className={`px-2 py-0.5 cursor-pointer tracking-wider transition-colors ${
                tab === id
                  ? 'bg-[var(--accent)] text-black font-bold'
                  : 'text-[#8b9bb0] hover:text-white bg-[#101620]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <span className={`px-1.5 py-0.5 border text-[10px] font-bold ${threatLevelColor(brief.threat_level)}`}>
          {t('POSTURE:')}{' '}{t(brief.threat_level)}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {tab === 'EXEC' && (
          <>
            <div className="border-l-2 border-[var(--accent)] pl-2.5">
              <h2 className="text-[13px] font-bold text-[#ffbe42] leading-snug" lang={en}>{brief.headline}</h2>
              <p className="font-prose text-[12.5px] text-[#d4dde8] leading-relaxed mt-1.5" lang={en}>
                {brief.executive_summary}
              </p>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-widest text-[#7d8b9d] mb-1.5">{t('MUST READ')}</div>
              {mustRead.length === 0 ? (
                <p className="font-prose text-[12px] text-[#8d9cb0]">{t(MUST_READ_EMPTY)}</p>
              ) : (
                <ul className="space-y-1.5">
                  {mustRead.map((m) => (
                    <li
                      key={m.id}
                      className="bg-[#0d121a] border border-[#1d2634] px-2.5 py-1.5 flex items-start gap-2"
                    >
                      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <a
                          href={m.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-prose text-[12px] text-[#00d4ff] leading-snug hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
                        >
                          <span lang={en}>{m.title}</span>
                        </a>
                        <div className="flex flex-wrap items-center gap-2 mt-1 text-[10px] text-[#7d8b9d]">
                          <span>{m.source_name}</span>
                          <span>·</span>
                          <span suppressHydrationWarning>{ago(m.published_at)}</span>
                          <span>·</span>
                          <span lang={en}>{m.reason}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={t('Inspect {title}', { title: m.title })}
                        onClick={() => onInspectId(m.id)}
                        className="terminal-btn text-[10px] shrink-0"
                      >
                        {t('INSPECT')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Compact top 3 actions preview */}
            <div>
              <div className="text-[10px] uppercase tracking-widest text-[#7d8b9d] mb-1.5 flex items-center justify-between">
                <span>{t('IMMEDIATE BISO PRIORITY QUEUE')}</span>
                <span className="text-[#566375]">{t('RUN `npm run brief` OR IMPORT CLAUDE/GEMINI PRO')}</span>
              </div>
              <div className="space-y-1.5">
                {brief.top_actions.slice(0, 3).map((act, i) => (
                  <div
                    key={i}
                    className="bg-[#0d121a] border border-[#1d2634] px-2.5 py-1.5 text-[11px] flex items-start gap-2"
                  >
                    <span
                      className={`px-1 py-0.5 text-[10px] font-bold shrink-0 ${
                        act.priority === 'P0'
                          ? 'bg-[#ff3b30]/20 text-[#ff5c52] border border-[#ff3b30]/50'
                          : act.priority === 'P1'
                            ? 'bg-[#ff9900]/20 text-[#ffb020] border border-[#ff9900]/50'
                            : 'bg-[#00d4ff]/15 text-[#00d4ff] border border-[#00d4ff]/40'
                      }`}
                    >
                      {act.priority}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-prose text-[12px] text-[#e6edf3] leading-snug" lang={en}>{act.action}</p>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-[10px] text-[#7d8b9d]">
                        <span>
                          {t('OWNER:')}{' '}<strong className="text-[#b8c4d4]" lang={en}>{act.owner}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          {t('SLA:')}{' '}<strong className="text-[#ff9900]" lang={en}>{act.timeline}</strong>
                        </span>
                        {act.related_ids.slice(0, 3).map((rid) => (
                          <button
                            key={rid}
                            type="button"
                            onClick={() => onInspectId(rid)}
                            className="text-[#00d4ff] hover:underline cursor-pointer"
                          >
                            [{rid}]
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {tab === 'ACTIONS' && (
          <div className="space-y-2">
            {brief.top_actions.map((act, i) => (
              <div key={i} className="bg-[#0d121a] border border-[#1e2633] p-2.5">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-bold ${
                      act.priority === 'P0'
                        ? 'bg-[#ff3b30]/20 text-[#ff5c52] border border-[#ff3b30]/50'
                        : act.priority === 'P1'
                          ? 'bg-[#ff9900]/20 text-[#ffb020] border border-[#ff9900]/50'
                          : 'bg-[#00d4ff]/15 text-[#00d4ff] border border-[#00d4ff]/40'
                    }`}
                  >
                    {act.priority} · <span lang={en}>{act.owner}</span>
                  </span>
                  <span className="text-[10px] text-[#ff9900] font-semibold" lang={en}>{act.timeline}</span>
                </div>
                <p className="font-prose text-[12.5px] text-[#e6edf3]" lang={en}>{act.action}</p>
                {act.related_ids.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {act.related_ids.map((rid) => (
                      <button
                        key={rid}
                        type="button"
                        onClick={() => onInspectId(rid)}
                        className="px-1.5 py-0.5 text-[10px] bg-black border border-[#2d3849] text-[#00d4ff] hover:border-[#00d4ff] cursor-pointer"
                      >
                        {rid}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {tab === 'BOARD' && (
          <div className="space-y-3">
            <div>
              <div className="text-[10px] uppercase tracking-widest text-[var(--accent)] mb-1.5 flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                <span>{t('EXECUTIVE / BOARD TALKING POINTS')}</span>
              </div>
              <ul className="space-y-1.5">
                {brief.board_talking_points.map((pt, i) => (
                  <li
                    key={i}
                    className="font-prose text-[12px] text-[#d8e1ec] bg-[#0d121a] border border-[#1d2634] px-2.5 py-1.5 flex gap-2"
                  >
                    <span className="text-[#ff9900] font-terminal font-bold">0{i + 1}</span>
                    <span lang={en}>{pt}</span>
                  </li>
                ))}
              </ul>
            </div>

            {brief.regulatory_alerts.length > 0 && (
              <div>
                <div className="text-[10px] uppercase tracking-widest text-[#00d4ff] mb-1.5">
                  {t('REGULATORY REPORTING WATCHPOINTS')}
                </div>
                <div className="space-y-1.5">
                  {brief.regulatory_alerts.map((reg, i) => (
                    <div
                      key={i}
                      className="bg-[#0d121a] border border-[#1d2634] px-2.5 py-1.5 flex items-start justify-between gap-2"
                    >
                      <div>
                        <span className="text-[11px] font-bold text-[#00d4ff] mr-2">{reg.code}</span>
                        <span className="font-prose text-[12px] text-[#cfd9e6]" lang={en}>{reg.trigger}</span>
                      </div>
                      <span className="text-[10px] px-1.5 py-0.5 bg-[#ff3b30]/15 border border-[#ff3b30]/50 text-[#ff6b63] whitespace-nowrap">
                        {say(reg.window)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'WATCH' && <WatchlistTab suggestions={brief.watch_items} onInspectId={onInspectId} />}

        {tab === 'NOTES' && <NotesView onInspectId={onInspectId} />}

        {tab === 'ASK' && <ChatTab refreshKey={brief} onInspectId={onInspectId} />}
      </div>
    </section>
  );
}
