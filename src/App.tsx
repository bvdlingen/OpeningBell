import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Activity,
  BarChart3,
  CalendarCheck,
  EyeOff,
  FastForward,
  Lock,
  Pause,
  Play,
  SkipForward,
  XCircle,
} from 'lucide-react';
import {
  type Candle,
  type Catalog,
  type ClosedTrade,
  type IbLevels,
  INSTRUMENTS,
  type InstrumentCode,
  type InstrumentsIndex,
  type OpenPosition,
  type PendingEntry,
  type PriceRangeLevels,
  REPLAY_SPEEDS,
  RTH_START_MS,
  SESSION_END_MS,
  type SessionReveal,
  type SessionSettings,
  type Side,
  type Timeframe,
  type UserStoreState,
  formatClockMs,
  formatCurrency,
  getInstrumentSpec,
} from './types';
import { fetchAndDecodeSession } from './engine/nqrDecoder';
import { NqReplayEngine } from './engine/replayEngine';
import {
  createInitialStoreState,
  loadUserStore,
  normalizeSettings,
  pickNextSession,
  recordSessionAbandoned,
  recordSessionCompleted,
  recordSessionStarted,
  saveUserStore,
} from './storage/sessionStore';
import { SessionSetup } from './components/SessionSetup';
import { ReplayChart } from './components/ReplayChart';
import { TradingPanel } from './components/TradingPanel';
import { PerformancePage } from './components/PerformancePage';

type PageTab = 'replay' | 'performance';

interface ActiveViewState {
  runId: string;
  sessionId: string;
  settings: SessionSettings;
  reviewTimeframe: Timeframe;
  clockMs: number;
  lastPriceTicks: number;
  candles: Candle[];
  ibLevels: IbLevels | null;
  premarketLevels: PriceRangeLevels | null;
  prevDayLevels: PriceRangeLevels | null;
  pendingEntry: PendingEntry | null;
  position: OpenPosition | null;
  trades: ClosedTrade[];
  realizedPnl: number;
  unrealizedPnl: number;
  ended: boolean;
  reveal: SessionReveal | null;
}

function makeRunId(): string {
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

interface LoadedInstrumentCatalog {
  instrument: InstrumentCode;
  basePath: string; // e.g. 'nq', 'es', or '' for legacy /data/ root
  catalog: Catalog;
}

function joinDataUrl(basePath: string, relPath: string): string {
  return basePath ? `/data/${basePath}/${relPath}` : `/data/${relPath}`;
}

export const App: React.FC = () => {
  const [tab, setTab] = useState<PageTab>('replay');
  const [catalogs, setCatalogs] = useState<
    Partial<Record<InstrumentCode, LoadedInstrumentCatalog>>
  >({});
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [store, setStore] = useState<UserStoreState>(() => loadUserStore());
  const [loadingSession, setLoadingSession] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Active replay engine ref + mirrored React render state
  const engineRef = useRef<NqReplayEngine | null>(null);
  const [view, setView] = useState<ActiveViewState | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(10);
  const [confirmAbandon, setConfirmAbandon] = useState(false);

  const storeRef = useRef(store);
  storeRef.current = store;

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  const speedRef = useRef(speed);
  speedRef.current = speed;

  // Persist store changes to localStorage
  useEffect(() => {
    saveUserStore(store);
  }, [store]);

  // Load blind instrument catalogs on mount (supports multi-instrument /data/instruments.json + legacy /data/catalog.json)
  useEffect(() => {
    let cancelled = false;

    async function loadCatalogs() {
      try {
        const idxRes = await fetch('/data/instruments.json');
        if (idxRes.ok) {
          const idx = (await idxRes.json()) as InstrumentsIndex;
          const loaded: Partial<Record<InstrumentCode, LoadedInstrumentCatalog>> = {};
          await Promise.all(
            INSTRUMENTS.map(async (code) => {
              const meta = idx.instruments?.[code];
              if (!meta) return;
              const catRes = await fetch(`/data/${meta.catalogPath}`);
              if (!catRes.ok) return;
              const cat = (await catRes.json()) as Catalog;
              loaded[code] = {
                instrument: code,
                basePath: meta.basePath ?? code.toLowerCase(),
                catalog: cat,
              };
            })
          );
          if (!cancelled) {
            if (Object.keys(loaded).length === 0) {
              setCatalogError(
                'No instrument catalogs found in /data/instruments.json. Run scripts/prepare_data.py first.'
              );
            } else {
              setCatalogs(loaded);
            }
          }
          return;
        }
      } catch {
        // Fall through to legacy single-NQ /data/catalog.json
      }

      try {
        const res = await fetch('/data/catalog.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as Catalog;
        if (!cancelled) {
          setCatalogs({
            NQ: { instrument: 'NQ', basePath: '', catalog: data },
          });
        }
      } catch (err) {
        if (!cancelled) {
          setCatalogError(
            `Could not load /data/instruments.json or /data/catalog.json (${err instanceof Error ? err.message : String(err)}). Run scripts/prepare_data.py first.`
          );
        }
      }
    }

    void loadCatalogs();
    return () => {
      cancelled = true;
    };
  }, []);

  const syncViewFromEngine = useCallback(
    (overrideReviewTf?: Timeframe, revealOverride?: SessionReveal | null) => {
      const eng = engineRef.current;
      if (!eng) {
        setView(null);
        return;
      }
      setView((prev) => {
        const reviewTf = eng.ended
          ? (overrideReviewTf ?? prev?.reviewTimeframe ?? eng.settings.timeframe)
          : eng.settings.timeframe;
        const candles = eng.getDisplayCandles(reviewTf);
        return {
          runId: eng.runId,
          sessionId: eng.sessionId,
          settings: eng.settings,
          reviewTimeframe: reviewTf,
          clockMs: eng.clockMs,
          lastPriceTicks: eng.lastPriceTicks,
          candles: [...candles],
          ibLevels: eng.getVisibleIbLevels(),
          premarketLevels: eng.getPremarketLevels(),
          prevDayLevels: eng.getPrevDayLevels(),
          pendingEntry: eng.pendingEntry ? { ...eng.pendingEntry } : null,
          position: eng.position ? { ...eng.position } : null,
          trades: [...eng.trades],
          realizedPnl: eng.getRealizedPnl(),
          unrealizedPnl: eng.getUnrealizedPnl(),
          ended: eng.ended,
          reveal: revealOverride !== undefined ? revealOverride : (prev?.reveal ?? null),
        };
      });
    },
    []
  );

  // Fetch reveal JSON ONLY when session reaches 11:30 completion
  const handleSessionEnded = useCallback(async (eng: NqReplayEngine) => {
    setIsPlaying(false);
    const snapshot = eng.toSnapshot();
    const inst = eng.settings.instrument ?? 'NQ';
    const basePath = catalogs[inst]?.basePath ?? '';
    try {
      const res = await fetch(joinDataUrl(basePath, `reveals/${eng.sessionId}.json`));
      if (!res.ok) throw new Error(`Reveal HTTP ${res.status}`);
      const reveal = (await res.json()) as SessionReveal;
      setStore((prev) => recordSessionCompleted(prev, snapshot, reveal));
      syncViewFromEngine(undefined, reveal);
    } catch (err) {
      console.error('Failed to fetch session reveal:', err);
      const fallbackReveal: SessionReveal = {
        id: eng.sessionId,
        date: 'Unknown',
        weekday: 'Unknown',
        weekdayIndex: 0,
        instrumentIds: [],
        totalVolume: 0,
        trades: eng.stream.tradeCount,
        premarketTrades: eng.stream.rthStartIndex,
        rthTrades: eng.stream.tradeCount - eng.stream.rthStartIndex,
      };
      setStore((prev) => recordSessionCompleted(prev, snapshot, fallbackReveal));
      syncViewFromEngine(undefined, fallbackReveal);
    }
  }, [catalogs, syncViewFromEngine]);

  // Animation loop while playing
  useEffect(() => {
    if (!isPlaying || !engineRef.current) return;

    let rafId = 0;
    let lastFrameTime = performance.now();
    let lastPersistTime = lastFrameTime;

    const tick = (now: number) => {
      const eng = engineRef.current;
      if (!eng || !isPlayingRef.current || eng.ended) return;

      const dtWallMs = Math.min(100, Math.max(0, now - lastFrameTime));
      lastFrameTime = now;

      const deltaSimMs = dtWallMs * speedRef.current;
      const events = eng.step(deltaSimMs);

      syncViewFromEngine();

      if (events.sessionEnded) {
        void handleSessionEnded(eng);
        return;
      }

      // Persist snapshot immediately on trade events or every 2s while playing
      if (
        events.filledEntries.length > 0 ||
        events.closedTrades.length > 0 ||
        now - lastPersistTime >= 2000
      ) {
        lastPersistTime = now;
        const snap = eng.toSnapshot();
        setStore((prev) => ({ ...prev, activeSnapshot: snap }));
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, syncViewFromEngine, handleSessionEnded]);

  // Spacebar play/pause shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (tab !== 'replay' || !engineRef.current || engineRef.current.ended) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((prev) => {
          const next = !prev;
          if (!next && engineRef.current && !engineRef.current.ended) {
            const snap = engineRef.current.toSnapshot();
            setStore((s) => ({ ...s, activeSnapshot: snap }));
          }
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab]);

  const startNewBlindSession = useCallback(async () => {
    const inst = storeRef.current.preferredSettings.instrument ?? 'NQ';
    const loadedCat = catalogs[inst];
    if (!loadedCat || loadedCat.catalog.sessions.length === 0) return;
    setLoadError(null);
    setLoadingSession(true);
    setIsPlaying(false);
    setConfirmAbandon(false);

    try {
      // If there was an unfinished snapshot, mark it abandoned first
      let currentStore = storeRef.current;
      if (currentStore.activeSnapshot) {
        currentStore = recordSessionAbandoned(currentStore, currentStore.activeSnapshot);
      }

      const instUsed = currentStore.usedSessionIdsByInstrument[inst] ?? [];
      const lastSessionId = currentStore.history.find(
        (h) => (h.settings?.instrument ?? 'NQ') === inst
      )?.sessionId;

      const picked = pickNextSession(loadedCat.catalog, instUsed, lastSessionId);
      const stream = await fetchAndDecodeSession(
        joinDataUrl(loadedCat.basePath, picked.entry.file)
      );

      const runId = makeRunId();
      const startedAtIso = new Date().toISOString();
      const settings: SessionSettings = { ...currentStore.preferredSettings };

      const eng = new NqReplayEngine(stream, {
        runId,
        sessionId: picked.entry.id,
        startedAtIso,
        settings,
      });

      engineRef.current = eng;
      const initialSnap = eng.toSnapshot();
      const nextStore = recordSessionStarted(currentStore, initialSnap);
      setStore(nextStore);
      syncViewFromEngine(settings.timeframe, null);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Failed to start blind session.'
      );
    } finally {
      setLoadingSession(false);
    }
  }, [catalogs, syncViewFromEngine]);

  const resumeSavedSnapshot = useCallback(async () => {
    const snap = storeRef.current.activeSnapshot;
    if (!snap) return;
    const normalizedSettings = normalizeSettings(snap.settings);
    const loadedCat = catalogs[normalizedSettings.instrument];
    if (!loadedCat) {
      setLoadError(
        `Dataset for ${normalizedSettings.instrument} is not loaded.`
      );
      return;
    }
    const entry = loadedCat.catalog.sessions.find((s) => s.id === snap.sessionId);
    if (!entry) {
      setLoadError('Saved session file is no longer in the dataset catalog.');
      return;
    }

    setLoadError(null);
    setLoadingSession(true);
    setIsPlaying(false);
    setConfirmAbandon(false);

    try {
      const stream = await fetchAndDecodeSession(
        joinDataUrl(loadedCat.basePath, entry.file)
      );
      const eng = new NqReplayEngine(stream, {
        runId: snap.runId,
        sessionId: snap.sessionId,
        startedAtIso: snap.startedAtIso,
        settings: normalizedSettings,
        resumeFrom: snap,
      });
      engineRef.current = eng;
      syncViewFromEngine(normalizedSettings.timeframe, null);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Failed to resume saved session.'
      );
    } finally {
      setLoadingSession(false);
    }
  }, [catalogs, syncViewFromEngine]);

  const abandonCurrentSession = useCallback(() => {
    setIsPlaying(false);
    setConfirmAbandon(false);
    const eng = engineRef.current;
    if (eng && !eng.ended) {
      const snap = eng.toSnapshot();
      setStore((prev) => recordSessionAbandoned(prev, snap));
    } else if (storeRef.current.activeSnapshot) {
      const snap = storeRef.current.activeSnapshot;
      setStore((prev) => recordSessionAbandoned(prev, snap));
    }
    engineRef.current = null;
    setView(null);
  }, []);

  const exitCompletedToSetup = useCallback(() => {
    setIsPlaying(false);
    engineRef.current = null;
    setView(null);
  }, []);

  const togglePlay = () => {
    const eng = engineRef.current;
    if (!eng || eng.ended) return;
    setIsPlaying((prev) => {
      const next = !prev;
      if (!next) {
        const snap = eng.toSnapshot();
        setStore((s) => ({ ...s, activeSnapshot: snap }));
      }
      return next;
    });
  };

  const stepForward = (deltaMs: number) => {
    const eng = engineRef.current;
    if (!eng || eng.ended) return;
    setIsPlaying(false);
    const events = eng.step(deltaMs);
    syncViewFromEngine();
    if (events.sessionEnded) {
      void handleSessionEnded(eng);
    } else {
      const snap = eng.toSnapshot();
      setStore((s) => ({ ...s, activeSnapshot: snap }));
    }
  };

  const skipToSessionEnd = () => {
    const eng = engineRef.current;
    if (!eng || eng.ended) return;
    setIsPlaying(false);
    const events = eng.runToEnd();
    syncViewFromEngine();
    if (events.sessionEnded) {
      void handleSessionEnded(eng);
    }
  };

  const handleSubmitOrder = (
    side: Side,
    bracket: {
      stopOffsetTicks?: number | null;
      targetOffsetTicks?: number | null;
      stopPriceTicks?: number | null;
      targetPriceTicks?: number | null;
    }
  ) => {
    const eng = engineRef.current;
    if (!eng) return { valid: false, reason: 'No active session.' };
    const res = eng.submitMarketOrder(side, bracket);
    if (res.valid) {
      syncViewFromEngine();
      const snap = eng.toSnapshot();
      setStore((s) => ({ ...s, activeSnapshot: snap }));
    }
    return res;
  };

  const handleCancelPending = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.cancelPendingEntry();
    syncViewFromEngine();
    const snap = eng.toSnapshot();
    setStore((s) => ({ ...s, activeSnapshot: snap }));
  };

  const handleFlatten = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.flattenPosition();
    syncViewFromEngine();
    const snap = eng.toSnapshot();
    setStore((s) => ({ ...s, activeSnapshot: snap }));
  };

  const handleUpdateStop = (newStopTicks: number | null) => {
    const eng = engineRef.current;
    if (!eng) return { valid: false, reason: 'No active session.' };
    const res = eng.updateStopLoss(newStopTicks);
    if (res.valid) {
      syncViewFromEngine();
      const snap = eng.toSnapshot();
      setStore((s) => ({ ...s, activeSnapshot: snap }));
    }
    return res;
  };

  const handleUpdateTarget = (newTargetTicks: number | null) => {
    const eng = engineRef.current;
    if (!eng) return { valid: false, reason: 'No active session.' };
    const res = eng.updateTakeProfit(newTargetTicks);
    if (res.valid) {
      syncViewFromEngine();
      const snap = eng.toSnapshot();
      setStore((s) => ({ ...s, activeSnapshot: snap }));
    }
    return res;
  };

  const toggleOptionalIndicator = (
    key: 'showVwap' | 'showEma9' | 'showPremarketHL' | 'showPrevDayHL'
  ) => {
    const eng = engineRef.current;
    const currentVal = eng
      ? Boolean(eng.settings[key])
      : Boolean(storeRef.current.preferredSettings[key]);
    const nextVal = !currentVal;
    if (eng) {
      eng.settings[key] = nextVal;
      syncViewFromEngine();
    }
    setStore((prev) => ({
      ...prev,
      preferredSettings: {
        ...prev.preferredSettings,
        [key]: nextVal,
      },
      activeSnapshot:
        eng && !eng.ended
          ? eng.toSnapshot()
          : prev.activeSnapshot,
    }));
  };

  const handleSelectInstrument = (instrument: InstrumentCode) => {
    setStore((prev) => {
      const exec = prev.instrumentExecutionDefaults[instrument];
      return {
        ...prev,
        preferredSettings: {
          ...prev.preferredSettings,
          instrument,
          commissionPerSide: exec.commissionPerSide,
          slippageTicks: exec.slippageTicks,
        },
      };
    });
  };

  const handleChangeSettings = (next: SessionSettings) => {
    setStore((prev) => ({
      ...prev,
      preferredSettings: next,
      instrumentExecutionDefaults: {
        ...prev.instrumentExecutionDefaults,
        [next.instrument]: {
          commissionPerSide: next.commissionPerSide,
          slippageTicks: next.slippageTicks,
        },
      },
    }));
  };

  const completedCount = store.history.filter((h) => h.status === 'completed').length;
  const eligibleCounts: Record<InstrumentCode, number> = {
    NQ: catalogs.NQ?.catalog.eligibleCount ?? 0,
    ES: catalogs.ES?.catalog.eligibleCount ?? 0,
  };
  const usedCounts: Record<InstrumentCode, number> = {
    NQ: store.usedSessionIdsByInstrument.NQ.length,
    ES: store.usedSessionIdsByInstrument.ES.length,
  };
  const activeInstrument: InstrumentCode =
    view?.settings.instrument ?? store.preferredSettings.instrument ?? 'NQ';
  const activeInstrumentSpec = getInstrumentSpec(activeInstrument);
  const activeEligibleCount = eligibleCounts[activeInstrument];
  const unseenRemaining = Math.max(
    0,
    activeEligibleCount - usedCounts[activeInstrument]
  );
  const progressPct = view
    ? Math.max(
        0,
        Math.min(
          100,
          ((view.clockMs - RTH_START_MS) / (SESSION_END_MS - RTH_START_MS)) * 100
        )
      )
    : 0;

  return (
    <div className="min-h-screen flex flex-col bg-[#0b0e14] text-slate-100">
      {/* Top Navigation Bar */}
      <header className="h-[54px] shrink-0 border-b border-slate-800/90 bg-[#0e131d] px-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-5">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-400 to-indigo-600 flex items-center justify-center shadow-md shadow-sky-950/50">
              <Activity className="w-4 h-4 text-slate-950 stroke-[2.5]" />
            </div>
            <div>
              <span className="font-bold tracking-tight text-white text-sm">
                NQ / ES REPLAY
              </span>
              <span className="hidden sm:inline-block ml-2 text-[10px] font-mono-num uppercase px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-400 border border-slate-700/60">
                {activeInstrumentSpec.symbol} · 09:30–11:30 NY
              </span>
            </div>
          </div>

          <nav className="flex items-center gap-1 bg-[#0b0e14] p-1 rounded-lg border border-slate-800/80">
            <button
              onClick={() => setTab('replay')}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                tab === 'replay'
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Replay Terminal
            </button>
            <button
              onClick={() => setTab('performance')}
              className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'performance'
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              Performance
              {completedCount > 0 && (
                <span className="font-mono-num text-[10px] rounded-full bg-sky-500/20 text-sky-300 px-1.5">
                  {completedCount}
                </span>
              )}
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-3 text-xs">
          {activeEligibleCount > 0 && (
            <div className="hidden md:flex items-center gap-2 text-[11px] font-mono-num text-slate-400">
              <span>{activeInstrument} Pool:</span>
              <span className="text-sky-400 font-semibold">
                {unseenRemaining}/{activeEligibleCount} unseen
              </span>
            </div>
          )}
          <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
            Local Browser Storage
          </span>
        </div>
      </header>

      {/* Error Banners */}
      {(catalogError || loadError) && (
        <div className="mx-4 mt-3 rounded-lg bg-rose-950/70 border border-rose-500/40 px-4 py-2.5 text-xs text-rose-200">
          {catalogError || loadError}
        </div>
      )}

      {/* Main Content */}
      {tab === 'performance' ? (
        <main className="flex-1 overflow-y-auto">
          <PerformancePage
            store={store}
            eligibleCounts={eligibleCounts}
            onImportStore={(next) => {
              engineRef.current = null;
              setView(null);
              setIsPlaying(false);
              setStore(next);
            }}
            onResetStore={() => {
              engineRef.current = null;
              setView(null);
              setIsPlaying(false);
              setStore(createInitialStoreState());
            }}
            onGoToReplay={() => setTab('replay')}
          />
        </main>
      ) : !view ? (
        <main className="flex-1 overflow-y-auto flex items-start justify-center">
          <SessionSetup
            settings={store.preferredSettings}
            onChangeSettings={handleChangeSettings}
            onSelectInstrument={handleSelectInstrument}
            onStartSession={() => void startNewBlindSession()}
            loading={loadingSession}
            eligibleCounts={eligibleCounts}
            usedCounts={usedCounts}
            activeSnapshot={store.activeSnapshot}
            onResumeSnapshot={() => void resumeSavedSnapshot()}
            onAbandonSnapshot={abandonCurrentSession}
          />
        </main>
      ) : (
        <main className="flex-1 flex flex-col p-3 gap-3 min-h-0">
          {/* Post-Session Completion & Date Reveal Banner */}
          {view.ended && (
            <div className="rounded-xl bg-gradient-to-r from-sky-950/70 via-[#111827] to-indigo-950/70 border border-sky-500/40 px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-sky-500/20 border border-sky-400/40 flex items-center justify-center shrink-0">
                  <CalendarCheck className="w-5 h-5 text-sky-300" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-white">
                      Session Complete ·{' '}
                      {view.reveal
                        ? `${view.reveal.weekday}, ${view.reveal.date}`
                        : 'Revealing date...'}
                    </span>
                    <span
                      className={`text-sm font-mono-num font-bold px-2 py-0.5 rounded ${
                        view.realizedPnl > 0
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : view.realizedPnl < 0
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-slate-700 text-slate-200'
                      }`}
                    >
                      {formatCurrency(view.realizedPnl)}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5 font-mono-num">
                    {view.trades.length} trade(s) ·{' '}
                    {view.trades.filter((t) => t.netPnl > 0).length} win(s)
                    {view.reveal?.totalVolume
                      ? ` · ${view.reveal.totalVolume.toLocaleString()} total vol`
                      : ''}
                    {view.reveal?.instrumentIds?.length
                      ? ` · Inst ${view.reveal.instrumentIds.join(', ')}`
                      : ''}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Post-session review timeframe toggle (does not alter recorded setting) */}
                <div className="inline-flex items-center rounded-lg bg-[#0b0e14] p-0.5 border border-slate-700 text-xs">
                  {(['1m', '5m'] as Timeframe[]).map((tf) => (
                    <button
                      key={tf}
                      onClick={() => syncViewFromEngine(tf)}
                      className={`px-2 py-1 rounded font-mono-num cursor-pointer ${
                        view.reviewTimeframe === tf
                          ? 'bg-slate-700 text-white font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tf}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => setTab('performance')}
                  className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
                >
                  View Performance
                </button>
                <button
                  onClick={exitCompletedToSetup}
                  className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
                >
                  Change Settings
                </button>
                <button
                  onClick={() => void startNewBlindSession()}
                  disabled={loadingSession}
                  className="rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs px-4 py-1.5 transition-colors cursor-pointer"
                >
                  Next Blind Session
                </button>
              </div>
            </div>
          )}

          {/* Playback & Session Info Control Strip */}
          <div className="rounded-xl bg-[#111622] border border-slate-800/90 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            {/* Left: Playback Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={togglePlay}
                disabled={view.ended}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  isPlaying
                    ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    : 'bg-sky-500 hover:bg-sky-400 text-slate-950'
                }`}
                title="Play / Pause (Spacebar)"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5 fill-current" />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Play
                  </>
                )}
              </button>

              {/* Speed Selector */}
              <div className="inline-flex items-center rounded-lg bg-[#0b0e14] p-0.5 border border-slate-800">
                {REPLAY_SPEEDS.map((s) => (
                  <button
                    key={s}
                    onClick={() => setSpeed(s)}
                    disabled={view.ended}
                    className={`px-2 py-1 rounded text-[11px] font-mono-num font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
                      speed === s
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    {s}×
                  </button>
                ))}
              </div>

              {/* Manual Step Buttons */}
              <div className="hidden sm:inline-flex items-center gap-1">
                <button
                  onClick={() => stepForward(10_000)}
                  disabled={view.ended}
                  className="rounded-lg bg-[#0b0e14] hover:bg-slate-800 border border-slate-800 px-2 py-1 text-[11px] font-mono-num text-slate-300 disabled:opacity-40 cursor-pointer"
                  title="Step forward 10 seconds"
                >
                  +10s
                </button>
                <button
                  onClick={() => stepForward(60_000)}
                  disabled={view.ended}
                  className="rounded-lg bg-[#0b0e14] hover:bg-slate-800 border border-slate-800 px-2 py-1 text-[11px] font-mono-num text-slate-300 disabled:opacity-40 cursor-pointer flex items-center gap-0.5"
                  title="Step forward 1 minute"
                >
                  <SkipForward className="w-3 h-3" />
                  1m
                </button>
              </div>
            </div>

            {/* Center: New York Clock & Session Progress */}
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold font-mono-num text-white">
                  {formatClockMs(view.clockMs)}
                </span>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-400">
                  NY
                </span>
              </div>
              <div className="w-28 sm:w-36 h-1.5 rounded-full bg-[#0b0e14] overflow-hidden border border-slate-800">
                <div
                  style={{ width: `${progressPct}%` }}
                  className="h-full bg-sky-400 transition-all duration-100"
                />
              </div>
              <span className="text-[10px] font-mono-num text-slate-500">
                11:30
              </span>
            </div>

            {/* Right: Locked Settings, Optional Overlay Toggles, Blind Badge, Skip/Abandon */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b0e14] border border-slate-800 px-2.5 py-1 text-[11px] font-mono-num text-slate-400"
                title="Instrument, timeframe, and IB settings are locked until completion"
              >
                <Lock className="w-3 h-3 text-slate-500" />
                <span
                  className={
                    view.settings.instrument === 'ES'
                      ? 'text-emerald-300 font-bold'
                      : 'text-sky-300 font-bold'
                  }
                >
                  {view.settings.instrument}
                </span>
                <span>·</span>
                <span>{view.settings.timeframe}</span>
                <span>·</span>
                <span className={view.settings.showIb ? 'text-amber-300' : ''}>
                  {view.settings.showIb ? `IB ${view.settings.ibCutoff}` : 'IB Off'}
                </span>
              </div>

              {/* Optional Indicator Line Toggles */}
              <div className="inline-flex items-center gap-1 rounded-lg bg-[#0b0e14] p-0.5 border border-slate-800 text-[11px] font-mono-num">
                <button
                  onClick={() => toggleOptionalIndicator('showVwap')}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    view.settings.showVwap
                      ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                      : 'text-slate-500 hover:text-slate-300 border border-transparent'
                  }`}
                  title="Toggle Session VWAP (cumulative from 09:30 NY)"
                >
                  VWAP
                </button>
                <button
                  onClick={() => toggleOptionalIndicator('showEma9')}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    view.settings.showEma9
                      ? 'bg-yellow-500/20 text-yellow-300 border border-yellow-500/40'
                      : 'text-slate-500 hover:text-slate-300 border border-transparent'
                  }`}
                  title="Toggle yellow 9-period EMA on active chart timeframe"
                >
                  9 EMA
                </button>
                <button
                  onClick={() => toggleOptionalIndicator('showPremarketHL')}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    view.settings.showPremarketHL
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'text-slate-500 hover:text-slate-300 border border-transparent'
                  }`}
                  title="Toggle Pre-Market High/Low (08:30–09:30 NY)"
                >
                  PM H/L
                </button>
                <button
                  onClick={() => toggleOptionalIndicator('showPrevDayHL')}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    view.settings.showPrevDayHL
                      ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                      : 'text-slate-500 hover:text-slate-300 border border-transparent'
                  }`}
                  title={
                    view.prevDayLevels
                      ? 'Toggle Previous Day High/Low (prior session same contract)'
                      : 'Previous Day High/Low unavailable on first dataset day or contract roll day'
                  }
                >
                  PD H/L{view.settings.showPrevDayHL && !view.prevDayLevels ? ' (N/A)' : ''}
                </button>
              </div>

              {!view.ended ? (
                <>
                  <div className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/10 border border-indigo-500/30 px-2.5 py-1 text-[11px] font-medium text-indigo-300">
                    <EyeOff className="w-3 h-3" />
                    Blind Date
                  </div>

                  <button
                    onClick={skipToSessionEnd}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors cursor-pointer"
                    title="Fast-forward through remaining trades to 11:30 and reveal date"
                  >
                    <FastForward className="w-3 h-3" />
                    Finish 11:30
                  </button>

                  {!confirmAbandon ? (
                    <button
                      onClick={() => setConfirmAbandon(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-950/40 hover:bg-rose-950/70 border border-rose-500/30 px-2 py-1 text-[11px] text-rose-300 transition-colors cursor-pointer"
                      title="Abandon session without revealing date (still counts as used)"
                    >
                      <XCircle className="w-3 h-3" />
                      Abandon
                    </button>
                  ) : (
                    <div className="inline-flex items-center gap-1 rounded-lg bg-rose-950/80 border border-rose-500/50 px-2 py-0.5 text-[11px]">
                      <button
                        onClick={abandonCurrentSession}
                        className="rounded bg-rose-600 hover:bg-rose-500 px-1.5 py-0.5 text-white font-semibold cursor-pointer"
                      >
                        Abandon
                      </button>
                      <button
                        onClick={() => setConfirmAbandon(false)}
                        className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300 cursor-pointer"
                      >
                        Keep
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-[11px] font-mono-num font-semibold text-emerald-300">
                  {view.reveal?.date ?? 'Completed'}
                </div>
              )}
            </div>
          </div>

          {/* Main Workspace Grid: Chart + Trading Panel */}
          <div className="flex-1 flex flex-col lg:flex-row gap-3 min-h-[540px]">
            <ReplayChart
              key={view.runId}
              instrument={view.settings.instrument}
              candles={view.candles}
              timeframe={view.reviewTimeframe}
              lastPriceTicks={view.lastPriceTicks}
              ibLevels={view.ibLevels}
              showVwap={view.settings.showVwap}
              showEma9={view.settings.showEma9}
              showPremarketHL={view.settings.showPremarketHL}
              premarketLevels={view.premarketLevels}
              showPrevDayHL={view.settings.showPrevDayHL}
              prevDayLevels={view.prevDayLevels}
              position={view.position}
              trades={view.trades}
              commissionPerSide={view.settings.commissionPerSide}
              ended={view.ended}
              onUpdateStop={(ticks) => {
                handleUpdateStop(ticks);
              }}
              onUpdateTarget={(ticks) => {
                handleUpdateTarget(ticks);
              }}
            />

            <TradingPanel
              settings={view.settings}
              lastPriceTicks={view.lastPriceTicks}
              pendingEntry={view.pendingEntry}
              position={view.position}
              trades={view.trades}
              realizedPnl={view.realizedPnl}
              unrealizedPnl={view.unrealizedPnl}
              ended={view.ended}
              isPlaying={isPlaying}
              onSubmitOrder={handleSubmitOrder}
              onCancelPending={handleCancelPending}
              onFlatten={handleFlatten}
              onUpdateStop={handleUpdateStop}
              onUpdateTarget={handleUpdateTarget}
            />
          </div>
        </main>
      )}
    </div>
  );
};

export default App;
