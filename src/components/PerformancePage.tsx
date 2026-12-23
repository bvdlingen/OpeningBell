import React, { useMemo, useState, useRef } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Download,
  Info,
  Trash2,
  TrendingUp,
  Upload,
} from 'lucide-react';
import {
  type InstrumentCode,
  type StoredSessionRecord,
  type UserStoreState,
  formatClockMs,
  formatCurrency,
  formatPriceFromTicks,
} from '../types';
import {
  computePerformanceSummary,
  getRecordInstrument,
} from '../engine/analytics';
import {
  exportUserStoreJson,
  parseImportedStoreJson,
} from '../storage/sessionStore';

interface PerformancePageProps {
  store: UserStoreState;
  eligibleCounts: Record<InstrumentCode, number>;
  onImportStore: (next: UserStoreState) => void;
  onResetStore: () => void;
  onGoToReplay: () => void;
}

function pct(val: number): string {
  return `${(val * 100).toFixed(1)}%`;
}

export const PerformancePage: React.FC<PerformancePageProps> = ({
  store,
  eligibleCounts,
  onImportStore,
  onResetStore,
  onGoToReplay,
}) => {
  const [instrumentFilter, setInstrumentFilter] = useState<'ALL' | InstrumentCode>(
    'ALL'
  );

  const summary = useMemo(
    () => computePerformanceSummary(store.history, instrumentFilter),
    [store.history, instrumentFilter]
  );

  const visibleHistory = useMemo(
    () =>
      instrumentFilter === 'ALL'
        ? store.history
        : store.history.filter(
            (r) => r.settings && getRecordInstrument(r) === instrumentFilter
          ),
    [store.history, instrumentFilter]
  );

  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExport = () => {
    const json = exportUserStoreJson(store);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openingbell-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    setImportSuccess(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseImportedStoreJson(text);
      onImportStore(imported);
      setImportSuccess(
        `Imported ${imported.history.length} session record(s) from ${file.name}.`
      );
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Failed to parse backup JSON.'
      );
    } finally {
      e.target.value = '';
    }
  };

  const maxAbsWeekday = Math.max(
    1,
    ...summary.byWeekday.map((d) => Math.abs(d.avgTradePnl))
  );
  const maxAbsWindow = Math.max(
    1,
    ...summary.byEntryWindow.map((w) => Math.abs(w.avgTradePnl))
  );

  // Simple SVG equity curve path
  const equitySvg = useMemo(() => {
    const pts = summary.equityCurve;
    if (pts.length === 0) return null;
    const width = 760;
    const height = 160;
    const padX = 20;
    const padY = 18;
    const values = [0, ...pts.map((p) => p.cumulativePnl)];
    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const span = Math.max(10, maxV - minV);

    const toX = (i: number) =>
      padX + (i / Math.max(1, values.length - 1)) * (width - padX * 2);
    const toY = (v: number) =>
      height - padY - ((v - minV) / span) * (height - padY * 2);

    const zeroY = toY(0);
    const pathD = values
      .map((v, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(v).toFixed(1)}`)
      .join(' ');
    const lastV = values[values.length - 1];
    return { width, height, zeroY, pathD, lastV, values, toX, toY };
  }, [summary.equityCurve]);

  return (
    <div className="max-w-6xl mx-auto w-full px-4 py-6 space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-sky-400" />
            Practice Performance &amp; Session Analytics
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            All metrics are computed locally in this browser (NQ:{' '}
            {store.usedSessionIdsByInstrument.NQ.length}/{eligibleCounts.NQ} used · ES:{' '}
            {store.usedSessionIdsByInstrument.ES.length}/{eligibleCounts.ES} used).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Instrument Filter */}
          <div className="inline-flex items-center rounded-lg bg-[#111622] p-0.5 border border-slate-800 text-xs">
            {(['ALL', 'NQ', 'ES'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setInstrumentFilter(f)}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                  instrumentFilter === f
                    ? f === 'ES'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {f === 'ALL' ? 'All' : f}
              </button>
            ))}
          </div>
          <button
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#111622] hover:bg-slate-800 border border-slate-700/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#111622] hover:bg-slate-800 border border-slate-700/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={handleImportFile}
          />
          {!confirmReset ? (
            <button
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-950/70 border border-rose-500/30 px-3 py-1.5 text-xs font-medium text-rose-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Reset Data
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-lg bg-rose-950/80 border border-rose-500/50 px-2.5 py-1 text-xs">
              <span className="text-rose-200">Clear all history?</span>
              <button
                onClick={() => {
                  onResetStore();
                  setConfirmReset(false);
                }}
                className="rounded bg-rose-600 hover:bg-rose-500 px-2 py-0.5 text-white font-semibold cursor-pointer"
              >
                Confirm
              </button>
              <button
                onClick={() => setConfirmReset(false)}
                className="rounded bg-slate-800 hover:bg-slate-700 px-2 py-0.5 text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {importError && (
        <div className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-4 py-2.5 text-xs text-rose-200">
          {importError}
        </div>
      )}
      {importSuccess && (
        <div className="rounded-lg bg-emerald-950/70 border border-emerald-500/40 px-4 py-2.5 text-xs text-emerald-200">
          {importSuccess}
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Total Net Result
          </div>
          <div
            className={`text-2xl font-bold font-mono-num mt-1 ${
              summary.totalNetPnl > 0
                ? 'text-emerald-400'
                : summary.totalNetPnl < 0
                  ? 'text-rose-400'
                  : 'text-slate-100'
            }`}
          >
            {formatCurrency(summary.totalNetPnl)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
            Avg {formatCurrency(summary.avgSessionNetPnl)} / session
          </div>
        </div>

        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Trade Win Rate
          </div>
          <div className="text-2xl font-bold font-mono-num text-white mt-1">
            {summary.totalTrades > 0 ? pct(summary.tradeWinRate) : '—'}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
            {summary.winningTrades}W / {summary.totalTrades - summary.winningTrades}L
            (BE excluded from wins)
          </div>
        </div>

        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Completed Sessions
          </div>
          <div className="text-2xl font-bold font-mono-num text-white mt-1">
            {summary.completedSessions}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
            {summary.completedSessions > 0
              ? `${pct(summary.profitableSessionRate)} profitable`
              : 'No completed sessions'}
            {summary.abandonedSessions > 0
              ? ` · ${summary.abandonedSessions} unfinished`
              : ''}
          </div>
        </div>

        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Trade Count
          </div>
          <div className="text-2xl font-bold font-mono-num text-white mt-1">
            {summary.totalTrades}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
            Avg {formatCurrency(summary.avgTradePnl)} / trade
            {summary.profitFactor !== null && Number.isFinite(summary.profitFactor)
              ? ` · PF ${summary.profitFactor.toFixed(2)}`
              : ''}
          </div>
        </div>
      </div>

      {/* Empty State Prompt */}
      {summary.completedSessions === 0 && (
        <div className="rounded-2xl bg-[#111622] border border-slate-800/90 p-8 text-center">
          <TrendingUp className="w-8 h-8 text-sky-400 mx-auto mb-3 opacity-80" />
          <h2 className="text-base font-semibold text-white">
            No Completed Sessions Yet
          </h2>
          <p className="text-xs text-slate-400 max-w-md mx-auto mt-1.5">
            Finish a blind 09:30–11:30 replay session to reveal the date and unlock
            weekday, entry-time, timeframe, and IB cutoff breakdowns.
          </p>
          <button
            onClick={onGoToReplay}
            className="mt-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs px-4 py-2 transition-colors cursor-pointer"
          >
            Go to Replay Terminal
          </button>
        </div>
      )}

      {/* Cumulative Equity Curve */}
      {equitySvg && (
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Cumulative Practice Net P&amp;L Curve
            </h2>
            <span className="text-[11px] font-mono-num text-slate-400">
              {summary.completedSessions} completed session(s)
            </span>
          </div>
          <svg
            viewBox={`0 0 ${equitySvg.width} ${equitySvg.height}`}
            className="w-full h-40 overflow-visible"
          >
            <line
              x1={20}
              x2={equitySvg.width - 20}
              y1={equitySvg.zeroY}
              y2={equitySvg.zeroY}
              stroke="#334155"
              strokeDasharray="4 4"
              strokeWidth={1}
            />
            <path
              d={equitySvg.pathD}
              fill="none"
              stroke={equitySvg.lastV >= 0 ? '#10b981' : '#f43f5e'}
              strokeWidth={2.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {equitySvg.values.map((v, idx) => (
              <circle
                key={idx}
                cx={equitySvg.toX(idx)}
                cy={equitySvg.toY(v)}
                r={3}
                fill={v >= 0 ? '#34d399' : '#fb7185'}
              />
            ))}
          </svg>
        </div>
      )}

      {/* Weekday & 15-Minute Entry Window Breakdowns */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Average Trade Result by Weekday */}
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300 mb-3">
            Average Trade Result by Weekday
          </h2>
          <div className="space-y-2.5">
            {summary.byWeekday.map((row) => {
              const barPct =
                row.tradeCount > 0
                  ? Math.max(4, (Math.abs(row.avgTradePnl) / maxAbsWeekday) * 100)
                  : 0;
              return (
                <div key={row.weekday} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-200 w-24">
                      {row.weekday}
                    </span>
                    <span className="text-[11px] font-mono-num text-slate-400">
                      {row.tradeCount} trade{row.tradeCount === 1 ? '' : 's'}
                      {row.tradeCount > 0 ? ` · ${pct(row.winRate)} WR` : ''}
                    </span>
                    <span
                      className={`font-mono-num font-semibold w-24 text-right ${
                        row.tradeCount === 0
                          ? 'text-slate-600'
                          : row.avgTradePnl > 0
                            ? 'text-emerald-400'
                            : row.avgTradePnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                      }`}
                    >
                      {row.tradeCount > 0 ? formatCurrency(row.avgTradePnl) : '—'}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#0b0e14] overflow-hidden">
                    <div
                      style={{ width: `${barPct}%` }}
                      className={`h-full rounded-full transition-all ${
                        row.avgTradePnl >= 0 ? 'bg-emerald-500/80' : 'bg-rose-500/80'
                      }`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Average Trade Result by 15-Minute Entry Window */}
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300 mb-3">
            Average Trade Result by 15-Min Entry Window (NY)
          </h2>
          <div className="space-y-2">
            {summary.byEntryWindow.map((row) => {
              const barPct =
                row.tradeCount > 0
                  ? Math.max(4, (Math.abs(row.avgTradePnl) / maxAbsWindow) * 100)
                  : 0;
              return (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono-num text-slate-200 w-24">
                      {row.label}
                    </span>
                    <span className="text-[11px] font-mono-num text-slate-400">
                      {row.tradeCount} trade{row.tradeCount === 1 ? '' : 's'}
                      {row.tradeCount > 0 ? ` · ${pct(row.winRate)} WR` : ''}
                    </span>
                    <span
                      className={`font-mono-num font-semibold w-24 text-right ${
                        row.tradeCount === 0
                          ? 'text-slate-600'
                          : row.avgTradePnl > 0
                            ? 'text-emerald-400'
                            : row.avgTradePnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                      }`}
                    >
                      {row.tradeCount > 0 ? formatCurrency(row.avgTradePnl) : '—'}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#0b0e14] overflow-hidden">
                    <div
                      style={{ width: `${barPct}%` }}
                      className={`h-full rounded-full transition-all ${
                        row.avgTradePnl >= 0 ? 'bg-sky-500/80' : 'bg-rose-500/80'
                      }`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Replay Settings Comparisons */}
      <div className="space-y-3">
        <div className="rounded-xl bg-sky-950/25 border border-sky-500/25 px-4 py-3 flex items-start gap-2.5 text-xs text-slate-300">
          <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <span className="font-semibold text-sky-200">
              Interpreting settings comparisons:
            </span>{' '}
            These are observational results across different random trading days where
            other settings may also differ. Sessions without recorded setting metadata
            {summary.excludedLegacySessionsCount > 0
              ? ` (${summary.excludedLegacySessionsCount} excluded)`
              : ''}{' '}
            are excluded from both tables; sessions with IB lines hidden
            {summary.excludedHiddenIbSessionsCount > 0
              ? ` (${summary.excludedHiddenIbSessionsCount} excluded)`
              : ''}{' '}
            are excluded from the IB cutoff comparison.
          </p>
        </div>

        {/* NQ vs ES Instrument Comparison */}
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Instrument Comparison: NQ vs ES (Includes Slippage Setting)
            </h2>
            <span className="text-[11px] text-slate-500">
              All completed sessions with recorded settings
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 border-b border-slate-800">
                  <th className="pb-2 font-medium">Instrument</th>
                  <th className="pb-2 font-medium text-right">Sessions</th>
                  <th className="pb-2 font-medium text-right">Trades</th>
                  <th className="pb-2 font-medium text-right">Avg Slippage</th>
                  <th className="pb-2 font-medium text-right">Trade Win %</th>
                  <th className="pb-2 font-medium text-right">Profitable Sess %</th>
                  <th className="pb-2 font-medium text-right">Avg Trade P&amp;L</th>
                  <th className="pb-2 font-medium text-right">Avg Session P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {summary.byInstrument.map((row) => (
                  <tr
                    key={row.key}
                    className={row.sessionCount === 0 ? 'opacity-50' : ''}
                  >
                    <td className="py-2.5 font-sans font-medium">
                      <span
                        className={`inline-block mr-2 px-1.5 py-0.5 rounded font-mono-num text-[11px] font-bold ${
                          row.instrument === 'ES'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-sky-500/15 text-sky-300'
                        }`}
                      >
                        {row.instrument}
                      </span>
                      <span className="text-slate-300">
                        {row.instrument === 'ES' ? 'S&P 500 ($50/pt)' : 'Nasdaq-100 ($20/pt)'}
                      </span>
                    </td>
                    <td className="py-2.5 text-right text-slate-300">
                      {row.sessionCount}
                    </td>
                    <td className="py-2.5 text-right text-slate-400">
                      {row.tradeCount}
                    </td>
                    <td className="py-2.5 text-right text-slate-300">
                      {row.sessionCount > 0 ? `${row.avgSlippageTicks}t` : '—'}
                    </td>
                    <td className="py-2.5 text-right text-slate-300">
                      {row.tradeCount > 0 ? pct(row.tradeWinRate) : '—'}
                    </td>
                    <td className="py-2.5 text-right text-slate-300">
                      {row.sessionCount > 0 ? pct(row.profitableSessionRate) : '—'}
                    </td>
                    <td
                      className={`py-2.5 text-right font-semibold ${
                        row.tradeCount === 0
                          ? 'text-slate-600'
                          : row.avgTradePnl > 0
                            ? 'text-emerald-400'
                            : row.avgTradePnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                      }`}
                    >
                      {row.tradeCount > 0 ? formatCurrency(row.avgTradePnl) : '—'}
                    </td>
                    <td
                      className={`py-2.5 text-right font-semibold ${
                        row.sessionCount === 0
                          ? 'text-slate-600'
                          : row.avgSessionNetPnl > 0
                            ? 'text-emerald-400'
                            : row.avgSessionNetPnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                      }`}
                    >
                      {row.sessionCount > 0
                        ? formatCurrency(row.avgSessionNetPnl)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Timeframe Comparison */}
          <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300 mb-3">
              Comparison by Chart Timeframe
            </h2>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 border-b border-slate-800">
                  <th className="pb-2 font-medium">Setting</th>
                  <th className="pb-2 font-medium text-right">Sessions</th>
                  <th className="pb-2 font-medium text-right">Trades</th>
                  <th className="pb-2 font-medium text-right">Profitable %</th>
                  <th className="pb-2 font-medium text-right">Avg Session P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {summary.byTimeframe.map((row) => (
                  <tr key={row.key}>
                    <td className="py-2.5 font-sans font-medium text-slate-200">
                      {row.label}
                    </td>
                    <td className="py-2.5 text-right text-slate-300">
                      {row.sessionCount}
                    </td>
                    <td className="py-2.5 text-right text-slate-400">
                      {row.tradeCount}
                    </td>
                    <td className="py-2.5 text-right text-slate-300">
                      {row.sessionCount > 0 ? pct(row.profitableSessionRate) : '—'}
                    </td>
                    <td
                      className={`py-2.5 text-right font-semibold ${
                        row.sessionCount === 0
                          ? 'text-slate-600'
                          : row.avgSessionNetPnl > 0
                            ? 'text-emerald-400'
                            : row.avgSessionNetPnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                      }`}
                    >
                      {row.sessionCount > 0
                        ? formatCurrency(row.avgSessionNetPnl)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* IB Cutoff Comparison */}
          <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300 mb-3">
              Comparison by IB Cutoff (IB Shown Only)
            </h2>
            <div className="max-h-64 overflow-y-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 border-b border-slate-800">
                    <th className="pb-2 font-medium">IB Cutoff</th>
                    <th className="pb-2 font-medium text-right">Sessions</th>
                    <th className="pb-2 font-medium text-right">Trades</th>
                    <th className="pb-2 font-medium text-right">Profitable %</th>
                    <th className="pb-2 font-medium text-right">Avg Session P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono-num">
                  {summary.byIbCutoff.map((row) => (
                    <tr
                      key={row.key}
                      className={row.sessionCount === 0 ? 'opacity-45' : ''}
                    >
                      <td className="py-2 text-amber-300 font-medium">{row.label}</td>
                      <td className="py-2 text-right text-slate-300">
                        {row.sessionCount}
                      </td>
                      <td className="py-2 text-right text-slate-400">
                        {row.tradeCount}
                      </td>
                      <td className="py-2 text-right text-slate-300">
                        {row.sessionCount > 0 ? pct(row.profitableSessionRate) : '—'}
                      </td>
                      <td
                        className={`py-2 text-right font-semibold ${
                          row.sessionCount === 0
                            ? 'text-slate-600'
                            : row.avgSessionNetPnl > 0
                              ? 'text-emerald-400'
                              : row.avgSessionNetPnl < 0
                                ? 'text-rose-400'
                                : 'text-slate-300'
                        }`}
                      >
                        {row.sessionCount > 0
                          ? formatCurrency(row.avgSessionNetPnl)
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Session History Table */}
      <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300 mb-3">
          Session History ({visibleHistory.length}
          {instrumentFilter !== 'ALL' ? ` · ${instrumentFilter}` : ''})
        </h2>
        {visibleHistory.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500">
            No sessions recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 border-b border-slate-800">
                  <th className="pb-2 w-6" />
                  <th className="pb-2 font-medium">Inst</th>
                  <th className="pb-2 font-medium">Session Date</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 font-medium">Settings</th>
                  <th className="pb-2 font-medium text-right">Trades</th>
                  <th className="pb-2 font-medium text-right">Win Rate</th>
                  <th className="pb-2 font-medium text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {visibleHistory.map((rec: StoredSessionRecord) => {
                  const isExpanded = expandedRunId === rec.runId;
                  const inst = getRecordInstrument(rec);
                  return (
                    <React.Fragment key={rec.runId}>
                      <tr
                        onClick={() =>
                          setExpandedRunId(isExpanded ? null : rec.runId)
                        }
                        className="hover:bg-slate-800/35 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 text-slate-500">
                          {rec.trades.length > 0 &&
                            (isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            ))}
                        </td>
                        <td className="py-2.5">
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${
                              inst === 'ES'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-sky-500/15 text-sky-300'
                            }`}
                          >
                            {inst}
                          </span>
                        </td>
                        <td className="py-2.5 font-mono-num">
                          {rec.status === 'completed' && rec.reveal ? (
                            <span>
                              <span className="text-slate-100 font-semibold">
                                {rec.reveal.date}
                              </span>
                              <span className="text-slate-400 font-sans ml-2">
                                {rec.reveal.weekday}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-500 italic font-sans">
                              Hidden ({rec.status.replace('_', ' ')})
                            </span>
                          )}
                        </td>
                        <td className="py-2.5">
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                              rec.status === 'completed'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : rec.status === 'in_progress'
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-slate-700/60 text-slate-400'
                            }`}
                          >
                            {rec.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-2.5 text-slate-400 font-mono-num text-[11px]">
                          {rec.settings
                            ? `${rec.settings.timeframe} · ${
                                rec.settings.showIb
                                  ? `IB ${rec.settings.ibCutoff}`
                                  : 'IB off'
                              } · $${rec.settings.commissionPerSide.toFixed(2)}/${rec.settings.slippageTicks}t`
                            : 'Legacy (untracked)'}
                        </td>
                        <td className="py-2.5 text-right font-mono-num text-slate-300">
                          {rec.tradeCount}
                        </td>
                        <td className="py-2.5 text-right font-mono-num text-slate-300">
                          {rec.tradeCount > 0
                            ? pct(rec.winCount / rec.tradeCount)
                            : '—'}
                        </td>
                        <td
                          className={`py-2.5 text-right font-mono-num font-bold ${
                            rec.netPnl > 0
                              ? 'text-emerald-400'
                              : rec.netPnl < 0
                                ? 'text-rose-400'
                                : 'text-slate-300'
                          }`}
                        >
                          {formatCurrency(rec.netPnl)}
                        </td>
                      </tr>
                      {isExpanded && rec.trades.length > 0 && (
                        <tr className="bg-[#0b0e14]/80">
                          <td colSpan={8} className="p-3">
                            <table className="w-full text-[11px] font-mono-num">
                              <thead>
                                <tr className="text-left text-slate-500 border-b border-slate-800/80">
                                  <th className="pb-1.5">#</th>
                                  <th className="pb-1.5">Side</th>
                                  <th className="pb-1.5">Entry (NY)</th>
                                  <th className="pb-1.5">Exit (NY)</th>
                                  <th className="pb-1.5 text-right">Entry Px</th>
                                  <th className="pb-1.5 text-right">Exit Px</th>
                                  <th className="pb-1.5">Reason</th>
                                  <th className="pb-1.5 text-right">Points</th>
                                  <th className="pb-1.5 text-right">Comm</th>
                                  <th className="pb-1.5 text-right">Net P&amp;L</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-800/40">
                                {rec.trades.map((tr, i) => (
                                  <tr key={tr.id}>
                                    <td className="py-1.5 text-slate-500">{i + 1}</td>
                                    <td
                                      className={`py-1.5 uppercase font-bold ${
                                        tr.side === 'long'
                                          ? 'text-emerald-400'
                                          : 'text-rose-400'
                                      }`}
                                    >
                                      {tr.side}
                                    </td>
                                    <td className="py-1.5 text-slate-300">
                                      {formatClockMs(tr.entryTimeMs)}
                                    </td>
                                    <td className="py-1.5 text-slate-300">
                                      {formatClockMs(tr.exitTimeMs)}
                                    </td>
                                    <td className="py-1.5 text-right text-slate-200">
                                      {formatPriceFromTicks(tr.entryPriceTicks)}
                                    </td>
                                    <td className="py-1.5 text-right text-slate-200">
                                      {formatPriceFromTicks(tr.exitPriceTicks)}
                                    </td>
                                    <td className="py-1.5 uppercase text-slate-400">
                                      {tr.exitReason}
                                    </td>
                                    <td className="py-1.5 text-right text-slate-300">
                                      {tr.points >= 0 ? '+' : ''}
                                      {tr.points.toFixed(2)}
                                    </td>
                                    <td className="py-1.5 text-right text-slate-400">
                                      -${tr.commission.toFixed(2)}
                                    </td>
                                    <td
                                      className={`py-1.5 text-right font-semibold ${
                                        tr.netPnl > 0
                                          ? 'text-emerald-400'
                                          : tr.netPnl < 0
                                            ? 'text-rose-400'
                                            : 'text-slate-300'
                                      }`}
                                    >
                                      {formatCurrency(tr.netPnl)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
