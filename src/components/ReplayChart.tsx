import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  createChart,
  ColorType,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type IPriceLine,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import {
  type Candle,
  type ClosedTrade,
  type IbLevels,
  type InstrumentCode,
  type OpenPosition,
  type PriceRangeLevels,
  SYNTHETIC_BASE_SEC,
  TICK_SIZE,
  type Timeframe,
  formatCurrency,
  formatPriceFromTicks,
  priceToTicks,
  ticksToPrice,
} from '../types';
import {
  clampStopToValid,
  clampTargetToValid,
  computeEmaSeries,
  computeTradePnl,
} from '../engine/replayEngine';

interface ReplayChartProps {
  instrument: InstrumentCode;
  candles: Candle[];
  timeframe: Timeframe;
  lastPriceTicks: number;
  ibLevels: IbLevels | null;
  showVwap: boolean;
  showEma9: boolean;
  showPremarketHL: boolean;
  premarketLevels: PriceRangeLevels | null;
  showPrevDayHL: boolean;
  prevDayLevels: PriceRangeLevels | null;
  position: OpenPosition | null;
  trades: ClosedTrade[];
  commissionPerSide: number;
  ended: boolean;
  onUpdateStop: (newStopTicks: number) => void;
  onUpdateTarget: (newTargetTicks: number) => void;
}

function formatSyntheticTime(time: Time): string {
  const sec = typeof time === 'number' ? time : 0;
  const d = new Date(sec * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export const ReplayChart: React.FC<ReplayChartProps> = ({
  instrument,
  candles,
  timeframe,
  lastPriceTicks,
  ibLevels,
  showVwap,
  showEma9,
  showPremarketHL,
  premarketLevels,
  showPrevDayHL,
  prevDayLevels,
  position,
  trades,
  commissionPerSide,
  ended,
  onUpdateStop,
  onUpdateTarget,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema9SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);

  // Price line refs
  const ibHighLineRef = useRef<IPriceLine | null>(null);
  const ibLowLineRef = useRef<IPriceLine | null>(null);
  const pmHighLineRef = useRef<IPriceLine | null>(null);
  const pmLowLineRef = useRef<IPriceLine | null>(null);
  const pdHighLineRef = useRef<IPriceLine | null>(null);
  const pdLowLineRef = useRef<IPriceLine | null>(null);
  const entryLineRef = useRef<IPriceLine | null>(null);
  const stopLineRef = useRef<IPriceLine | null>(null);
  const targetLineRef = useRef<IPriceLine | null>(null);

  const hasInitialFitRef = useRef(false);
  const lastCandleCountRef = useRef(0);
  const lastTimeframeRef = useRef<Timeframe>(timeframe);
  const lastShowVwapRef = useRef<boolean>(showVwap);
  const lastShowEma9Ref = useRef<boolean>(showEma9);

  // Dragging state for SL / TP handles
  const [dragging, setDragging] = useState<'stop' | 'target' | null>(null);
  const [dragPreviewTicks, setDragPreviewTicks] = useState<number | null>(null);
  const [handleCoords, setHandleCoords] = useState<{
    stopY: number | null;
    targetY: number | null;
    entryY: number | null;
  }>({ stopY: null, targetY: null, entryY: null });

  const [hoveredCandle, setHoveredCandle] = useState<Candle | null>(null);

  // Keep latest props in refs for pointer handlers
  const latestRef = useRef({
    position,
    lastPriceTicks,
    ended,
    onUpdateStop,
    onUpdateTarget,
    candles,
  });
  latestRef.current = {
    position,
    lastPriceTicks,
    ended,
    onUpdateStop,
    onUpdateTarget,
    candles,
  };

  const syncHandleCoords = useCallback(() => {
    const series = candleSeriesRef.current;
    const pos = latestRef.current.position;
    if (!series || !pos) {
      setHandleCoords({ stopY: null, targetY: null, entryY: null });
      return;
    }

    const activeStopTicks =
      dragging === 'stop' && dragPreviewTicks !== null
        ? dragPreviewTicks
        : pos.stopTicks;
    const activeTargetTicks =
      dragging === 'target' && dragPreviewTicks !== null
        ? dragPreviewTicks
        : pos.targetTicks;

    const entryY = series.priceToCoordinate(ticksToPrice(pos.entryPriceTicks));
    const stopY =
      activeStopTicks !== null
        ? series.priceToCoordinate(ticksToPrice(activeStopTicks))
        : null;
    const targetY =
      activeTargetTicks !== null
        ? series.priceToCoordinate(ticksToPrice(activeTargetTicks))
        : null;

    setHandleCoords({
      entryY: entryY !== null ? Number(entryY) : null,
      stopY: stopY !== null ? Number(stopY) : null,
      targetY: targetY !== null ? Number(targetY) : null,
    });
  }, [dragging, dragPreviewTicks]);

  // Create chart once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0d1118' },
        textColor: '#94a3b8',
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#171e2b' },
        horzLines: { color: '#171e2b' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: '#475569',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#1e293b',
        },
        horzLine: {
          color: '#475569',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#1e293b',
        },
      },
      rightPriceScale: {
        borderColor: '#1e293b',
        scaleMargins: { top: 0.08, bottom: 0.22 },
      },
      timeScale: {
        borderColor: '#1e293b',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 10,
        barSpacing: 9,
        tickMarkFormatter: (time: Time) => formatSyntheticTime(time),
      },
      localization: {
        timeFormatter: (time: Time) => `${formatSyntheticTime(time)} NY`,
        priceFormatter: (price: number) => price.toFixed(2),
      },
      width: container.clientWidth || 800,
      height: container.clientHeight || 540,
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderUpColor: '#10b981',
      borderDownColor: '#f43f5e',
      wickUpColor: '#34d399',
      wickDownColor: '#fb7185',
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: TICK_SIZE,
      },
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    const vwapSeries = chart.addLineSeries({
      color: '#c084fc',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: true,
      title: 'VWAP',
    });

    const ema9Series = chart.addLineSeries({
      color: '#facc15',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: true,
      title: 'EMA 9',
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    vwapSeriesRef.current = vwapSeries;
    ema9SeriesRef.current = ema9Series;

    const handleCrosshair = (param: { time?: Time }) => {
      if (!param.time || typeof param.time !== 'number') {
        setHoveredCandle(null);
        return;
      }
      const match = latestRef.current.candles.find((c) => c.timeSec === param.time);
      setHoveredCandle(match ?? null);
    };
    chart.subscribeCrosshairMove(handleCrosshair);

    const handleVisibleRangeChange = () => {
      syncHandleCoords();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleVisibleRangeChange);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          chart.applyOptions({ width, height });
          syncHandleCoords();
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      vwapSeriesRef.current = null;
      ema9SeriesRef.current = null;
      ibHighLineRef.current = null;
      ibLowLineRef.current = null;
      pmHighLineRef.current = null;
      pmLowLineRef.current = null;
      pdHighLineRef.current = null;
      pdLowLineRef.current = null;
      entryLineRef.current = null;
      stopLineRef.current = null;
      targetLineRef.current = null;
      hasInitialFitRef.current = false;
      lastCandleCountRef.current = 0;
    };
  }, []);

  // Update candle + volume data efficiently
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    const vwapSeries = vwapSeriesRef.current;
    const ema9Series = ema9SeriesRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volumeSeries || !vwapSeries || !ema9Series || !chart) return;

    const timeframeChanged = lastTimeframeRef.current !== timeframe;
    const vwapToggleChanged = lastShowVwapRef.current !== showVwap;
    const ema9ToggleChanged = lastShowEma9Ref.current !== showEma9;
    const resetDetected =
      timeframeChanged ||
      candles.length < lastCandleCountRef.current ||
      !hasInitialFitRef.current;

    const ema9Points = showEma9 ? computeEmaSeries(candles, 9) : [];

    if (resetDetected) {
      candleSeries.setData(
        candles.map((c) => ({
          time: c.timeSec as Time,
          open: ticksToPrice(c.openTicks),
          high: ticksToPrice(c.highTicks),
          low: ticksToPrice(c.lowTicks),
          close: ticksToPrice(c.closeTicks),
        }))
      );
      volumeSeries.setData(
        candles.map((c) => {
          const isPremarket = c.bucket < 60;
          const up = c.closeTicks >= c.openTicks;
          return {
            time: c.timeSec as Time,
            value: c.volume,
            color: isPremarket
              ? up
                ? 'rgba(16, 185, 129, 0.22)'
                : 'rgba(244, 63, 94, 0.22)'
              : up
                ? 'rgba(16, 185, 129, 0.45)'
                : 'rgba(244, 63, 94, 0.45)',
          };
        })
      );
      if (showVwap) {
        vwapSeries.setData(
          candles
            .filter((c) => c.vwapPrice !== null)
            .map((c) => ({
              time: c.timeSec as Time,
              value: c.vwapPrice!,
            }))
        );
      } else {
        vwapSeries.setData([]);
      }
      if (showEma9) {
        ema9Series.setData(
          ema9Points.map((p) => ({ time: p.timeSec as Time, value: p.value }))
        );
      } else {
        ema9Series.setData([]);
      }
      if (candles.length > 0 && !hasInitialFitRef.current) {
        chart.timeScale().fitContent();
        hasInitialFitRef.current = true;
      }
      lastTimeframeRef.current = timeframe;
      lastShowVwapRef.current = showVwap;
      lastShowEma9Ref.current = showEma9;
      lastCandleCountRef.current = candles.length;
    } else if (candles.length > 0) {
      // Incremental updates for the tail bars added/updated since last render
      const startIdx = Math.max(0, lastCandleCountRef.current - 1);
      for (let i = startIdx; i < candles.length; i++) {
        const c = candles[i];
        const isPremarket = c.bucket < 60;
        const up = c.closeTicks >= c.openTicks;
        candleSeries.update({
          time: c.timeSec as Time,
          open: ticksToPrice(c.openTicks),
          high: ticksToPrice(c.highTicks),
          low: ticksToPrice(c.lowTicks),
          close: ticksToPrice(c.closeTicks),
        });
        volumeSeries.update({
          time: c.timeSec as Time,
          value: c.volume,
          color: isPremarket
            ? up
              ? 'rgba(16, 185, 129, 0.22)'
              : 'rgba(244, 63, 94, 0.22)'
            : up
              ? 'rgba(16, 185, 129, 0.45)'
              : 'rgba(244, 63, 94, 0.45)',
        });
        if (showVwap && !vwapToggleChanged && c.vwapPrice !== null) {
          vwapSeries.update({
            time: c.timeSec as Time,
            value: c.vwapPrice,
          });
        }
      }
      if (vwapToggleChanged) {
        if (showVwap) {
          vwapSeries.setData(
            candles
              .filter((c) => c.vwapPrice !== null)
              .map((c) => ({
                time: c.timeSec as Time,
                value: c.vwapPrice!,
              }))
          );
        } else {
          vwapSeries.setData([]);
        }
        lastShowVwapRef.current = showVwap;
      }
      if (ema9ToggleChanged) {
        if (showEma9) {
          ema9Series.setData(
            ema9Points.map((p) => ({ time: p.timeSec as Time, value: p.value }))
          );
        } else {
          ema9Series.setData([]);
        }
        lastShowEma9Ref.current = showEma9;
      } else if (showEma9 && ema9Points.length > 0) {
        const emaStart = Math.max(0, startIdx - 8);
        for (let i = emaStart; i < ema9Points.length; i++) {
          ema9Series.update({
            time: ema9Points[i].timeSec as Time,
            value: ema9Points[i].value,
          });
        }
      }
      lastCandleCountRef.current = candles.length;
    }

    syncHandleCoords();
  }, [candles, timeframe, showVwap, showEma9, syncHandleCoords]);

  // Update markers: RTH open marker + executed entries & exits
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries || candles.length === 0) return;

    const stepMin = timeframe === '5m' ? 5 : 1;
    const markers: SeriesMarker<Time>[] = [];

    // Mark 09:30 RTH open candle if present
    const rthOpenSec = SYNTHETIC_BASE_SEC + 60 * 60;
    if (candles.some((c) => c.timeSec === rthOpenSec)) {
      markers.push({
        time: rthOpenSec as Time,
        position: 'belowBar',
        color: '#38bdf8',
        shape: 'circle',
        text: '09:30',
      });
    }

    // Active position entry marker
    if (position) {
      const bucket = Math.floor(Math.floor(position.entryTimeMs / 60_000) / stepMin) * stepMin;
      const tSec = SYNTHETIC_BASE_SEC + bucket * 60;
      markers.push({
        time: tSec as Time,
        position: position.side === 'long' ? 'belowBar' : 'aboveBar',
        color: position.side === 'long' ? '#10b981' : '#f43f5e',
        shape: position.side === 'long' ? 'arrowUp' : 'arrowDown',
        text: position.side === 'long' ? 'LONG' : 'SHORT',
      });
    }

    // Closed trade markers
    for (const tr of trades) {
      const entryBucket =
        Math.floor(Math.floor(tr.entryTimeMs / 60_000) / stepMin) * stepMin;
      const exitBucket =
        Math.floor(Math.floor(tr.exitTimeMs / 60_000) / stepMin) * stepMin;
      markers.push({
        time: (SYNTHETIC_BASE_SEC + entryBucket * 60) as Time,
        position: tr.side === 'long' ? 'belowBar' : 'aboveBar',
        color: tr.side === 'long' ? '#10b981' : '#f43f5e',
        shape: tr.side === 'long' ? 'arrowUp' : 'arrowDown',
        text: tr.side === 'long' ? 'B' : 'S',
      });
      markers.push({
        time: (SYNTHETIC_BASE_SEC + exitBucket * 60) as Time,
        position: tr.side === 'long' ? 'aboveBar' : 'belowBar',
        color: tr.netPnl > 0 ? '#34d399' : tr.netPnl < 0 ? '#fb7185' : '#94a3b8',
        shape: 'square',
        text:
          tr.exitReason === 'target'
            ? 'TP'
            : tr.exitReason === 'stop'
              ? 'SL'
              : tr.exitReason === 'session_end'
                ? '11:30'
                : 'EXIT',
      });
    }

    markers.sort((a, b) => Number(a.time) - Number(b.time));
    candleSeries.setMarkers(markers);
  }, [candles.length, timeframe, position, trades]);

  // Update IB High & Low price lines
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    if (ibHighLineRef.current) {
      series.removePriceLine(ibHighLineRef.current);
      ibHighLineRef.current = null;
    }
    if (ibLowLineRef.current) {
      series.removePriceLine(ibLowLineRef.current);
      ibLowLineRef.current = null;
    }

    if (ibLevels) {
      ibHighLineRef.current = series.createPriceLine({
        price: ticksToPrice(ibLevels.highTicks),
        color: '#f59e0b',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `IBH (${ibLevels.cutoff})`,
      });
      ibLowLineRef.current = series.createPriceLine({
        price: ticksToPrice(ibLevels.lowTicks),
        color: '#f59e0b',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `IBL (${ibLevels.cutoff})`,
      });
    }
  }, [ibLevels]);

  // Update Pre-Market High & Low price lines (08:30–09:30 NY)
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    if (pmHighLineRef.current) {
      series.removePriceLine(pmHighLineRef.current);
      pmHighLineRef.current = null;
    }
    if (pmLowLineRef.current) {
      series.removePriceLine(pmLowLineRef.current);
      pmLowLineRef.current = null;
    }

    if (showPremarketHL && premarketLevels) {
      pmHighLineRef.current = series.createPriceLine({
        price: ticksToPrice(premarketLevels.highTicks),
        color: '#22d3ee',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'PMH',
      });
      pmLowLineRef.current = series.createPriceLine({
        price: ticksToPrice(premarketLevels.lowTicks),
        color: '#22d3ee',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'PML',
      });
    }
  }, [showPremarketHL, premarketLevels]);

  // Update Previous Day High & Low price lines
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    if (pdHighLineRef.current) {
      series.removePriceLine(pdHighLineRef.current);
      pdHighLineRef.current = null;
    }
    if (pdLowLineRef.current) {
      series.removePriceLine(pdLowLineRef.current);
      pdLowLineRef.current = null;
    }

    if (showPrevDayHL && prevDayLevels) {
      pdHighLineRef.current = series.createPriceLine({
        price: ticksToPrice(prevDayLevels.highTicks),
        color: '#818cf8',
        lineWidth: 1,
        lineStyle: LineStyle.SparseDotted,
        axisLabelVisible: true,
        title: 'PDH',
      });
      pdLowLineRef.current = series.createPriceLine({
        price: ticksToPrice(prevDayLevels.lowTicks),
        color: '#818cf8',
        lineWidth: 1,
        lineStyle: LineStyle.SparseDotted,
        axisLabelVisible: true,
        title: 'PDL',
      });
    }
  }, [showPrevDayHL, prevDayLevels]);

  // Update Entry / SL / TP price lines
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    if (entryLineRef.current) {
      series.removePriceLine(entryLineRef.current);
      entryLineRef.current = null;
    }
    if (stopLineRef.current) {
      series.removePriceLine(stopLineRef.current);
      stopLineRef.current = null;
    }
    if (targetLineRef.current) {
      series.removePriceLine(targetLineRef.current);
      targetLineRef.current = null;
    }

    if (position) {
      entryLineRef.current = series.createPriceLine({
        price: ticksToPrice(position.entryPriceTicks),
        color: '#38bdf8',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `${position.side === 'long' ? 'LONG' : 'SHORT'} 1`,
      });

      const activeStop =
        dragging === 'stop' && dragPreviewTicks !== null
          ? dragPreviewTicks
          : position.stopTicks;
      if (activeStop !== null) {
        stopLineRef.current = series.createPriceLine({
          price: ticksToPrice(activeStop),
          color: '#f43f5e',
          lineWidth: 2,
          lineStyle: LineStyle.LargeDashed,
          axisLabelVisible: true,
          title: 'SL',
        });
      }

      const activeTarget =
        dragging === 'target' && dragPreviewTicks !== null
          ? dragPreviewTicks
          : position.targetTicks;
      if (activeTarget !== null) {
        targetLineRef.current = series.createPriceLine({
          price: ticksToPrice(activeTarget),
          color: '#10b981',
          lineWidth: 2,
          lineStyle: LineStyle.LargeDashed,
          axisLabelVisible: true,
          title: 'TP',
        });
      }
    }

    syncHandleCoords();
  }, [position, dragging, dragPreviewTicks, syncHandleCoords]);

  // Global pointer drag handlers for smooth chart line dragging
  useEffect(() => {
    if (!dragging) return;

    const handlePointerMove = (e: PointerEvent) => {
      const container = containerRef.current;
      const series = candleSeriesRef.current;
      const { position: pos, lastPriceTicks: curTicks } = latestRef.current;
      if (!container || !series || !pos) return;

      const rect = container.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const rawPrice = series.coordinateToPrice(y);
      if (rawPrice === null) return;

      const proposedTicks = priceToTicks(Number(rawPrice));
      const validTicks =
        dragging === 'stop'
          ? clampStopToValid(pos.side, proposedTicks, curTicks)
          : clampTargetToValid(pos.side, proposedTicks, curTicks);

      setDragPreviewTicks(validTicks);
    };

    const handlePointerUp = () => {
      const { onUpdateStop: commitStop, onUpdateTarget: commitTarget } =
        latestRef.current;
      if (dragPreviewTicks !== null) {
        if (dragging === 'stop') {
          commitStop(dragPreviewTicks);
        } else {
          commitTarget(dragPreviewTicks);
        }
      }
      setDragging(null);
      setDragPreviewTicks(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [dragging, dragPreviewTicks]);

  const activeCandle = hoveredCandle ?? (candles.length > 0 ? candles[candles.length - 1] : null);
  const activeEma9Value = showEma9 && activeCandle
    ? computeEmaSeries(candles, 9).find((p) => p.timeSec === activeCandle.timeSec)?.value ?? null
    : null;

  const displayedStopTicks =
    dragging === 'stop' && dragPreviewTicks !== null
      ? dragPreviewTicks
      : position?.stopTicks ?? null;
  const displayedTargetTicks =
    dragging === 'target' && dragPreviewTicks !== null
      ? dragPreviewTicks
      : position?.targetTicks ?? null;

  const stopProjectedPnl =
    position && displayedStopTicks !== null
      ? computeTradePnl(
          position.side,
          position.entryPriceTicks,
          displayedStopTicks,
          commissionPerSide,
          instrument
        ).netPnl
      : null;

  const targetProjectedPnl =
    position && displayedTargetTicks !== null
      ? computeTradePnl(
          position.side,
          position.entryPriceTicks,
          displayedTargetTicks,
          commissionPerSide,
          instrument
        ).netPnl
      : null;

  return (
    <div className="relative flex-1 w-full min-h-[540px] bg-[#0d1118] select-none overflow-hidden rounded-xl border border-slate-800/80">
      {/* Top-left OHLCV Legend */}
      <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-[#0b0e14]/85 px-2.5 py-1 text-xs backdrop-blur-sm border border-slate-800/70">
        <span className="font-semibold text-slate-200 tracking-wide">
          {instrument} · {timeframe}
        </span>
        {activeCandle && (
          <div className="flex items-center gap-2.5 font-mono-num text-[11px]">
            <span className="text-slate-400">
              {formatSyntheticTime(activeCandle.timeSec as Time)} NY
            </span>
            <span>
              <span className="text-slate-500">O </span>
              <span className="text-slate-200">
                {formatPriceFromTicks(activeCandle.openTicks)}
              </span>
            </span>
            <span>
              <span className="text-slate-500">H </span>
              <span className="text-emerald-400">
                {formatPriceFromTicks(activeCandle.highTicks)}
              </span>
            </span>
            <span>
              <span className="text-slate-500">L </span>
              <span className="text-rose-400">
                {formatPriceFromTicks(activeCandle.lowTicks)}
              </span>
            </span>
            <span>
              <span className="text-slate-500">C </span>
              <span
                className={
                  activeCandle.closeTicks >= activeCandle.openTicks
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }
              >
                {formatPriceFromTicks(activeCandle.closeTicks)}
              </span>
            </span>
            <span>
              <span className="text-slate-500">Vol </span>
              <span className="text-slate-300">
                {activeCandle.volume.toLocaleString()}
              </span>
            </span>
          </div>
        )}
        {ibLevels && (
          <div className="flex items-center gap-2 font-mono-num text-[11px] text-amber-400 border-l border-slate-700/80 pl-2.5">
            <span>IBH {formatPriceFromTicks(ibLevels.highTicks)}</span>
            <span>IBL {formatPriceFromTicks(ibLevels.lowTicks)}</span>
            <span className="text-amber-500/80">
              ({((ibLevels.highTicks - ibLevels.lowTicks) * TICK_SIZE).toFixed(2)} pts)
            </span>
          </div>
        )}
        {showVwap && activeCandle?.vwapPrice !== null && activeCandle?.vwapPrice !== undefined && (
          <div className="flex items-center gap-1 font-mono-num text-[11px] text-purple-300 border-l border-slate-700/80 pl-2.5">
            <span>VWAP {activeCandle.vwapPrice.toFixed(2)}</span>
          </div>
        )}
        {showEma9 && activeEma9Value !== null && (
          <div className="flex items-center gap-1 font-mono-num text-[11px] text-yellow-300 border-l border-slate-700/80 pl-2.5">
            <span>EMA9 {activeEma9Value.toFixed(2)}</span>
          </div>
        )}
        {showPremarketHL && premarketLevels && (
          <div className="flex items-center gap-2 font-mono-num text-[11px] text-cyan-300 border-l border-slate-700/80 pl-2.5">
            <span>PMH {formatPriceFromTicks(premarketLevels.highTicks)}</span>
            <span>PML {formatPriceFromTicks(premarketLevels.lowTicks)}</span>
          </div>
        )}
        {showPrevDayHL && prevDayLevels && (
          <div className="flex items-center gap-2 font-mono-num text-[11px] text-indigo-300 border-l border-slate-700/80 pl-2.5">
            <span>PDH {formatPriceFromTicks(prevDayLevels.highTicks)}</span>
            <span>PDL {formatPriceFromTicks(prevDayLevels.lowTicks)}</span>
          </div>
        )}
      </div>

      {/* Chart Canvas Mount */}
      <div
        ref={containerRef}
        className={`absolute inset-0 ${dragging ? 'cursor-ns-resize' : ''}`}
      />

      {/* Draggable Stop-Loss Handle Overlay */}
      {position &&
        !ended &&
        displayedStopTicks !== null &&
        handleCoords.stopY !== null &&
        handleCoords.stopY > 12 &&
        handleCoords.stopY < (containerRef.current?.clientHeight ?? 800) - 36 && (
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setDragging('stop');
              setDragPreviewTicks(displayedStopTicks);
            }}
            style={{ top: `${handleCoords.stopY}px` }}
            className="absolute right-[78px] z-20 -translate-y-1/2 flex items-center gap-1.5 rounded bg-rose-600/95 hover:bg-rose-500 px-2 py-0.5 text-[11px] font-mono-num font-semibold text-white shadow-lg shadow-rose-950/60 cursor-ns-resize border border-rose-400/60 transition-colors"
            title="Drag vertically to move Stop Loss"
          >
            <span className="opacity-75">⇅</span>
            <span>SL {formatPriceFromTicks(displayedStopTicks)}</span>
            {stopProjectedPnl !== null && (
              <span className="border-l border-rose-300/40 pl-1.5 text-rose-100">
                {formatCurrency(stopProjectedPnl)}
              </span>
            )}
          </div>
        )}

      {/* Draggable Take-Profit Handle Overlay */}
      {position &&
        !ended &&
        displayedTargetTicks !== null &&
        handleCoords.targetY !== null &&
        handleCoords.targetY > 12 &&
        handleCoords.targetY < (containerRef.current?.clientHeight ?? 800) - 36 && (
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setDragging('target');
              setDragPreviewTicks(displayedTargetTicks);
            }}
            style={{ top: `${handleCoords.targetY}px` }}
            className="absolute right-[78px] z-20 -translate-y-1/2 flex items-center gap-1.5 rounded bg-emerald-600/95 hover:bg-emerald-500 px-2 py-0.5 text-[11px] font-mono-num font-semibold text-white shadow-lg shadow-emerald-950/60 cursor-ns-resize border border-emerald-400/60 transition-colors"
            title="Drag vertically to move Take Profit"
          >
            <span className="opacity-75">⇅</span>
            <span>TP {formatPriceFromTicks(displayedTargetTicks)}</span>
            {targetProjectedPnl !== null && (
              <span className="border-l border-emerald-300/40 pl-1.5 text-emerald-100">
                {formatCurrency(targetProjectedPnl)}
              </span>
            )}
          </div>
        )}

      {/* Subtle hint for dragging lines when in position */}
      {position && !ended && (position.stopTicks !== null || position.targetTicks !== null) && (
        <div className="pointer-events-none absolute bottom-8 left-3 z-10 rounded bg-[#0b0e14]/75 px-2 py-0.5 text-[10px] text-slate-400 border border-slate-800/60">
          Drag SL / TP badges vertically on chart to adjust levels (0.25 tick steps)
        </div>
      )}
    </div>
  );
};
