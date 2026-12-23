import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import {
  type DecodedTradeStream,
  RTH_START_MS,
  SESSION_END_MS,
  type SessionSettings,
  type StoredSessionRecord,
  type Catalog,
} from '../types';
import { decodeNqrBuffer } from './nqrDecoder';
import {
  NqReplayEngine,
  aggregateTo5mCandles,
  computeEmaSeries,
  validateStopLevel,
  validateTargetLevel,
} from './replayEngine';
import { computePerformanceSummary } from './analytics';
import { pickNextSession } from '../storage/sessionStore';

function makeStream(
  trades: Array<{ ms: number; ticks: number; size?: number }>,
  prevDay?: { highTicks: number; lowTicks: number }
): DecodedTradeStream {
  const n = trades.length;
  const tsMs = new Int32Array(n);
  const priceTicks = new Int32Array(n);
  const size = new Uint32Array(n);
  let rthStartIndex = n;
  for (let i = 0; i < n; i++) {
    tsMs[i] = trades[i].ms;
    priceTicks[i] = trades[i].ticks;
    size[i] = trades[i].size ?? 1;
    if (rthStartIndex === n && trades[i].ms >= RTH_START_MS) {
      rthStartIndex = i;
    }
  }
  return {
    tradeCount: n,
    firstPriceTicks: n > 0 ? trades[0].ticks : 0,
    rthStartIndex,
    prevDayHighTicks: prevDay?.highTicks ?? null,
    prevDayLowTicks: prevDay?.lowTicks ?? null,
    tsMs,
    priceTicks,
    size,
  };
}

const baseSettings: SessionSettings = {
  instrument: 'NQ',
  timeframe: '1m',
  ibCutoff: '09:45',
  showIb: true,
  showVwap: false,
  showEma9: false,
  showPremarketHL: false,
  showPrevDayHL: false,
  commissionPerSide: 2.5,
  slippageTicks: 1,
};

describe('NQR1 binary decoder', () => {
  it('decodes synthetic NQR1 binary trade streams accurately', () => {
    // Construct a 2-trade NQR1 buffer:
    // trade 0: tsMs=0, priceTicks=100000 (25000.00), size=2
    // trade 1: tsMs=3600000 (09:30), priceTicks=99998 (-2 ticks), size=5
    const bytes: number[] = [];
    // 16-byte header placeholder
    for (let i = 0; i < 16; i++) bytes.push(0);
    const pushUvarint = (v: number) => {
      let n = v >>> 0;
      while (n >= 0x80) {
        bytes.push((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      bytes.push(n);
    };
    const pushSvarint = (v: number) => {
      const zz = ((v << 1) ^ (v >> 31)) >>> 0;
      pushUvarint(zz);
    };
    // Trade 0: dt=0, dTicks=0, size=2
    pushUvarint(0);
    pushSvarint(0);
    pushUvarint(2);
    // Trade 1: dt=3600000, dTicks=-2, size=5
    pushUvarint(3_600_000);
    pushSvarint(-2);
    pushUvarint(5);

    const buf = new Uint8Array(bytes);
    const view = new DataView(buf.buffer);
    buf[0] = 0x4e; // N
    buf[1] = 0x51; // Q
    buf[2] = 0x52; // R
    buf[3] = 0x31; // 1
    view.setUint32(4, 2, true);
    view.setInt32(8, 100000, true);
    view.setUint32(12, 1, true);

    const stream = decodeNqrBuffer(buf);
    expect(stream.tradeCount).toBe(2);
    expect(stream.rthStartIndex).toBe(1);
    expect(Array.from(stream.tsMs)).toEqual([0, 3_600_000]);
    expect(Array.from(stream.priceTicks)).toEqual([100000, 99998]);
    expect(Array.from(stream.size)).toEqual([2, 5]);
  });

  const nqCatalogPath = path.resolve(process.cwd(), 'public/data/nq/catalog.json');
  const legacyCatalogPath = path.resolve(process.cwd(), 'public/data/catalog.json');
  const resolvedCatalogPath = existsSync(nqCatalogPath)
    ? nqCatalogPath
    : legacyCatalogPath;
  const resolvedBaseDir = existsSync(nqCatalogPath)
    ? path.resolve(process.cwd(), 'public/data/nq')
    : path.resolve(process.cwd(), 'public/data');

  it.runIf(existsSync(resolvedCatalogPath))(
    'decodes a real preprocessed 2026 session file accurately',
    () => {
      const catalog = JSON.parse(readFileSync(resolvedCatalogPath, 'utf-8')) as Catalog;
      expect(catalog.eligibleCount).toBeGreaterThan(0);
      const first = catalog.sessions[0];
      const gz = readFileSync(path.resolve(resolvedBaseDir, first.file));
      const raw = gunzipSync(gz);
      const stream = decodeNqrBuffer(new Uint8Array(raw));

      expect(stream.tradeCount).toBe(first.trades);
      expect(stream.rthStartIndex).toBe(first.premarketTrades);
      for (let i = 1; i < stream.tradeCount; i++) {
        expect(stream.tsMs[i]).toBeGreaterThanOrEqual(stream.tsMs[i - 1]);
      }
      expect(stream.tsMs[0]).toBeGreaterThanOrEqual(0);
      expect(stream.tsMs[stream.tradeCount - 1]).toBeLessThan(SESSION_END_MS);
      expect(stream.priceTicks[0]).toBeGreaterThan(50000);
    }
  );
});

describe('NqReplayEngine — candles & IB rules', () => {
  it('loads premarket 08:30–09:30 immediately and aggregates 5m candles from 1m bars', () => {
    const stream = makeStream([
      { ms: 0, ticks: 80000, size: 5 }, // 08:30
      { ms: 60_000, ticks: 80004, size: 3 }, // 08:31
      { ms: 240_000, ticks: 79996, size: 2 }, // 08:34
      { ms: 300_000, ticks: 80010, size: 4 }, // 08:35
      { ms: RTH_START_MS, ticks: 80020, size: 10 }, // 09:30
    ]);
    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: baseSettings,
    });

    expect(engine.clockMs).toBe(RTH_START_MS);
    const bars1m = engine.getOneMinCandles();
    expect(bars1m).toHaveLength(4); // only premarket bars before 09:30
    expect(engine.lastPriceTicks).toBe(80010);

    const bars5m = aggregateTo5mCandles(bars1m);
    expect(bars5m).toHaveLength(2);
    expect(bars5m[0].bucket).toBe(0);
    expect(bars5m[0].openTicks).toBe(80000);
    expect(bars5m[0].highTicks).toBe(80004);
    expect(bars5m[0].lowTicks).toBe(79996);
    expect(bars5m[0].closeTicks).toBe(79996);
    expect(bars5m[0].volume).toBe(10);
  });

  it('computes IB strictly over [09:30, cutoff) and hides it until cutoff is reached', () => {
    const cutoffMs = 75 * 60 * 1000; // 09:45 relative to 08:30
    const stream = makeStream([
      { ms: 60_000, ticks: 90000 }, // premarket extreme - must NOT affect IB
      { ms: RTH_START_MS, ticks: 80000 },
      { ms: RTH_START_MS + 300_000, ticks: 80040 }, // 09:35 high
      { ms: cutoffMs - 1, ticks: 79960 }, // 09:44:59.999 low
      { ms: cutoffMs, ticks: 80500 }, // 09:45:00.000 exact cutoff -> EXCLUDED from IB!
    ]);

    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: { ...baseSettings, ibCutoff: '09:45', showIb: true },
    });

    engine.advanceTo(cutoffMs - 1);
    expect(engine.getVisibleIbLevels()).toBeNull();

    engine.advanceTo(cutoffMs);
    const ib = engine.getVisibleIbLevels();
    expect(ib).not.toBeNull();
    expect(ib!.highTicks).toBe(80040);
    expect(ib!.lowTicks).toBe(79960);
  });

  it('computes Pre-Market H/L, Previous Day H/L, and exact cumulative RTH Session VWAP', () => {
    const stream = makeStream(
      [
        { ms: 0, ticks: 80000, size: 10 }, // 08:30 premarket
        { ms: 60_000, ticks: 80080, size: 5 }, // 08:31 premarket high
        { ms: 120_000, ticks: 79920, size: 5 }, // 08:32 premarket low
        { ms: RTH_START_MS, ticks: 80000, size: 10 }, // 09:30 RTH -> VWAP = 20000.00
        { ms: RTH_START_MS + 60_000, ticks: 80040, size: 30 }, // 09:31 RTH -> VWAP = (80000*10 + 80040*30)/40 * 0.25 = 20007.50
      ],
      { highTicks: 80200, lowTicks: 79800 }
    );

    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: {
        ...baseSettings,
        showVwap: true,
        showPremarketHL: true,
        showPrevDayHL: true,
      },
    });

    // At 09:30 paused: premarket levels and prev-day levels are ready; VWAP has not started yet
    expect(engine.getPremarketLevels()).toEqual({ highTicks: 80080, lowTicks: 79920 });
    expect(engine.getPrevDayLevels()).toEqual({ highTicks: 80200, lowTicks: 79800 });
    expect(engine.getCurrentVwap()).toBeNull();
    expect(engine.getOneMinCandles().every((c) => c.vwapPrice === null)).toBe(true);

    engine.advanceTo(RTH_START_MS);
    expect(engine.getCurrentVwap()).toBeCloseTo(20000.0, 6);

    engine.advanceTo(RTH_START_MS + 60_000);
    expect(engine.getCurrentVwap()).toBeCloseTo(20007.5, 6);
    const candles1m = engine.getOneMinCandles();
    expect(candles1m[candles1m.length - 1].vwapPrice).toBeCloseTo(20007.5, 6);
  });

  it('computes 9 EMA seeded with 9-bar SMA and recursive alpha=0.2', () => {
    const closes = [100, 102, 104, 106, 108, 110, 112, 114, 116, 126, 116];
    const candles = closes.map((price, idx) => ({
      bucket: idx,
      timeSec: 1000 + idx * 60,
      openTicks: price * 4,
      highTicks: price * 4,
      lowTicks: price * 4,
      closeTicks: price * 4,
      volume: 10,
      vwapPrice: null,
    }));

    expect(computeEmaSeries(candles.slice(0, 8), 9)).toEqual([]);

    const ema = computeEmaSeries(candles, 9);
    expect(ema).toHaveLength(3);
    // Bar 9 (idx 8): SMA(100..116) = 108
    expect(ema[0].timeSec).toBe(1000 + 8 * 60);
    expect(ema[0].value).toBeCloseTo(108, 6);
    // Bar 10 (idx 9): 108 + 0.2 * (126 - 108) = 111.6
    expect(ema[1].value).toBeCloseTo(111.6, 6);
    // Bar 11 (idx 10): 111.6 + 0.2 * (116 - 111.6) = 112.48
    expect(ema[2].value).toBeCloseTo(112.48, 6);
  });
});

describe('NqReplayEngine — order matching, slippage & commission', () => {
  it('fills long entry on next trade with adverse slippage and TP at target without favourable slippage', () => {
    const stream = makeStream([
      { ms: 0, ticks: 80000 },
      { ms: RTH_START_MS + 1000, ticks: 80000 }, // entry fills at 80001 (1 tick adverse)
      { ms: RTH_START_MS + 2000, ticks: 80025 }, // gaps ABOVE target 80021 -> fills at 80021!
    ]);

    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: baseSettings,
    });

    const res = engine.submitMarketOrder('long', {
      stopOffsetTicks: 10,
      targetOffsetTicks: 20,
    });
    expect(res.valid).toBe(true);

    const step1 = engine.advanceTo(RTH_START_MS + 1000);
    expect(step1.filledEntries).toHaveLength(1);
    expect(engine.position!.entryPriceTicks).toBe(80001);
    expect(engine.position!.stopTicks).toBe(79991);
    expect(engine.position!.targetTicks).toBe(80021);

    const step2 = engine.advanceTo(RTH_START_MS + 2000);
    expect(step2.closedTrades).toHaveLength(1);
    const trade = step2.closedTrades[0];
    expect(trade.exitReason).toBe('target');
    // Filled at target price (80021), NOT the 80025 print!
    expect(trade.exitPriceTicks).toBe(80021);
    // +20 ticks = +$100 gross, minus $5 commission = +$95 net
    expect(trade.grossPnl).toBe(100);
    expect(trade.commission).toBe(5);
    expect(trade.netPnl).toBe(95);
  });

  it('fills stop at triggering trade price with adverse slippage and prioritizes stop if both trigger', () => {
    const stream = makeStream([
      { ms: 0, ticks: 80000 },
      { ms: RTH_START_MS + 1000, ticks: 80000 }, // long entry at 80001
      { ms: RTH_START_MS + 2000, ticks: 79988 }, // crosses stop 79991 -> fills at 79988 - 1 = 79987
    ]);

    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: baseSettings,
    });

    engine.submitMarketOrder('long', { stopOffsetTicks: 10, targetOffsetTicks: 20 });
    engine.advanceTo(RTH_START_MS + 1000);
    const step2 = engine.advanceTo(RTH_START_MS + 2000);

    const trade = step2.closedTrades[0];
    expect(trade.exitReason).toBe('stop');
    expect(trade.exitPriceTicks).toBe(79987);
    expect(trade.grossPnl).toBe((79987 - 80001) * 5); // -14 * 5 = -70
    expect(trade.netPnl).toBe(-75);
  });

  it('checks stop first if a trade would trigger both stop and target', () => {
    const stream = makeStream([
      { ms: 0, ticks: 80000 },
      { ms: RTH_START_MS + 1000, ticks: 80000 },
      { ms: RTH_START_MS + 2000, ticks: 80000 },
    ]);

    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: baseSettings,
    });

    engine.submitMarketOrder('long');
    engine.advanceTo(RTH_START_MS + 1000);
    // Artificially set both stop and target to trigger on trade at 80000
    engine.position!.stopTicks = 80000;
    engine.position!.targetTicks = 80000;

    const step2 = engine.advanceTo(RTH_START_MS + 2000);
    expect(step2.closedTrades[0].exitReason).toBe('stop');
  });

  it('enforces stop/target tick and current-price validation rules', () => {
    expect(validateStopLevel('long', 79999, 80000).valid).toBe(true);
    expect(validateStopLevel('long', 80000, 80000).valid).toBe(false);
    expect(validateStopLevel('short', 80001, 80000).valid).toBe(true);
    expect(validateStopLevel('short', 80000, 80000).valid).toBe(false);

    expect(validateTargetLevel('long', 80001, 80000).valid).toBe(true);
    expect(validateTargetLevel('long', 80000, 80000).valid).toBe(false);
    expect(validateTargetLevel('short', 79999, 80000).valid).toBe(true);
    expect(validateTargetLevel('short', 80000, 80000).valid).toBe(false);
  });

  it('closes open position at last trade before 11:30 with adverse slippage and cancels pending entry', () => {
    const stream = makeStream([
      { ms: 0, ticks: 80000 },
      { ms: RTH_START_MS + 1000, ticks: 80000 }, // short fills at 79999
      { ms: SESSION_END_MS - 500, ticks: 79980 }, // last trade before 11:30
    ]);

    const engine = new NqReplayEngine(stream, {
      runId: 'r1',
      sessionId: 's1',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: baseSettings,
    });

    engine.submitMarketOrder('short');
    engine.advanceTo(RTH_START_MS + 1000);
    const endEvents = engine.runToEnd();

    expect(endEvents.sessionEnded).toBe(true);
    expect(endEvents.closedTrades).toHaveLength(1);
    const tr = endEvents.closedTrades[0];
    expect(tr.exitReason).toBe('session_end');
    // Short exit adverse slippage: 79980 + 1 = 79981
    expect(tr.exitPriceTicks).toBe(79981);
    expect(tr.grossPnl).toBe((79999 - 79981) * 5); // +18 * 5 = +90
    expect(tr.netPnl).toBe(85);
  });

  it('uses ES contract multiplier ($50/pt, $12.50/tick) and 0-tick slippage accurately', () => {
    const stream = makeStream([
      { ms: 0, ticks: 24000 }, // 6000.00
      { ms: RTH_START_MS + 1000, ticks: 24000 }, // long entry at 6000.00 (0 slippage)
      { ms: RTH_START_MS + 2000, ticks: 24020 }, // +5.00 pts (+20 ticks) TP
    ]);

    const engine = new NqReplayEngine(stream, {
      runId: 'r_es',
      sessionId: 's_es',
      startedAtIso: '2026-01-01T00:00:00Z',
      settings: {
        ...baseSettings,
        instrument: 'ES',
        slippageTicks: 0,
        commissionPerSide: 2.5,
      },
    });

    engine.submitMarketOrder('long', { stopOffsetTicks: 12, targetOffsetTicks: 20 });
    engine.advanceTo(RTH_START_MS + 1000);
    expect(engine.position!.entryPriceTicks).toBe(24000);

    const step2 = engine.advanceTo(RTH_START_MS + 2000);
    const trade = step2.closedTrades[0];
    expect(trade.exitReason).toBe('target');
    expect(trade.points).toBe(5);
    // 5 pts * $50/pt = $250 gross - $5 comm = $245 net
    expect(trade.grossPnl).toBe(250);
    expect(trade.netPnl).toBe(245);
  });
});

describe('Analytics & session pool selection', () => {
  it('excludes breakeven trades from win rate, legacy sessions from comparisons, and hidden-IB sessions from IB cutoff comparison', () => {
    const records: StoredSessionRecord[] = [
      {
        runId: '1',
        sessionId: 's1',
        status: 'completed',
        startedAtIso: '2026-12-01T10:00:00Z',
        completedAtIso: '2026-12-01T10:15:00Z',
        settings: { ...baseSettings, timeframe: '1m', ibCutoff: '10:00', showIb: true },
        reveal: {
          id: 's1',
          date: '2026-01-05',
          weekday: 'Monday',
          weekdayIndex: 0,
          instrumentIds: ['1'],
          totalVolume: 1000,
          trades: 100,
          premarketTrades: 20,
          rthTrades: 80,
        },
        trades: [
          {
            id: 't1',
            side: 'long',
            entryTimeMs: RTH_START_MS + 60_000,
            exitTimeMs: RTH_START_MS + 120_000,
            entryPriceTicks: 80000,
            exitPriceTicks: 80001,
            entryRawTicks: 79999,
            exitRawTicks: 80002,
            stopTicksAtExit: null,
            targetTicksAtExit: null,
            exitReason: 'manual',
            grossPnl: 5,
            commission: 5,
            netPnl: 0, // Breakeven: NOT a win!
            points: 0.25,
          },
          {
            id: 't2',
            side: 'long',
            entryTimeMs: RTH_START_MS + 20 * 60_000, // 09:50 -> window 09:45-10:00
            exitTimeMs: RTH_START_MS + 25 * 60_000,
            entryPriceTicks: 80000,
            exitPriceTicks: 80020,
            entryRawTicks: 79999,
            exitRawTicks: 80020,
            stopTicksAtExit: null,
            targetTicksAtExit: 80020,
            exitReason: 'target',
            grossPnl: 100,
            commission: 5,
            netPnl: 95,
            points: 5,
          },
        ],
        netPnl: 95,
        tradeCount: 2,
        winCount: 1,
      },
      {
        runId: '2',
        sessionId: 's2',
        status: 'completed',
        startedAtIso: '2026-12-02T10:00:00Z',
        completedAtIso: '2026-12-02T10:15:00Z',
        settings: { ...baseSettings, timeframe: '5m', ibCutoff: '10:00', showIb: false },
        reveal: {
          id: 's2',
          date: '2026-01-06',
          weekday: 'Tuesday',
          weekdayIndex: 1,
          instrumentIds: ['1'],
          totalVolume: 1000,
          trades: 100,
          premarketTrades: 20,
          rthTrades: 80,
        },
        trades: [],
        netPnl: 0,
        tradeCount: 0,
        winCount: 0,
      },
      {
        runId: '3',
        sessionId: 's3',
        status: 'completed',
        startedAtIso: '2026-12-03T10:00:00Z',
        completedAtIso: '2026-12-03T10:15:00Z',
        settings: null, // Legacy session without setting metadata
        reveal: null,
        trades: [],
        netPnl: 50,
        tradeCount: 0,
        winCount: 0,
      },
    ];

    const summary = computePerformanceSummary(records);
    expect(summary.completedSessions).toBe(3);
    expect(summary.totalTrades).toBe(2);
    expect(summary.winningTrades).toBe(1); // Breakeven not counted
    expect(summary.tradeWinRate).toBe(0.5);
    expect(summary.excludedLegacySessionsCount).toBe(1);
    expect(summary.excludedHiddenIbSessionsCount).toBe(1);

    const tf1m = summary.byTimeframe.find((r) => r.key === '1m')!;
    const tf5m = summary.byTimeframe.find((r) => r.key === '5m')!;
    expect(tf1m.sessionCount).toBe(1);
    expect(tf5m.sessionCount).toBe(1);

    // Only session 1 had showIb=true for 10:00
    const ib1000 = summary.byIbCutoff.find((r) => r.key === '10:00')!;
    expect(ib1000.sessionCount).toBe(1);
  });

  it('compares NQ vs ES side-by-side and filters metrics by instrument', () => {
    const records: StoredSessionRecord[] = [
      {
        runId: 'nq1',
        sessionId: 's_nq',
        status: 'completed',
        startedAtIso: '2026-12-01T10:00:00Z',
        completedAtIso: '2026-12-01T10:15:00Z',
        settings: { ...baseSettings, instrument: 'NQ', slippageTicks: 1 },
        reveal: null,
        trades: [
          {
            id: 't_nq',
            side: 'long',
            entryTimeMs: RTH_START_MS + 60_000,
            exitTimeMs: RTH_START_MS + 120_000,
            entryPriceTicks: 80000,
            exitPriceTicks: 80020,
            entryRawTicks: 79999,
            exitRawTicks: 80020,
            stopTicksAtExit: null,
            targetTicksAtExit: 80020,
            exitReason: 'target',
            grossPnl: 100,
            commission: 5,
            netPnl: 95,
            points: 5,
          },
        ],
        netPnl: 95,
        tradeCount: 1,
        winCount: 1,
      },
      {
        runId: 'es1',
        sessionId: 's_es',
        status: 'completed',
        startedAtIso: '2026-12-02T10:00:00Z',
        completedAtIso: '2026-12-02T10:15:00Z',
        settings: { ...baseSettings, instrument: 'ES', slippageTicks: 0 },
        reveal: null,
        trades: [
          {
            id: 't_es',
            side: 'long',
            entryTimeMs: RTH_START_MS + 60_000,
            exitTimeMs: RTH_START_MS + 120_000,
            entryPriceTicks: 24000,
            exitPriceTicks: 24020,
            entryRawTicks: 24000,
            exitRawTicks: 24020,
            stopTicksAtExit: null,
            targetTicksAtExit: 24020,
            exitReason: 'target',
            grossPnl: 250,
            commission: 5,
            netPnl: 245,
            points: 5,
          },
        ],
        netPnl: 245,
        tradeCount: 1,
        winCount: 1,
      },
    ];

    const all = computePerformanceSummary(records, 'ALL');
    const nqRow = all.byInstrument.find((r) => r.instrument === 'NQ')!;
    const esRow = all.byInstrument.find((r) => r.instrument === 'ES')!;
    expect(nqRow.sessionCount).toBe(1);
    expect(nqRow.avgSessionNetPnl).toBe(95);
    expect(nqRow.avgSlippageTicks).toBe(1);
    expect(esRow.sessionCount).toBe(1);
    expect(esRow.avgSessionNetPnl).toBe(245);
    expect(esRow.avgSlippageTicks).toBe(0);

    const esOnly = computePerformanceSummary(records, 'ES');
    expect(esOnly.completedSessions).toBe(1);
    expect(esOnly.totalNetPnl).toBe(245);
  });

  it('picks unseen sessions until exhausted, then reuses pool', () => {
    const catalog: Catalog = {
      version: 1,
      dataset: 'GLBX.MDP3',
      symbol: 'NQ.v.0',
      timezone: 'America/New_York',
      eligibleCount: 2,
      excludedHolidayCount: 0,
      sessions: [
        { id: 's_a', file: 'a', trades: 1, premarketTrades: 0, rthTrades: 1, bytes: 1 },
        { id: 's_b', file: 'b', trades: 1, premarketTrades: 0, rthTrades: 1, bytes: 1 },
      ],
    };

    const p1 = pickNextSession(catalog, ['s_a']);
    expect(p1.entry.id).toBe('s_b');
    expect(p1.poolExhausted).toBe(false);

    const p2 = pickNextSession(catalog, ['s_a', 's_b'], 's_b');
    expect(p2.entry.id).toBe('s_a');
    expect(p2.poolExhausted).toBe(true);
  });
});
