'use client';

import React, { useRef, useState } from 'react';
import { BarChart3, MessageSquare, RefreshCw, RotateCcw, Search, Skull, Terminal, X } from 'lucide-react';
import type { DashboardPayload } from '@/lib/types';
import type { Lang } from '@/lib/i18n';
import { useText } from './useText';
import { RiskIndexPanel } from './RiskIndexPanel';
import { HealthAlert } from './HealthAlert';
import { ZoneClock } from './ZoneClock';
import { buildList, CommandList, type CommandRow } from './CommandList';
import { completeName, findCommand, parseSlash, searchRequest, takesArgument } from './slash-commands';
import { useCommandSearch } from './useCommandSearch';

export type ActiveFunctionTab = 'GRID' | 'BRIEF' | 'WIRE' | 'VULN' | 'RADAR' | 'CHARTS' | 'DARK';

interface TopCommandBarProps {
  data: DashboardPayload;
  commandText: string;
  onCommandTextChange: (val: string) => void;
  onExecuteCommand: (cmd: string) => void;
  activeFilterLabel: string | null;
  onClearFilters: () => void;
  activeView: ActiveFunctionTab;
  onSelectView: (v: ActiveFunctionTab) => void;
  onSelectRadarSubTab: (tab: 'VENDORS' | 'REGULATORS' | 'ACTORS' | 'CONFIG' | 'FEEDS' | 'AI' | 'CHARTS' | 'DARK') => void;
  syncing: boolean;
  reloadingSector: boolean;
  onSync: () => void;
  onReloadSector: () => void;
  commandInputRef: React.RefObject<HTMLInputElement | null>;
  notesOpen?: boolean;
  onToggleNotes?: () => void;
  askOpen?: boolean;
  onToggleAsk?: () => void;
  /** Opens a stored item that was chosen in the list. */
  onOpenResult?: (id: string) => void;
  onSwitchLang?: (lang: Lang) => void;
}

export function TopCommandBar({
  data,
  commandText,
  onCommandTextChange,
  onExecuteCommand,
  activeFilterLabel,
  onClearFilters,
  activeView,
  onSelectView,
  onSelectRadarSubTab,
  syncing,
  reloadingSector,
  onSync,
  onReloadSector,
  commandInputRef,
  notesOpen = false,
  onToggleNotes,
  askOpen = false,
  onToggleAsk,
  onOpenResult,
  onSwitchLang,
}: Readonly<TopCommandBarProps>) {
  const { t, lang, age, en, known } = useText();
  const idx = data.threat_index;

  // The list under the bar. It opens by typing, never by focus alone.
  const [open, setOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  /** Enter was pressed on a command that cannot run, or on /help. */
  const [tried, setTried] = useState(false);
  const pointer = useRef<string | null>(null);
  const expanded = open && commandText !== '';
  const search = useCommandSearch(expanded ? searchRequest(commandText) : null);
  const list = expanded
    ? buildList(
        commandText,
        tried,
        search,
        (data.vendors ?? []).map((v) => v.vendor),
        (data.actors ?? []).map((a) => a.actor)
      )
    : null;
  const activeIndex = list ? list.rows.findIndex((r) => r.key === activeKey) : -1;
  const active = list?.rows[activeIndex];

  const close = () => {
    setOpen(false);
    setActiveKey(null);
    setTried(false);
    pointer.current = null;
  };

  const edit = (text: string) => {
    onCommandTextChange(text);
    setOpen(true);
    setActiveKey(null);
    setTried(false);
  };

  const run = (command: string) => {
    close();
    onExecuteCommand(command);
  };

  const choose = (row: CommandRow) => {
    if (row.kind === 'item') {
      close();
      onOpenResult?.(row.item.id);
    } else if (row.kind === 'name') {
      run(`/${row.list} ${row.name}`);
    } else if (row.command.name === 'help') {
      edit('/help');
      setTried(true);
    } else if (takesArgument(row.command)) {
      edit(`/${row.command.name} `);
      commandInputRef.current?.focus();
    } else {
      run(`/${row.command.name}`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter that confirms an input method neither chooses nor submits.
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      const down = e.key === 'ArrowDown';
      if (!list) {
        if (down && commandText) {
          e.preventDefault();
          setOpen(true);
        }
        return;
      }
      const count = list.rows.length;
      if (count === 0) return;
      e.preventDefault();
      const next = activeIndex < 0 ? (down ? 0 : count - 1) : (activeIndex + (down ? 1 : count - 1)) % count;
      setActiveKey(list.rows[next].key);
      document.getElementById(`command-row-${next}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      if (!active) return;
      e.preventDefault();
      choose(active);
    } else if (e.key === 'Escape') {
      if (!list) return;
      // Only the list closes; the window does not see this Escape.
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      if (!list) return;
      const incomplete = !findCommand(commandText.slice(1));
      const command = e.shiftKey
        ? undefined
        : active
          ? active.kind === 'command'
            ? active.command
            : undefined
          : incomplete
            ? completeName(commandText)?.[0]
            : undefined;
      const completed = command && `/${command.name}${command.arg ? ' ' : ''}`;
      if (completed && completed !== commandText) {
        e.preventDefault();
        edit(completed);
      } else {
        close();
      }
    }
  };

  const handleSubmit = (e: React.SubmitEvent) => {
    e.preventDefault();
    const slash = parseSlash(commandText);
    if (slash && (slash.kind === 'problem' || slash.name === 'help')) {
      setOpen(true);
      setTried(true);
      commandInputRef.current?.focus();
      return;
    }
    run(commandText);
  };

  // A mouse that rests under the bar must not change what Enter does.
  const handlePointerMove = (key: string, e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const at = `${e.clientX},${e.clientY}`;
    if (pointer.current !== null && pointer.current !== at) setActiveKey(key);
    pointer.current = at;
  };

  return (
    <header className="bg-[#05070a] border-b border-[#1e2633] select-none shrink-0">
      {/* Row 1: Brand, Active Sector, Threat Index KPIs, Clock */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[#161d28]">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1.5 px-2 py-0.5 bg-[var(--accent)] text-black font-bold text-xs tracking-wider">
            <Terminal className="w-3.5 h-3.5" />
            <span>BISO TERMINAL</span>
          </div>

          <div
            className="flex items-center gap-2 px-2 py-0.5 border text-xs font-semibold tracking-wide"
            style={{
              borderColor: data.sector.accent_color,
              color: data.sector.accent_color,
              backgroundColor: 'rgba(255, 153, 0, 0.08)',
            }}
            title={t('Active sector')}
          >
            <span className="font-bold">{data.sector.short_code}</span>
            <span className="text-[#9aa8ba] hidden sm:inline">|</span>
            <span className="text-[#e6edf3] hidden sm:inline font-normal" lang={en}>{data.sector.name}</span>
          </div>

          <RiskIndexPanel index={idx} />
        </div>

        {/* Live KPI Telemetry Strip */}
        <div className="flex items-center gap-3 text-[11px]">
          <div className="hidden lg:flex items-center gap-3 text-[#9aa8ba]">
            <span>
              {t('KEV SEC:')}{' '}
              <strong className="text-[#ff5c52]">{idx.kev_sector_matched}</strong>
              <span className="text-[#566375]">/{idx.kev_total}</span>
            </span>
            <span>
              {t('CRIT 7D:')} <strong className="text-[#ffb020]">{idx.critical_cves_7d}</strong>
            </span>
            <span>
              {t('EPSS≥50%:')} <strong className="text-[#00d4ff]">{idx.high_epss_count}</strong>
            </span>
            <span>
              {t('WIRE 24H:')} <strong className="text-[#00e676]">{idx.sector_wire_24h}</strong>
            </span>
            {data.dark_stats && (
              <button
                type="button"
                onClick={() => onSelectView('DARK')}
                className="cursor-pointer hover:text-[#ff5c52] transition-colors"
                title={t('Open Dark Threat Intel Desk')}
              >
                {t('DARK 7D:')}{' '}
                <strong className="text-[#ff5c52]">{data.dark_stats.sector_victims_7d}</strong>
                <span className="text-[#566375]">/{data.dark_stats.dark_leaks_7d}</span>
              </button>
            )}
            <span>
              {t('SYNC:')}{' '}
              {/* The age can grow by a second between the server and the browser. */}
              <strong className="text-[#e6edf3]" suppressHydrationWarning>
                {data.last_sync_at ? t('{age} ago', { age: age(data.last_sync_at) }) : t('NEVER')}
              </strong>
            </span>
          </div>
          <HealthAlert health={data.health} onOpen={() => onSelectRadarSubTab('FEEDS')} />
          <nav aria-label={t('BISO Terminal links')} className="flex items-center gap-1 font-semibold">
            {(
              [
                [t('WEBSITE'), 'https://bisoterminal.pages.dev/'],
                [t('DOCS'), 'https://bisoterminal.pages.dev/docs/'],
              ] as const
            ).map(([label, href]) => (
              <a
                key={href}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={t('Opens in a new tab')}
                className="px-2 py-0.5 bg-[#0d121a] border border-[#1e2633] text-[#00d4ff] hover:border-[#00d4ff]"
              >
                {label}
              </a>
            ))}
          </nav>
          <ZoneClock />
          <button
            type="button"
            onClick={() => onSwitchLang?.(lang === 'fr' ? 'en' : 'fr')}
            aria-label={t('Language: English. Switch to French')}
            title={t('Language: English. Switch to French')}
            className="px-2 py-0.5 bg-[#0d121a] border border-[#1e2633] text-[#7d8b9d] font-semibold cursor-pointer"
          >
            <span className={lang === 'en' ? 'text-[#ff9900]' : ''}>EN</span> /{' '}
            <span className={lang === 'fr' ? 'text-[#ff9900]' : ''}>FR</span>
          </button>
        </div>
      </div>

      {/* Row 2: Bloomberg <GO> Command Bar + Function Key Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#080c12]">
        <form
          onSubmit={handleSubmit}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close();
          }}
          className="relative flex items-center gap-1.5 flex-1 min-w-[260px] max-w-[540px]"
        >
          <div className="relative flex-1 flex items-center bg-black border border-[#2d3849] focus-within:border-[var(--accent)]">
            <Search className="w-3.5 h-3.5 text-[#ff9900] ml-2 shrink-0" />
            <input
              ref={commandInputRef}
              type="text"
              value={commandText}
              onChange={(e) => edit(e.target.value)}
              onKeyDown={handleKeyDown}
              role="combobox"
              aria-label={t('Search or command')}
              aria-expanded={expanded}
              aria-controls="command-list"
              aria-autocomplete="list"
              aria-activedescendant={active ? `command-row-${activeIndex}` : undefined}
              autoComplete="off"
              placeholder={t(
                'TYPE TO SEARCH, / FOR COMMANDS (e.g. KEV, CHARTS, DARK, POC, NYDFS, CVE-2025-..., WATCH <TERM>, SYNC)  [/]'
              )}
              className="w-full bg-transparent px-2 py-1 text-xs text-[#ffb020] placeholder-[#566375] focus:outline-none uppercase tracking-wide"
            />
            {commandText && (
              <button
                type="button"
                onClick={() => onCommandTextChange('')}
                className="p-1 text-[#7d8b9d] hover:text-white"
                aria-label={t('Clear command')}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <button type="submit" className="terminal-btn terminal-btn-accent font-bold px-2.5 py-1">
            &lt;GO&gt;
          </button>
          {activeFilterLabel && (
            <button
              type="button"
              onClick={onClearFilters}
              className="flex items-center gap-1 px-2 py-1 text-[11px] bg-[#00d4ff]/15 border border-[#00d4ff]/60 text-[#00d4ff] hover:bg-[#00d4ff]/25"
            >
              <span>{t('FILTER: {label}', { label: activeFilterLabel })}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {list && (
            <CommandList
              model={list}
              activeKey={activeKey}
              onChoose={choose}
              onPointerMove={handlePointerMove}
              onPointerLeave={(e) => {
                if (e.pointerType === 'mouse') setActiveKey(null);
              }}
            />
          )}
          <span role="status" className="sr-only">
            {list ? [t('{n} results.', { n: list.rows.length }), ...list.notes.map(known)].join(' ') : ''}
          </span>
        </form>

        {/* Function Key Strip */}
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          {[
            { key: 'F1', label: t('GRID'), active: activeView === 'GRID', onClick: () => onSelectView('GRID') },
            { key: 'F2', label: t('BRIEF'), active: activeView === 'BRIEF', onClick: () => onSelectView('BRIEF') },
            { key: 'F3', label: t('WIRE'), active: activeView === 'WIRE', onClick: () => onSelectView('WIRE') },
            { key: 'F4', label: t('VULN/KEV'), active: activeView === 'VULN', onClick: () => onSelectView('VULN') },
            {
              key: 'F5',
              label: t('VENDORS'),
              active: false,
              onClick: () => {
                onSelectRadarSubTab('VENDORS');
              },
            },
            {
              key: 'F6',
              label: t('REGULATORS'),
              active: false,
              onClick: () => {
                onSelectRadarSubTab('REGULATORS');
              },
            },
            {
              key: 'F7',
              label: t('SECTOR CFG'),
              active: false,
              onClick: () => {
                onSelectRadarSubTab('CONFIG');
              },
            },
            { key: 'F9', label: t('NOTES'), active: notesOpen, onClick: () => onToggleNotes?.() },
          ].map((btn) => (
            <button
              key={btn.key}
              type="button"
              onClick={btn.onClick}
              className={`px-2 py-1 border text-[11px] tracking-wide cursor-pointer transition-colors ${
                btn.active
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-black font-bold'
                  : 'border-[#232d3d] bg-[#0d121a] text-[#c9d4e0] hover:border-[var(--accent)] hover:text-[var(--accent)]'
              }`}
            >
              <span className={btn.active ? 'text-black/80 mr-1' : 'text-[#ff9900] mr-1'}>{btn.key}</span>
              {btn.label}
            </button>
          ))}

          {/* Fixed colors, so that the three never follow the sector accent. */}
          <button
            type="button"
            onClick={() => onToggleAsk?.()}
            aria-pressed={askOpen}
            aria-keyshortcuts="Shift+A"
            title={t('Ask the desk (Shift+A)')}
            className={`flex items-center gap-1 px-2 py-1 border border-[#00d4ff] text-[11px] tracking-wide cursor-pointer transition-colors ${
              askOpen ? 'bg-[#00d4ff] text-black font-bold' : 'bg-[#0d121a] text-[#00d4ff] hover:bg-[#00d4ff]/15'
            }`}
          >
            <MessageSquare className="w-3 h-3" aria-hidden="true" />
            <span>{t('ASK')}</span>
            <span className={askOpen ? 'text-black/80' : 'text-[#9aa8ba]'}>{t('Shift+')}A</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectView(activeView === 'CHARTS' ? 'GRID' : 'CHARTS')}
            aria-pressed={activeView === 'CHARTS'}
            aria-keyshortcuts="Shift+C"
            title={t('Charts (Shift+C, CMD: CHARTS)')}
            className={`flex items-center gap-1 px-2 py-1 border border-[#ff9900] text-[11px] tracking-wide cursor-pointer transition-colors ${
              activeView === 'CHARTS'
                ? 'bg-[#ff9900] text-black font-bold'
                : 'bg-[#0d121a] text-[#ff9900] hover:bg-[#ff9900]/15'
            }`}
          >
            <BarChart3 className="w-3 h-3" aria-hidden="true" />
            <span>{t('CHARTS')}</span>
            <span className={activeView === 'CHARTS' ? 'text-black/80' : 'text-[#9aa8ba]'}>{t('Shift+')}C</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectView(activeView === 'DARK' ? 'GRID' : 'DARK')}
            aria-pressed={activeView === 'DARK'}
            aria-keyshortcuts="Shift+D"
            title={t('Dark Threat Intel Desk (Shift+D, CMD: DARK)')}
            className={`flex items-center gap-1 px-2 py-1 border border-[#ff5c52] text-[11px] tracking-wide cursor-pointer transition-colors ${
              activeView === 'DARK'
                ? 'bg-[#ff5c52] text-black font-bold'
                : 'bg-[#0d121a] text-[#ff5c52] hover:bg-[#ff5c52]/15'
            }`}
          >
            <Skull className="w-3 h-3" aria-hidden="true" />
            <span>{t('DARK')}</span>
            <span className={activeView === 'DARK' ? 'text-black/80' : 'text-[#9aa8ba]'}>{t('Shift+')}D</span>
          </button>

          <button
            type="button"
            onClick={onReloadSector}
            disabled={reloadingSector}
            title={t('Reload sector settings & rescore all items')}
            className="terminal-btn flex items-center gap-1 px-2 py-1 disabled:opacity-50"
          >
            <RotateCcw className={`w-3 h-3 text-[#00d4ff] ${reloadingSector ? 'animate-spin' : ''}`} />
            <span>{t('RELOAD CFG')}</span>
          </button>

          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            title={t('Sync CISA KEV, NVD CVE, EPSS, Advisories & RSS feeds (F8)')}
            className="terminal-btn terminal-btn-accent flex items-center gap-1 px-2 py-1 font-bold disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? t('SYNCING...') : t('F8 SYNC')}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
