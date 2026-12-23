import React, { useState, useEffect } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  ShieldAlert,
  Target,
  X,
} from 'lucide-react';
import {
  type ClosedTrade,
  type OpenPosition,
  type PendingEntry,
  type SessionSettings,
  type Side,
  TICKS_PER_POINT,
  TICK_SIZE,
  formatClockMs,
  formatCurrency,
  formatPriceFromTicks,
  getInstrumentSpec,
  priceToTicks,
} from '../types';
import {
  computeTradePnl,
  computeUnrealizedPnl,
  validateStopLevel,
  validateTargetLevel,
} from '../engine/replayEngine';

interface TradingPanelProps {
  settings: SessionSettings;
  lastPriceTicks: number;
  pendingEntry: PendingEntry | null;
  position: OpenPosition | null;
  trades: ClosedTrade[];
  realizedPnl: number;
  unrealizedPnl: number;
  ended: boolean;
  isPlaying: boolean;
  onSubmitOrder: (
    side: Side,
    bracket: {
      stopOffsetTicks?: number | null;
      targetOffsetTicks?: number | null;
      stopPriceTicks?: number | null;
      targetPriceTicks?: number | null;
    }
  ) => { valid: boolean; reason?: string };
  onCancelPending: () => void;
  onFlatten: () => void;
  onUpdateStop: (newStopTicks: number | null) => { valid: boolean; reason?: string };
  onUpdateTarget: (newTargetTicks: number | null) => { valid: boolean; reason?: string };
}

type BracketMode = 'points' | 'price';

export const TradingPanel: React.FC<TradingPanelProps> = ({
  settings,
  lastPriceTicks,
  pendingEntry,
  position,
  trades,
  realizedPnl,
  unrealizedPnl,
  ended,
  isPlaying,
  onSubmitOrder,
  onCancelPending,
  onFlatten,
  onUpdateStop,
  onUpdateTarget,
}) => {
  const spec = getInstrumentSpec(settings.instrument);
  const [bracketMode, setBracketMode] = useState<BracketMode>('points');
  const [stopPointsInput, setStopPointsInput] = useState<string>(spec.defaultStopPoints);
  const [targetPointsInput, setTargetPointsInput] = useState<string>(
    spec.defaultTargetPoints
  );
  const [stopPriceInput, setStopPriceInput] = useState<string>('');
  const [targetPriceInput, setTargetPriceInput] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Reset default bracket offsets when switching instruments
  useEffect(() => {
    setStopPointsInput(spec.defaultStopPoints);
    setTargetPointsInput(spec.defaultTargetPoints);
    setStopPriceInput('');
    setTargetPriceInput('');
  }, [spec.code, spec.defaultStopPoints, spec.defaultTargetPoints]);

  // Position editor inputs
  const [editStopStr, setEditStopStr] = useState<string>('');
  const [editTargetStr, setEditTargetStr] = useState<string>('');

  useEffect(() => {
    if (position) {
      setEditStopStr(
        position.stopTicks !== null ? formatPriceFromTicks(position.stopTicks) : ''
      );
      setEditTargetStr(
        position.targetTicks !== null ? formatPriceFromTicks(position.targetTicks) : ''
      );
    }
  }, [position?.id, position?.stopTicks, position?.targetTicks]);

  const clearErrorSoon = (msg: string) => {
    setErrorMsg(msg);
    window.setTimeout(() => {
      setErrorMsg((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const handleEntry = (side: Side) => {
    setErrorMsg(null);
    if (bracketMode === 'points') {
      const slPts = stopPointsInput.trim() === '' ? null : Number(stopPointsInput);
      const tpPts = targetPointsInput.trim() === '' ? null : Number(targetPointsInput);
      if (slPts !== null && (!Number.isFinite(slPts) || slPts <= 0)) {
        clearErrorSoon('Stop-loss offset must be a positive number of points.');
        return;
      }
      if (tpPts !== null && (!Number.isFinite(tpPts) || tpPts <= 0)) {
        clearErrorSoon('Take-profit offset must be a positive number of points.');
        return;
      }
      const stopOffsetTicks =
        slPts !== null ? Math.round(slPts * TICKS_PER_POINT) : null;
      const targetOffsetTicks =
        tpPts !== null ? Math.round(tpPts * TICKS_PER_POINT) : null;
      const res = onSubmitOrder(side, { stopOffsetTicks, targetOffsetTicks });
      if (!res.valid && res.reason) clearErrorSoon(res.reason);
    } else {
      const slVal = stopPriceInput.trim() === '' ? null : Number(stopPriceInput);
      const tpVal = targetPriceInput.trim() === '' ? null : Number(targetPriceInput);
      if (slVal !== null && (!Number.isFinite(slVal) || Math.round(slVal * 4) / 4 !== slVal)) {
        clearErrorSoon('Stop-loss price must be on a 0.25 tick increment.');
        return;
      }
      if (tpVal !== null && (!Number.isFinite(tpVal) || Math.round(tpVal * 4) / 4 !== tpVal)) {
        clearErrorSoon('Take-profit price must be on a 0.25 tick increment.');
        return;
      }
      const stopPriceTicks = slVal !== null ? priceToTicks(slVal) : null;
      const targetPriceTicks = tpVal !== null ? priceToTicks(tpVal) : null;
      const res = onSubmitOrder(side, { stopPriceTicks, targetPriceTicks });
      if (!res.valid && res.reason) clearErrorSoon(res.reason);
    }
  };

  const applyStopEdit = () => {
    if (!position) return;
    if (editStopStr.trim() === '') {
      onUpdateStop(null);
      return;
    }
    const val = Number(editStopStr);
    if (!Number.isFinite(val)) {
      clearErrorSoon('Invalid stop price.');
      return;
    }
    const ticks = priceToTicks(val);
    if (Math.abs(ticks * TICK_SIZE - val) > 1e-6) {
      clearErrorSoon('Stop price must be in 0.25 point increments.');
      return;
    }
    const res = onUpdateStop(ticks);
    if (!res.valid && res.reason) clearErrorSoon(res.reason);
  };

  const applyTargetEdit = () => {
    if (!position) return;
    if (editTargetStr.trim() === '') {
      onUpdateTarget(null);
      return;
    }
    const val = Number(editTargetStr);
    if (!Number.isFinite(val)) {
      clearErrorSoon('Invalid target price.');
      return;
    }
    const ticks = priceToTicks(val);
    if (Math.abs(ticks * TICK_SIZE - val) > 1e-6) {
      clearErrorSoon('Target price must be in 0.25 point increments.');
      return;
    }
    const res = onUpdateTarget(ticks);
    if (!res.valid && res.reason) clearErrorSoon(res.reason);
  };

  const moveStopToBreakeven = () => {
    if (!position) return;
    const check = validateStopLevel(position.side, position.entryPriceTicks, lastPriceTicks);
    if (!check.valid) {
      clearErrorSoon('Price must be past entry to move stop to breakeven.');
      return;
    }
    onUpdateStop(position.entryPriceTicks);
  };

  const nudgeLevel = (type: 'stop' | 'target', deltaTicks: number) => {
    if (!position) return;
    const current = type === 'stop' ? position.stopTicks : position.targetTicks;
    const base =
      current ??
      (type === 'stop'
        ? position.side === 'long'
          ? lastPriceTicks - 40
          : lastPriceTicks + 40
        : position.side === 'long'
          ? lastPriceTicks + 80
          : lastPriceTicks - 80);
    const next = base + deltaTicks;
    const res =
      type === 'stop' ? onUpdateStop(next) : onUpdateTarget(next);
    if (!res.valid && res.reason) clearErrorSoon(res.reason);
  };

  const totalNetPnl = Math.round((realizedPnl + unrealizedPnl) * 100) / 100;
  const posUnrealized = position
    ? computeUnrealizedPnl(
        position,
        lastPriceTicks,
        settings.commissionPerSide,
        spec.code
      )
    : null;

  const stopPreviewRisk =
    bracketMode === 'points' && Number(stopPointsInput) > 0
      ? Number(stopPointsInput) * spec.pointValue + settings.commissionPerSide * 2
      : null;
  const targetPreviewReward =
    bracketMode === 'points' && Number(targetPointsInput) > 0
      ? Number(targetPointsInput) * spec.pointValue - settings.commissionPerSide * 2
      : null;

  const canMoveToBe =
    position !== null &&
    validateStopLevel(position.side, position.entryPriceTicks, lastPriceTicks).valid;

  const canSetDefaultTarget =
    position !== null &&
    validateTargetLevel(
      position.side,
      position.side === 'long' ? lastPriceTicks + 40 : lastPriceTicks - 40,
      lastPriceTicks
    ).valid;

  return (
    <aside className="flex flex-col w-full lg:w-[336px] shrink-0 gap-3 h-full">
      {/* Live Market & Session P&L Card */}
      <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-3.5">
        <div className="flex items-baseline justify-between mb-3">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              {spec.code} Last Trade
            </div>
            <div className="text-2xl font-bold font-mono-num text-white tracking-tight">
              {formatPriceFromTicks(lastPriceTicks)}
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              Session Net P&amp;L
            </div>
            <div
              className={`text-xl font-bold font-mono-num ${
                totalNetPnl > 0
                  ? 'text-emerald-400'
                  : totalNetPnl < 0
                    ? 'text-rose-400'
                    : 'text-slate-200'
              }`}
            >
              {formatCurrency(totalNetPnl)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-slate-800/80 text-xs">
          <div className="flex justify-between">
            <span className="text-slate-400">Realized</span>
            <span
              className={`font-mono-num font-medium ${
                realizedPnl > 0
                  ? 'text-emerald-400'
                  : realizedPnl < 0
                    ? 'text-rose-400'
                    : 'text-slate-300'
              }`}
            >
              {formatCurrency(realizedPnl)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">Unrealized</span>
            <span
              className={`font-mono-num font-medium ${
                unrealizedPnl > 0
                  ? 'text-emerald-400'
                  : unrealizedPnl < 0
                    ? 'text-rose-400'
                    : 'text-slate-300'
              }`}
            >
              {formatCurrency(unrealizedPnl)}
            </span>
          </div>
        </div>
      </div>

      {/* Error Toast */}
      {errorMsg && (
        <div className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            onClick={() => setErrorMsg(null)}
            className="text-rose-300 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Order Ticket OR Active Position */}
      {position ? (
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-3.5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${
                  position.side === 'long'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                }`}
              >
                {position.side === 'long' ? (
                  <ArrowUpRight className="w-3.5 h-3.5" />
                ) : (
                  <ArrowDownRight className="w-3.5 h-3.5" />
                )}
                {position.side} 1 {spec.code}
              </span>
              <span className="text-xs font-mono-num text-slate-400">
                @ {formatPriceFromTicks(position.entryPriceTicks)}
              </span>
            </div>
            <span className="text-[11px] font-mono-num text-slate-500">
              {formatClockMs(position.entryTimeMs, true)}
            </span>
          </div>

          {posUnrealized && (
            <div className="flex items-center justify-between rounded-lg bg-[#0b0e14] px-3 py-2 border border-slate-800/80">
              <span className="text-xs text-slate-400">Open Net P&amp;L</span>
              <div className="text-right font-mono-num">
                <span
                  className={`text-sm font-bold ${
                    posUnrealized.netPnl > 0
                      ? 'text-emerald-400'
                      : posUnrealized.netPnl < 0
                        ? 'text-rose-400'
                        : 'text-slate-200'
                  }`}
                >
                  {formatCurrency(posUnrealized.netPnl)}
                </span>
                <span className="ml-2 text-xs text-slate-400">
                  ({posUnrealized.points >= 0 ? '+' : ''}
                  {posUnrealized.points.toFixed(2)} pts)
                </span>
              </div>
            </div>
          )}

          {/* Stop Loss Control */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1 font-medium text-rose-400">
                <ShieldAlert className="w-3.5 h-3.5" />
                Stop Loss
              </span>
              {position.stopTicks !== null && (
                <span className="font-mono-num text-[11px] text-rose-300/90">
                  {formatCurrency(
                    computeTradePnl(
                      position.side,
                      position.entryPriceTicks,
                      position.stopTicks,
                      settings.commissionPerSide,
                      spec.code
                    ).netPnl
                  )}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="0.25"
                value={editStopStr}
                onChange={(e) => setEditStopStr(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && applyStopEdit()}
                placeholder="None"
                disabled={ended}
                className="w-full rounded-lg bg-[#0b0e14] border border-slate-700/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-100 focus:border-rose-500 focus:outline-none"
              />
              <button
                onClick={applyStopEdit}
                disabled={ended}
                className="rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
              >
                Set
              </button>
              {position.stopTicks !== null && (
                <button
                  onClick={() => onUpdateStop(null)}
                  disabled={ended}
                  title="Remove Stop Loss"
                  className="rounded-lg bg-slate-800/80 hover:bg-slate-700 p-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => nudgeLevel('stop', -4)}
                disabled={ended}
                className="flex-1 rounded bg-slate-800/70 hover:bg-slate-700 py-1 text-[11px] font-mono-num text-slate-300 cursor-pointer"
              >
                -1 pt
              </button>
              <button
                onClick={() => nudgeLevel('stop', 4)}
                disabled={ended}
                className="flex-1 rounded bg-slate-800/70 hover:bg-slate-700 py-1 text-[11px] font-mono-num text-slate-300 cursor-pointer"
              >
                +1 pt
              </button>
              <button
                onClick={moveStopToBreakeven}
                disabled={ended || !canMoveToBe}
                className="flex-1 rounded bg-sky-500/15 hover:bg-sky-500/25 disabled:opacity-40 py-1 text-[11px] font-medium text-sky-300 border border-sky-500/25 cursor-pointer disabled:cursor-not-allowed"
              >
                Move BE
              </button>
            </div>
          </div>

          {/* Take Profit Control */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1 font-medium text-emerald-400">
                <Target className="w-3.5 h-3.5" />
                Take Profit
              </span>
              {position.targetTicks !== null && (
                <span className="font-mono-num text-[11px] text-emerald-300/90">
                  {formatCurrency(
                    computeTradePnl(
                      position.side,
                      position.entryPriceTicks,
                      position.targetTicks,
                      settings.commissionPerSide,
                      spec.code
                    ).netPnl
                  )}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                step="0.25"
                value={editTargetStr}
                onChange={(e) => setEditTargetStr(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && applyTargetEdit()}
                placeholder="None"
                disabled={ended}
                className="w-full rounded-lg bg-[#0b0e14] border border-slate-700/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <button
                onClick={applyTargetEdit}
                disabled={ended}
                className="rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
              >
                Set
              </button>
              {position.targetTicks !== null && (
                <button
                  onClick={() => onUpdateTarget(null)}
                  disabled={ended}
                  title="Remove Take Profit"
                  className="rounded-lg bg-slate-800/80 hover:bg-slate-700 p-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => nudgeLevel('target', -4)}
                disabled={ended}
                className="flex-1 rounded bg-slate-800/70 hover:bg-slate-700 py-1 text-[11px] font-mono-num text-slate-300 cursor-pointer"
              >
                -1 pt
              </button>
              <button
                onClick={() => nudgeLevel('target', 4)}
                disabled={ended}
                className="flex-1 rounded bg-slate-800/70 hover:bg-slate-700 py-1 text-[11px] font-mono-num text-slate-300 cursor-pointer"
              >
                +1 pt
              </button>
              {position.targetTicks === null && canSetDefaultTarget && (
                <button
                  onClick={() =>
                    onUpdateTarget(
                      position.side === 'long'
                        ? lastPriceTicks + 40
                        : lastPriceTicks - 40
                    )
                  }
                  disabled={ended}
                  className="flex-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 py-1 text-[11px] font-medium text-emerald-300 border border-emerald-500/25 cursor-pointer"
                >
                  +10 pts
                </button>
              )}
            </div>
          </div>

          {/* Flatten Button */}
          <button
            onClick={onFlatten}
            disabled={ended || position.pendingExit}
            className="mt-1 w-full rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-amber-500/40 text-slate-950 font-bold text-sm py-2.5 transition-colors cursor-pointer disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            <Ban className="w-4 h-4" />
            {position.pendingExit
              ? isPlaying
                ? 'Flattening on Next Print...'
                : 'Flatten Queued (Press Play)'
              : 'FLATTEN POSITION'}
          </button>
        </div>
      ) : (
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-3.5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Order Ticket · 1 {spec.code}
            </span>
            <div className="inline-flex rounded-md bg-[#0b0e14] p-0.5 border border-slate-800 text-[11px]">
              <button
                onClick={() => setBracketMode('points')}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  bracketMode === 'points'
                    ? 'bg-slate-700 text-white font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Offset (pts)
              </button>
              <button
                onClick={() => setBracketMode('price')}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  bracketMode === 'price'
                    ? 'bg-slate-700 text-white font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Exact Price
              </button>
            </div>
          </div>

          {bracketMode === 'points' ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-rose-400 mb-1">
                    Stop Loss (pts)
                  </label>
                  <input
                    type="number"
                    min="0.25"
                    step="0.25"
                    value={stopPointsInput}
                    onChange={(e) => setStopPointsInput(e.target.value)}
                    placeholder="None"
                    disabled={ended || pendingEntry !== null}
                    className="w-full rounded-lg bg-[#0b0e14] border border-slate-700/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-100 focus:border-rose-500 focus:outline-none"
                  />
                  {stopPreviewRisk !== null && (
                    <div className="mt-0.5 text-[10px] font-mono-num text-slate-400">
                      Risk ≈ {formatCurrency(-stopPreviewRisk, false)}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] text-emerald-400 mb-1">
                    Take Profit (pts)
                  </label>
                  <input
                    type="number"
                    min="0.25"
                    step="0.25"
                    value={targetPointsInput}
                    onChange={(e) => setTargetPointsInput(e.target.value)}
                    placeholder="None"
                    disabled={ended || pendingEntry !== null}
                    className="w-full rounded-lg bg-[#0b0e14] border border-slate-700/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                  {targetPreviewReward !== null && (
                    <div className="mt-0.5 text-[10px] font-mono-num text-slate-400">
                      Reward ≈ {formatCurrency(targetPreviewReward)}
                    </div>
                  )}
                </div>
              </div>

              {/* Quick Bracket Presets */}
              <div className="flex items-center gap-1 text-[10px]">
                <span className="text-slate-500 mr-0.5">Presets:</span>
                {spec.bracketPresets.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => {
                      setStopPointsInput(p.sl);
                      setTargetPointsInput(p.tp);
                    }}
                    disabled={ended || pendingEntry !== null}
                    className="rounded bg-slate-800/80 hover:bg-slate-700 px-1.5 py-0.5 font-mono-num text-slate-300 transition-colors cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-rose-400 mb-1">
                  Stop Price
                </label>
                <input
                  type="number"
                  step="0.25"
                  value={stopPriceInput}
                  onChange={(e) => setStopPriceInput(e.target.value)}
                  placeholder={formatPriceFromTicks(lastPriceTicks - 60)}
                  disabled={ended || pendingEntry !== null}
                  className="w-full rounded-lg bg-[#0b0e14] border border-slate-700/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-100 focus:border-rose-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-emerald-400 mb-1">
                  Target Price
                </label>
                <input
                  type="number"
                  step="0.25"
                  value={targetPriceInput}
                  onChange={(e) => setTargetPriceInput(e.target.value)}
                  placeholder={formatPriceFromTicks(lastPriceTicks + 120)}
                  disabled={ended || pendingEntry !== null}
                  className="w-full rounded-lg bg-[#0b0e14] border border-slate-700/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          {pendingEntry ? (
            <div className="rounded-lg bg-amber-500/15 border border-amber-500/40 p-2.5 flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase text-amber-300">
                  Pending {pendingEntry.side} Market
                </div>
                <div className="text-[11px] text-amber-200/80">
                  {isPlaying
                    ? 'Fills on next trade print'
                    : 'Press Play to fill on next print'}
                </div>
              </div>
              <button
                onClick={onCancelPending}
                className="rounded-md bg-slate-900/90 hover:bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 border border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                onClick={() => handleEntry('long')}
                disabled={ended}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white font-bold text-sm py-3 transition-colors cursor-pointer disabled:cursor-not-allowed shadow-lg shadow-emerald-950/40"
              >
                BUY MKT
              </button>
              <button
                onClick={() => handleEntry('short')}
                disabled={ended}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:bg-slate-800 disabled:text-slate-500 text-white font-bold text-sm py-3 transition-colors cursor-pointer disabled:cursor-not-allowed shadow-lg shadow-rose-950/40"
              >
                SELL MKT
              </button>
            </div>
          )}

          <div className="text-[10px] text-slate-500 leading-relaxed border-t border-slate-800/70 pt-2">
            1 {spec.code} = ${spec.pointValue}/pt (${spec.tickValue.toFixed(2)}/tick).
            Fill on next print + {settings.slippageTicks}t (
            {formatCurrency(-settings.slippageTicks * spec.tickValue, false)}) adverse
            slippage, ${settings.commissionPerSide.toFixed(2)}/side comm.
          </div>
        </div>
      )}

      {/* Session Closed Trades Log */}
      <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-3.5 flex-1 min-h-[160px] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Session Trades ({trades.length})
          </span>
          {trades.length > 0 && (
            <span className="text-[11px] font-mono-num text-slate-400">
              {trades.filter((t) => t.netPnl > 0).length}W /{' '}
              {trades.filter((t) => t.netPnl <= 0).length}L
            </span>
          )}
        </div>

        {trades.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-500 text-center px-4">
            No closed trades yet in this session.
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
            {[...trades].reverse().map((tr, idx) => (
              <div
                key={tr.id}
                className="rounded-lg bg-[#0b0e14] border border-slate-800/80 px-2.5 py-2 text-xs"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono-num text-slate-500">
                      #{trades.length - idx}
                    </span>
                    <span
                      className={`font-bold uppercase text-[10px] px-1.5 py-0.5 rounded ${
                        tr.side === 'long'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {tr.side}
                    </span>
                    <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                      {tr.exitReason === 'session_end' ? '11:30' : tr.exitReason}
                    </span>
                  </div>
                  <span
                    className={`font-mono-num font-bold ${
                      tr.netPnl > 0
                        ? 'text-emerald-400'
                        : tr.netPnl < 0
                          ? 'text-rose-400'
                          : 'text-slate-300'
                    }`}
                  >
                    {formatCurrency(tr.netPnl)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] font-mono-num text-slate-400">
                  <span>
                    {formatPriceFromTicks(tr.entryPriceTicks)} →{' '}
                    {formatPriceFromTicks(tr.exitPriceTicks)}
                  </span>
                  <span>
                    {formatClockMs(tr.entryTimeMs, false)}–
                    {formatClockMs(tr.exitTimeMs, false)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
};
