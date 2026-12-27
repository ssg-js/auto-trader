import { useEffect, useRef } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  type IChartApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  computeIndicator,
  describeIndicator,
  INDICATORS,
  ruleRoots,
  walkOperand,
  walkRuleOperands,
  type BacktestResult,
  type Candle,
  type EquityPoint,
  type IndicatorRef,
  type Operand,
  type RuleNode,
  type StageMarker,
  type Strategy,
  type TradeMarker,
} from '@auto-trader/core';

const ts = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;
const OVERLAY_COLORS = ['#f5b942', '#7aa2ff', '#c084fc', '#4fd1c5', '#f472b6'];

function baseChart(el: HTMLElement, height: number): IChartApi {
  return createChart(el, {
    height,
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: 'transparent' },
      textColor: '#8a94a6',
      fontFamily: 'inherit',
      panes: { separatorColor: 'rgba(255,255,255,0.08)', separatorHoverColor: 'rgba(255,255,255,0.15)' },
    },
    grid: { vertLines: { color: 'rgba(255,255,255,0.04)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
    rightPriceScale: { borderColor: 'rgba(255,255,255,0.08)' },
    // 봉이 수천 개여도 fitContent 로 전체 기간이 보이도록 최소 간격을 낮춤
    timeScale: { borderColor: 'rgba(255,255,255,0.08)', timeVisible: true, minBarSpacing: 0.05 },
    crosshair: { mode: 0 },
  });
}

/** 전략에 쓰인 지표 중 가격 축에 겹쳐 그릴 수 있는 것(EMA/SMA/BB)만 추출 */
export function overlayIndicators(s: Strategy): IndicatorRef[] {
  const found = new Map<string, IndicatorRef>();
  const visit = (op: Operand) =>
    walkOperand(op, (o) => {
      if (o.kind === 'indicator' && INDICATORS[o.indicator.type].overlay && !['HIGHEST', 'LOWEST'].includes(o.indicator.type))
        found.set(describeIndicator(o.indicator), o.indicator);
    });
  const walk = (n: RuleNode) => walkRuleOperands(n, visit);
  ruleRoots(s).forEach(walk);
  (s.variables ?? []).forEach((v) => visit(v.value));
  return [...found.values()];
}

/** 가격 아래 별도 칸에 그릴 지표 — 지금은 RSI (30·70 기준선과 함께) */
export function paneIndicators(s: Strategy): IndicatorRef[] {
  const found = new Map<string, IndicatorRef>();
  const visit = (op: Operand) =>
    walkOperand(op, (o) => {
      if (o.kind === 'indicator' && o.indicator.type === 'RSI') found.set(describeIndicator(o.indicator), o.indicator);
    });
  const walk = (n: RuleNode) => walkRuleOperands(n, visit);
  ruleRoots(s).forEach(walk);
  (s.variables ?? []).forEach((v) => visit(v.value));
  return [...found.values()];
}

/** RSI 칸 축 위아래 여백을 줄여 0~100 이 칸을 꽉 채우게 */
function fitRsiPane(chart: IChartApi) {
  chart.priceScale('right', 1).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
}

/** RSI 칸 높이 */
const PANE_HEIGHT = 130;

export function PriceChart({
  candles,
  markers = [],
  overlays = [],
  stages = [],
  levels = [],
  panes = [],
  height = 360,
}: {
  candles: Candle[];
  markers?: TradeMarker[];
  overlays?: IndicatorRef[];
  /** 단계 블록 진행 (노란 원 = 단계 충족, 숫자 = 단계 번호) */
  stages?: StageMarker[];
  /** 거래별 손절/목표가 점선 */
  levels?: BacktestResult['levels'];
  /** 가격 아래 칸에 그릴 RSI (paneIndicators) */
  panes?: IndicatorRef[];
  /** 가격 칸 높이 (RSI 칸이 있으면 그만큼 전체가 더 커짐) */
  height?: number;
}) {
  const total = height + (panes.length ? PANE_HEIGHT : 0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || !candles.length) return;
    const chart = baseChart(ref.current, total);
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#22c993',
      downColor: '#f0506e',
      wickUpColor: '#22c993',
      wickDownColor: '#f0506e',
      borderVisible: false,
    });
    series.setData(candles.map((c) => ({ time: ts(c.openTime), open: c.open, high: c.high, low: c.low, close: c.close })));

    overlays.forEach((o, idx) => {
      const outs = computeIndicator(candles, o);
      const names = o.type === 'BB' ? ['upper', 'middle', 'lower'] : [o.output ?? INDICATORS[o.type].outputs[0]];
      for (const name of names) {
        const line = chart.addSeries(LineSeries, {
          color: OVERLAY_COLORS[idx % OVERLAY_COLORS.length],
          lineWidth: name === 'middle' || names.length === 1 ? 2 : 1,
          priceLineVisible: false,
          lastValueVisible: false,
          title: names.length === 1 ? describeIndicator(o) : '',
        });
        line.setData(
          candles.map((c, i) => ({ time: ts(c.openTime), value: outs[name][i] })).filter((p) => Number.isFinite(p.value)),
        );
      }
    });

    // 마커는 해당 시각이 속한 봉에 붙인다
    const bars = candles.map((c) => c.openTime);
    const snap = (t: number) => {
      let lo = 0;
      let hi = bars.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bars[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      return bars[lo];
    };
    const EXIT_TEXT: Record<string, string> = { takeProfit: 'TP', stopLoss: 'SL', trailingStop: 'TS', rule: 'X', manual: 'M', endOfData: 'E' };
    const ms: SeriesMarker<Time>[] = [
      ...markers.map((m) => ({
        time: ts(snap(m.time)),
        position: m.side === 'buy' ? ('belowBar' as const) : ('aboveBar' as const),
        color: m.kind === 'exit' ? (m.reason === 'takeProfit' ? '#22c993' : m.reason === 'stopLoss' ? '#f0506e' : '#8a94a6') : m.side === 'buy' ? '#7aa2ff' : '#c084fc',
        shape: m.side === 'buy' ? ('arrowUp' as const) : ('arrowDown' as const),
        text: m.partial ? 'TP½' : m.kind === 'exit' ? (EXIT_TEXT[m.reason ?? ''] ?? 'X') : m.side === 'buy' ? 'LONG' : 'SHORT',
      })),
      ...stages
        .filter((st) => st.stage < st.total) // 마지막 단계 = 진입 마커가 대신 표시
        .map((st) => ({
          time: ts(snap(st.time)),
          position: 'inBar' as const,
          color: st.stage === 1 ? '#f5b942' : '#f5b94299',
          shape: 'circle' as const,
          text: String(st.stage),
          size: 0.6,
        })),
    ].sort((a, b) => (a.time as number) - (b.time as number));
    createSeriesMarkers(series, ms);

    // 손절/목표 점선 (거래 기간 동안만)
    for (const lv of levels) {
      for (const [val, color] of [
        [lv.stop, '#f0506e'],
        [lv.take, '#22c993'],
      ] as const) {
        if (val === undefined) continue;
        const l = chart.addSeries(LineSeries, { color, lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        const a = ts(snap(lv.from));
        const b = ts(snap(lv.to));
        l.setData(a === b ? [{ time: a, value: val }] : [{ time: a, value: val }, { time: b, value: val }]);
      }
    }
    // RSI 칸: 0~100 고정 축 + 30·70 점선
    panes.forEach((o, idx) => {
      const values = computeIndicator(candles, o).value;
      const line = chart.addSeries(
        LineSeries,
        {
          color: OVERLAY_COLORS[(idx + 2) % OVERLAY_COLORS.length],
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
          title: describeIndicator(o),
          priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
          autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
        },
        1,
      );
      line.setData(candles.map((c, i) => ({ time: ts(c.openTime), value: values[i] })).filter((p) => Number.isFinite(p.value)));
      if (idx === 0)
        for (const [price, color] of [
          [70, 'rgba(240,80,110,0.7)'],
          [30, 'rgba(34,201,147,0.7)'],
        ] as const)
          line.createPriceLine({ price, color, lineStyle: 2, lineWidth: 1, axisLabelVisible: true, title: '' });
    });
    if (panes.length) {
      chart.panes()[1]?.setHeight(PANE_HEIGHT);
      fitRsiPane(chart);
    }

    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [candles, markers, overlays, stages, levels, panes, total]);
  return <div ref={ref} className="chart" style={{ height: total }} />;
}

export function EquityChart({ equity, baseline, height = 200 }: { equity: EquityPoint[]; baseline?: number; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || !equity.length) return;
    const chart = baseChart(ref.current, height);
    const s = chart.addSeries(AreaSeries, {
      lineColor: '#7aa2ff',
      topColor: 'rgba(122,162,255,0.35)',
      bottomColor: 'rgba(122,162,255,0.02)',
      lineWidth: 2,
      priceLineVisible: false,
    });
    // 같은 초에 여러 점이 있으면 마지막 값만
    const dedup = new Map<number, number>();
    for (const p of equity) dedup.set(ts(p.time), p.equity);
    s.setData([...dedup].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as UTCTimestamp, value })));
    if (baseline) s.createPriceLine({ price: baseline, color: 'rgba(255,255,255,0.25)', lineStyle: 2, lineWidth: 1, axisLabelVisible: false, title: '원금' });
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [equity, baseline, height]);
  return <div ref={ref} className="chart" style={{ height }} />;
}
