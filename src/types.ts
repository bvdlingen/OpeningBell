export const TICK_SIZE = 0.25;
export const TICKS_PER_POINT = 4;

export type InstrumentCode = 'NQ' | 'ES';

export interface BracketPreset {
  label: string;
  sl: string;
  tp: string;
}

export interface InstrumentSpec {
  code: InstrumentCode;
  name: string;
  shortName: string;
  symbol: string;
  tickSize: number;
  ticksPerPoint: number;
  pointValue: number;
  tickValue: number;
  defaultCommissionPerSide: number;
  defaultSlippageTicks: number;
  defaultStopPoints: string;
  defaultTargetPoints: string;
  bracketPresets: BracketPreset[];
}

export const INSTRUMENTS: readonly InstrumentCode[] = ['NQ', 'ES'] as const;

export const INSTRUMENT_SPECS: Record<InstrumentCode, InstrumentSpec> = {
  NQ: {
    code: 'NQ',
    name: 'E-mini Nasdaq-100',
    shortName: 'Nasdaq-100',
    symbol: 'NQ.v.0',
    tickSize: 0.25,
    ticksPerPoint: 4,
    pointValue: 20,
    tickValue: 5,
    defaultCommissionPerSide: 2.5,
    defaultSlippageTicks: 1,
    defaultStopPoints: '15',
    defaultTargetPoints: '30',
    bracketPresets: [
      { label: '10/20', sl: '10', tp: '20' },
      { label: '15/30', sl: '15', tp: '30' },
      { label: '20/40', sl: '20', tp: '40' },
      { label: 'None', sl: '', tp: '' },
    ],
  },
  ES: {
    code: 'ES',
    name: 'E-mini S&P 500',
    shortName: 'S&P 500',
    symbol: 'ES.v.0',
    tickSize: 0.25,
    ticksPerPoint: 4,
    pointValue: 50,
    tickValue: 12.5,
    defaultCommissionPerSide: 2.5,
    defaultSlippageTicks: 0,
    defaultStopPoints: '5',
    defaultTargetPoints: '10',
    bracketPresets: [
      { label: '3/6', sl: '3', tp: '6' },
      { label: '5/10', sl: '5', tp: '10' },
      { label: '8/16', sl: '8', tp: '16' },
      { label: 'None', sl: '', tp: '' },
    ],
  },
};

export function getInstrumentSpec(code?: InstrumentCode | null): InstrumentSpec {
  return INSTRUMENT_SPECS[code === 'ES' ? 'ES' : 'NQ'];
}

// Legacy aliases retained for NQ defaults
export const POINT_VALUE = INSTRUMENT_SPECS.NQ.pointValue;
export const TICK_VALUE = INSTRUMENT_SPECS.NQ.tickValue;

export const DEFAULT_COMMISSION_PER_SIDE = 2.5;
export const DEFAULT_SLIPPAGE_TICKS = 1;

export const PREMARKET_START_MIN = 8 * 60 + 30; // 08:30
export const RTH_START_MS = 60 * 60 * 1000; // 09:30 relative to 08:30
export const SESSION_END_MS = 3 * 60 * 60 * 1000; // 11:30 relative to 08:30 (exclusive)

/**
 * Synthetic UTC epoch (2000-01-03 08:30:00 UTC) so lightweight-charts renders
 * exact New York clock labels (08:30..11:29) without ever leaking the real date
 * or being shifted by the user's local browser timezone.
 */
export const SYNTHETIC_BASE_SEC = Date.UTC(2000, 0, 3, 8, 30, 0) / 1000;

export type Timeframe = '1m' | '5m';

export const IB_CUTOFFS = [
  '09:45',
  '09:50',
  '09:55',
  '10:00',
  '10:05',
  '10:10',
  '10:15',
  '10:20',
  '10:25',
  '10:30',
] as const;

export type IbCutoff = (typeof IB_CUTOFFS)[number];

export const REPLAY_SPEEDS = [1, 2, 5, 10, 20, 30, 60, 120] as const;

export type Side = 'long' | 'short';
export type ExitReason = 'stop' | 'target' | 'manual' | 'session_end';
export type SessionStatus = 'in_progress' | 'completed' | 'abandoned';

export interface SessionSettings {
  instrument: InstrumentCode;
  timeframe: Timeframe;
  ibCutoff: IbCutoff;
  showIb: boolean;
  showVwap: boolean;
  showEma9: boolean;
  showPremarketHL: boolean;
  showPrevDayHL: boolean;
  commissionPerSide: number;
  slippageTicks: number;
}

export interface InstrumentCatalogMeta {
  instrument: InstrumentCode;
  symbol: string;
  catalogPath: string; // relative to /data/
  basePath: string; // relative to /data/ ('' for legacy root layout, 'nq' or 'es' for multi-instrument)
  eligibleCount: number;
}

export interface InstrumentsIndex {
  version: number;
  instruments: Partial<Record<InstrumentCode, InstrumentCatalogMeta>>;
}

export interface CatalogEntry {
  id: string;
  file: string;
  trades: number;
  premarketTrades: number;
  rthTrades: number;
  bytes: number;
}

export interface Catalog {
  version: number;
  instrument?: InstrumentCode;
  dataset: string;
  symbol: string;
  timezone: string;
  eligibleCount: number;
  excludedHolidayCount: number;
  sessions: CatalogEntry[];
}

export interface SessionReveal {
  id: string;
  date: string; // YYYY-MM-DD
  weekday: string; // Monday..Friday
  weekdayIndex: number; // 0..4
  instrumentIds: string[];
  totalVolume: number;
  trades: number;
  premarketTrades: number;
  rthTrades: number;
}

export interface DecodedTradeStream {
  tradeCount: number;
  firstPriceTicks: number;
  rthStartIndex: number;
  prevDayHighTicks: number | null;
  prevDayLowTicks: number | null;
  tsMs: Int32Array; // ms since 08:30:00 NY
  priceTicks: Int32Array; // exact integer ticks (price * 4)
  size: Uint32Array; // contract volume
}

export interface PriceRangeLevels {
  highTicks: number;
  lowTicks: number;
}

export interface Candle {
  bucket: number; // minute offset from 08:30 (0..179 for 1m; 0,5,10..175 for 5m)
  timeSec: number; // synthetic UTC seconds for chart
  openTicks: number;
  highTicks: number;
  lowTicks: number;
  closeTicks: number;
  volume: number;
  vwapPrice: number | null; // exact cumulative RTH session VWAP (null before 09:30)
}

export interface IbLevels {
  highTicks: number;
  lowTicks: number;
  cutoff: IbCutoff;
  cutoffMs: number;
}

export interface PendingEntry {
  side: Side;
  submittedAtMs: number;
  stopOffsetTicks: number | null;
  targetOffsetTicks: number | null;
  stopPriceTicks: number | null;
  targetPriceTicks: number | null;
}

export interface OpenPosition {
  id: string;
  side: Side;
  entryTimeMs: number;
  entryPriceTicks: number;
  entryRawTicks: number;
  stopTicks: number | null;
  targetTicks: number | null;
  pendingExit: boolean;
}

export interface ClosedTrade {
  id: string;
  side: Side;
  entryTimeMs: number;
  exitTimeMs: number;
  entryPriceTicks: number;
  exitPriceTicks: number;
  entryRawTicks: number;
  exitRawTicks: number;
  stopTicksAtExit: number | null;
  targetTicksAtExit: number | null;
  exitReason: ExitReason;
  grossPnl: number;
  commission: number;
  netPnl: number;
  points: number;
}

export interface ReplaySnapshot {
  runId: string;
  sessionId: string;
  startedAtIso: string;
  settings: SessionSettings;
  clockMs: number;
  cursorIndex: number;
  lastPriceTicks: number;
  lastTradeMs: number;
  pendingEntry: PendingEntry | null;
  position: OpenPosition | null;
  trades: ClosedTrade[];
}

export interface StoredSessionRecord {
  runId: string;
  sessionId: string;
  status: SessionStatus;
  startedAtIso: string;
  completedAtIso: string | null;
  settings: SessionSettings | null; // null only if imported legacy record lacks metadata
  reveal: SessionReveal | null; // populated ONLY on completion
  trades: ClosedTrade[];
  netPnl: number;
  tradeCount: number;
  winCount: number;
}

export interface UserStoreState {
  version: number;
  preferredSettings: SessionSettings;
  instrumentExecutionDefaults: Record<
    InstrumentCode,
    { commissionPerSide: number; slippageTicks: number }
  >;
  usedSessionIds: string[]; // Legacy NQ pool (kept in sync with usedSessionIdsByInstrument.NQ)
  usedSessionIdsByInstrument: Record<InstrumentCode, string[]>;
  activeSnapshot: ReplaySnapshot | null;
  history: StoredSessionRecord[];
}

export function ticksToPrice(ticks: number): number {
  return ticks * TICK_SIZE;
}

export function priceToTicks(price: number): number {
  return Math.round(price * TICKS_PER_POINT);
}

export function formatPriceFromTicks(ticks: number): string {
  return (ticks * TICK_SIZE).toFixed(2);
}

export function formatCurrency(amount: number, showPlus = true): string {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (amount > 0) return `${showPlus ? '+' : ''}$${formatted}`;
  if (amount < 0) return `-$${formatted}`;
  return `$${formatted}`;
}

export function formatClockMs(offsetMs: number, includeSeconds = true): string {
  const clamped = Math.max(0, Math.min(SESSION_END_MS, Math.floor(offsetMs)));
  const totalSeconds = Math.floor(clamped / 1000) + PREMARKET_START_MIN * 60;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  if (!includeSeconds) return `${hh}:${mm}`;
  const ss = String(seconds).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function ibCutoffToMs(cutoff: IbCutoff): number {
  const [hStr, mStr] = cutoff.split(':');
  const totalMin = Number(hStr) * 60 + Number(mStr);
  return (totalMin - PREMARKET_START_MIN) * 60 * 1000;
}
