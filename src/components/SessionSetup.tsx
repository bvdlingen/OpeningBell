import React from 'react';
import {
  Play,
  SlidersHorizontal,
  EyeOff,
  Eye,
  Clock,
  ShieldCheck,
  RotateCcw,
  Layers,
} from 'lucide-react';
import {
  IB_CUTOFFS,
  INSTRUMENTS,
  INSTRUMENT_SPECS,
  type IbCutoff,
  type InstrumentCode,
  type ReplaySnapshot,
  type SessionSettings,
  type Timeframe,
  formatClockMs,
  getInstrumentSpec,
} from '../types';

interface SessionSetupProps {
  settings: SessionSettings;
  onChangeSettings: (next: SessionSettings) => void;
  onSelectInstrument: (instrument: InstrumentCode) => void;
  onStartSession: () => void;
  loading: boolean;
  eligibleCounts: Record<InstrumentCode, number>;
  usedCounts: Record<InstrumentCode, number>;
  activeSnapshot: ReplaySnapshot | null;
  onResumeSnapshot: () => void;
  onAbandonSnapshot: () => void;
}

export const SessionSetup: React.FC<SessionSetupProps> = ({
  settings,
  onChangeSettings,
  onSelectInstrument,
  onStartSession,
  loading,
  eligibleCounts,
  usedCounts,
  activeSnapshot,
  onResumeSnapshot,
  onAbandonSnapshot,
}) => {
  const activeSpec = getInstrumentSpec(settings.instrument);
  const eligibleCount = eligibleCounts[settings.instrument] ?? 0;
  const usedCount = usedCounts[settings.instrument] ?? 0;
  const unseenRemaining = Math.max(0, eligibleCount - usedCount);
  const snapshotSpec = activeSnapshot
    ? getInstrumentSpec(activeSnapshot.settings.instrument)
    : null;

  return (
    <div className="max-w-3xl mx-auto w-full py-6 px-4">
      {/* Resume Unfinished Session Banner */}
      {activeSnapshot && (
        <div className="mb-6 rounded-xl bg-amber-500/10 border border-amber-500/35 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-amber-300 flex items-center gap-2">
              <RotateCcw className="w-4 h-4" />
              Unfinished Blind Session Saved in Browser
            </div>
            <p className="text-xs text-amber-200/80 mt-1">
              <span className="font-mono-num font-bold text-amber-300">
                {snapshotSpec?.code}
              </span>{' '}
              · Paused at{' '}
              <span className="font-mono-num font-semibold">
                {formatClockMs(activeSnapshot.clockMs)} NY
              </span>{' '}
              · {activeSnapshot.settings.timeframe} chart ·{' '}
              {activeSnapshot.settings.showIb
                ? `IB ${activeSnapshot.settings.ibCutoff}`
                : 'IB Hidden'}{' '}
              · {activeSnapshot.trades.length} closed trade(s)
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={onResumeSnapshot}
              disabled={loading}
              className="rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs px-4 py-2 transition-colors cursor-pointer"
            >
              Resume Session
            </button>
            <button
              onClick={onAbandonSnapshot}
              disabled={loading}
              className="rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs px-3 py-2 border border-slate-700 transition-colors cursor-pointer"
            >
              Abandon
            </button>
          </div>
        </div>
      )}

      {/* Main Setup Card */}
      <div className="rounded-2xl bg-[#111622] border border-slate-800/90 shadow-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight">
              Configure Blind Practice Session
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Replay 09:30–11:30 New York E-mini futures trade prints ({activeSpec.code}{' '}
              · {activeSpec.name}) with 08:30 pre-market context. Date and weekday stay
              hidden until 11:30.
            </p>
          </div>
          <div className="shrink-0 rounded-lg bg-[#0b0e14] border border-slate-800 px-3 py-2 text-right">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">
              Unseen {activeSpec.code} Sessions
            </div>
            <div className="text-sm font-mono-num font-bold text-sky-400">
              {unseenRemaining} / {eligibleCount}
            </div>
          </div>
        </div>

        <div className="p-6 space-y-6">
          {/* Instrument Selector (NQ vs ES) */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-2">
              Futures Instrument
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {INSTRUMENTS.map((code) => {
                const spec = INSTRUMENT_SPECS[code];
                const avail = eligibleCounts[code] ?? 0;
                const used = usedCounts[code] ?? 0;
                const selected = settings.instrument === code;
                return (
                  <button
                    key={code}
                    onClick={() => onSelectInstrument(code)}
                    className={`rounded-xl p-3.5 text-left border transition-all cursor-pointer ${
                      selected
                        ? code === 'ES'
                          ? 'bg-emerald-500/15 border-emerald-400 text-emerald-100'
                          : 'bg-sky-500/15 border-sky-400 text-sky-100'
                        : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold font-mono-num text-white">
                          {spec.code}
                        </span>
                        <span className="text-xs font-medium opacity-90">
                          {spec.name}
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-mono-num px-1.5 py-0.5 rounded ${
                          avail > 0
                            ? 'bg-slate-900/80 text-slate-300 border border-slate-700/70'
                            : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        {avail > 0 ? `${Math.max(0, avail - used)}/${avail} unseen` : 'No data'}
                      </span>
                    </div>
                    <div className="mt-1.5 text-[11px] font-mono-num opacity-75">
                      ${spec.pointValue}/pt · ${spec.tickValue.toFixed(2)}/tick (0.25) ·{' '}
                      {spec.symbol}
                    </div>
                  </button>
                );
              })}
            </div>
            {eligibleCount === 0 && (
              <div className="mt-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 px-3 py-2 text-xs text-amber-200">
                No preprocessed <span className="font-mono-num font-semibold">{activeSpec.code}</span>{' '}
                dataset found in <code className="text-amber-100">public/data/</code>. Prepare your{' '}
                {activeSpec.symbol} Databento download with:{' '}
                <code className="block mt-1 rounded bg-[#0b0e14] px-2 py-1 text-[11px] text-amber-100 font-mono-num">
                  python3 scripts/prepare_data.py --input /path/to/databento/
                  {activeSpec.code.toLowerCase()}-2026 --output ./public/data
                </code>
              </div>
            )}
          </div>

          {/* Chart Timeframe */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-2">
                Chart Timeframe
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['1m', '5m'] as Timeframe[]).map((tf) => (
                  <button
                    key={tf}
                    onClick={() => onChangeSettings({ ...settings, timeframe: tf })}
                    className={`rounded-xl py-3 px-4 text-sm font-semibold border transition-all cursor-pointer ${
                      settings.timeframe === tf
                        ? 'bg-sky-500/15 border-sky-400 text-sky-200 shadow-inner'
                        : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    {tf === '1m' ? '1-Minute' : '5-Minute'}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5">
                Orders always evaluate against raw trade prints regardless of chart view.
              </p>
            </div>

            {/* IB Visibility */}
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-2">
                Initial Balance (IB) Overlay
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => onChangeSettings({ ...settings, showIb: true })}
                  className={`rounded-xl py-3 px-4 text-sm font-semibold border flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    settings.showIb
                      ? 'bg-amber-500/15 border-amber-400 text-amber-200'
                      : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <Eye className="w-4 h-4" />
                  Show IB
                </button>
                <button
                  onClick={() => onChangeSettings({ ...settings, showIb: false })}
                  className={`rounded-xl py-3 px-4 text-sm font-semibold border flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    !settings.showIb
                      ? 'bg-slate-700/40 border-slate-500 text-slate-200'
                      : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <EyeOff className="w-4 h-4" />
                  Hide IB
                </button>
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5">
                IB high/low appear only after replay reaches the selected cutoff.
              </p>
            </div>
          </div>

          {/* IB Cutoff Selector */}
          <div>
            <label className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-300 mb-2">
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              Initial Balance Cutoff (09:30 up to cutoff, exclusive)
            </label>
            <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5">
              {IB_CUTOFFS.map((cutoff: IbCutoff) => (
                <button
                  key={cutoff}
                  onClick={() => onChangeSettings({ ...settings, ibCutoff: cutoff })}
                  className={`rounded-lg py-2 text-xs font-mono-num font-semibold border transition-all cursor-pointer ${
                    settings.ibCutoff === cutoff
                      ? settings.showIb
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-slate-700/60 border-slate-500 text-slate-200'
                      : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  {cutoff}
                </button>
              ))}
            </div>
          </div>

          {/* Additional Optional Chart Indicators */}
          <div>
            <label className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-300 mb-2">
              <Layers className="w-3.5 h-3.5 text-purple-400" />
              Additional Chart Indicator Lines (Optional)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <button
                onClick={() =>
                  onChangeSettings({ ...settings, showVwap: !settings.showVwap })
                }
                className={`rounded-xl py-2.5 px-3 text-left border transition-all cursor-pointer ${
                  settings.showVwap
                    ? 'bg-purple-500/15 border-purple-400 text-purple-200'
                    : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>Session VWAP</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      settings.showVwap ? 'bg-purple-400' : 'bg-slate-700'
                    }`}
                  />
                </div>
                <div className="text-[10px] opacity-75 mt-0.5">
                  RTH cumulative from 09:30 NY
                </div>
              </button>

              <button
                onClick={() =>
                  onChangeSettings({ ...settings, showEma9: !settings.showEma9 })
                }
                className={`rounded-xl py-2.5 px-3 text-left border transition-all cursor-pointer ${
                  settings.showEma9
                    ? 'bg-yellow-500/15 border-yellow-400 text-yellow-200'
                    : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>9 EMA</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      settings.showEma9 ? 'bg-yellow-400' : 'bg-slate-700'
                    }`}
                  />
                </div>
                <div className="text-[10px] opacity-75 mt-0.5">
                  Yellow 9-bar EMA on chart TF
                </div>
              </button>

              <button
                onClick={() =>
                  onChangeSettings({
                    ...settings,
                    showPremarketHL: !settings.showPremarketHL,
                  })
                }
                className={`rounded-xl py-2.5 px-3 text-left border transition-all cursor-pointer ${
                  settings.showPremarketHL
                    ? 'bg-cyan-500/15 border-cyan-400 text-cyan-200'
                    : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>Pre-Market H/L</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      settings.showPremarketHL ? 'bg-cyan-400' : 'bg-slate-700'
                    }`}
                  />
                </div>
                <div className="text-[10px] opacity-75 mt-0.5">
                  08:30–09:30 NY range (PMH/PML)
                </div>
              </button>

              <button
                onClick={() =>
                  onChangeSettings({
                    ...settings,
                    showPrevDayHL: !settings.showPrevDayHL,
                  })
                }
                className={`rounded-xl py-2.5 px-3 text-left border transition-all cursor-pointer ${
                  settings.showPrevDayHL
                    ? 'bg-indigo-500/15 border-indigo-400 text-indigo-200'
                    : 'bg-[#0b0e14] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>Prev Day H/L</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      settings.showPrevDayHL ? 'bg-indigo-400' : 'bg-slate-700'
                    }`}
                  />
                </div>
                <div className="text-[10px] opacity-75 mt-0.5">
                  Prior session PDH/PDL (same contract)
                </div>
              </button>
            </div>
          </div>

          {/* Execution Assumptions */}
          <div className="rounded-xl bg-[#0b0e14] border border-slate-800/80 p-4">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-300 mb-3">
              <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
              Simulation Execution Assumptions (1 {activeSpec.code} Contract · ${activeSpec.pointValue}/pt)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Commission per side (USD)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.25"
                    value={settings.commissionPerSide}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      onChangeSettings({ ...settings, commissionPerSide: val });
                    }}
                    className="w-28 rounded-lg bg-[#111622] border border-slate-700 px-3 py-1.5 text-sm font-mono-num text-white focus:border-sky-400 focus:outline-none"
                  />
                  <span className="text-xs text-slate-500 font-mono-num">
                    (${(settings.commissionPerSide * 2).toFixed(2)} round-trip)
                  </span>
                </div>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Adverse slippage (ticks)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    max="20"
                    step="1"
                    value={settings.slippageTicks}
                    onChange={(e) => {
                      const val = Math.max(0, Math.round(Number(e.target.value) || 0));
                      onChangeSettings({ ...settings, slippageTicks: val });
                    }}
                    className="w-28 rounded-lg bg-[#111622] border border-slate-700 px-3 py-1.5 text-sm font-mono-num text-white focus:border-sky-400 focus:outline-none"
                  />
                  <span className="text-xs text-slate-500 font-mono-num">
                    ({(settings.slippageTicks * activeSpec.tickSize).toFixed(2)} pts / $
                    {(settings.slippageTicks * activeSpec.tickValue).toFixed(2)})
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Lock notice + Start CTA */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-800/80">
            <div className="flex items-start gap-2 text-xs text-slate-400 max-w-md">
              <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
              <span>
                Settings lock when the session starts so performance comparisons stay
                accurate. All session history is stored locally in your browser.
              </span>
            </div>

            <button
              onClick={onStartSession}
              disabled={loading || eligibleCount === 0}
              className="shrink-0 inline-flex items-center justify-center gap-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:bg-slate-700 text-slate-950 font-bold text-sm px-6 py-3.5 shadow-lg shadow-sky-950/50 transition-all cursor-pointer disabled:cursor-not-allowed"
            >
              <Play className="w-4 h-4 fill-current" />
              {loading
                ? 'Loading Trade Stream...'
                : `Start Blind ${activeSpec.code} Session`}
            </button>
          </div>
        </div>
      </div>

      {/* Practice scope note */}
      <p className="text-[11px] text-slate-500 text-center mt-4 leading-relaxed max-w-2xl mx-auto">
        Local learning simulator replaying historical Databento trade prints. Omits
        bid/ask spread, queue position, liquidity constraints, and the financial and
        emotional risks of live futures trading.
      </p>
    </div>
  );
};
