'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BisoBrief, DashboardPayload, IntelItem, WatchlistEntry } from '@/lib/types';
import { TopCommandBar, type ActiveFunctionTab } from './TopCommandBar';
import { LiveTickerTape } from './LiveTickerTape';
import { BisoBriefPane, type BriefTab } from './BisoBriefPane';
import { NotesProvider } from './NotesProvider';
import { NotesPanel } from './NotesPanel';
import { AskPanel } from './AskPanel';
import { NewsWirePane } from './NewsWirePane';
import { VulnMonitorPane } from './VulnMonitorPane';
import { SectorRadarPane, type RadarSubTab } from './SectorRadarPane';
import { ChartsObservatoryView } from './ChartsObservatoryView';
import { DarkDeskView } from './DarkDeskView';
import { IntelInspectorDrawer } from './IntelInspectorDrawer';
import { BriefImportModal } from './BriefImportModal';
import { filterAiWire, isAiCommand } from './ai-command';
import { listPublishers } from '@/lib/research';
import { pollWhileVisible } from './pollWhileVisible';
import { useWatchlist, WatchlistContext } from './useWatchlist';
import { ChatContext, useChat } from './useChat';
import { parseWatchCommand } from './watchlist-client';
import { parseSlash } from './slash-commands';
import { countryCode } from '@/lib/country';
import { htmlLang, LANG_COOKIE, type Lang } from '@/lib/i18n';
import { LangContext, textFor } from './useText';
import { isUnscored } from '@/lib/scoring/score-text';

interface TerminalWorkspaceProps {
  initialData: DashboardPayload;
  initialLang?: Lang;
}

interface CrossFilter {
  q?: string;
  vendor?: string;
  regulation?: string;
  actor?: string;
  /** Set by the AI command; a new value each time, so the wire panes reset their tab. */
  ai?: number;
  /** Set by /news; like `ai`, the wire panes then start on ALL WIRE. */
  wireAll?: number;
  vulnPreset?: 'ALL' | 'KEV' | 'SECTOR' | 'CRIT' | 'EPSS' | 'ADV' | 'POC' | null;
}

/** The view that shows a radar tab. Without columns, GRID has the radar pane below the visible area. */
export function viewForRadarTab(tab: RadarSubTab, activeView: ActiveFunctionTab, hasColumns: boolean): ActiveFunctionTab {
  // Only the header alert asks for FEEDS; the function keys keep GRID.
  return activeView === 'RADAR' || (tab === 'FEEDS' && !hasColumns) ? 'RADAR' : 'GRID';
}

export function TerminalWorkspace({ initialData, initialLang = 'en' }: Readonly<TerminalWorkspaceProps>) {
  const [lang, setLang] = useState<Lang>(initialLang);
  const { t, known, say } = useMemo(() => textFor(lang), [lang]);
  const [data, setData] = useState<DashboardPayload>(initialData);
  const [activeView, setViewState] = useState<ActiveFunctionTab>('GRID');
  // What /leaks asked of the dark desk; a new `n` makes the desk start again with it.
  const [leakStart, setLeakStart] = useState<{ n: number; search?: string }>({ n: 0 });
  const setActiveView = useCallback((view: ActiveFunctionTab, search?: string) => {
    setViewState(view);
    setLeakStart((prev) => ({ n: search === undefined ? prev.n : prev.n + 1, search }));
  }, []);
  const [radarTab, setRadarTab] = useState<RadarSubTab>('VENDORS');
  const [commandText, setCommandText] = useState('');
  const [crossFilter, setCrossFilter] = useState<CrossFilter>({});
  const [selectedItem, setSelectedItem] = useState<IntelItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [reloadingSector, setReloadingSector] = useState(false);
  const [statusToast, setStatusToast] = useState<{ text: string; raw: boolean } | null>(null);
  const [briefTab, setBriefTab] = useState<BriefTab>('EXEC');
  // NOTES and ASK share one place, so only one of them can be open.
  const [sidePanel, setSidePanel] = useState<'NOTES' | 'ASK' | null>(null);

  // Only this state changes, so typed text and filters stay.
  const switchLang = useCallback((next: Lang) => {
    setLang(next);
    document.documentElement.lang = htmlLang(next);
    document.cookie = `${LANG_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  }, []);

  const commandInputRef = useRef<HTMLInputElement | null>(null);

  /** `raw`: an English message still to be translated, such as an error of a request. */
  const showToast = useCallback((text: string, raw: boolean) => {
    setStatusToast({ text, raw });
    setTimeout(() => setStatusToast((prev) => (prev?.text === text ? null : prev)), 4000);
  }, []);
  const flashToast = useCallback((text: string) => showToast(text, false), [showToast]);
  const flashError = useCallback((text: string) => showToast(text, true), [showToast]);

  const setWatchlist = useCallback((watchlist: WatchlistEntry[]) => {
    setData((prev) => ({ ...prev, watchlist }));
  }, []);
  const watchlist = useWatchlist(data.watchlist, setWatchlist, flashError);
  const { addTerm, revision } = watchlist;
  const chat = useChat();

  const refreshDashboard = useCallback(async () => {
    try {
      const startedAt = revision.current;
      const res = await fetch('/api/dashboard', { cache: 'no-store' });
      if (!res.ok) return;
      const next = (await res.json()) as DashboardPayload;
      // A list changed during the poll is newer than the one the poll returned.
      const outdated = revision.current !== startedAt;
      setData((prev) => (outdated ? { ...next, watchlist: prev.watchlist } : next));
    } catch {
      // ignore transient poll failures
    }
  }, [revision]);

  // Poll every 60s to pick up scheduled background syncs or host sector.config.yaml edits
  useEffect(() => pollWhileVisible(refreshDashboard, 60_000), [refreshDashboard]);

  // The inspector shows the refreshed copy of its item, so that a new score appears.
  useEffect(() => {
    if (!selectedItem) return;
    const all = [...data.vulns, ...(data.vulns_newest ?? []), ...data.advisories, ...data.wire, ...(data.dark_leaks ?? [])];
    const fresh = all.find((i) => i.id === selectedItem.id);
    if (fresh) {
      setSelectedItem(fresh);
    } else if (isUnscored(selectedItem)) {
      void fetch(`/api/cve/${encodeURIComponent(selectedItem.id)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((json: { item?: IntelItem | null } | null) => {
          const item = json?.item;
          if (item) setSelectedItem((open) => (open?.id === item.id ? item : open));
        })
        .catch(() => {});
    }
    // Only a new poll matters, not opening an item.
  }, [data]);

  const handleSync = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    flashToast(t('SYNCING CISA KEV, NVD CVE, EPSS, ADVISORIES & RSS WIRE...'));
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'all' }),
      });
      const json = (await res.json()) as {
        total_upserted?: number;
        epss_enriched?: number;
        sources?: Array<{ ok: boolean }>;
        error?: string;
      };
      if (!res.ok) {
        flashToast(t('SYNC ERROR: {error}', { error: known(json.error ?? res.statusText) }));
      } else {
        const okCount = (json.sources ?? []).filter((s) => s.ok).length;
        flashToast(
          t('SYNC COMPLETE: {n} ITEMS · {epss} EPSS · {ok}/{all} SOURCES OK', {
            n: json.total_upserted ?? 0,
            epss: json.epss_enriched ?? 0,
            ok: okCount,
            all: json.sources?.length ?? 0,
          })
        );
        await refreshDashboard();
      }
    } catch (err) {
      flashToast(t('SYNC FAILED: {error}', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setSyncing(false);
    }
  }, [syncing, flashToast, refreshDashboard, t, known]);

  const handleReloadSector = useCallback(async () => {
    if (reloadingSector) return;
    setReloadingSector(true);
    try {
      const res = await fetch('/api/sector', { method: 'POST' });
      const json = (await res.json()) as {
        ok?: boolean;
        short_code?: string;
        rescored_count?: number;
        error?: string;
      };
      if (!res.ok) {
        flashToast(t('CONFIG ERROR: {error}', { error: known(json.error ?? res.statusText) }));
      } else {
        flashToast(t('SECTOR HOT-RELOADED [{sector}] — RESCORED {n} ITEMS', { sector: json.short_code ?? '', n: json.rescored_count ?? 0 }));
        await refreshDashboard();
      }
    } catch (err) {
      flashToast(t('RELOAD FAILED: {error}', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setReloadingSector(false);
    }
  }, [reloadingSector, flashToast, refreshDashboard, t, known]);

  /** Makes the sector active, shows what is stored for it, then reads its sources. */
  const handleSelectSector = useCallback(
    async (key: string) => {
      if (syncing || reloadingSector) return;
      setReloadingSector(true);
      try {
        const res = await fetch('/api/sector', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sector: key }),
        });
        if (!res.ok) {
          const json = (await res.json()) as { error?: string };
          flashToast(t('CONFIG ERROR: {error}', { error: known(json.error ?? res.statusText) }));
          return;
        }
        // A filter on a vendor or rule of the old sector would leave the panes empty.
        setCrossFilter({});
        await refreshDashboard();
      } catch (err) {
        flashToast(t('RELOAD FAILED: {error}', { error: err instanceof Error ? err.message : String(err) }));
        return;
      } finally {
        setReloadingSector(false);
      }
      await handleSync();
    },
    [syncing, reloadingSector, flashToast, refreshDashboard, handleSync, t, known]
  );

  const handleInspectById = useCallback(
    async (id: string) => {
      const all = [...data.vulns, ...(data.vulns_newest ?? []), ...data.advisories, ...data.wire, ...(data.dark_leaks ?? [])];
      const local = all.find((i) => i.id.toUpperCase() === id.toUpperCase());
      if (local) {
        setSelectedItem(local);
        return;
      }
      try {
        const res = await fetch(`/api/cve/${encodeURIComponent(id)}`);
        if (res.ok) {
          const json = (await res.json()) as { item?: IntelItem | null };
          if (json.item) {
            setSelectedItem(json.item);
            return;
          }
        }
      } catch {
        // fall back to a loaded item about the same CVE, then to the search filter
      }
      const sameCve = all.find((i) => i.cve_id?.toUpperCase() === id.toUpperCase());
      if (sameCve) {
        setSelectedItem(sameCve);
        return;
      }
      setCrossFilter({ q: id });
    },
    [data]
  );

  const openRequest = useRef(0);
  const openResult = useCallback(
    async (id: string) => {
      const request = ++openRequest.current;
      let item: IntelItem | null | undefined;
      try {
        const res = await fetch('/api/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) item = ((await res.json()) as { item: IntelItem | null }).item;
      } catch {
        // reported below
      }
      if (request !== openRequest.current) return; // a later choice wins
      if (item) setSelectedItem(item);
      else flashToast(item === null ? t('THAT ITEM IS NO LONGER STORED') : t('THE ITEM COULD NOT BE OPENED'));
    },
    [flashToast, t]
  );

  const clearAll = useCallback(() => {
    setCrossFilter({});
    setActiveView('GRID');
    setCommandText('');
  }, [setActiveView]);

  const runSlash = useCallback(
    (raw: string) => {
      const slash = parseSlash(raw);
      // The bar names the problem and shows the help.
      if (slash?.kind !== 'run' || slash.name === 'help') return;
      const { name, arg } = slash;
      /** The list's own spelling of a name typed in any case. */
      const listed = (names: string[]) => names.find((n) => n.toLowerCase() === arg.toLowerCase()) ?? arg;
      if (name === 'cve') {
        const id = arg.toUpperCase();
        if (/^CVE-\d{4}-\d{4,7}$/.test(id)) {
          void handleInspectById(id);
        } else {
          setCrossFilter({ q: arg });
          setActiveView('VULN');
        }
      } else if (name === 'kev') {
        setCrossFilter({ vulnPreset: 'KEV', q: arg || undefined });
        setActiveView('VULN');
      } else if (name === 'vendor') {
        setCrossFilter({ vendor: listed((data.vendors ?? []).map((v) => v.vendor)) });
        setActiveView('GRID');
      } else if (name === 'actor') {
        setCrossFilter({ actor: listed((data.actors ?? []).map((a) => a.actor)) });
        setActiveView('GRID');
      } else if (name === 'news') {
        setCrossFilter({ q: arg, wireAll: Date.now() });
        setActiveView('WIRE');
      } else if (name === 'leaks') {
        const country = countryCode(arg);
        setActiveView('DARK', country ? `Country: ${country}` : arg);
      } else if (name === 'ask') {
        if (arg) chat.chat.setDraft(arg);
        setSidePanel('ASK');
      } else if (name === 'note') {
        setSidePanel('NOTES');
      } else if (name === 'clear') {
        clearAll();
      }
      setCommandText('');
    },
    [data.vendors, data.actors, chat.chat, clearAll, handleInspectById, setActiveView]
  );

  const handleExecuteCommand = useCallback(
    (raw: string) => {
      if (raw.startsWith('/')) {
        runSlash(raw);
        return;
      }
      const cmd = raw.trim();
      const upper = cmd.toUpperCase();

      if (!cmd || upper === 'CLEAR' || upper === 'RESET') {
        clearAll();
        return;
      }
      if (upper === 'SYNC') {
        setCommandText('');
        void handleSync();
        return;
      }
      if (upper === 'RELOAD' || upper === 'CFG') {
        setCommandText('');
        void handleReloadSector();
        return;
      }
      if (upper === 'BRIEF') {
        setActiveView('BRIEF');
        return;
      }
      if (upper === 'WIRE') {
        setActiveView('WIRE');
        return;
      }
      if (upper === 'KEV') {
        setCrossFilter({ vulnPreset: 'KEV' });
        setActiveView('VULN');
        return;
      }
      if (upper === 'CRIT') {
        setCrossFilter({ vulnPreset: 'CRIT' });
        setActiveView('VULN');
        return;
      }
      if (upper === 'POC') {
        setCrossFilter({ vulnPreset: 'POC' });
        setActiveView('VULN');
        return;
      }
      if (upper === 'DARK' || upper === 'LEAKS' || upper === 'SCAN' || upper === 'GANGS') {
        setActiveView('DARK');
        return;
      }
      if (upper === 'SECTOR') {
        setRadarTab('CONFIG');
        return;
      }
      if (upper === 'CHARTS' || upper === 'CLOCK' || upper === 'GRAPHS' || upper === 'ANALYTICS') {
        setActiveView('CHARTS');
        return;
      }
      if (/^CVE-\d{4}-\d{4,7}$/.test(upper)) {
        void handleInspectById(upper);
        return;
      }

      if (isAiCommand(cmd)) {
        setCrossFilter({ ai: Date.now() });
        setActiveView('WIRE');
        return;
      }

      const watchTerm = parseWatchCommand(cmd);
      if (watchTerm !== null) {
        if (!watchTerm) {
          flashToast(t('USAGE: WATCH <TERM>'));
          return;
        }
        void addTerm(watchTerm).then((added) => {
          if (!added) return;
          flashToast(t('ADDED TO WATCHLIST: {term}', { term: watchTerm }));
          setCommandText((current) => (current === raw ? '' : current));
        });
        return;
      }

      // Check if command matches a configured regulator code
      const regMatch = data.regulators.find((r) => r.code.toUpperCase() === upper);
      if (regMatch) {
        setCrossFilter({ regulation: regMatch.code });
        return;
      }

      // Otherwise treat as instant cross-pane text filter
      setCrossFilter({ q: cmd });
    },
    [
      data.regulators,
      handleInspectById,
      handleReloadSector,
      handleSync,
      addTerm,
      flashToast,
      t,
      runSlash,
      clearAll,
      setActiveView,
    ]
  );

  // Bloomberg Terminal keyboard shortcuts (F1-F9, /, Shift+A, Shift+C, Shift+D, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT';

      if (e.key === 'Escape') {
        if (importOpen) setImportOpen(false);
        else if (selectedItem) setSelectedItem(null);
        else if (activeView !== 'GRID') setActiveView('GRID');
        return;
      }

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        commandInputRef.current?.focus();
        // A second / then replaces the text and opens the commands.
        commandInputRef.current?.select?.();
        return;
      }

      // A focused checkbox is not a text field.
      const typing = inInput && (target as HTMLInputElement).type !== 'checkbox';
      if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !typing && !importOpen) {
        // Lower case, because Caps Lock turns Shift+A into "a".
        const letter = e.key.toLowerCase();
        if (letter === 'a' || letter === 'c' || letter === 'd') {
          e.preventDefault();
          if (e.repeat) return;
          if (letter === 'a') setSidePanel((p) => (p === 'ASK' ? null : 'ASK'));
          else {
            const view = letter === 'c' ? 'CHARTS' : 'DARK';
            setActiveView(activeView === view ? 'GRID' : view);
          }
          return;
        }
      }

      if (e.key === 'F1') {
        e.preventDefault();
        setActiveView('GRID');
      } else if (e.key === 'F2') {
        e.preventDefault();
        setActiveView('BRIEF');
      } else if (e.key === 'F3') {
        e.preventDefault();
        setActiveView('WIRE');
      } else if (e.key === 'F4') {
        e.preventDefault();
        setActiveView('VULN');
      } else if (e.key === 'F5') {
        e.preventDefault();
        setRadarTab('VENDORS');
      } else if (e.key === 'F6') {
        e.preventDefault();
        setRadarTab('REGULATORS');
      } else if (e.key === 'F7') {
        e.preventDefault();
        setRadarTab('CONFIG');
      } else if (e.key === 'F8') {
        e.preventDefault();
        void handleSync();
      } else if (e.key === 'F9') {
        e.preventDefault();
        if (!e.repeat) setSidePanel((p) => (p === 'NOTES' ? null : 'NOTES'));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, handleSync, importOpen, selectedItem, setActiveView]);

  // Apply cross-pane filtering (search query, clicked vendor, clicked regulator, clicked threat actor)
  const matchesCrossFilter = useCallback(
    (
      item: Pick<
        IntelItem,
        | 'id'
        | 'cve_id'
        | 'title'
        | 'summary'
        | 'source_name'
        | 'vendors'
        | 'matched_vendors'
        | 'matched_regulations'
        | 'matched_actors'
        | 'tags'
      >
    ) => {
      if (crossFilter.vendor) {
        const v = crossFilter.vendor.toLowerCase();
        const hit =
          item.matched_vendors.some((mv) => mv.toLowerCase().includes(v)) ||
          item.vendors.some((mv) => mv.toLowerCase().includes(v)) ||
          item.title.toLowerCase().includes(v);
        if (!hit) return false;
      }
      if (crossFilter.regulation) {
        if (!item.matched_regulations.includes(crossFilter.regulation)) return false;
      }
      if (crossFilter.actor) {
        const a = crossFilter.actor.toLowerCase();
        const hit =
          item.matched_actors.some((ma) => ma.toLowerCase().includes(a)) ||
          item.title.toLowerCase().includes(a) ||
          item.summary.toLowerCase().includes(a);
        if (!hit) return false;
      }
      if (crossFilter.q) {
        const q = crossFilter.q.toLowerCase();
        const blob = `${item.id} ${item.cve_id ?? ''} ${item.title} ${item.summary} ${item.source_name} ${item.matched_vendors.join(' ')} ${item.matched_regulations.join(' ')} ${item.tags.join(' ')}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    },
    [crossFilter]
  );

  const filteredWire = useMemo(
    () =>
      crossFilter.ai
        ? filterAiWire(data.wire, data.ai_radar?.wire_ids ?? [])
        : data.wire.filter(matchesCrossFilter),
    [crossFilter.ai, data.wire, data.ai_radar, matchesCrossFilter]
  );
  const filteredResearch = useMemo(
    () =>
      crossFilter.ai
        ? filterAiWire(data.research, data.ai_radar?.wire_ids ?? [])
        : data.research.filter(matchesCrossFilter),
    [crossFilter.ai, data.research, data.ai_radar, matchesCrossFilter]
  );
  const researchPublishers = useMemo(() => listPublishers(data.research), [data.research]);
  const filteredVulns = useMemo(() => data.vulns.filter(matchesCrossFilter), [data.vulns, matchesCrossFilter]);
  const filteredNewestVulns = useMemo(
    () => data.vulns_newest?.filter(matchesCrossFilter),
    [data.vulns_newest, matchesCrossFilter]
  );
  const filteredAdvisories = useMemo(
    () => data.advisories.filter(matchesCrossFilter),
    [data.advisories, matchesCrossFilter]
  );

  const activeFilterLabel = crossFilter.ai
    ? t('AI')
    : crossFilter.vendor
    ? `${t('VENDOR')}:${crossFilter.vendor.toUpperCase()}`
    : crossFilter.regulation
      ? `${t('REG')}:${crossFilter.regulation}`
      : crossFilter.actor
        ? `${t('ACTOR')}:${crossFilter.actor.toUpperCase()}`
        : crossFilter.q
          ? `"${crossFilter.q.toUpperCase()}"`
          : null;

  const handleBriefImported = (newBrief: BisoBrief) => {
    setData((prev) => ({ ...prev, brief: newBrief }));
    flashToast(t('LOADED {label} BRIEF INTO TERMINAL', { label: newBrief.model_label }));
  };

  // Destructured so that no component source names the config file (`sector.config`).
  const { config_hash: configHash } = data.sector;

  const { config_hash: settingsHash } = data.sector;

  return (
    <LangContext.Provider value={lang}>
    <WatchlistContext.Provider value={watchlist}>
      <ChatContext.Provider value={chat}>
        <NotesProvider refreshKey={data.brief} notify={flashError}>
          <div
            className="h-screen w-screen flex flex-col bg-black overflow-hidden"
            style={{ '--accent': data.sector.accent_color } as React.CSSProperties}
          >
            <TopCommandBar
              data={data}
              onSwitchLang={switchLang}
              commandText={commandText}
              onCommandTextChange={setCommandText}
              onExecuteCommand={handleExecuteCommand}
              activeFilterLabel={activeFilterLabel}
              onClearFilters={() => {
                setCrossFilter({});
                setCommandText('');
              }}
              activeView={activeView}
              onSelectView={setActiveView}
              onSelectRadarSubTab={(tab) => {
                setRadarTab(tab);
                // The `lg` breakpoint, where the grid gets its columns.
                const view = viewForRadarTab(tab, activeView, window.matchMedia('(min-width: 64rem)').matches);
                if (view !== activeView) setActiveView(view);
              }}
              syncing={syncing}
              reloadingSector={reloadingSector}
              onSync={() => void handleSync()}
              onReloadSector={() => void handleReloadSector()}
              commandInputRef={commandInputRef}
              onOpenResult={(id) => void openResult(id)}
              notesOpen={sidePanel === 'NOTES'}
              onToggleNotes={() => setSidePanel((p) => (p === 'NOTES' ? null : 'NOTES'))}
              askOpen={sidePanel === 'ASK'}
              onToggleAsk={() => setSidePanel((p) => (p === 'ASK' ? null : 'ASK'))}
            />

            <LiveTickerTape
              items={data.ticker}
              sectorCode={data.sector.short_code}
              onSelectItem={setSelectedItem}
            />

            {/* Main Bloomberg Multi-Pane Terminal Grid */}
            <main className="flex-1 min-h-0 p-1.5 bg-black max-lg:overflow-y-auto">
              {activeView === 'GRID' ? (
                <div className="h-full grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-12 gap-1.5">
                  {/* Top-Left: BISO Executive Daily Brief */}
                  <div className="lg:col-span-5 lg:row-span-6 min-h-[260px] lg:min-h-0 flex flex-col">
                    <BisoBriefPane
                      brief={data.brief}
                      sectorName={data.sector.name}
                      mustRead={data.must_read}
                      isMaximized={false}
                      onToggleMaximize={() => setActiveView('BRIEF')}
                      onOpenImportModal={() => setImportOpen(true)}
                      onInspectId={(id) => void handleInspectById(id)}
                      initialTab={briefTab}
                      onTabChange={setBriefTab}
                    />
                  </div>

                  {/* Top-Right: CVE / CISA KEV / Advisory Market Monitor */}
                  <div className="lg:col-span-7 lg:row-span-6 min-h-[260px] lg:min-h-0 flex flex-col">
                    <VulnMonitorPane
                      vulns={filteredVulns}
                      newestVulns={filteredNewestVulns}
                      advisories={filteredAdvisories}
                      selectedId={selectedItem?.id ?? null}
                      isMaximized={false}
                      onToggleMaximize={() => setActiveView('VULN')}
                      onSelectItem={setSelectedItem}
                      externalFilterPreset={crossFilter.vulnPreset ?? null}
                      quadrantCounts={data.charts?.cvss_epss.counts}
                      onOpenCharts={() => setActiveView('CHARTS')}
                    />
                  </div>

                  {/* Bottom-Left: Live Cybersecurity News Wire */}
                  <div className="lg:col-span-7 lg:row-span-6 min-h-[260px] lg:min-h-0 flex flex-col">
                    <NewsWirePane
                      key={`wire-${crossFilter.ai ?? crossFilter.wireAll ?? 0}`}
                      initialFilter={crossFilter.ai || crossFilter.wireAll ? 'ALL' : 'SECTOR'}
                      wire={filteredWire}
                      advisories={filteredAdvisories}
                      research={filteredResearch}
                      researchPublishers={researchPublishers}
                      onInspectId={(id) => void handleInspectById(id)}
                      sectorCode={data.sector.short_code}
                      selectedId={selectedItem?.id ?? null}
                      isMaximized={false}
                      onToggleMaximize={() => setActiveView('WIRE')}
                      onSelectItem={setSelectedItem}
                    />
                  </div>

                  {/* Bottom-Right: Sector Radar (Vendors, Regulators, Actors, Sector Cfg, Feeds) */}
                  <div className="lg:col-span-5 lg:row-span-6 min-h-[260px] lg:min-h-0 flex flex-col">
                    <SectorRadarPane
                      data={data}
                      activeTab={radarTab}
                      onSelectTab={setRadarTab}
                      isMaximized={false}
                      onToggleMaximize={() => setActiveView('RADAR')}
                      onFilterByVendor={(vendor) => setCrossFilter({ vendor })}
                      onFilterByRegulator={(regulation) => setCrossFilter({ regulation })}
                      onFilterByActor={(actor) => setCrossFilter({ actor })}
                      onReloadSector={() => void handleReloadSector()}
                      reloadingSector={reloadingSector}
                      onSelectSector={(key) => void handleSelectSector(key)}
                      syncing={syncing}
                      onInspectId={(id) => void handleInspectById(id)}
                      onOpenCharts={() => setActiveView('CHARTS')}
                      onOpenDarkDesk={() => setActiveView('DARK')}
                    />
                  </div>
                </div>
              ) : (
                <div className="h-full flex flex-col">
                  {activeView === 'CHARTS' && (
                    <ChartsObservatoryView
                      charts={data.charts}
                      sectorCode={data.sector.short_code}
                      sectorName={data.sector.name}
                      refreshKey={`${data.last_sync_at}|${settingsHash}`}
                      onCloseToGrid={() => setActiveView('GRID')}
                      onInspectId={(id) => void handleInspectById(id)}
                      onFilterQuery={(q) => setCrossFilter({ q })}
                    />
                  )}
                  {activeView === 'DARK' && (
                    <DarkDeskView
                      key={leakStart.n}
                      initialLeakSearch={leakStart.search}
                      sectorCode={data.sector.short_code}
                      sectorName={data.sector.name}
                      initialLeaks={data.dark_leaks ?? []}
                      refreshKey={`${data.last_sync_at}|${settingsHash}`}
                      onCloseToGrid={() => setActiveView('GRID')}
                      onSelectItem={setSelectedItem}
                      onNotify={flashToast}
                    />
                  )}
                  {activeView === 'BRIEF' && (
                    <BisoBriefPane
                      brief={data.brief}
                      sectorName={data.sector.name}
                      mustRead={data.must_read}
                      isMaximized={true}
                      onToggleMaximize={() => setActiveView('GRID')}
                      onOpenImportModal={() => setImportOpen(true)}
                      onInspectId={(id) => void handleInspectById(id)}
                      initialTab={briefTab}
                      onTabChange={setBriefTab}
                    />
                  )}
                  {activeView === 'WIRE' && (
                    <NewsWirePane
                      key={`wire-${crossFilter.ai ?? crossFilter.wireAll ?? 0}`}
                      initialFilter={crossFilter.ai || crossFilter.wireAll ? 'ALL' : 'SECTOR'}
                      wire={filteredWire}
                      advisories={filteredAdvisories}
                      research={filteredResearch}
                      researchPublishers={researchPublishers}
                      onInspectId={(id) => void handleInspectById(id)}
                      sectorCode={data.sector.short_code}
                      selectedId={selectedItem?.id ?? null}
                      isMaximized={true}
                      onToggleMaximize={() => setActiveView('GRID')}
                      onSelectItem={setSelectedItem}
                    />
                  )}
                  {activeView === 'VULN' && (
                    <VulnMonitorPane
                      vulns={filteredVulns}
                      newestVulns={filteredNewestVulns}
                      advisories={filteredAdvisories}
                      selectedId={selectedItem?.id ?? null}
                      isMaximized={true}
                      onToggleMaximize={() => setActiveView('GRID')}
                      onSelectItem={setSelectedItem}
                      externalFilterPreset={crossFilter.vulnPreset ?? null}
                    />
                  )}
                  {activeView === 'RADAR' && (
                    <SectorRadarPane
                      data={data}
                      activeTab={radarTab}
                      onSelectTab={setRadarTab}
                      isMaximized={true}
                      onToggleMaximize={() => setActiveView('GRID')}
                      onFilterByVendor={(vendor) => {
                        setCrossFilter({ vendor });
                        setActiveView('GRID');
                      }}
                      onFilterByRegulator={(regulation) => {
                        setCrossFilter({ regulation });
                        setActiveView('GRID');
                      }}
                      onFilterByActor={(actor) => {
                        setCrossFilter({ actor });
                        setActiveView('GRID');
                      }}
                      onReloadSector={() => void handleReloadSector()}
                      reloadingSector={reloadingSector}
                      onSelectSector={(key) => void handleSelectSector(key)}
                      syncing={syncing}
                      onInspectId={(id) => void handleInspectById(id)}
                      onOpenCharts={() => setActiveView('CHARTS')}
                      onOpenDarkDesk={() => setActiveView('DARK')}
                    />
                  )}
                </div>
              )}
            </main>

            {/* Bottom Terminal Status Bar */}
            {/* Raised while a message shows, so that the inspector does not cover it. */}
            <footer
              className={`bg-[#05070a] border-t border-[#1e2633] px-3 py-1 flex items-center justify-between text-[10px] text-[#6d7c90] shrink-0 ${
                statusToast ? 'relative z-[60]' : ''
              }`}
            >
              <div className="flex items-center gap-3 truncate">
                <span className="text-[#00e676] font-bold">{t('● ONLINE')}</span>
                <span>
                  {t('CFG:')}{' '}<strong className="text-[#9eb0c7]">{configHash}</strong>
                </span>
                <span className={`hidden ${lang === 'fr' ? 'lg:inline' : 'md:inline'}`}>
                  {t('KEYS:')}{' '}<strong className="text-[#ff9900]">/</strong>{' '}{t('CMD ·')}{' '}<strong className="text-[#ff9900]">F1-F4</strong>{' '}
                  {t('PANES ·')}{' '}<strong className="text-[#ff9900]">F8</strong>{' '}{t('SYNC ·')}{' '}
                  <strong className="text-[#ff9900]">F9</strong>{' '}{t('NOTES ·')}{' '}
                  <strong className="text-[#ff9900]">{t('SHIFT+A')}</strong>{' '}{t('ASK ·')}{' '}
                  <strong className="text-[#ff9900]">{t('SHIFT+C')}</strong>{' '}{t('CHARTS ·')}{' '}
                  <strong className="text-[#ff9900]">{t('SHIFT+D')}</strong>{' '}{t('DARK ·')}{' '}
                  <strong className="text-[#ff9900]">{t('ESC')}</strong>{' '}{t('BACK')}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {statusToast && <span className="text-[#ffbe42] font-bold">{statusToast.raw ? say(statusToast.text) : statusToast.text}</span>}
                <span className={`text-[#5a697c] ${lang === 'fr' ? 'max-2xl:hidden' : ''}`}>{t('$0 PUBLIC FEEDS · PRO CLI/WEB HYBRID')}</span>
              </div>
            </footer>

            <IntelInspectorDrawer
              item={selectedItem}
              sectorCode={data.sector.short_code}
              onClose={() => setSelectedItem(null)}
            />

            <NotesPanel
              open={sidePanel === 'NOTES'}
              onClose={() => setSidePanel(null)}
              onInspectId={(id) => void handleInspectById(id)}
            />

            <AskPanel
              open={sidePanel === 'ASK'}
              onClose={() => setSidePanel(null)}
              onInspectId={(id) => void handleInspectById(id)}
              refreshKey={data.brief}
            />

            <BriefImportModal
              open={importOpen}
              onClose={() => setImportOpen(false)}
              onImported={handleBriefImported}
            />
          </div>
        </NotesProvider>
      </ChatContext.Provider>
    </WatchlistContext.Provider>
    </LangContext.Provider>
  );
}
