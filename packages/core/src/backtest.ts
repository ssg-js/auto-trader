import { IndicatorCache, indicatorWarmupBars } from './indicators';
import { walkOperand, walkRuleOperands } from './tree';
import {
  applyPartial,
  checkRiskExit,
  closedTrade,
  decideOnClose,
  dirOf,
  entryLevels,
  positionValue,
  updatePeak,
  type EvalContext,
  type StageEvent,
} from './evaluator';
import { computeMetrics, type Metrics } from './metrics';
import { maxPositionsOf, ruleRoots, TIMEFRAME_MS, type Candle, type Operand, type EquityPoint, type ExitReason, type Position, type SequenceStates, type Sizing, type Strategy, type Trade } from './types';

export interface BacktestConfig {
  initialCapital: number; // USDT
  feeRate: number; // 0.001 = 0.1% (바이낸스 현물 기본)
  slippagePct: number; // 0.05 = 0.05%
  /**
   * 이 시각 전의 봉은 '준비 구간': 지표·단계 블록 상태만 진행하고 매매·자산 기록은 하지 않음.
   * 백테스트 기간 앞쪽에서도 지표(이동평균·상대 거래량 등)가 제대로 계산되게 하려고 과거 봉을 더 받아 쓸 때.
   */
  tradeFrom?: number;
}

/** 이 전략의 지표가 제대로 계산되려면 앞에 필요한 과거 봉 수 (최소 50) */
export function warmupBars(strategy: Strategy): number {
  const tf = TIMEFRAME_MS[strategy.timeframe];
  let need = 50;
  const visit = (op: Operand) =>
    walkOperand(op, (o) => {
      if (o.kind === 'indicator') need = Math.max(need, indicatorWarmupBars(o.indicator, tf) + (o.offset ?? 0));
    });
  ruleRoots(strategy).forEach((r) => walkRuleOperands(r, visit));
  (strategy.variables ?? []).forEach((v) => visit(v.value));
  if (strategy.exit.stopLossAt) visit(strategy.exit.stopLossAt);
  if (strategy.exit.takeProfitAt) visit(strategy.exit.takeProfitAt);
  return need;
}

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  initialCapital: 10_000,
  feeRate: 0.001,
  slippagePct: 0.05,
};

export interface TradeMarker {
  symbol?: string;
  time: number;
  side: 'buy' | 'sell';
  price: number;
  kind?: 'entry' | 'exit';
  reason?: ExitReason;
  /** 분할 익절 (일부만 청산) */
  partial?: boolean;
}

/** 단계 블록 진행 표시 (영상의 '노란 캔들 = 지켜볼 자리') */
export interface StageMarker {
  symbol?: string;
  time: number;
  stage: number;
  total: number;
}

export interface LevelLine {
  symbol?: string;
  from: number;
  to: number;
  stop?: number;
  take?: number;
  entry: number;
}

export interface SymbolSummary {
  symbol: string;
  bars: number;
  trades: number;
  wins: number;
  pnl: number;
  /** 1단계(지켜볼 자리) 도달 횟수 */
  watches: number;
  /** 진입 신호가 났지만 동시 보유 한도로 못 들어간 횟수 */
  missedBySlots: number;
  buyAndHoldPct: number;
}

export interface BacktestResult {
  strategyId: string;
  config: BacktestConfig;
  from: number;
  to: number;
  symbols: string[];
  maxPositions: number;
  trades: Trade[];
  markers: TradeMarker[];
  stages: StageMarker[];
  /** 거래별 손절/목표가 (차트 점선) */
  levels: LevelLine[];
  skipped: number; // 손절가·목표가를 계산할 수 없거나 이미 지나쳐 건너뛴 신호 수
  missedBySlots: number; // 동시 보유 한도로 놓친 신호 수
  perSymbol: SymbolSummary[];
  equity: EquityPoint[];
  metrics: Metrics;
}

/** 진입 금액 계산 (백테스트·모의·실전 공용). percentOfEquity 는 총 자산, percentOfFree 는 남은 현금 기준. 어느 방식이든 남은 현금을 넘지 않음 */
export function quoteToSpend(sizing: Sizing, freeQuote: number, equity: number): number {
  const want =
    sizing.type === 'percentOfEquity' ? (equity * sizing.value) / 100 : sizing.type === 'percentOfFree' ? (freeQuote * sizing.value) / 100 : sizing.value;
  return Math.max(0, Math.min(want, freeQuote));
}

/** 단일 종목 백테스트 (포트폴리오 엔진에 종목 1개를 넣은 것) */
export function runBacktest(strategy: Strategy, candles: Candle[], cfg: Partial<BacktestConfig> = {}): BacktestResult {
  return runPortfolioBacktest(strategy, { [strategy.symbol]: candles }, cfg);
}

/**
 * 여러 종목 동시 백테스트 — 자금 하나를 여러 종목이 나눠 쓴다.
 *
 * 매 시각(봉) 마다, 그 시각에 봉이 있는 모든 종목에 대해:
 *  1) 시가: 직전 마감에서 예약된 진입/청산 체결
 *  2) 봉 진행 중: 보유 종목 손절·트레일링·익절 (고가/저가)
 *  3) 마감: 종목별로 규칙 평가 → 청산 예약 / 진입 후보 수집
 *     진입 후보가 남은 자리(maxPositions - 보유 - 예약)보다 많으면 rank 순서(목록 순서 = 거래대금 순)로 자른다.
 *
 * 숏은 증거금 모델: 진입 시 진입금액을 묶어두고, 청산 시 증거금 ± 손익을 돌려받는다.
 */
export function runPortfolioBacktest(
  strategy: Strategy,
  data: Record<string, Candle[]>,
  cfg: Partial<BacktestConfig> = {},
): BacktestResult {
  const steps = portfolioSteps(strategy, data, cfg);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** 한 번에 계산하는 시간(ms). 이만큼 계산하고 쉬어야 화면(시간·막대·취소 버튼)이 멈추지 않음 */
const SLICE_MS = 24;
const PROGRESS_EVERY_MS = 100;

/** 다른 일(화면 그리기, 봇 시세 처리)에 차례를 넘김. setTimeout 과 달리 화면이 가려져 있어도 느려지지 않음 */
const breathe = () =>
  new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    // 브라우저와 Node 의 타입이 달라 공통 부분만 적어 씀
    const port = ch.port1 as unknown as { onmessage: (() => void) | null; close: () => void };
    port.onmessage = () => {
      port.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });

/** runPortfolioBacktest 와 같은 계산을 조금씩 나눠서 실행 (결과는 완전히 같음). onSlice 에서 throw 하면 멈춤 */
export async function runPortfolioBacktestSliced(
  strategy: Strategy,
  data: Record<string, Candle[]>,
  cfg: Partial<BacktestConfig> = {},
  opts: { onSlice?: () => void; onProgress?: (ratio: number) => void; sliceMs?: number } = {},
): Promise<BacktestResult> {
  const steps = portfolioSteps(strategy, data, cfg);
  let sliceStart = Date.now();
  let reported = sliceStart;
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    const now = Date.now();
    if (now - sliceStart < (opts.sliceMs ?? SLICE_MS)) continue;
    if (now - reported >= PROGRESS_EVERY_MS) {
      reported = now;
      opts.onProgress?.(r.value);
    }
    await breathe();
    opts.onSlice?.();
    sliceStart = Date.now();
  }
}

/** 계산 본체. 중간중간 진행률(0~1)을 내보내며, 이어서 부르면 계속 계산한다 */
function* portfolioSteps(
  strategy: Strategy,
  data: Record<string, Candle[]>,
  cfg: Partial<BacktestConfig>,
): Generator<number, BacktestResult> {
  const config = { ...DEFAULT_BACKTEST_CONFIG, ...cfg };
  const slip = config.slippagePct / 100;
  const side = strategy.side ?? 'long';
  const d = dirOf(side);
  const maxPos = maxPositionsOf(strategy);
  const symbols = Object.keys(data).filter((s) => data[s].length > 0); // 객체 키 순서 = 우선순위
  const tradeFrom = config.tradeFrom ?? -Infinity;

  const caches: Record<string, IndicatorCache> = {};
  const seq: Record<string, SequenceStates> = {};
  const idx: Record<string, number> = {};
  const lastClose: Record<string, number> = {};
  const summary: Record<string, SymbolSummary> = {};
  for (const s of symbols) {
    caches[s] = new IndicatorCache(data[s]);
    seq[s] = {};
    idx[s] = 0;
    const c = data[s];
    summary[s] = {
      symbol: s,
      bars: c.filter((x) => x.openTime >= tradeFrom).length,
      trades: 0,
      wins: 0,
      pnl: 0,
      watches: 0,
      missedBySlots: 0,
      buyAndHoldPct: (() => {
        const f = c.find((x) => x.openTime >= tradeFrom);
        return f && c.length ? (c[c.length - 1].close / f.open - 1) * 100 : 0;
      })(),
    };
  }

  let cash = config.initialCapital;
  const positions = new Map<string, Position>();
  /** 분할 익절 뒤 새 손절선이 시작되는 시각 */
  const levelFrom = new Map<string, number>();
  const pending = new Map<string, { action: 'enter'; stop?: number; take?: number } | { action: 'exit' }>();
  const trades: Trade[] = [];
  const markers: TradeMarker[] = [];
  const stages: StageMarker[] = [];
  const levels: LevelLine[] = [];
  const equity: EquityPoint[] = [];
  let skipped = 0;
  let missed = 0;

  const equityNow = () => {
    let v = cash;
    for (const [s, p] of positions) v += positionValue(p, lastClose[s] ?? p.entryPrice);
    return v;
  };

  const openPosition = (symbol: string, time: number, rawPrice: number, signalStop?: number, signalTake?: number) => {
    const price = rawPrice * (1 + d * slip);
    const lv = entryLevels(strategy, side, price, signalStop, signalTake);
    if (!lv) {
      skipped++;
      return;
    }
    const spend = quoteToSpend(strategy.entry.sizing, cash, equityNow());
    if (spend <= 0) return;
    const qty = spend / (price * (1 + config.feeRate));
    const fee = qty * price * config.feeRate;
    cash -= qty * price + fee; // 롱: 매수대금, 숏: 증거금
    positions.set(symbol, { symbol, side, qty, entryPrice: price, entryTime: time, barsHeld: 0, peakPrice: price, entryFee: fee, ...lv });
    markers.push({ symbol, time, side: side === 'long' ? 'buy' : 'sell', price, kind: 'entry' });
  };

  const closePosition = (symbol: string, time: number, rawPrice: number, reason: ExitReason) => {
    const p = positions.get(symbol);
    if (!p) return;
    const price = rawPrice * (1 - d * slip);
    const fee = p.qty * price * config.feeRate;
    cash += positionValue(p, price) - fee;
    const trade = closedTrade(p, { price, fee, time }, reason);
    const { pnl } = trade;
    trades.push(trade);
    const sm = summary[symbol];
    sm.trades++;
    sm.pnl += pnl;
    if (pnl > 0) sm.wins++;
    levels.push({ symbol, from: levelFrom.get(symbol) ?? p.entryTime, to: time, stop: p.stopPrice, take: p.takePrice, entry: p.entryPrice });
    levelFrom.delete(symbol);
    markers.push({ symbol, time, side: side === 'long' ? 'sell' : 'buy', price, kind: 'exit', reason });
    positions.delete(symbol);
  };

  /** 분할 익절: 일부만 팔고 나머지는 계속 보유 */
  const sellPart = (symbol: string, time: number, rawPrice: number, portion: number) => {
    const p = positions.get(symbol)!;
    const price = rawPrice * (1 - d * slip);
    const qty = p.qty * portion;
    const fee = qty * price * config.feeRate;
    cash += positionValue({ ...p, qty }, price) - fee;
    positions.set(symbol, applyPartial(strategy, p, { price, qty, fee, time }));
    // 손절선이 여기서 바뀌므로 차트의 선도 나눠 그림
    levels.push({ symbol, from: levelFrom.get(symbol) ?? p.entryTime, to: time, stop: p.stopPrice, take: p.takePrice, entry: p.entryPrice });
    levelFrom.set(symbol, time);
    markers.push({ symbol, time, side: side === 'long' ? 'sell' : 'buy', price, kind: 'exit', reason: 'takeProfit', partial: true });
  };

  // 모든 종목의 봉 시각을 합친 타임라인
  const timeSet = new Set<number>();
  let totalBars = 0;
  for (const s of symbols) {
    for (const c of data[s]) timeSet.add(c.openTime);
    totalBars += data[s].length;
    yield 0;
  }
  const times = [...timeSet].sort((a, b) => a - b);
  let doneBars = 0;
  const rank = new Map(symbols.map((s, i) => [s, i]));

  for (const t of times) {
    const now: string[] = [];
    for (const s of symbols) {
      const c = data[s][idx[s]];
      if (c && c.openTime === t) now.push(s);
    }

    // 준비 구간: 지표·단계 상태만 진행 (매매·기록 없음)
    if (t < tradeFrom) {
      for (const s of now) {
        const i = idx[s];
        decideOnClose(strategy, { candles: data[s], cache: caches[s], index: i, position: null, price: data[s][i].close, seq: seq[s] });
        idx[s]++;
        if (++doneBars % 16 === 0) yield doneBars / totalBars;
      }
      continue;
    }

    // 1) 시가 체결 (청산 먼저 → 자리·현금 확보 후 진입)
    for (const s of now) {
      const pd = pending.get(s);
      if (pd?.action === 'exit' && positions.has(s)) {
        closePosition(s, t, data[s][idx[s]].open, 'rule');
        pending.delete(s);
      }
    }
    for (const s of now) {
      const pd = pending.get(s);
      if (pd?.action === 'enter' && !positions.has(s)) openPosition(s, t, data[s][idx[s]].open, pd.stop, pd.take);
      pending.delete(s);
    }

    // 2) 봉 내부 리스크 청산
    for (const s of now) {
      let p = positions.get(s);
      if (!p) continue;
      const c = data[s][idx[s]];
      let hit = checkRiskExit(strategy, p, c);
      if (hit?.portion) {
        sellPart(s, t, hit.price, hit.portion);
        p = positions.get(s)!;
        // 나눠 판 뒤 같은 봉의 나머지: 분할 익절가에서 종가까지는 반드시 지나갔으므로 종가 쪽으로 새 손절에 닿았으면 손절,
        // 아니고 최종 목표까지 갔으면 익절. (봉 안의 순서를 알 수 없는 저가는 새 손절에 쓰지 않음)
        hit = checkRiskExit(strategy, p, side === 'long' ? { open: hit.price, high: c.high, low: c.close } : { open: hit.price, high: c.close, low: c.low });
      }
      if (hit) closePosition(s, t, hit.price, hit.reason);
      else {
        updatePeak(p, c);
        p.barsHeld++;
      }
    }

    // 3) 봉 마감 평가
    const candidates: { symbol: string; stop?: number; take?: number }[] = [];
    for (const s of now) {
      const i = idx[s];
      const c = data[s][i];
      lastClose[s] = c.close;
      const onStage = (e: StageEvent) => {
        stages.push({ symbol: s, time: e.time, stage: e.stage, total: e.total });
        if (e.stage === 1) summary[s].watches++;
      };
      const ctx: EvalContext = { candles: data[s], cache: caches[s], index: i, position: positions.get(s) ?? null, price: c.close, seq: seq[s], onStage };
      const dec = decideOnClose(strategy, ctx);
      if (dec.action === 'exit') pending.set(s, { action: 'exit' });
      else if (dec.action === 'enter') candidates.push({ symbol: s, stop: dec.stopPrice, take: dec.takePrice });
      if (++doneBars % 16 === 0) yield doneBars / totalBars;
    }
    if (candidates.length) {
      const reserved = [...pending.values()].filter((p) => p.action === 'enter').length;
      const exiting = [...pending.values()].filter((p) => p.action === 'exit').length;
      let free = maxPos - positions.size + exiting - reserved;
      candidates.sort((a, b) => rank.get(a.symbol)! - rank.get(b.symbol)!);
      for (const cnd of candidates) {
        if (free > 0) {
          pending.set(cnd.symbol, { action: 'enter', stop: cnd.stop, take: cnd.take });
          free--;
        } else {
          missed++;
          summary[cnd.symbol].missedBySlots++;
        }
      }
    }

    for (const s of now) idx[s]++;
    // 자산은 이 시각에 마감한 봉의 closeTime 기준으로 기록
    const closeTime = Math.max(...now.map((s) => data[s][idx[s] - 1].closeTime));
    equity.push({ time: closeTime, equity: equityNow() });
  }

  // 기간 종료: 남은 포지션 정리
  for (const s of [...positions.keys()]) {
    const c = data[s][data[s].length - 1];
    closePosition(s, c.closeTime, c.close, 'endOfData');
  }
  if (equity.length) equity[equity.length - 1] = { time: equity[equity.length - 1].time, equity: cash };

  const first = symbols[0];
  const metrics = computeMetrics(trades, equity, config.initialCapital, first ? data[first].filter((c) => c.openTime >= tradeFrom) : [], strategy.timeframe);
  if (symbols.length > 1) {
    // 여러 종목: 각 종목 단순보유 수익률의 평균 (= 균등 분산 보유)
    metrics.buyAndHoldPct = symbols.reduce((a, s) => a + summary[s].buyAndHoldPct, 0) / symbols.length;
  }

  return {
    strategyId: strategy.id,
    config,
    from: times.find((t) => t >= tradeFrom) ?? 0,
    to: equity[equity.length - 1]?.time ?? 0,
    symbols,
    maxPositions: maxPos,
    trades,
    markers,
    stages,
    levels,
    skipped,
    missedBySlots: missed,
    perSymbol: symbols.map((s) => summary[s]),
    equity,
    metrics,
  };
}
