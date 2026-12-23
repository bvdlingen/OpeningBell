import {
  type Candle,
  type ClosedTrade,
  type DecodedTradeStream,
  type ExitReason,
  type IbLevels,
  type InstrumentCode,
  type OpenPosition,
  type PendingEntry,
  type PriceRangeLevels,
  type ReplaySnapshot,
  RTH_START_MS,
  SESSION_END_MS,
  type SessionSettings,
  type Side,
  SYNTHETIC_BASE_SEC,
  TICK_SIZE,
  type Timeframe,
  getInstrumentSpec,
  ibCutoffToMs,
} from '../types';

export interface OrderValidationResult {
  valid: boolean;
  reason?: string;
}

export interface EngineStepEvents {
  filledEntries: OpenPosition[];
  closedTrades: ClosedTrade[];
  sessionEnded: boolean;
}

export function computeTradePnl(
  side: Side,
  entryPriceTicks: number,
  exitPriceTicks: number,
  commissionPerSide: number,
  instrument: InstrumentCode = 'NQ'
): { points: number; grossPnl: number; commission: number; netPnl: number } {
  const spec = getInstrumentSpec(instrument);
  const diffTicks =
    side === 'long'
      ? exitPriceTicks - entryPriceTicks
      : entryPriceTicks - exitPriceTicks;
  const points = diffTicks * spec.tickSize;
  const grossPnl = Math.round(diffTicks * spec.tickValue * 100) / 100;
  const commission = Math.round(commissionPerSide * 2 * 100) / 100;
  const netPnl = Math.round((grossPnl - commission) * 100) / 100;
  return { points, grossPnl, commission, netPnl };
}

export function computeUnrealizedPnl(
  position: OpenPosition,
  currentPriceTicks: number,
  commissionPerSide: number,
  instrument: InstrumentCode = 'NQ'
): { grossPnl: number; netPnl: number; points: number } {
  const res = computeTradePnl(
    position.side,
    position.entryPriceTicks,
    currentPriceTicks,
    commissionPerSide,
    instrument
  );
  return { grossPnl: res.grossPnl, netPnl: res.netPnl, points: res.points };
}

export function validateStopLevel(
  side: Side,
  stopTicks: number,
  currentPriceTicks: number
): OrderValidationResult {
  if (!Number.isInteger(stopTicks)) {
    return { valid: false, reason: 'Stop must be on a 0.25 tick increment.' };
  }
  if (side === 'long' && stopTicks >= currentPriceTicks) {
    return {
      valid: false,
      reason: 'Long stop must be at least 1 tick below current price.',
    };
  }
  if (side === 'short' && stopTicks <= currentPriceTicks) {
    return {
      valid: false,
      reason: 'Short stop must be at least 1 tick above current price.',
    };
  }
  return { valid: true };
}

export function validateTargetLevel(
  side: Side,
  targetTicks: number,
  currentPriceTicks: number
): OrderValidationResult {
  if (!Number.isInteger(targetTicks)) {
    return { valid: false, reason: 'Target must be on a 0.25 tick increment.' };
  }
  if (side === 'long' && targetTicks <= currentPriceTicks) {
    return {
      valid: false,
      reason: 'Long target must be at least 1 tick above current price.',
    };
  }
  if (side === 'short' && targetTicks >= currentPriceTicks) {
    return {
      valid: false,
      reason: 'Short target must be at least 1 tick below current price.',
    };
  }
  return { valid: true };
}

export function clampStopToValid(
  side: Side,
  proposedTicks: number,
  currentPriceTicks: number
): number {
  const rounded = Math.round(proposedTicks);
  if (side === 'long') {
    return Math.min(rounded, currentPriceTicks - 1);
  }
  return Math.max(rounded, currentPriceTicks + 1);
}

export function clampTargetToValid(
  side: Side,
  proposedTicks: number,
  currentPriceTicks: number
): number {
  const rounded = Math.round(proposedTicks);
  if (side === 'long') {
    return Math.max(rounded, currentPriceTicks + 1);
  }
  return Math.min(rounded, currentPriceTicks - 1);
}

/**
 * Aggregates visible 1-minute candles into 5-minute candles in the browser.
 * Preserves chronological order and sums per-candle trade volume.
 */
export function aggregateTo5mCandles(oneMinCandles: Candle[]): Candle[] {
  if (oneMinCandles.length === 0) return [];
  const result: Candle[] = [];
  let current: Candle | null = null;

  for (let i = 0; i < oneMinCandles.length; i++) {
    const c = oneMinCandles[i];
    const bucket5 = Math.floor(c.bucket / 5) * 5;
    if (!current || current.bucket !== bucket5) {
      current = {
        bucket: bucket5,
        timeSec: SYNTHETIC_BASE_SEC + bucket5 * 60,
        openTicks: c.openTicks,
        highTicks: c.highTicks,
        lowTicks: c.lowTicks,
        closeTicks: c.closeTicks,
        volume: c.volume,
        vwapPrice: c.vwapPrice,
      };
      result.push(current);
    } else {
      if (c.highTicks > current.highTicks) current.highTicks = c.highTicks;
      if (c.lowTicks < current.lowTicks) current.lowTicks = c.lowTicks;
      current.closeTicks = c.closeTicks;
      current.volume += c.volume;
      current.vwapPrice = c.vwapPrice;
    }
  }
  return result;
}

export function getCandlesForTimeframe(
  oneMinCandles: Candle[],
  timeframe: Timeframe
): Candle[] {
  return timeframe === '5m' ? aggregateTo5mCandles(oneMinCandles) : oneMinCandles;
}

/**
 * Computes a standard Exponential Moving Average (TradingView-compatible:
 * seeded with the SMA of the first `period` closes, then alpha = 2 / (period + 1)).
 */
export function computeEmaSeries(
  candles: Candle[],
  period = 9
): Array<{ timeSec: number; value: number }> {
  if (period <= 0 || candles.length < period) return [];

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += candles[i].closeTicks * TICK_SIZE;
  }
  let ema = sum / period;
  const alpha = 2 / (period + 1);

  const result: Array<{ timeSec: number; value: number }> = [
    { timeSec: candles[period - 1].timeSec, value: ema },
  ];

  for (let i = period; i < candles.length; i++) {
    const closePrice = candles[i].closeTicks * TICK_SIZE;
    ema = ema + alpha * (closePrice - ema);
    result.push({ timeSec: candles[i].timeSec, value: ema });
  }

  return result;
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Deterministic client-side trade replay & execution simulator.
 * Processes every underlying historical trade print in strict chronological order,
 * independent of chart timeframe or playback speed.
 */
export class NqReplayEngine {
  readonly runId: string;
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly settings: SessionSettings;
  readonly stream: DecodedTradeStream;

  clockMs: number;
  cursorIndex: number;
  lastPriceTicks: number;
  lastTradeMs: number;
  ended: boolean;

  pendingEntry: PendingEntry | null;
  position: OpenPosition | null;
  trades: ClosedTrade[];

  // Incremental 1-minute candle array (buckets 0..179)
  private oneMinCandles: Candle[] = [];
  private lastBucket = -1;

  // Incremental IB tracker over [09:30, ibCutoff)
  private readonly ibCutoffMs: number;
  private ibHighTicks: number | null = null;
  private ibLowTicks: number | null = null;

  // Incremental Pre-Market High/Low over [08:30, 09:30)
  private pmHighTicks: number | null = null;
  private pmLowTicks: number | null = null;

  // Incremental exact RTH Session VWAP starting at 09:30
  private vwapTickVolumeSum = 0;
  private vwapVolumeSum = 0;

  constructor(
    stream: DecodedTradeStream,
    params: {
      runId: string;
      sessionId: string;
      startedAtIso: string;
      settings: SessionSettings;
      resumeFrom?: ReplaySnapshot;
    }
  ) {
    this.stream = stream;
    this.runId = params.runId;
    this.sessionId = params.sessionId;
    this.startedAtIso = params.startedAtIso;
    this.settings = { ...params.settings };
    this.ibCutoffMs = ibCutoffToMs(this.settings.ibCutoff);

    this.clockMs = RTH_START_MS;
    this.cursorIndex = 0;
    this.lastPriceTicks = stream.firstPriceTicks;
    this.lastTradeMs = stream.tradeCount > 0 ? stream.tsMs[0] : 0;
    this.ended = false;
    this.pendingEntry = null;
    this.position = null;
    this.trades = [];

    if (params.resumeFrom) {
      // Rebuild candles & IB cleanly up to resumeFrom.cursorIndex without re-running orders
      const targetCursor = Math.min(params.resumeFrom.cursorIndex, stream.tradeCount);
      for (let i = 0; i < targetCursor; i++) {
        this.ingestTradeVisuals(i);
      }
      this.cursorIndex = targetCursor;
      this.clockMs = params.resumeFrom.clockMs;
      this.lastPriceTicks = params.resumeFrom.lastPriceTicks;
      this.lastTradeMs = params.resumeFrom.lastTradeMs;
      this.pendingEntry = params.resumeFrom.pendingEntry
        ? { ...params.resumeFrom.pendingEntry }
        : null;
      this.position = params.resumeFrom.position
        ? { ...params.resumeFrom.position }
        : null;
      this.trades = params.resumeFrom.trades.map((t) => ({ ...t }));
      this.ended = this.clockMs >= SESSION_END_MS;
    } else {
      // Load pre-market context [08:30, 09:30) immediately; session starts paused at 09:30
      this.ingestPremarket();
    }
  }

  private ingestPremarket(): void {
    const { tradeCount, tsMs } = this.stream;
    while (this.cursorIndex < tradeCount && tsMs[this.cursorIndex] < RTH_START_MS) {
      this.ingestTradeVisuals(this.cursorIndex);
      this.cursorIndex++;
    }
    this.clockMs = RTH_START_MS;
  }

  private ingestTradeVisuals(index: number): void {
    const ms = this.stream.tsMs[index];
    const ticks = this.stream.priceTicks[index];
    const sz = this.stream.size[index];

    this.lastPriceTicks = ticks;
    this.lastTradeMs = ms;

    // Track Pre-Market high/low over [08:30, 09:30)
    if (ms < RTH_START_MS) {
      if (this.pmHighTicks === null || ticks > this.pmHighTicks) {
        this.pmHighTicks = ticks;
      }
      if (this.pmLowTicks === null || ticks < this.pmLowTicks) {
        this.pmLowTicks = ticks;
      }
    } else {
      // Exact cumulative RTH Session VWAP starting at 09:30
      this.vwapTickVolumeSum += ticks * sz;
      this.vwapVolumeSum += sz;
    }

    const currentVwap =
      ms >= RTH_START_MS && this.vwapVolumeSum > 0
        ? (this.vwapTickVolumeSum / this.vwapVolumeSum) * TICK_SIZE
        : null;

    // Update 1-minute candles
    const bucket = Math.floor(ms / 60_000);
    if (bucket !== this.lastBucket) {
      this.oneMinCandles.push({
        bucket,
        timeSec: SYNTHETIC_BASE_SEC + bucket * 60,
        openTicks: ticks,
        highTicks: ticks,
        lowTicks: ticks,
        closeTicks: ticks,
        volume: sz,
        vwapPrice: currentVwap,
      });
      this.lastBucket = bucket;
    } else {
      const c = this.oneMinCandles[this.oneMinCandles.length - 1];
      if (ticks > c.highTicks) c.highTicks = ticks;
      if (ticks < c.lowTicks) c.lowTicks = ticks;
      c.closeTicks = ticks;
      c.volume += sz;
      c.vwapPrice = currentVwap;
    }

    // Track IB high/low strictly over [09:30, ibCutoff)
    if (ms >= RTH_START_MS && ms < this.ibCutoffMs) {
      if (this.ibHighTicks === null || ticks > this.ibHighTicks) {
        this.ibHighTicks = ticks;
      }
      if (this.ibLowTicks === null || ticks < this.ibLowTicks) {
        this.ibLowTicks = ticks;
      }
    }
  }

  /**
   * Advance replay clock to `targetClockMs` (clamped to SESSION_END_MS).
   * Processes every trade print with tsMs <= targetClockMs (and < SESSION_END_MS).
   */
  advanceTo(targetClockMs: number): EngineStepEvents {
    const events: EngineStepEvents = {
      filledEntries: [],
      closedTrades: [],
      sessionEnded: false,
    };

    if (this.ended) return events;

    const clampedTarget = Math.min(Math.max(targetClockMs, this.clockMs), SESSION_END_MS);
    const { tradeCount, tsMs, priceTicks } = this.stream;

    while (this.cursorIndex < tradeCount) {
      const tradeMs = tsMs[this.cursorIndex];
      // Trades >= 11:30 are strictly excluded
      if (tradeMs >= SESSION_END_MS) break;
      // Stop once trade timestamp exceeds current replay clock
      if (tradeMs > clampedTarget) break;

      const tradeTicks = priceTicks[this.cursorIndex];
      this.ingestTradeVisuals(this.cursorIndex);
      this.cursorIndex++;

      // Process simulated order lifecycle on this trade print
      if (this.position) {
        const closed = this.evaluatePositionOnTrade(this.position, tradeTicks, tradeMs);
        if (closed) {
          this.trades.push(closed);
          events.closedTrades.push(closed);
          this.position = null;
        }
      } else if (this.pendingEntry) {
        const opened = this.fillPendingEntryOnTrade(this.pendingEntry, tradeTicks, tradeMs);
        this.position = opened;
        this.pendingEntry = null;
        events.filledEntries.push(opened);
      }
    }

    this.clockMs = clampedTarget;

    if (this.clockMs >= SESSION_END_MS && !this.ended) {
      this.finalizeAtSessionEnd(events);
    }

    return events;
  }

  /**
   * Step forward by `deltaMs` of simulated clock time.
   */
  step(deltaMs: number): EngineStepEvents {
    return this.advanceTo(this.clockMs + deltaMs);
  }

  /**
   * Fast-forward directly to 11:30 end of session, processing all trades faithfully.
   */
  runToEnd(): EngineStepEvents {
    return this.advanceTo(SESSION_END_MS);
  }

  private fillPendingEntryOnTrade(
    pending: PendingEntry,
    tradeTicks: number,
    tradeMs: number
  ): OpenPosition {
    const slip = this.settings.slippageTicks;
    const fillTicks =
      pending.side === 'long' ? tradeTicks + slip : tradeTicks - slip;

    let stopTicks: number | null = null;
    if (pending.stopOffsetTicks !== null && pending.stopOffsetTicks > 0) {
      stopTicks =
        pending.side === 'long'
          ? fillTicks - pending.stopOffsetTicks
          : fillTicks + pending.stopOffsetTicks;
      // Guarantee stop is still strictly valid relative to current print
      if (!validateStopLevel(pending.side, stopTicks, tradeTicks).valid) {
        stopTicks = clampStopToValid(pending.side, stopTicks, tradeTicks);
      }
    } else if (pending.stopPriceTicks !== null) {
      stopTicks = validateStopLevel(pending.side, pending.stopPriceTicks, tradeTicks).valid
        ? pending.stopPriceTicks
        : clampStopToValid(pending.side, pending.stopPriceTicks, tradeTicks);
    }

    let targetTicks: number | null = null;
    if (pending.targetOffsetTicks !== null && pending.targetOffsetTicks > 0) {
      targetTicks =
        pending.side === 'long'
          ? fillTicks + pending.targetOffsetTicks
          : fillTicks - pending.targetOffsetTicks;
      if (!validateTargetLevel(pending.side, targetTicks, tradeTicks).valid) {
        targetTicks = clampTargetToValid(pending.side, targetTicks, tradeTicks);
      }
    } else if (pending.targetPriceTicks !== null) {
      targetTicks = validateTargetLevel(pending.side, pending.targetPriceTicks, tradeTicks).valid
        ? pending.targetPriceTicks
        : clampTargetToValid(pending.side, pending.targetPriceTicks, tradeTicks);
    }

    return {
      id: makeId('pos'),
      side: pending.side,
      entryTimeMs: tradeMs,
      entryPriceTicks: fillTicks,
      entryRawTicks: tradeTicks,
      stopTicks,
      targetTicks,
      pendingExit: false,
    };
  }

  private evaluatePositionOnTrade(
    pos: OpenPosition,
    tradeTicks: number,
    tradeMs: number
  ): ClosedTrade | null {
    const slip = this.settings.slippageTicks;

    // Manual exit fills on the next trade with adverse slippage
    if (pos.pendingExit) {
      const exitPriceTicks =
        pos.side === 'long' ? tradeTicks - slip : tradeTicks + slip;
      return this.buildClosedTrade(pos, tradeMs, exitPriceTicks, tradeTicks, 'manual');
    }

    // Check STOP first (if one trade triggers both stop and target, stop wins)
    if (pos.stopTicks !== null) {
      const stopTriggered =
        pos.side === 'long'
          ? tradeTicks <= pos.stopTicks
          : tradeTicks >= pos.stopTicks;
      if (stopTriggered) {
        // Stop fills at that trade price with adverse slippage
        const exitPriceTicks =
          pos.side === 'long' ? tradeTicks - slip : tradeTicks + slip;
        return this.buildClosedTrade(pos, tradeMs, exitPriceTicks, tradeTicks, 'stop');
      }
    }

    // Check TAKE-PROFIT (fills at target price without favourable slippage)
    if (pos.targetTicks !== null) {
      const targetTriggered =
        pos.side === 'long'
          ? tradeTicks >= pos.targetTicks
          : tradeTicks <= pos.targetTicks;
      if (targetTriggered) {
        return this.buildClosedTrade(
          pos,
          tradeMs,
          pos.targetTicks,
          tradeTicks,
          'target'
        );
      }
    }

    return null;
  }

  private finalizeAtSessionEnd(events: EngineStepEvents): void {
    // Cancel any pending entry at 11:30
    this.pendingEntry = null;

    // Close open position using the last available trade before 11:30 with adverse slippage
    if (this.position) {
      const slip = this.settings.slippageTicks;
      const exitPriceTicks =
        this.position.side === 'long'
          ? this.lastPriceTicks - slip
          : this.lastPriceTicks + slip;
      const closed = this.buildClosedTrade(
        this.position,
        this.lastTradeMs,
        exitPriceTicks,
        this.lastPriceTicks,
        'session_end'
      );
      this.trades.push(closed);
      events.closedTrades.push(closed);
      this.position = null;
    }

    this.ended = true;
    events.sessionEnded = true;
  }

  private buildClosedTrade(
    pos: OpenPosition,
    exitTimeMs: number,
    exitPriceTicks: number,
    exitRawTicks: number,
    exitReason: ExitReason
  ): ClosedTrade {
    const { points, grossPnl, commission, netPnl } = computeTradePnl(
      pos.side,
      pos.entryPriceTicks,
      exitPriceTicks,
      this.settings.commissionPerSide,
      this.settings.instrument ?? 'NQ'
    );
    return {
      id: makeId('trd'),
      side: pos.side,
      entryTimeMs: pos.entryTimeMs,
      exitTimeMs,
      entryPriceTicks: pos.entryPriceTicks,
      exitPriceTicks,
      entryRawTicks: pos.entryRawTicks,
      exitRawTicks,
      stopTicksAtExit: pos.stopTicks,
      targetTicksAtExit: pos.targetTicks,
      exitReason,
      grossPnl,
      commission,
      netPnl,
      points,
    };
  }

  /**
   * Submit a market entry order for 1 NQ contract. Fills on next trade print.
   */
  submitMarketOrder(
    side: Side,
    bracket?: {
      stopOffsetTicks?: number | null;
      targetOffsetTicks?: number | null;
      stopPriceTicks?: number | null;
      targetPriceTicks?: number | null;
    }
  ): OrderValidationResult {
    if (this.ended) {
      return { valid: false, reason: 'Session has ended.' };
    }
    if (this.position) {
      return { valid: false, reason: 'Already in a position (1 contract max).' };
    }
    if (this.pendingEntry) {
      return { valid: false, reason: 'An entry order is already pending.' };
    }

    const stopPriceTicks = bracket?.stopPriceTicks ?? null;
    const targetPriceTicks = bracket?.targetPriceTicks ?? null;
    const stopOffsetTicks = bracket?.stopOffsetTicks ?? null;
    const targetOffsetTicks = bracket?.targetOffsetTicks ?? null;

    if (stopPriceTicks !== null) {
      const check = validateStopLevel(side, stopPriceTicks, this.lastPriceTicks);
      if (!check.valid) return check;
    }
    if (targetPriceTicks !== null) {
      const check = validateTargetLevel(side, targetPriceTicks, this.lastPriceTicks);
      if (!check.valid) return check;
    }
    if (stopOffsetTicks !== null && (!Number.isInteger(stopOffsetTicks) || stopOffsetTicks <= 0)) {
      return { valid: false, reason: 'Stop offset must be at least 1 tick.' };
    }
    if (
      targetOffsetTicks !== null &&
      (!Number.isInteger(targetOffsetTicks) || targetOffsetTicks <= 0)
    ) {
      return { valid: false, reason: 'Target offset must be at least 1 tick.' };
    }

    this.pendingEntry = {
      side,
      submittedAtMs: this.clockMs,
      stopOffsetTicks,
      targetOffsetTicks,
      stopPriceTicks,
      targetPriceTicks,
    };
    return { valid: true };
  }

  cancelPendingEntry(): void {
    this.pendingEntry = null;
  }

  flattenPosition(): OrderValidationResult {
    if (this.ended) {
      return { valid: false, reason: 'Session has ended.' };
    }
    if (!this.position) {
      return { valid: false, reason: 'No open position to flatten.' };
    }
    this.position.pendingExit = true;
    return { valid: true };
  }

  updateStopLoss(newStopTicks: number | null): OrderValidationResult {
    if (this.ended || !this.position) {
      return { valid: false, reason: 'No active position.' };
    }
    if (newStopTicks === null) {
      this.position.stopTicks = null;
      return { valid: true };
    }
    const check = validateStopLevel(this.position.side, newStopTicks, this.lastPriceTicks);
    if (!check.valid) return check;
    this.position.stopTicks = newStopTicks;
    return { valid: true };
  }

  updateTakeProfit(newTargetTicks: number | null): OrderValidationResult {
    if (this.ended || !this.position) {
      return { valid: false, reason: 'No active position.' };
    }
    if (newTargetTicks === null) {
      this.position.targetTicks = null;
      return { valid: true };
    }
    const check = validateTargetLevel(
      this.position.side,
      newTargetTicks,
      this.lastPriceTicks
    );
    if (!check.valid) return check;
    this.position.targetTicks = newTargetTicks;
    return { valid: true };
  }

  getOneMinCandles(): Candle[] {
    return this.oneMinCandles;
  }

  getDisplayCandles(overrideTimeframe?: Timeframe): Candle[] {
    const tf = overrideTimeframe ?? this.settings.timeframe;
    return getCandlesForTimeframe(this.oneMinCandles, tf);
  }

  /**
   * Returns IB levels ONLY if replay has reached the configured cutoff
   * and IB data exists. Caller checks `settings.showIb` for visibility.
   */
  getVisibleIbLevels(): IbLevels | null {
    if (!this.settings.showIb) return null;
    if (this.clockMs < this.ibCutoffMs) return null;
    if (this.ibHighTicks === null || this.ibLowTicks === null) return null;
    return {
      highTicks: this.ibHighTicks,
      lowTicks: this.ibLowTicks,
      cutoff: this.settings.ibCutoff,
      cutoffMs: this.ibCutoffMs,
    };
  }

  getPremarketLevels(): PriceRangeLevels | null {
    if (this.pmHighTicks === null || this.pmLowTicks === null) return null;
    return {
      highTicks: this.pmHighTicks,
      lowTicks: this.pmLowTicks,
    };
  }

  getPrevDayLevels(): PriceRangeLevels | null {
    if (
      this.stream.prevDayHighTicks === null ||
      this.stream.prevDayLowTicks === null
    ) {
      return null;
    }
    return {
      highTicks: this.stream.prevDayHighTicks,
      lowTicks: this.stream.prevDayLowTicks,
    };
  }

  getCurrentVwap(): number | null {
    if (this.vwapVolumeSum === 0) return null;
    return (this.vwapTickVolumeSum / this.vwapVolumeSum) * TICK_SIZE;
  }

  getRealizedPnl(): number {
    let sum = 0;
    for (const t of this.trades) sum += t.netPnl;
    return Math.round(sum * 100) / 100;
  }

  getUnrealizedPnl(): number {
    if (!this.position) return 0;
    return computeUnrealizedPnl(
      this.position,
      this.lastPriceTicks,
      this.settings.commissionPerSide,
      this.settings.instrument ?? 'NQ'
    ).netPnl;
  }

  getTotalEquityPnl(): number {
    return Math.round((this.getRealizedPnl() + this.getUnrealizedPnl()) * 100) / 100;
  }

  toSnapshot(): ReplaySnapshot {
    return {
      runId: this.runId,
      sessionId: this.sessionId,
      startedAtIso: this.startedAtIso,
      settings: { ...this.settings },
      clockMs: this.clockMs,
      cursorIndex: this.cursorIndex,
      lastPriceTicks: this.lastPriceTicks,
      lastTradeMs: this.lastTradeMs,
      pendingEntry: this.pendingEntry ? { ...this.pendingEntry } : null,
      position: this.position ? { ...this.position } : null,
      trades: this.trades.map((t) => ({ ...t })),
    };
  }
}
