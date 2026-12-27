/**
 * 전략 스키마 — 웹/앱/서버가 모두 공유하는 "단일 진실 공급원".
 *
 * 전략은 플로우차트처럼 블록(노드)을 조립해서 만든다.
 *   - GroupNode     : AND / OR 로 하위 블록을 묶는다 (NOT 은 negate 플래그)
 *   - ConditionNode : [좌변] [비교연산] [우변]  예) RSI(14) < 30, EMA(9) crossesAbove EMA(21)
 *   - Operand       : 가격, 지표, 고정값, (청산 전용) 포지션 상태
 *
 * 이 JSON 그대로 저장/전송/버전관리 되며, 백테스트·모의투자·실전이 모두 같은 평가 엔진을 쓴다.
 */

export const TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d'] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '6h': 21_600_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
};

export interface Candle {
  openTime: number; // ms epoch
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  /** 거래량 중 시장가로 산 양 (공격적 매수). 자료가 없으면 비움 */
  takerBuy?: number;
}

export type PriceField = 'open' | 'high' | 'low' | 'close' | 'volume';

export type IndicatorType = 'SMA' | 'EMA' | 'RSI' | 'MACD' | 'BB' | 'ATR' | 'STOCH' | 'HIGHEST' | 'LOWEST' | 'VOLUME_SMA' | 'DAY_CHANGE' | 'RVOL' | 'VWAP' | 'TAKER_BUY';

export interface IndicatorRef {
  type: IndicatorType;
  params: Record<string, number>;
  /** 다중 출력 지표의 출력 선택. MACD: macd|signal|histogram, BB: upper|middle|lower, STOCH: k|d */
  output?: string;
  /** 입력 가격 (기본 close) */
  source?: PriceField;
}

export type PositionField = 'pnlPct' | 'barsHeld' | 'drawdownFromPeakPct';

export const CALC_OPS = ['+', '-', '*', '/', 'min', 'max'] as const;
export type CalcOp = (typeof CALC_OPS)[number];

export type Operand =
  | { kind: 'price'; field: PriceField; /** n 봉 전 값 */ offset?: number }
  | { kind: 'indicator'; indicator: IndicatorRef; offset?: number }
  | { kind: 'value'; value: number }
  /** 청산 규칙에서만 의미 있음 (포지션 없으면 NaN → 조건 false) */
  | { kind: 'position'; field: PositionField }
  /** 계산식: a (연산) b. 예) 저가 - ATR × 0.5 = calc(-, 저가, calc(*, ATR, 0.5)) */
  | { kind: 'calc'; op: CalcOp; a: Operand; b: Operand }
  /** 전략에 정의한 변수 */
  | { kind: 'var'; varId: string }
  /** 단계 블록에서 step 번째(0부터) 단계가 충족된 그 캔들의 가격 */
  | { kind: 'stepCandle'; seqId: string; step: number; field: PriceField }
  /**
   * 단계 캔들 from 부터 to(없으면 지금 봉)까지 구간의 최고/최저 — 예) 두 바닥 사이 최고가 = 넥라인
   *  - afterFrom: 시작 단계 캔들은 빼고 그 다음 봉부터 (예: 상승 장악형 "다음" 캔들들 중 최저가 = 두 번째 바닥)
   *  - of: 가격 대신 이 값(지표 등)을 봉마다 계산해 최고/최저 (예: 구간 중 RSI 최저값). 있으면 field 는 무시
   */
  | { kind: 'stepRange'; seqId: string; from: number; to?: number; afterFrom?: boolean; field?: PriceField; of?: Operand; agg: 'max' | 'min' };

/** 이름 붙인 계산값. 조건·손절·익절 어디서든 { kind:'var' } 로 다시 쓴다 */
export interface Variable {
  id: string;
  name: string;
  value: Operand;
}

export const COMPARATORS = ['>', '>=', '<', '<=', 'crossesAbove', 'crossesBelow'] as const;
export type Comparator = (typeof COMPARATORS)[number];

export interface ConditionNode {
  id: string;
  type: 'condition';
  left: Operand;
  comparator: Comparator;
  right: Operand;
  label?: string;
  disabled?: boolean;
}

export interface GroupNode {
  id: string;
  type: 'group';
  op: 'AND' | 'OR';
  negate?: boolean;
  children: RuleNode[];
  label?: string;
  disabled?: boolean;
}

/** 캔들 모양 블록 (참/거짓) */
export const CANDLE_PATTERNS = [
  'bullish',
  'bearish',
  'bullishEngulfing',
  'bearishEngulfing',
  'consecutiveBullish',
  'consecutiveBearish',
] as const;
export type CandlePattern = (typeof CANDLE_PATTERNS)[number];

/** 화면 목록에 보이는 패턴. consecutive* 는 예전 저장본 호환용으로만 남김 (양봉/음봉 + 개수로 표현) */
export const PICKABLE_PATTERNS = ['bullish', 'bearish', 'bullishEngulfing', 'bearishEngulfing'] as const satisfies readonly CandlePattern[];

/** 개수(연속) 칸이 있는 패턴인지 */
export const isCountPattern = (p: CandlePattern) =>
  p === 'bullish' || p === 'bearish' || p === 'consecutiveBullish' || p === 'consecutiveBearish';

/** 예전 consecutiveBullish/Bearish 를 양봉/음봉으로 바꿔 부름 */
export const basePattern = (p: CandlePattern): CandlePattern =>
  p === 'consecutiveBullish' ? 'bullish' : p === 'consecutiveBearish' ? 'bearish' : p;

/** 연속 개수. 양봉/음봉은 기본 1, 예전 consecutive* 는 기본 3 */
export const patternCount = (p: CandlePattern, count?: number): number =>
  Math.max(1, Math.floor(count ?? (p.startsWith('consecutive') ? 3 : 1)));

export interface PatternNode {
  id: string;
  type: 'pattern';
  pattern: CandlePattern;
  /** 양봉/음봉: 이 봉 포함 연속 개수 (기본 1). 예전 consecutive* 는 기본 3 */
  count?: number;
  /** n 봉 전 캔들 기준 */
  offset?: number;
  label?: string;
  disabled?: boolean;
}

/**
 * 단계(순서) 블록 — "A 가 나온 뒤, 그다음 캔들들에서 B, 그 뒤에 C" 를 표현.
 * 봉이 마감될 때마다 '다음 단계' 하나만 확인하고, 충족되면 단계가 올라간다 (한 봉에 최대 1단계).
 * 마지막 단계까지 충족되는 봉에서만 true 를 내고 처음으로 돌아간다.
 */
export interface SequenceStep {
  id: string;
  label?: string;
  rule: GroupNode;
  /** 이전 단계가 충족된 뒤 이 봉 수 안에 충족돼야 함. 넘기면 처음부터 */
  withinBars?: number;
}

export interface SequenceNode {
  id: string;
  type: 'sequence';
  steps: SequenceStep[];
  /** 기다리는 중에 1단계 조건이 다시 나오면 1단계부터 다시 (예: 새로운 첫 바닥). 기본 true */
  restartOnFirst?: boolean;
  label?: string;
  disabled?: boolean;
}

export type RuleNode = ConditionNode | GroupNode | PatternNode | SequenceNode;

/** 단계 블록의 진행 상태 (봇은 이걸 저장해 두고 다음 봉에 이어서 평가) */
export interface SequenceState {
  stage: number; // 완료된 단계 수
  waited: number; // 마지막 단계 이후 지난 봉 수
  lastTime: number; // 마지막으로 평가한 봉의 openTime (같은 봉 중복 평가 방지)
  lastResult: boolean;
  /** 각 단계가 충족된 캔들의 openTime (단계 캔들 값 계산용) */
  marks?: number[];
}
export type SequenceStates = Record<string, SequenceState>;

export type Sizing =
  | { type: 'percentOfEquity'; value: number } // 총 자산(현금 + 보유 평가액)의 n%
  | { type: 'percentOfFree'; value: number } // 남은 현금의 n%
  | { type: 'fixedQuote'; value: number }; // 고정 금액 (USDT)

export interface EntryConfig {
  rule: GroupNode;
  sizing: Sizing;
}

export interface ExitConfig {
  /** 지표 기반 청산 규칙. 자식이 없으면 사용하지 않음 */
  rule: GroupNode;
  takeProfitPct?: number;
  stopLossPct?: number;
  trailingStopPct?: number;
  /**
   * 구조적 손절: 진입 신호가 난 봉에서 이 값을 계산해 손절가로 고정.
   * 예) 최근 2봉 최저가 = 두 번째 바닥의 저가 → { kind:'indicator', indicator:{ type:'LOWEST', params:{period:2}, source:'low' } }
   */
  stopLossAt?: Operand;
  /** 손익비 익절: 목표가 = 진입가 ± (진입가와 손절가 거리 × R). 손절(구조적 또는 %)이 있어야 동작 */
  takeProfitRR?: number;
  /** 목표가 직접 지정: 진입 신호가 난 봉에서 이 값을 계산해 목표가로 고정 (예: 넥라인, 진입가 + ATR×2) */
  takeProfitAt?: Operand;
  /** 분할 익절: 최종 목표 전에 일부를 먼저 판다 */
  partial?: PartialConfig;
}

export interface PartialConfig {
  /** 어디서 팔지 — 손절 폭의 몇 배(rr) 또는 진입가 대비 %(pct) 중 하나 */
  rr?: number;
  pct?: number;
  /** 보유 수량의 몇 % 를 팔지 (1~99) */
  sellPct: number;
  /** 팔고 나서 남은 수량의 손절가를 진입가(본전)로 옮김 */
  breakeven?: boolean;
}

/**
 * 대상 종목
 *  - single: symbol 하나만
 *  - list:   직접 고른 여러 종목
 *  - all:    거래소의 모든 종목 중 조건(거래대금 등)을 통과한 종목 전체를 감시
 * 여러 종목일 때는 각 종목을 독립적으로 평가하고, 신호가 난 종목에 진입한다 (동시 보유 한도 내에서).
 */
export interface Universe {
  mode: 'single' | 'list' | 'all';
  symbols?: string[];
  /** all: 기준 통화 (기본 USDT) */
  quote?: string;
  /** all: 최근 24시간 거래대금 하한 (quote 기준, 예: 10,000,000 USDT) */
  minQuoteVolume24h?: number;
  /** all: 거래대금 상위 N 개만 (기본 100) */
  maxSymbols?: number;
  /** 제외할 종목 */
  exclude?: string[];
}

export interface Strategy {
  id: string;
  name: string;
  description?: string;
  /** 처음 보는 사람을 위한 해설 (전략의 아이디어, 왜 이렇게 하는지). 빈 줄로 문단 구분 */
  guide?: string;
  /** 단일 종목 모드의 종목 (e.g. BTCUSDT) */
  symbol: string;
  /** 없으면 single (symbol 사용) */
  universe?: Universe;
  /**
   * 종목 조건 (① 무엇을 거래할까): 대상 종목 중 '지금 이 조건을 통과한 종목'만 진입 후보가 된다.
   * 예) 당일 10% 이상 상승 + 거래량 평소 5배 이상. 봉마다 종목별로 다시 확인 (그날 조건이 맞는 종목만).
   * 진입 조건(단계 블록 등)은 이 조건과 상관없이 계속 진행되고, 진입하는 순간에만 이 조건을 본다.
   * 보유 중인 포지션의 청산에는 영향 없음. 비었거나 없으면 모든 종목 통과.
   */
  screen?: GroupNode;
  /** 이름 붙인 계산값 (조건·손절·익절에서 재사용) */
  variables?: Variable[];
  /** 동시에 보유할 수 있는 최대 종목 수 (기본: 단일 1, 여러 종목 3). 같은 종목은 1포지션만 */
  maxPositions?: number;
  timeframe: Timeframe;
  /** long = 오르면 수익, short = 내리면 수익 (숏은 백테스트·모의투자만, 실전은 선물 지원 후) */
  side: 'long' | 'short';
  entry: EntryConfig;
  exit: ExitConfig;
  version: number;
  createdAt: number;
  updatedAt: number;
}

// ───────────────────────── 실행 관련 ─────────────────────────

export type TradingMode = 'backtest' | 'paper' | 'live';

export interface Position {
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  entryPrice: number;
  entryTime: number;
  barsHeld: number;
  /** 트레일링 스탑 계산용 '가장 유리했던 가격' (롱: 최고가, 숏: 최저가) */
  peakPrice: number;
  entryFee: number;
  /** 진입 시 고정된 손절가 / 목표가 */
  stopPrice?: number;
  takePrice?: number;
  /** 분할 익절할 가격. 진입할 때 정하고, 일부를 팔고 나면 지운다 */
  partialPrice?: number;
  /** 이미 나눠 판 부분 (qty·entryFee 는 남은 수량 기준) */
  partial?: PartialExit;
}

/** 분할 익절로 먼저 판 부분 */
export interface PartialExit {
  time: number;
  price: number;
  qty: number;
  /** 이 부분의 진입 + 청산 수수료 */
  fees: number;
  /** 수수료 차감 손익 */
  pnl: number;
}

export type ExitReason = 'rule' | 'takeProfit' | 'stopLoss' | 'trailingStop' | 'endOfData' | 'manual';

export interface Trade {
  symbol: string;
  side: 'long' | 'short';
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  qty: number;
  fees: number;
  pnl: number; // 수수료 차감 후 (quote)
  pnlPct: number; // 진입 금액 대비 %
  barsHeld: number;
  exitReason: ExitReason;
  /** 분할 익절이 있었으면 먼저 판 부분. qty·fees·pnl 은 전체 합계, exitPrice 는 평균 청산가 */
  partial?: PartialExit;
}

export interface EquityPoint {
  time: number;
  equity: number;
}

/** 조건 블록별 평가 결과 — UI 에서 "왜 신호가 떴는지" 플로우차트 위에 표시 */
export type EvalTrace = Record<string, { result: boolean; left?: number; right?: number; stage?: number; total?: number }>;

// ───────────────────────── 대상 종목 헬퍼 ─────────────────────────

/** 종목 조건이 실제로 켜져 있는지 */
export const hasScreen = (s: Pick<Strategy, 'screen'>) => !!s.screen?.children.some((c) => !c.disabled);

/** 전략 안의 모든 규칙 트리 (지표·변수 사용처를 훑을 때) */
export function ruleRoots(s: Pick<Strategy, 'entry' | 'exit' | 'screen'>): GroupNode[] {
  return [s.entry.rule, s.exit.rule, ...(s.screen ? [s.screen] : [])];
}

export const universeMode = (s: Pick<Strategy, 'universe'>) => s.universe?.mode ?? 'single';
export const isMultiSymbol = (s: Pick<Strategy, 'universe'>) => universeMode(s) !== 'single';
export const maxPositionsOf = (s: Pick<Strategy, 'universe' | 'maxPositions'>) =>
  Math.max(1, s.maxPositions ?? (isMultiSymbol(s) ? 3 : 1));

/** 목록 모드의 종목 (거래소 조회 없이 알 수 있는 경우). all 모드는 서버가 거래소에서 조회 */
export function staticSymbols(s: Pick<Strategy, 'universe' | 'symbol'>): string[] | null {
  const mode = universeMode(s);
  if (mode === 'single') return [s.symbol];
  if (mode === 'list') {
    const ex = new Set(s.universe?.exclude ?? []);
    return [...new Set((s.universe?.symbols ?? []).map((x) => x.trim().toUpperCase()).filter((x) => x && !ex.has(x)))];
  }
  return null;
}

export function describeUniverse(s: Pick<Strategy, 'universe' | 'symbol' | 'maxPositions'>): string {
  const u = s.universe;
  switch (universeMode(s)) {
    case 'single':
      return s.symbol;
    case 'list':
      return `${staticSymbols(s)!.length}개 종목`;
    case 'all':
      return `전체 ${u?.quote ?? 'USDT'} 상위 ${u?.maxSymbols ?? 100}`;
  }
}
