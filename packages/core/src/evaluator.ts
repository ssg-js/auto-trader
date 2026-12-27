import { IndicatorCache } from './indicators';
import type {
  Candle,
  CandlePattern,
  ConditionNode,
  EvalTrace,
  ExitReason,
  GroupNode,
  Operand,
  PatternNode,
  Position,
  RuleNode,
  SequenceNode,
  SequenceStates,
  Strategy,
  Trade,
} from './types';
import { basePattern, patternCount } from './types';

/**
 * 규칙 평가 엔진.
 * - 항상 "마감된 봉" 기준으로 평가한다 (미래 데이터 참조 방지).
 * - 값이 NaN(지표 워밍업 등)이면 해당 조건은 false.
 * - 비어있는 그룹은 false — 실수로 빈 진입 규칙이 매번 매수하는 사고를 막기 위함.
 * - 그룹은 단락평가하지 않는다: 단계(순서) 블록은 매 봉 평가돼야 상태가 정확히 진행되기 때문.
 */
export interface EvalContext {
  candles: Candle[];
  cache: IndicatorCache;
  index: number;
  position?: Position | null;
  /** 포지션 상태 operand 계산용 현재가 (기본: index 봉 종가) */
  price?: number;
  /** 단계 블록 진행 상태. 같은 객체를 다음 봉에도 넘겨야 이어서 진행된다 */
  seq?: SequenceStates;
  /** 단계가 진행될 때 호출 (백테스트 차트의 '지켜볼 자리' 표시용) */
  onStage?: (e: StageEvent) => void;
  /** 전략 변수 (id → 식). decideOnClose 가 전략에서 채워 넣는다 */
  vars?: Record<string, Operand>;
}

export interface StageEvent {
  nodeId: string;
  stage: number; // 막 완료된 단계 번호 (1부터)
  total: number;
  time: number;
  index: number;
}

export function createContext(candles: Candle[], index = candles.length - 1, position?: Position | null): EvalContext {
  return { candles, cache: new IndicatorCache(candles), index, position, seq: {} };
}

export const dirOf = (side: 'long' | 'short' | undefined) => (side === 'short' ? -1 : 1);

export const varMap = (s: Pick<Strategy, 'variables'>): Record<string, Operand> =>
  Object.fromEntries((s.variables ?? []).map((v) => [v.id, v.value]));

/** 단계 캔들이 지금 유효한지 (진행 중인 단계까지, 또는 방금 이 봉에서 완료된 경우) */
function stepMark(ctx: EvalContext, seqId: string, step: number): number | undefined {
  const st = ctx.seq?.[seqId];
  if (!st?.marks || st.marks[step] === undefined) return undefined;
  const now = ctx.candles[ctx.index]?.openTime;
  const valid = step < st.stage || (st.lastResult && st.lastTime === now);
  return valid ? st.marks[step] : undefined;
}

/** openTime 으로 캔들 위치 찾기 (뒤에서부터 — 최근 캔들일수록 빠름) */
function indexOfTime(candles: Candle[], time: number, upTo: number): number {
  for (let i = Math.min(upTo, candles.length - 1); i >= 0; i--) {
    const t = candles[i].openTime;
    if (t === time) return i;
    if (t < time) return -1;
  }
  return -1;
}

const MAX_DEPTH = 16; // 변수가 서로를 참조하다 끝없이 도는 것 방지

export function operandValue(op: Operand, ctx: EvalContext, indexShift = 0, depth = 0): number {
  if (depth > MAX_DEPTH) return NaN;
  switch (op.kind) {
    case 'calc': {
      const a = operandValue(op.a, ctx, indexShift, depth + 1);
      const b = operandValue(op.b, ctx, indexShift, depth + 1);
      switch (op.op) {
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return b === 0 ? NaN : a / b;
        case 'min':
          return Math.min(a, b);
        case 'max':
          return Math.max(a, b);
      }
      return NaN;
    }
    case 'var': {
      const v = ctx.vars?.[op.varId];
      return v ? operandValue(v, ctx, indexShift, depth + 1) : NaN;
    }
    case 'stepCandle': {
      const t = stepMark(ctx, op.seqId, op.step);
      if (t === undefined) return NaN;
      const i = indexOfTime(ctx.candles, t, ctx.index);
      return i >= 0 ? ctx.candles[i][op.field] : NaN;
    }
    case 'stepRange': {
      const t0 = stepMark(ctx, op.seqId, op.from);
      if (t0 === undefined) return NaN;
      const start = indexOfTime(ctx.candles, t0, ctx.index);
      const from = start < 0 ? -1 : start + (op.afterFrom ? 1 : 0);
      let to = ctx.index - indexShift;
      if (op.to !== undefined) {
        const t1 = stepMark(ctx, op.seqId, op.to);
        if (t1 === undefined) return NaN;
        to = indexOfTime(ctx.candles, t1, ctx.index);
      }
      if (from < 0 || to < from) return NaN;
      let v = op.agg === 'max' ? -Infinity : Infinity;
      for (let i = from; i <= to; i++) {
        // of: 그 봉 시점의 값 (지금 봉에서 ctx.index - i 봉 전)
        const x = op.of ? operandValue(op.of, ctx, ctx.index - i, depth + 1) : ctx.candles[i][op.field ?? 'close'];
        if (Number.isNaN(x)) return NaN;
        v = op.agg === 'max' ? Math.max(v, x) : Math.min(v, x);
      }
      return v;
    }
    case 'value':
      return op.value;
    case 'price': {
      const i = ctx.index - (op.offset ?? 0) - indexShift;
      const c = ctx.candles[i];
      return c ? c[op.field] : NaN;
    }
    case 'indicator': {
      const i = ctx.index - (op.offset ?? 0) - indexShift;
      if (i < 0) return NaN;
      const v = ctx.cache.series(op.indicator)[i];
      return v === undefined ? NaN : v;
    }
    case 'position': {
      const pos = ctx.position;
      if (!pos || indexShift !== 0) return NaN;
      const price = ctx.price ?? ctx.candles[ctx.index]?.close ?? NaN;
      const d = dirOf(pos.side);
      if (op.field === 'pnlPct') return (d * (price - pos.entryPrice) / pos.entryPrice) * 100;
      if (op.field === 'barsHeld') return pos.barsHeld;
      if (op.field === 'drawdownFromPeakPct') return (d * (pos.peakPrice - price) / pos.peakPrice) * 100;
      return NaN;
    }
  }
}

function evalCondition(node: ConditionNode, ctx: EvalContext, trace?: EvalTrace): boolean {
  const l = operandValue(node.left, ctx);
  const r = operandValue(node.right, ctx);
  let result = false;
  if (!Number.isNaN(l) && !Number.isNaN(r)) {
    switch (node.comparator) {
      case '>':
        result = l > r;
        break;
      case '>=':
        result = l >= r;
        break;
      case '<':
        result = l < r;
        break;
      case '<=':
        result = l <= r;
        break;
      case 'crossesAbove':
      case 'crossesBelow': {
        const pl = operandValue(node.left, ctx, 1);
        const pr = operandValue(node.right, ctx, 1);
        if (!Number.isNaN(pl) && !Number.isNaN(pr)) {
          result = node.comparator === 'crossesAbove' ? pl <= pr && l > r : pl >= pr && l < r;
        }
        break;
      }
    }
  }
  if (trace) trace[node.id] = { result, left: l, right: r };
  return result;
}

// ───────────────────────── 캔들 패턴 ─────────────────────────

const isBull = (c: Candle) => c.close > c.open;
const isBear = (c: Candle) => c.close < c.open;

/** i 번째 봉에서 패턴이 성립하는지 */
export function matchPattern(candles: Candle[], i: number, pattern: CandlePattern, count?: number): boolean {
  const c = candles[i];
  if (!c) return false;
  const p = candles[i - 1];
  switch (pattern) {
    // 장악형: 뒤 캔들 몸통이 앞 캔들(반대 색) 몸통을 통째로 감쌈
    case 'bullishEngulfing':
      return !!p && isBear(p) && isBull(c) && c.open <= p.close && c.close >= p.open;
    case 'bearishEngulfing':
      return !!p && isBull(p) && isBear(c) && c.open >= p.close && c.close <= p.open;
    // 양봉/음봉: 이 봉 포함 n 개 연속 (예전 consecutive* 도 같은 판정)
    case 'bullish':
    case 'bearish':
    case 'consecutiveBullish':
    case 'consecutiveBearish': {
      const n = patternCount(pattern, count);
      if (i - n + 1 < 0) return false;
      const test = basePattern(pattern) === 'bullish' ? isBull : isBear;
      for (let j = i - n + 1; j <= i; j++) if (!test(candles[j])) return false;
      return true;
    }
  }
}

function evalPattern(node: PatternNode, ctx: EvalContext, trace?: EvalTrace): boolean {
  const result = matchPattern(ctx.candles, ctx.index - (node.offset ?? 0), node.pattern, node.count);
  if (trace) trace[node.id] = { result };
  return result;
}

// ───────────────────────── 단계(순서) 블록 ─────────────────────────

function evalSequence(node: SequenceNode, ctx: EvalContext, trace?: EvalTrace): boolean {
  const steps = node.steps.filter((s) => !s.rule.disabled);
  const total = steps.length;
  const store = (ctx.seq ??= {});
  const st = (store[node.id] ??= { stage: 0, waited: 0, lastTime: -1, lastResult: false });
  const time = ctx.candles[ctx.index]?.openTime ?? ctx.index;

  if (total === 0) {
    if (trace) trace[node.id] = { result: false, stage: 0, total };
    return false;
  }
  // 같은 봉을 다시 평가하면(트레이스 등) 상태를 진행시키지 않고 이전 결과 반환
  if (st.lastTime === time) {
    if (trace) trace[node.id] = { result: st.lastResult, stage: st.stage, total };
    return st.lastResult;
  }
  if (st.lastTime > time) Object.assign(st, { stage: 0, waited: 0 }); // 시간 역행 = 새 데이터 → 초기화

  const advance = () => {
    st.marks = [...(st.stage === 0 ? [] : (st.marks ?? []).slice(0, st.stage)), time];
    st.stage++;
    st.waited = 0;
    ctx.onStage?.({ nodeId: node.id, stage: st.stage, total, time, index: ctx.index });
  };

  let result = false;
  const next = steps[st.stage];
  if (evalNode(next.rule, ctx, trace)) {
    advance();
    if (st.stage >= total) {
      result = true;
      st.stage = 0;
    }
  } else if (st.stage > 0) {
    const restart = (node.restartOnFirst ?? true) && evalNode(steps[0].rule, ctx, trace);
    if (restart) {
      st.stage = 0;
      advance();
    } else {
      st.waited++;
      const limit = steps[st.stage]?.withinBars;
      if (limit && st.waited >= limit) Object.assign(st, { stage: 0, waited: 0 });
    }
  }

  st.lastTime = time;
  st.lastResult = result;
  if (trace) trace[node.id] = { result, stage: result ? total : st.stage, total };
  return result;
}

// ───────────────────────── 그룹 / 공통 ─────────────────────────

export function evalNode(node: RuleNode, ctx: EvalContext, trace?: EvalTrace): boolean {
  switch (node.type) {
    case 'condition':
      return evalCondition(node, ctx, trace);
    case 'pattern':
      return evalPattern(node, ctx, trace);
    case 'sequence':
      return evalSequence(node, ctx, trace);
    case 'group':
      return evalGroup(node, ctx, trace);
  }
}

function evalGroup(node: GroupNode, ctx: EvalContext, trace?: EvalTrace): boolean {
  const active = node.children.filter((c) => !c.disabled);
  let result: boolean;
  if (active.length === 0) {
    result = false;
  } else {
    const results = active.map((c) => evalNode(c, ctx, trace));
    result = node.op === 'AND' ? results.every(Boolean) : results.some(Boolean);
  }
  if (node.negate && active.length > 0) result = !result;
  if (trace) trace[node.id] = { result };
  return result;
}

export function hasActiveRules(group: GroupNode): boolean {
  return group.children.some((c) => !c.disabled);
}

// ───────────────────────── 전략 수준 판단 (백테스트/모의/실전 공용) ─────────────────────────

export type Decision =
  | { action: 'enter'; trace?: EvalTrace; stopPrice?: number; takePrice?: number }
  | { action: 'exit'; reason: ExitReason; trace?: EvalTrace }
  | { action: 'hold'; trace?: EvalTrace };

/** 봉 마감 시점 판단: 포지션 없으면 진입 규칙, 있으면 청산 규칙 */
export function decideOnClose(strategy: Strategy, ctx: EvalContext, withTrace = false): Decision {
  const trace: EvalTrace | undefined = withTrace ? {} : undefined;
  ctx.vars ??= varMap(strategy);
  if (!ctx.position) {
    // 진입 조건을 먼저 평가해 단계 블록 상태는 종목 조건과 상관없이 진행시킨다
    const ok = evalNode(strategy.entry.rule, ctx, trace);
    // 종목 조건: 지금 이 종목이 대상에 드는지 (예: 당일 급등 + 거래량 급증)
    const screened = !strategy.screen || !hasActiveRules(strategy.screen) || evalNode(strategy.screen, ctx, trace);
    if (!ok || !screened) return { action: 'hold', trace };
    // 손절가·목표가를 식으로 정했다면 신호가 난 이 봉에서 계산해 고정
    const at = (op?: Operand) => {
      if (!op) return undefined;
      const v = operandValue(op, ctx);
      return Number.isFinite(v) ? v : NaN;
    };
    return { action: 'enter', trace, stopPrice: at(strategy.exit.stopLossAt), takePrice: at(strategy.exit.takeProfitAt) };
  }
  if (hasActiveRules(strategy.exit.rule)) {
    const ok = evalNode(strategy.exit.rule, ctx, trace);
    if (ok) return { action: 'exit', reason: 'rule', trace };
  }
  return { action: 'hold', trace };
}

/**
 * 체결가가 정해진 뒤 손절가/목표가 확정.
 * 구조적 손절가가 진입가보다 불리한 쪽에 있지 않으면(이미 뚫림) null → 진입하지 않음.
 */
export function entryLevels(
  strategy: Strategy,
  side: 'long' | 'short',
  fillPrice: number,
  signalStop?: number,
  signalTake?: number,
): { stopPrice?: number; takePrice?: number; partialPrice?: number } | null {
  const d = dirOf(side);
  const { stopLossPct, takeProfitPct, takeProfitRR, stopLossAt, takeProfitAt } = strategy.exit;
  let stopPrice: number | undefined;
  if (stopLossAt) {
    if (signalStop === undefined || !Number.isFinite(signalStop)) return null;
    if (d * (fillPrice - signalStop) <= 0) return null;
    stopPrice = signalStop;
  } else if (stopLossPct && stopLossPct > 0) {
    stopPrice = fillPrice * (1 - (d * stopLossPct) / 100);
  }
  let takePrice: number | undefined;
  if (takeProfitAt) {
    // 목표가가 계산되지 않았거나 이미 지나쳤으면(진입가보다 불리한 쪽) 진입하지 않음
    if (signalTake === undefined || !Number.isFinite(signalTake)) return null;
    if (d * (signalTake - fillPrice) <= 0) return null;
    takePrice = signalTake;
  } else if (takeProfitRR && takeProfitRR > 0 && stopPrice !== undefined) {
    takePrice = fillPrice + d * Math.abs(fillPrice - stopPrice) * takeProfitRR;
  } else if (takeProfitPct && takeProfitPct > 0) {
    takePrice = fillPrice * (1 + (d * takeProfitPct) / 100);
  }
  // 분할 익절 가격. 최종 목표보다 멀면(목표가를 식으로 정한 경우) 나눠 팔 일이 없으므로 쓰지 않음
  const { partial } = strategy.exit;
  let partialPrice: number | undefined;
  if (partial?.rr && partial.rr > 0 && stopPrice !== undefined) partialPrice = fillPrice + d * Math.abs(fillPrice - stopPrice) * partial.rr;
  else if (partial?.pct && partial.pct > 0) partialPrice = fillPrice * (1 + (d * partial.pct) / 100);
  if (partialPrice !== undefined && takePrice !== undefined && d * (takePrice - partialPrice) <= 0) partialPrice = undefined;
  return { stopPrice, takePrice, ...(partialPrice !== undefined ? { partialPrice } : {}) };
}

/**
 * 분할 익절 체결을 포지션에 반영: 수량·진입 수수료를 줄이고, 설정돼 있으면 손절가를 본전으로 올린다.
 * 판 부분의 손익은 partial 에 남겨 두었다가 나머지를 정리할 때 거래 1건으로 합친다 (closedTrade).
 */
export function applyPartial(strategy: Strategy, pos: Position, fill: { price: number; qty: number; fee: number; time: number }): Position {
  const d = dirOf(pos.side);
  const qty = Math.min(fill.qty, pos.qty);
  const entryFee = pos.entryFee * (qty / pos.qty);
  const { pnl } = realizedPnl({ ...pos, qty, entryFee }, fill.price, fill.fee);
  const next: Position = {
    ...pos,
    qty: pos.qty - qty,
    entryFee: pos.entryFee - entryFee,
    partial: { time: fill.time, price: fill.price, qty, fees: entryFee + fill.fee, pnl },
  };
  delete next.partialPrice;
  if (strategy.exit.partial?.breakeven && (pos.stopPrice === undefined || d * (pos.entryPrice - pos.stopPrice) > 0)) next.stopPrice = pos.entryPrice;
  return next;
}

/** 포지션을 정리한 거래 기록. 먼저 나눠 판 부분이 있으면 합쳐서 1건으로 (승률·평균이 부풀지 않게) */
export function closedTrade(pos: Position, fill: { price: number; fee: number; time: number }, exitReason: ExitReason): Trade {
  const { partial } = pos;
  const rest = realizedPnl(pos, fill.price, fill.fee);
  const qty = pos.qty + (partial?.qty ?? 0);
  const pnl = rest.pnl + (partial?.pnl ?? 0);
  // 전체 진입 금액 = 수량 × 진입가 + 진입 수수료 (수수료는 수량에 비례)
  const cost = qty * pos.entryPrice + pos.entryFee * (qty / pos.qty);
  return {
    symbol: pos.symbol,
    side: pos.side ?? 'long',
    entryTime: pos.entryTime,
    entryPrice: pos.entryPrice,
    exitTime: fill.time,
    exitPrice: partial ? (pos.qty * fill.price + partial.qty * partial.price) / qty : fill.price,
    qty,
    fees: pos.entryFee + fill.fee + (partial?.fees ?? 0),
    pnl,
    pnlPct: partial ? (pnl / cost) * 100 : rest.pnlPct,
    barsHeld: pos.barsHeld,
    exitReason,
    ...(partial ? { partial } : {}),
  };
}

/** 봉 진행 중 '가장 유리했던 가격' 갱신 (트레일링 스탑용) */
export function updatePeak(pos: Position, bar: { high: number; low: number }) {
  pos.peakPrice = pos.side === 'short' ? Math.min(pos.peakPrice, bar.low) : Math.max(pos.peakPrice, bar.high);
}

/**
 * 가격 기반 리스크 청산(손절/트레일링/익절). 봉 내부 고가/저가로 판정.
 * 같은 봉에서 익절·손절이 동시에 가능하면 보수적으로 손절 우선. 갭이면 시가 체결.
 * portion 이 있으면 그 비율만 파는 분할 익절 — 체결 뒤 applyPartial 로 포지션을 고친다.
 */
export function checkRiskExit(
  strategy: Strategy,
  pos: Position,
  bar: { open: number; high: number; low: number },
): { price: number; reason: ExitReason; portion?: number } | null {
  const short = pos.side === 'short';
  const { stopLossPct, takeProfitPct, trailingStopPct } = strategy.exit;

  const stops: { level: number; reason: ExitReason }[] = [];
  if (pos.stopPrice !== undefined) stops.push({ level: pos.stopPrice, reason: 'stopLoss' });
  else if (stopLossPct && stopLossPct > 0)
    stops.push({ level: pos.entryPrice * (short ? 1 + stopLossPct / 100 : 1 - stopLossPct / 100), reason: 'stopLoss' });
  if (trailingStopPct && trailingStopPct > 0)
    stops.push({ level: pos.peakPrice * (short ? 1 + trailingStopPct / 100 : 1 - trailingStopPct / 100), reason: 'trailingStop' });

  // 진입가에 가장 가까운(먼저 걸리는) 스탑부터
  stops.sort((a, b) => (short ? a.level - b.level : b.level - a.level));
  for (const s of stops) {
    if (!short && bar.low <= s.level) return { price: Math.min(bar.open, s.level), reason: s.reason };
    if (short && bar.high >= s.level) return { price: Math.max(bar.open, s.level), reason: s.reason };
  }

  const tp =
    pos.takePrice ??
    (takeProfitPct && takeProfitPct > 0 ? pos.entryPrice * (short ? 1 - takeProfitPct / 100 : 1 + takeProfitPct / 100) : undefined);
  const sellPct = strategy.exit.partial?.sellPct;
  if (pos.partialPrice !== undefined && sellPct && sellPct > 0 && sellPct < 100) {
    const p = pos.partialPrice;
    const d = short ? -1 : 1;
    const reached = d * ((short ? bar.low : bar.high) - p) >= 0;
    // 시가가 이미 최종 목표를 넘었으면 나눌 것 없이 전부 (아래에서 처리)
    const past = tp !== undefined && d * (bar.open - tp) >= 0;
    if (reached && !past) return { price: d * (bar.open - p) > 0 ? bar.open : p, reason: 'takeProfit', portion: sellPct / 100 };
  }
  if (tp !== undefined) {
    if (!short && bar.high >= tp) return { price: Math.max(bar.open, tp), reason: 'takeProfit' };
    if (short && bar.low <= tp) return { price: Math.min(bar.open, tp), reason: 'takeProfit' };
  }
  return null;
}

/** 지금 기준 손절가·목표가 (checkRiskExit 와 같은 기준). 거래소에 미리 걸어 둘 주문 가격 */
export function riskLevels(strategy: Strategy, pos: Position): { stop?: number; stopReason?: ExitReason; take?: number } {
  const d = dirOf(pos.side);
  const { stopLossPct, takeProfitPct, trailingStopPct } = strategy.exit;
  const fixed = pos.stopPrice ?? (stopLossPct && stopLossPct > 0 ? pos.entryPrice * (1 - (d * stopLossPct) / 100) : undefined);
  const trail = trailingStopPct && trailingStopPct > 0 ? pos.peakPrice * (1 - (d * trailingStopPct) / 100) : undefined;
  const take = pos.takePrice ?? (takeProfitPct && takeProfitPct > 0 ? pos.entryPrice * (1 + (d * takeProfitPct) / 100) : undefined);
  // 둘 다 있으면 먼저 걸리는 쪽
  if (trail !== undefined && (fixed === undefined || d * (trail - fixed) > 0)) return { stop: trail, stopReason: 'trailingStop', take };
  return { stop: fixed, stopReason: fixed === undefined ? undefined : 'stopLoss', take };
}

/** 포지션 평가금액 (롱: 수량×가격, 숏: 증거금 + 미실현손익) */
export function positionValue(pos: Position, price: number): number {
  return pos.qty * pos.entryPrice + dirOf(pos.side) * pos.qty * (price - pos.entryPrice);
}

/** 수수료 차감 손익 */
export function realizedPnl(pos: Position, exitPrice: number, exitFee: number) {
  const pnl = dirOf(pos.side) * pos.qty * (exitPrice - pos.entryPrice) - pos.entryFee - exitFee;
  const cost = pos.qty * pos.entryPrice + pos.entryFee;
  return { pnl, pnlPct: (pnl / cost) * 100 };
}
