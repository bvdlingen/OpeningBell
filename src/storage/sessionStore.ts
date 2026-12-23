import {
  type Catalog,
  type CatalogEntry,
  INSTRUMENT_SPECS,
  type InstrumentCode,
  type ReplaySnapshot,
  type SessionReveal,
  type SessionSettings,
  type StoredSessionRecord,
  type UserStoreState,
} from '../types';

const STORAGE_KEY = 'openingbell_user_state_v1';
const LEGACY_STORAGE_KEY = 'nq_replay_user_state_v1';

export const DEFAULT_EXECUTION_DEFAULTS: Record<
  InstrumentCode,
  { commissionPerSide: number; slippageTicks: number }
> = {
  NQ: {
    commissionPerSide: INSTRUMENT_SPECS.NQ.defaultCommissionPerSide,
    slippageTicks: INSTRUMENT_SPECS.NQ.defaultSlippageTicks,
  },
  ES: {
    commissionPerSide: INSTRUMENT_SPECS.ES.defaultCommissionPerSide,
    slippageTicks: INSTRUMENT_SPECS.ES.defaultSlippageTicks,
  },
};

export const DEFAULT_SETTINGS: SessionSettings = {
  instrument: 'NQ',
  timeframe: '1m',
  ibCutoff: '10:00',
  showIb: true,
  showVwap: false,
  showEma9: false,
  showPremarketHL: false,
  showPrevDayHL: false,
  commissionPerSide: INSTRUMENT_SPECS.NQ.defaultCommissionPerSide,
  slippageTicks: INSTRUMENT_SPECS.NQ.defaultSlippageTicks,
};

export function normalizeSettings(
  partial?: Partial<SessionSettings> | null
): SessionSettings {
  const inst: InstrumentCode = partial?.instrument === 'ES' ? 'ES' : 'NQ';
  const spec = INSTRUMENT_SPECS[inst];
  return {
    ...DEFAULT_SETTINGS,
    instrument: inst,
    commissionPerSide: spec.defaultCommissionPerSide,
    slippageTicks: spec.defaultSlippageTicks,
    ...(partial ?? {}),
  };
}

export function createInitialStoreState(): UserStoreState {
  return {
    version: 2,
    preferredSettings: { ...DEFAULT_SETTINGS },
    instrumentExecutionDefaults: {
      NQ: { ...DEFAULT_EXECUTION_DEFAULTS.NQ },
      ES: { ...DEFAULT_EXECUTION_DEFAULTS.ES },
    },
    usedSessionIds: [],
    usedSessionIdsByInstrument: {
      NQ: [],
      ES: [],
    },
    activeSnapshot: null,
    history: [],
  };
}

function hydrateStoreState(parsed: Partial<UserStoreState>): UserStoreState {
  const legacyUsed = Array.isArray(parsed.usedSessionIds)
    ? parsed.usedSessionIds
    : [];
  const usedByInst: Record<InstrumentCode, string[]> = {
    NQ: Array.isArray(parsed.usedSessionIdsByInstrument?.NQ)
      ? parsed.usedSessionIdsByInstrument!.NQ
      : [...legacyUsed],
    ES: Array.isArray(parsed.usedSessionIdsByInstrument?.ES)
      ? parsed.usedSessionIdsByInstrument!.ES
      : [],
  };

  const execDefaults: Record<
    InstrumentCode,
    { commissionPerSide: number; slippageTicks: number }
  > = {
    NQ: {
      ...DEFAULT_EXECUTION_DEFAULTS.NQ,
      ...(parsed.instrumentExecutionDefaults?.NQ ?? {}),
    },
    ES: {
      ...DEFAULT_EXECUTION_DEFAULTS.ES,
      ...(parsed.instrumentExecutionDefaults?.ES ?? {}),
    },
  };

  const preferredSettings = normalizeSettings(parsed.preferredSettings);
  const activeSnapshot = parsed.activeSnapshot
    ? {
        ...parsed.activeSnapshot,
        settings: normalizeSettings(parsed.activeSnapshot.settings),
      }
    : null;

  const history: StoredSessionRecord[] = Array.isArray(parsed.history)
    ? parsed.history.map((rec) => ({
        ...rec,
        settings: rec.settings ? normalizeSettings(rec.settings) : null,
      }))
    : [];

  return {
    version: 2,
    preferredSettings,
    instrumentExecutionDefaults: execDefaults,
    usedSessionIds: usedByInst.NQ,
    usedSessionIdsByInstrument: usedByInst,
    activeSnapshot,
    history,
  };
}

export function loadUserStore(): UserStoreState {
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return createInitialStoreState();
    const parsed = JSON.parse(raw) as Partial<UserStoreState>;
    return hydrateStoreState(parsed);
  } catch {
    return createInitialStoreState();
  }
}

export function saveUserStore(state: UserStoreState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Failed to persist OpeningBell state to localStorage:', err);
  }
}

/**
 * Picks a random eligible session not yet used if any unseen sessions remain.
 * Reuses from the full pool once exhausted (avoiding immediate repeat when possible).
 */
export function pickNextSession(
  catalog: Catalog,
  usedSessionIds: string[],
  lastSessionId?: string
): { entry: CatalogEntry; poolExhausted: boolean; unseenRemainingAfterPick: number } {
  const usedSet = new Set(usedSessionIds);
  const unseen = catalog.sessions.filter((s) => !usedSet.has(s.id));

  if (unseen.length > 0) {
    const idx = Math.floor(Math.random() * unseen.length);
    return {
      entry: unseen[idx],
      poolExhausted: false,
      unseenRemainingAfterPick: unseen.length - 1,
    };
  }

  // Pool exhausted — reuse dates, avoiding exact immediate repeat if possible
  const candidates =
    catalog.sessions.length > 1 && lastSessionId
      ? catalog.sessions.filter((s) => s.id !== lastSessionId)
      : catalog.sessions;
  const idx = Math.floor(Math.random() * candidates.length);
  return {
    entry: candidates[idx],
    poolExhausted: true,
    unseenRemainingAfterPick: 0,
  };
}

export function recordSessionStarted(
  state: UserStoreState,
  snapshot: ReplaySnapshot
): UserStoreState {
  const inst: InstrumentCode = snapshot.settings.instrument ?? 'NQ';
  const prevInstUsed = state.usedSessionIdsByInstrument[inst] ?? [];
  const nextInstUsed = prevInstUsed.includes(snapshot.sessionId)
    ? prevInstUsed
    : [...prevInstUsed, snapshot.sessionId];

  const usedByInst: Record<InstrumentCode, string[]> = {
    ...state.usedSessionIdsByInstrument,
    [inst]: nextInstUsed,
  };

  const record: StoredSessionRecord = {
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    status: 'in_progress',
    startedAtIso: snapshot.startedAtIso,
    completedAtIso: null,
    settings: { ...snapshot.settings },
    reveal: null,
    trades: [],
    netPnl: 0,
    tradeCount: 0,
    winCount: 0,
  };

  return {
    ...state,
    preferredSettings: { ...snapshot.settings },
    instrumentExecutionDefaults: {
      ...state.instrumentExecutionDefaults,
      [inst]: {
        commissionPerSide: snapshot.settings.commissionPerSide,
        slippageTicks: snapshot.settings.slippageTicks,
      },
    },
    usedSessionIds: usedByInst.NQ,
    usedSessionIdsByInstrument: usedByInst,
    activeSnapshot: snapshot,
    history: [record, ...state.history.filter((h) => h.runId !== snapshot.runId)],
  };
}

export function recordSessionCompleted(
  state: UserStoreState,
  snapshot: ReplaySnapshot,
  reveal: SessionReveal
): UserStoreState {
  const netPnl =
    Math.round(snapshot.trades.reduce((acc, t) => acc + t.netPnl, 0) * 100) / 100;
  const winCount = snapshot.trades.filter((t) => t.netPnl > 0).length;

  const updated: StoredSessionRecord = {
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    status: 'completed',
    startedAtIso: snapshot.startedAtIso,
    completedAtIso: new Date().toISOString(),
    settings: { ...snapshot.settings },
    reveal,
    trades: snapshot.trades,
    netPnl,
    tradeCount: snapshot.trades.length,
    winCount,
  };

  const exists = state.history.some((h) => h.runId === snapshot.runId);
  const history = exists
    ? state.history.map((h) => (h.runId === snapshot.runId ? updated : h))
    : [updated, ...state.history];

  return {
    ...state,
    activeSnapshot: null,
    history,
  };
}

export function recordSessionAbandoned(
  state: UserStoreState,
  snapshot: ReplaySnapshot
): UserStoreState {
  const netPnl =
    Math.round(snapshot.trades.reduce((acc, t) => acc + t.netPnl, 0) * 100) / 100;
  const winCount = snapshot.trades.filter((t) => t.netPnl > 0).length;

  const updated: StoredSessionRecord = {
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    status: 'abandoned',
    startedAtIso: snapshot.startedAtIso,
    completedAtIso: new Date().toISOString(),
    settings: { ...snapshot.settings },
    reveal: null, // Unfinished session does NOT reveal date
    trades: snapshot.trades,
    netPnl,
    tradeCount: snapshot.trades.length,
    winCount,
  };

  const exists = state.history.some((h) => h.runId === snapshot.runId);
  const history = exists
    ? state.history.map((h) => (h.runId === snapshot.runId ? updated : h))
    : [updated, ...state.history];

  return {
    ...state,
    activeSnapshot: null,
    history,
  };
}

export function exportUserStoreJson(state: UserStoreState): string {
  return JSON.stringify(
    {
      app: 'openingbell',
      exportedAtIso: new Date().toISOString(),
      state,
    },
    null,
    2
  );
}

export function parseImportedStoreJson(raw: string): UserStoreState {
  const parsed = JSON.parse(raw);
  const candidate: Partial<UserStoreState> =
    parsed &&
    (parsed.app === 'openingbell' || parsed.app === 'nq-replay') &&
    parsed.state
      ? parsed.state
      : parsed;

  if (!candidate || !Array.isArray(candidate.history)) {
    throw new Error('Invalid backup file: missing session history.');
  }

  return hydrateStoreState(candidate);
}
