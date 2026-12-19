import {
  type Catalog,
  type CatalogEntry,
  DEFAULT_COMMISSION_PER_SIDE,
  DEFAULT_SLIPPAGE_TICKS,
  type ReplaySnapshot,
  type SessionReveal,
  type SessionSettings,
  type StoredSessionRecord,
  type UserStoreState,
} from '../types';

const STORAGE_KEY = 'nq_replay_user_state_v1';

export const DEFAULT_SETTINGS: SessionSettings = {
  timeframe: '1m',
  ibCutoff: '10:00',
  showIb: true,
  showVwap: false,
  showEma9: false,
  showPremarketHL: false,
  showPrevDayHL: false,
  commissionPerSide: DEFAULT_COMMISSION_PER_SIDE,
  slippageTicks: DEFAULT_SLIPPAGE_TICKS,
};

export function createInitialStoreState(): UserStoreState {
  return {
    version: 1,
    preferredSettings: { ...DEFAULT_SETTINGS },
    usedSessionIds: [],
    activeSnapshot: null,
    history: [],
  };
}

export function loadUserStore(): UserStoreState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialStoreState();
    const parsed = JSON.parse(raw) as Partial<UserStoreState>;
    return {
      version: 1,
      preferredSettings: {
        ...DEFAULT_SETTINGS,
        ...(parsed.preferredSettings ?? {}),
      },
      usedSessionIds: Array.isArray(parsed.usedSessionIds)
        ? parsed.usedSessionIds
        : [],
      activeSnapshot: parsed.activeSnapshot ?? null,
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return createInitialStoreState();
  }
}

export function saveUserStore(state: UserStoreState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Failed to persist NQ Replay state to localStorage:', err);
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
  const used = state.usedSessionIds.includes(snapshot.sessionId)
    ? state.usedSessionIds
    : [...state.usedSessionIds, snapshot.sessionId];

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
    usedSessionIds: used,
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
      app: 'nq-replay',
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
    parsed && parsed.app === 'nq-replay' && parsed.state ? parsed.state : parsed;

  if (!candidate || !Array.isArray(candidate.history)) {
    throw new Error('Invalid backup file: missing session history.');
  }

  return {
    version: 1,
    preferredSettings: {
      ...DEFAULT_SETTINGS,
      ...(candidate.preferredSettings ?? {}),
    },
    usedSessionIds: Array.isArray(candidate.usedSessionIds)
      ? candidate.usedSessionIds
      : [],
    activeSnapshot: candidate.activeSnapshot ?? null,
    history: candidate.history,
  };
}
