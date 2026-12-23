import {
  IB_CUTOFFS,
  INSTRUMENTS,
  INSTRUMENT_SPECS,
  type IbCutoff,
  type InstrumentCode,
  RTH_START_MS,
  type StoredSessionRecord,
  type Timeframe,
} from '../types';

export interface WeekdayStat {
  weekdayIndex: number; // 0=Mon..4=Fri
  weekday: string;
  tradeCount: number;
  winCount: number;
  winRate: number;
  totalNetPnl: number;
  avgTradePnl: number;
}

export interface EntryWindowStat {
  windowIndex: number; // 0..7
  label: string; // e.g., "09:30–09:45"
  tradeCount: number;
  winCount: number;
  winRate: number;
  totalNetPnl: number;
  avgTradePnl: number;
}

export interface SettingComparisonRow {
  key: string;
  label: string;
  sessionCount: number;
  profitableSessions: number;
  profitableSessionRate: number;
  tradeCount: number;
  totalNetPnl: number;
  avgSessionNetPnl: number;
}

export interface InstrumentComparisonRow extends SettingComparisonRow {
  instrument: InstrumentCode;
  winCount: number;
  tradeWinRate: number;
  avgTradePnl: number;
  avgSlippageTicks: number;
}

export interface PerformanceSummary {
  completedSessions: number;
  abandonedSessions: number;
  totalNetPnl: number;
  avgSessionNetPnl: number;
  profitableSessions: number;
  profitableSessionRate: number;
  totalTrades: number;
  winningTrades: number;
  tradeWinRate: number;
  avgTradePnl: number;
  profitFactor: number | null;
  equityCurve: {
    index: number;
    date: string;
    instrument: InstrumentCode | null;
    sessionPnl: number;
    cumulativePnl: number;
  }[];
  byWeekday: WeekdayStat[];
  byEntryWindow: EntryWindowStat[];
  byInstrument: InstrumentComparisonRow[];
  byTimeframe: SettingComparisonRow[];
  byIbCutoff: SettingComparisonRow[];
  excludedLegacySessionsCount: number;
  excludedHiddenIbSessionsCount: number;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;

export const ENTRY_WINDOWS = [
  '09:30–09:45',
  '09:45–10:00',
  '10:00–10:15',
  '10:15–10:30',
  '10:30–10:45',
  '10:45–11:00',
  '11:00–11:15',
  '11:15–11:30',
] as const;

export function getEntryWindowIndex(entryTimeMs: number): number {
  const rthMs = Math.max(0, entryTimeMs - RTH_START_MS);
  const idx = Math.floor(rthMs / (15 * 60 * 1000));
  return Math.max(0, Math.min(ENTRY_WINDOWS.length - 1, idx));
}

export function getRecordInstrument(rec: StoredSessionRecord): InstrumentCode {
  return rec.settings?.instrument === 'ES' ? 'ES' : 'NQ';
}

export function computePerformanceSummary(
  history: StoredSessionRecord[],
  instrumentFilter: 'ALL' | InstrumentCode = 'ALL'
): PerformanceSummary {
  // Instrument comparison always aggregates across ALL completed sessions with settings
  const instMap = new Map<
    InstrumentCode,
    {
      sessions: number;
      profitable: number;
      trades: number;
      wins: number;
      netPnl: number;
      slippageSum: number;
    }
  >(
    INSTRUMENTS.map((code) => [
      code,
      { sessions: 0, profitable: 0, trades: 0, wins: 0, netPnl: 0, slippageSum: 0 },
    ])
  );

  for (const s of history) {
    if (s.status !== 'completed' || !s.settings) continue;
    const code = getRecordInstrument(s);
    const acc = instMap.get(code)!;
    acc.sessions++;
    if (s.netPnl > 0) acc.profitable++;
    acc.trades += s.trades.length;
    acc.wins += s.trades.filter((t) => t.netPnl > 0).length;
    acc.netPnl += s.netPnl;
    acc.slippageSum += s.settings.slippageTicks;
  }

  const byInstrument: InstrumentComparisonRow[] = INSTRUMENTS.map((code) => {
    const acc = instMap.get(code)!;
    const spec = INSTRUMENT_SPECS[code];
    return {
      key: code,
      instrument: code,
      label: `${spec.code} · ${spec.shortName}`,
      sessionCount: acc.sessions,
      profitableSessions: acc.profitable,
      profitableSessionRate: acc.sessions > 0 ? acc.profitable / acc.sessions : 0,
      tradeCount: acc.trades,
      winCount: acc.wins,
      tradeWinRate: acc.trades > 0 ? acc.wins / acc.trades : 0,
      totalNetPnl: Math.round(acc.netPnl * 100) / 100,
      avgSessionNetPnl:
        acc.sessions > 0 ? Math.round((acc.netPnl / acc.sessions) * 100) / 100 : 0,
      avgTradePnl:
        acc.trades > 0 ? Math.round((acc.netPnl / acc.trades) * 100) / 100 : 0,
      avgSlippageTicks:
        acc.sessions > 0
          ? Math.round((acc.slippageSum / acc.sessions) * 100) / 100
          : 0,
    };
  });

  // Apply instrument filter for all remaining KPIs & breakdowns
  const filteredHistory =
    instrumentFilter === 'ALL'
      ? history
      : history.filter((s) => s.settings && getRecordInstrument(s) === instrumentFilter);

  const completed = filteredHistory.filter((s) => s.status === 'completed');
  const abandoned = filteredHistory.filter((s) => s.status === 'abandoned');

  // Sort completed chronologically by completion time for equity curve
  const completedOrdered = [...completed].sort((a, b) =>
    (a.completedAtIso ?? a.startedAtIso).localeCompare(
      b.completedAtIso ?? b.startedAtIso
    )
  );

  let totalNetPnl = 0;
  let profitableSessions = 0;
  let totalTrades = 0;
  let winningTrades = 0;
  let grossWins = 0;
  let grossLosses = 0;

  const weekdayBuckets = WEEKDAYS.map((weekday, idx) => ({
    weekdayIndex: idx,
    weekday,
    tradeCount: 0,
    winCount: 0,
    totalNetPnl: 0,
  }));

  const windowBuckets = ENTRY_WINDOWS.map((label, idx) => ({
    windowIndex: idx,
    label,
    tradeCount: 0,
    winCount: 0,
    totalNetPnl: 0,
  }));

  const equityCurve: PerformanceSummary['equityCurve'] = [];
  let cumulativePnl = 0;

  // Settings comparison accumulators
  const tfMap = new Map<
    Timeframe,
    { sessions: number; profitable: number; trades: number; netPnl: number }
  >([
    ['1m', { sessions: 0, profitable: 0, trades: 0, netPnl: 0 }],
    ['5m', { sessions: 0, profitable: 0, trades: 0, netPnl: 0 }],
  ]);

  const ibMap = new Map<
    IbCutoff,
    { sessions: number; profitable: number; trades: number; netPnl: number }
  >(IB_CUTOFFS.map((c) => [c, { sessions: 0, profitable: 0, trades: 0, netPnl: 0 }]));

  let excludedLegacySessionsCount = 0;
  let excludedHiddenIbSessionsCount = 0;

  for (let i = 0; i < completedOrdered.length; i++) {
    const s = completedOrdered[i];
    totalNetPnl += s.netPnl;
    cumulativePnl = Math.round((cumulativePnl + s.netPnl) * 100) / 100;
    if (s.netPnl > 0) profitableSessions++;

    equityCurve.push({
      index: i + 1,
      date: s.reveal?.date ?? `Session ${i + 1}`,
      instrument: s.settings ? getRecordInstrument(s) : null,
      sessionPnl: s.netPnl,
      cumulativePnl,
    });

    const weekdayIdx = s.reveal?.weekdayIndex;

    for (const tr of s.trades) {
      totalTrades++;
      const isWin = tr.netPnl > 0; // Breakeven is NOT a winning trade
      if (isWin) {
        winningTrades++;
        grossWins += tr.netPnl;
      } else if (tr.netPnl < 0) {
        grossLosses += Math.abs(tr.netPnl);
      }

      if (weekdayIdx !== undefined && weekdayIdx >= 0 && weekdayIdx < 5) {
        const wb = weekdayBuckets[weekdayIdx];
        wb.tradeCount++;
        if (isWin) wb.winCount++;
        wb.totalNetPnl += tr.netPnl;
      }

      const winIdx = getEntryWindowIndex(tr.entryTimeMs);
      const eb = windowBuckets[winIdx];
      eb.tradeCount++;
      if (isWin) eb.winCount++;
      eb.totalNetPnl += tr.netPnl;
    }

    // Settings comparisons: exclude sessions lacking setting metadata
    if (!s.settings) {
      excludedLegacySessionsCount++;
      continue;
    }

    const tfAcc = tfMap.get(s.settings.timeframe);
    if (tfAcc) {
      tfAcc.sessions++;
      if (s.netPnl > 0) tfAcc.profitable++;
      tfAcc.trades += s.trades.length;
      tfAcc.netPnl += s.netPnl;
    }

    // IB cutoff comparison includes ONLY sessions where IB levels were shown
    if (s.settings.showIb) {
      const ibAcc = ibMap.get(s.settings.ibCutoff);
      if (ibAcc) {
        ibAcc.sessions++;
        if (s.netPnl > 0) ibAcc.profitable++;
        ibAcc.trades += s.trades.length;
        ibAcc.netPnl += s.netPnl;
      }
    } else {
      excludedHiddenIbSessionsCount++;
    }
  }

  const byWeekday: WeekdayStat[] = weekdayBuckets.map((b) => ({
    weekdayIndex: b.weekdayIndex,
    weekday: b.weekday,
    tradeCount: b.tradeCount,
    winCount: b.winCount,
    winRate: b.tradeCount > 0 ? b.winCount / b.tradeCount : 0,
    totalNetPnl: Math.round(b.totalNetPnl * 100) / 100,
    avgTradePnl:
      b.tradeCount > 0 ? Math.round((b.totalNetPnl / b.tradeCount) * 100) / 100 : 0,
  }));

  const byEntryWindow: EntryWindowStat[] = windowBuckets.map((b) => ({
    windowIndex: b.windowIndex,
    label: b.label,
    tradeCount: b.tradeCount,
    winCount: b.winCount,
    winRate: b.tradeCount > 0 ? b.winCount / b.tradeCount : 0,
    totalNetPnl: Math.round(b.totalNetPnl * 100) / 100,
    avgTradePnl:
      b.tradeCount > 0 ? Math.round((b.totalNetPnl / b.tradeCount) * 100) / 100 : 0,
  }));

  const byTimeframe: SettingComparisonRow[] = (['1m', '5m'] as const).map((tf) => {
    const acc = tfMap.get(tf)!;
    return {
      key: tf,
      label: tf === '1m' ? '1-Minute Chart' : '5-Minute Chart',
      sessionCount: acc.sessions,
      profitableSessions: acc.profitable,
      profitableSessionRate: acc.sessions > 0 ? acc.profitable / acc.sessions : 0,
      tradeCount: acc.trades,
      totalNetPnl: Math.round(acc.netPnl * 100) / 100,
      avgSessionNetPnl:
        acc.sessions > 0 ? Math.round((acc.netPnl / acc.sessions) * 100) / 100 : 0,
    };
  });

  const byIbCutoff: SettingComparisonRow[] = IB_CUTOFFS.map((cutoff) => {
    const acc = ibMap.get(cutoff)!;
    return {
      key: cutoff,
      label: `${cutoff} NY`,
      sessionCount: acc.sessions,
      profitableSessions: acc.profitable,
      profitableSessionRate: acc.sessions > 0 ? acc.profitable / acc.sessions : 0,
      tradeCount: acc.trades,
      totalNetPnl: Math.round(acc.netPnl * 100) / 100,
      avgSessionNetPnl:
        acc.sessions > 0 ? Math.round((acc.netPnl / acc.sessions) * 100) / 100 : 0,
    };
  });

  totalNetPnl = Math.round(totalNetPnl * 100) / 100;

  return {
    completedSessions: completed.length,
    abandonedSessions: abandoned.length,
    totalNetPnl,
    avgSessionNetPnl:
      completed.length > 0
        ? Math.round((totalNetPnl / completed.length) * 100) / 100
        : 0,
    profitableSessions,
    profitableSessionRate:
      completed.length > 0 ? profitableSessions / completed.length : 0,
    totalTrades,
    winningTrades,
    tradeWinRate: totalTrades > 0 ? winningTrades / totalTrades : 0,
    avgTradePnl:
      totalTrades > 0 ? Math.round((totalNetPnl / totalTrades) * 100) / 100 : 0,
    profitFactor:
      grossLosses > 0
        ? Math.round((grossWins / grossLosses) * 100) / 100
        : grossWins > 0
          ? Infinity
          : null,
    equityCurve,
    byWeekday,
    byEntryWindow,
    byInstrument,
    byTimeframe,
    byIbCutoff,
    excludedLegacySessionsCount,
    excludedHiddenIbSessionsCount,
  };
}
