import { defaultIndicatorRef, INDICATORS } from './indicators';
import { sequencesOf, walkOperand, walkRuleOperands } from './tree';
import {
  CALC_OPS,
  CANDLE_PATTERNS,
  COMPARATORS,
  TIMEFRAMES,
  type CandlePattern,
  type ConditionNode,
  type GroupNode,
  type Operand,
  type PatternNode,
  type RuleNode,
  type SequenceNode,
  type SequenceStep,
  type Strategy,
} from './types';

export function uid(prefix = 'n'): string {
  const rnd =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rnd}`;
}

export function newGroup(op: 'AND' | 'OR' = 'AND', children: RuleNode[] = []): GroupNode {
  return { id: uid('g'), type: 'group', op, children };
}

export function newCondition(left?: Operand, comparator: ConditionNode['comparator'] = '<', right?: Operand): ConditionNode {
  return {
    id: uid('c'),
    type: 'condition',
    left: left ?? { kind: 'indicator', indicator: defaultIndicatorRef('RSI') },
    comparator,
    right: right ?? { kind: 'value', value: 30 },
  };
}

export function newPattern(pattern: CandlePattern = 'bullishEngulfing', count?: number): PatternNode {
  return { id: uid('p'), type: 'pattern', pattern, ...(count ? { count } : {}) };
}

export function newStep(children: RuleNode[] = [newPattern()], withinBars?: number, label?: string): SequenceStep {
  return { id: uid('st'), rule: newGroup('AND', children), ...(withinBars ? { withinBars } : {}), ...(label ? { label } : {}) };
}

export function newSequence(steps: SequenceStep[] = [newStep(), newStep(undefined, 10)]): SequenceNode {
  return { id: uid('q'), type: 'sequence', steps, restartOnFirst: true };
}

export const ind = (type: keyof typeof INDICATORS, params?: Record<string, number>, output?: string): Operand => {
  const ref = defaultIndicatorRef(type);
  return { kind: 'indicator', indicator: { ...ref, params: { ...ref.params, ...params }, output: output ?? ref.output } };
};
export const price = (field: 'open' | 'high' | 'low' | 'close' | 'volume' = 'close'): Operand => ({ kind: 'price', field });
export const val = (value: number): Operand => ({ kind: 'value', value });

export function newStrategy(partial: Partial<Strategy> = {}): Strategy {
  const now = Date.now();
  return {
    id: uid('s'),
    name: '새 전략',
    symbol: 'BTCUSDT',
    timeframe: '1h',
    side: 'long',
    entry: { rule: newGroup('AND', [newCondition()]), sizing: { type: 'percentOfEquity', value: 20 } },
    exit: { rule: newGroup('OR', []), takeProfitPct: 5, stopLossPct: 3 },
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

/** 시작용 템플릿 */
export function strategyTemplates(): Strategy[] {
  return [
    newStrategy({
      name: 'RSI 과매도 반등 (추세 필터)',
      description: '200 EMA 위 상승추세에서 RSI 가 30 을 상향 돌파하면 매수, RSI 70 이상 또는 익절/손절 시 매도',
      entry: {
        rule: newGroup('AND', [
          newCondition(ind('RSI', { period: 14 }), 'crossesAbove', val(30)),
          newCondition(price('close'), '>', ind('EMA', { period: 200 })),
        ]),
        sizing: { type: 'percentOfEquity', value: 25 },
      },
      exit: { rule: newGroup('OR', [newCondition(ind('RSI', { period: 14 }), '>', val(70))]), takeProfitPct: 6, stopLossPct: 3 },
    }),
    newStrategy({
      name: 'EMA 골든크로스',
      description: 'EMA 9 가 EMA 21 을 상향 돌파하면 매수, 하향 돌파하면 매도. 트레일링 스탑 3%',
      entry: {
        rule: newGroup('AND', [newCondition(ind('EMA', { period: 9 }), 'crossesAbove', ind('EMA', { period: 21 }))]),
        sizing: { type: 'percentOfEquity', value: 30 },
      },
      exit: {
        rule: newGroup('OR', [newCondition(ind('EMA', { period: 9 }), 'crossesBelow', ind('EMA', { period: 21 }))]),
        stopLossPct: 2,
        trailingStopPct: 3,
      },
    }),
    newStrategy({
      name: '볼린저 하단 + 거래량 증가',
      description: '종가가 볼린저 하단 아래이고 거래량이 평균 이상이면 매수, 중심선 회복 시 매도',
      timeframe: '15m',
      entry: {
        rule: newGroup('AND', [
          newCondition(price('close'), '<', ind('BB', { period: 20, stdDev: 2 }, 'lower')),
          newCondition(price('volume'), '>', ind('VOLUME_SMA', { period: 20 })),
        ]),
        sizing: { type: 'fixedQuote', value: 500 },
      },
      exit: { rule: newGroup('OR', [newCondition(price('close'), '>', ind('BB', { period: 20, stdDev: 2 }, 'middle'))]), stopLossPct: 2.5 },
    }),
    ...rossCameronRsiTemplates(),
    rossCameronSurgeTemplate(),
  ];
}

const GUIDE_LONG = `RSI가 30 아래로 내려가면 "많이 팔렸으니 곧 오른다"고 바로 사기 쉽지만, 실제로는 거기서 더 빠지는 경우가 많습니다. 이 전략은 RSI 30 아래를 "지켜볼 자리"로만 쓰고, 바닥이 두 번 만들어지면서 파는 힘이 약해진 걸 확인한 뒤에 롱으로 들어갑니다. 데이 트레이더 로스 카메론의 방식으로 소개된 RSI 쌍바닥 매매법을 블록으로 옮긴 것입니다.

① 지켜볼 자리 — RSI 30~70(보통 구간)에서 음봉이 연달아 나오다가, 3번째 음봉이 끝났을 때 RSI가 30 아래로 내려갑니다. 아직 사지 않고 지켜보기만 합니다. (백테스트 차트의 노란 숫자 1)

② 첫 번째 바닥 + 상승 장악형 — 그 음봉부터 이어지는 캔들 중 가장 낮은 저가가 첫 번째 바닥입니다(변수 「첫 번째 바닥」). 그 뒤 상승 장악형(바로 앞 음봉의 몸통보다 큰 몸통의 양봉)이 나오고, 그 봉이 끝났을 때 RSI가 30 이상으로 올라와 있어야 합니다. 여기서도 아직 사지 않습니다.

③ 두 번째 바닥 + 상승 장악형 → 진입 — 장악형 다음 캔들들이 한 번 더 눌리는데, 그동안 RSI가 30 아래로 다시 빠지지 않고 버텨야 합니다. 이때 가장 낮은 저가가 두 번째 바닥입니다(변수 「두 번째 바닥」). 두 번째 바닥 캔들의 다음다음 캔들부터 상승 장악형이 나오면 그 봉 종가에 롱으로 들어갑니다. (백테스트는 봉이 끝난 뒤 다음 봉 시가에 체결합니다)

손절은 두 번째 바닥, 목표는 진입가에서 손절 폭(진입가 − 손절가)의 3배 위입니다. 네 번 중 한 번만 맞아도 손해가 나지 않는 구조입니다 (수수료 제외).

이 템플릿에서 임의로 정한 값 (원래 설명에 없는 부분, 블록에서 바꿀 수 있음): ② 는 ① 이후 24봉 안에, ③ 은 ② 이후 36봉 안에 나와야 하고, 넘기면 처음부터 다시 봅니다. 기다리는 중에 ① 이 새로 나오면 그 자리부터 다시 셉니다.`;

const GUIDE_SHORT = `쌍바닥 전략을 위아래로 뒤집은 것입니다. RSI가 70 위로 올라갔다고 바로 팔지 않고, 꼭대기가 두 번 만들어지는 걸 확인한 뒤 숏(공매도)으로 들어갑니다.

① 지켜볼 자리 — RSI 30~70 에서 양봉이 연달아 나오다가 3번째 양봉이 끝났을 때 RSI가 70 위로 올라갑니다.

② 첫 번째 꼭대기 + 하락 장악형 — 그 양봉부터 가장 높은 고가가 첫 번째 꼭대기. 그 뒤 하락 장악형(앞 양봉 몸통보다 큰 몸통의 음봉)이 나오고 그 봉 종가에서 RSI가 70 이하로 내려와 있어야 합니다.

③ 두 번째 꼭대기 + 하락 장악형 → 진입 — 장악형 다음 캔들들이 RSI 70 위로 다시 올라가지 않고 한 번 더 오른 꼭대기가 두 번째 꼭대기. 그 캔들의 다음다음 캔들부터 하락 장악형이 나오면 숏으로 들어갑니다.

손절은 두 번째 꼭대기, 목표는 손절 폭의 3배 아래. 숏은 아직 백테스트·모의투자에서만 실행됩니다 (실전은 선물 지원 후).

이 템플릿에서 임의로 정한 값: ② 는 ① 이후 24봉, ③ 은 ② 이후 36봉 안.`;

/**
 * 로스 카메론 RSI 쌍바닥 / 쌍봉 (1시간봉)
 *  1단계: 음봉 3개 연속 — 앞 두 음봉은 RSI 30~70, 3번째 음봉 종가에서 RSI < 30  → 지켜볼 자리
 *  2단계: 상승 장악형 + 그 봉 RSI ≥ 30   (1단계 캔들~이 캔들 중 최저가 = 첫 번째 바닥)
 *  3단계: 상승 장악형, 단 2단계 다음 봉부터 지금까지 RSI 가 계속 30 이상이고
 *         그 구간 최저가(두 번째 바닥)가 지금 봉과 직전 봉보다 낮음 = 두 번째 바닥의 다음다음 캔들 이후  → 진입
 *  손절: 두 번째 바닥, 목표: 손절 폭의 3배
 * 숏은 전부 뒤집기.
 */
export function rossCameronRsiTemplates(): Strategy[] {
  return [rossCameron('long'), rossCameron('short')];
}

/** 쌍바닥 롱을 '오늘 급등한 종목'에서만: 당일 10% 이상 상승 + 거래량 평소의 5배 이상 (5분봉, 거래대금 상위 150종목) */
export function rossCameronSurgeTemplate(): Strategy {
  const base = rossCameron('long');
  return {
    ...base,
    name: 'RSI 쌍바닥 (로스 카메론) · 롱 · 급등 종목만',
    description: '당일 10% 이상 오르고 거래량이 평소의 5배 이상인 종목에서만, 5분봉 RSI 쌍바닥 후 상승 장악형에 진입. 손절 두 번째 바닥, 목표 3R',
    guide: `오늘 크게 오르면서 거래가 몰린 종목만 골라, 잠깐 눌렸다가 다시 오르는 자리를 노립니다. 종목은 봉마다 다시 확인하므로 그날 조건에 맞는 종목만 진입 후보가 됩니다. 조건이 까다로워 신호가 드뭅니다.\n\n${base.guide}`,
    timeframe: '5m',
    universe: { mode: 'all', quote: 'USDT', minQuoteVolume24h: 1_000_000, maxSymbols: 150 },
    maxPositions: 3,
    screen: newGroup('AND', [
      { ...newCondition(ind('DAY_CHANGE'), '>=', val(10)), label: '당일 10% 이상 상승' },
      { ...newCondition(ind('RVOL', { days: 10 }), '>=', val(5)), label: '거래량 평소의 5배 이상' },
    ]),
  };
}

function rossCameron(side: 'long' | 'short'): Strategy {
  const long = side === 'long';
  const rsi = (offset = 0): Operand => ({ ...ind('RSI', { period: 14 }), ...(offset ? { offset } : {}) });
  const px = (offset = 0): Operand => ({ kind: 'price', field: long ? 'low' : 'high', ...(offset ? { offset } : {}) });
  const agg = long ? 'min' : 'max';
  const inZone = (offset: number) => [newCondition(rsi(offset), '>=', val(30)), newCondition(rsi(offset), '<=', val(70))];
  const run = newPattern(long ? 'bearish' : 'bullish', 3);
  const engulf = () => newPattern(long ? 'bullishEngulfing' : 'bearishEngulfing');

  const firstVar = uid('v');
  const secondVar = uid('v');
  const seq = newSequence([
    newStep(
      [run, ...inZone(2), ...inZone(1), newCondition(rsi(), long ? '<' : '>', val(long ? 30 : 70))],
      undefined,
      long ? '음봉 3개째에 RSI 30 아래로 (지켜볼 자리)' : '양봉 3개째에 RSI 70 위로 (지켜볼 자리)',
    ),
    newStep([engulf(), newCondition(rsi(), long ? '>=' : '<=', val(long ? 30 : 70))], 24, long ? '상승 장악형 + RSI 30 이상' : '하락 장악형 + RSI 70 이하'),
    newStep([], 36, long ? '두 번째 바닥 뒤 상승 장악형 → 진입' : '두 번째 꼭대기 뒤 하락 장악형 → 진입'),
  ]);
  const stepRange = (extra: Partial<Extract<Operand, { kind: 'stepRange' }>>): Operand => ({ kind: 'stepRange', seqId: seq.id, from: 1, agg, ...extra });
  seq.steps[2].rule.children = [
    engulf(),
    // 장악형 다음 봉부터 지금까지 RSI 가 30 아래로(숏: 70 위로) 빠진 적 없음
    newCondition(stepRange({ afterFrom: true, of: rsi() }), long ? '>=' : '<=', val(long ? 30 : 70)),
    // 두 번째 바닥이 지금 봉·직전 봉이 아님 = 바닥 캔들의 다음다음 캔들부터
    newCondition({ kind: 'var', varId: secondVar }, long ? '<' : '>', { kind: 'calc', op: agg, a: px(1), b: px() }),
  ];

  const name = long ? '바닥' : '꼭대기';
  return newStrategy({
    name: long ? 'RSI 쌍바닥 (로스 카메론) · 롱' : 'RSI 쌍봉 (로스 카메론) · 숏',
    guide: long ? GUIDE_LONG : GUIDE_SHORT,
    description: long
      ? '음봉 3개째 RSI 30↓ → 상승 장악형(RSI 30↑) → RSI 30 위에서 두 번째 바닥 후 상승 장악형 시 진입. 손절 두 번째 바닥, 목표 3R'
      : '양봉 3개째 RSI 70↑ → 하락 장악형(RSI 70↓) → RSI 70 아래에서 두 번째 꼭대기 후 하락 장악형 시 진입. 손절 두 번째 꼭대기, 목표 3R',
    timeframe: '1h',
    side,
    entry: { rule: newGroup('AND', [seq]), sizing: { type: 'percentOfEquity', value: 20 } },
    variables: [
      { id: firstVar, name: `첫 번째 ${name}`, value: { kind: 'stepRange', seqId: seq.id, from: 0, to: 1, field: long ? 'low' : 'high', agg } },
      { id: secondVar, name: `두 번째 ${name}`, value: stepRange({ afterFrom: true, field: long ? 'low' : 'high' }) },
    ],
    exit: { rule: newGroup('OR', []), stopLossAt: { kind: 'var', varId: secondVar }, takeProfitRR: 3 },
  });
}

// ───────────────────────── 검증 ─────────────────────────

export interface ValidationIssue {
  path: string;
  message: string;
}

export function validateStrategy(s: Strategy): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!s.name?.trim()) issues.push({ path: 'name', message: '전략 이름이 필요합니다' });
  const mode = s.universe?.mode ?? 'single';
  const symOk = (x: string) => /^[A-Z0-9]{5,20}$/.test(x ?? '');
  if (mode === 'single' && !symOk(s.symbol)) issues.push({ path: 'symbol', message: '심볼 형식이 올바르지 않습니다 (예: BTCUSDT)' });
  if (mode === 'list') {
    const list = (s.universe?.symbols ?? []).map((x) => x.trim().toUpperCase()).filter(Boolean);
    if (!list.length) issues.push({ path: 'universe.symbols', message: '감시할 종목을 1개 이상 입력하세요' });
    const bad = list.filter((x) => !symOk(x));
    if (bad.length) issues.push({ path: 'universe.symbols', message: `심볼 형식 오류: ${bad.join(', ')}` });
  }
  if (mode === 'all') {
    const n = s.universe?.maxSymbols ?? 100;
    if (!(n >= 1 && n <= 1000)) issues.push({ path: 'universe.maxSymbols', message: '상위 종목 수는 1~1000' });
  }
  if (s.maxPositions !== undefined && !(s.maxPositions >= 1)) issues.push({ path: 'maxPositions', message: '동시 보유 종목 수는 1 이상' });
  if (mode !== 'single' && s.entry.sizing.type === 'percentOfEquity' && s.entry.sizing.value * (s.maxPositions ?? 3) > 100)
    issues.push({ path: 'entry.sizing', message: `[경고] 진입 비율 × 동시 보유 수가 100% 를 넘어, 자리가 남아도 현금 부족으로 못 들어갈 수 있습니다` });
  if (!TIMEFRAMES.includes(s.timeframe)) issues.push({ path: 'timeframe', message: '지원하지 않는 봉 주기' });
  if (!s.entry.rule.children.some((c) => !c.disabled)) issues.push({ path: 'entry.rule', message: '진입 조건이 최소 1개 필요합니다' });
  const sz = s.entry.sizing;
  if (!(sz.value > 0)) issues.push({ path: 'entry.sizing', message: '진입 금액은 0보다 커야 합니다' });
  if (!['percentOfEquity', 'percentOfFree', 'fixedQuote'].includes(sz.type)) issues.push({ path: 'entry.sizing', message: '지원하지 않는 진입 금액 방식' });
  if (sz.type !== 'fixedQuote' && sz.value > 100) issues.push({ path: 'entry.sizing', message: '진입 비율은 100% 이하' });
  const ex = s.exit;
  if (s.side !== 'long' && s.side !== 'short') issues.push({ path: 'side', message: '방향은 long 또는 short' });
  const hasStop = !!(ex.stopLossPct || ex.trailingStopPct || ex.stopLossAt);
  const hasExit = ex.rule.children.some((c) => !c.disabled) || ex.takeProfitPct || ex.takeProfitRR || ex.takeProfitAt || hasStop;
  if (!hasExit) issues.push({ path: 'exit', message: '청산 조건 또는 익절/손절 중 하나는 설정해야 합니다' });
  if (ex.takeProfitRR && !ex.stopLossAt && !ex.stopLossPct)
    issues.push({ path: 'exit.takeProfitRR', message: '손익비(R) 익절은 손절(구조적 또는 %)이 있어야 계산됩니다' });
  if (ex.partial) {
    const { rr, pct, sellPct } = ex.partial;
    if (!(rr && rr > 0) && !(pct && pct > 0)) issues.push({ path: 'exit.partial', message: '분할 익절을 어디서 할지(손절 폭의 배수 또는 %) 0보다 크게 정해야 합니다' });
    if (!(sellPct >= 1 && sellPct <= 99)) issues.push({ path: 'exit.partial', message: '분할 익절로 파는 비율은 1~99%' });
    if (rr && !ex.stopLossAt && !ex.stopLossPct) issues.push({ path: 'exit.partial', message: '손절 폭의 배수로 하는 분할 익절은 손절(가격 지정 또는 %)이 있어야 계산됩니다' });
    // 같은 단위끼리만 미리 비교할 수 있음 (손절이 % 면 배수도 % 로 바꿔 비교)
    const asPct = (r?: number, p?: number) => (r ? (ex.stopLossPct && !ex.stopLossAt ? r * ex.stopLossPct : undefined) : p);
    const first = asPct(rr, pct);
    const last = ex.takeProfitAt ? undefined : asPct(ex.takeProfitRR, ex.takeProfitPct);
    if ((rr && ex.takeProfitRR && !ex.takeProfitAt && rr >= ex.takeProfitRR) || (first && last && first >= last - 1e-9))
      issues.push({ path: 'exit.partial', message: '분할 익절은 최종 익절보다 가까워야 합니다' });
    if (!ex.takeProfitRR && !ex.takeProfitPct && !ex.takeProfitAt && !ex.trailingStopPct && !ex.rule.children.some((c) => !c.disabled) && !ex.partial.breakeven)
      issues.push({ path: 'exit.partial', message: '[경고] 분할 익절 뒤 남은 수량을 익절할 조건이 없어, 손절에 닿을 때까지 계속 들고 있습니다' });
  }
  for (const [key, label] of [
    ['stopLossAt', '손절가'],
    ['takeProfitAt', '목표가'],
  ] as const) {
    const op = ex[key];
    if (!op) continue;
    let usesPosition = false;
    walkOperand(op, (o) => (usesPosition ||= o.kind === 'position'));
    if (usesPosition) issues.push({ path: `exit.${key}`, message: `${label}에는 '포지션' 값을 쓸 수 없습니다 (진입 전에 계산하므로)` });
    if (op.kind === 'value' && !(op.value > 0)) issues.push({ path: `exit.${key}`, message: `${label}은 0보다 커야 합니다` });
  }

  // ── 변수 ──
  const vars = s.variables ?? [];
  const varIds = new Set(vars.map((v) => v.id));
  const names = vars.map((v) => v.name.trim());
  vars.forEach((v, i) => {
    if (!v.name.trim()) issues.push({ path: `variables[${i}]`, message: `${i + 1}번째 변수에 이름이 없습니다` });
    else if (names.indexOf(v.name.trim()) !== i) issues.push({ path: `variables[${i}]`, message: `변수 이름 "${v.name}" 이(가) 겹칩니다` });
  });
  // 변수끼리 서로를 참조해 끝없이 도는지
  const refs = (op: Operand) => {
    const out: string[] = [];
    walkOperand(op, (o) => o.kind === 'var' && out.push(o.varId));
    return out;
  };
  const byId = new Map(vars.map((v) => [v.id, v]));
  const visiting = new Set<string>();
  const done = new Set<string>();
  const cyclic = (id: string): boolean => {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    const v = byId.get(id);
    const bad = !!v && refs(v.value).some(cyclic);
    visiting.delete(id);
    done.add(id);
    return bad;
  };
  vars.forEach((v) => cyclic(v.id) && issues.push({ path: 'variables', message: `변수 "${v.name}" 이(가) 자기 자신을 (돌고 돌아) 참조합니다` }));

  // ── 값 검사 (조건·손절·익절·변수 공통) ──
  const seqs = new Map(sequencesOf(s).map((q) => [q.id, q.steps.length]));
  const checkOperand = (op: Operand, path: string) =>
    walkOperand(op, (o) => {
      if (o.kind === 'indicator' && !INDICATORS[o.indicator.type]) issues.push({ path, message: `알 수 없는 지표 ${o.indicator.type}` });
      if (o.kind === 'value' && !Number.isFinite(o.value)) issues.push({ path, message: '숫자가 아닙니다' });
      if (o.kind === 'calc' && !CALC_OPS.includes(o.op)) issues.push({ path, message: '알 수 없는 계산 기호' });
      if (o.kind === 'var' && !varIds.has(o.varId)) issues.push({ path, message: '지워진 변수를 쓰고 있습니다' });
      if (o.kind === 'stepCandle' || o.kind === 'stepRange') {
        const n = seqs.get(o.seqId);
        const steps = o.kind === 'stepCandle' ? [o.step] : [o.from, ...(o.to === undefined ? [] : [o.to])];
        if (n === undefined) issues.push({ path, message: '단계 캔들 값이 가리키는 단계 블록이 없습니다' });
        else if (steps.some((x) => x < 0 || x >= n)) issues.push({ path, message: `단계 블록에 없는 단계를 가리킵니다 (단계 ${n}개)` });
        if (o.kind === 'stepRange' && o.to !== undefined && o.to < o.from) issues.push({ path, message: '단계 구간의 시작이 끝보다 뒤입니다' });
      }
    });
  vars.forEach((v, i) => checkOperand(v.value, `variables[${i}]`));
  if (ex.stopLossAt) checkOperand(ex.stopLossAt, 'exit.stopLossAt');
  if (ex.takeProfitAt) checkOperand(ex.takeProfitAt, 'exit.takeProfitAt');
  if (!hasStop)
    issues.push({ path: 'exit.stopLossPct', message: '[경고] 손절 설정이 없습니다. 실전 모드에서는 권장되지 않습니다' });

  const walk = (n: RuleNode, path: string) => {
    if (n.type === 'group') n.children.forEach((c, i) => walk(c, `${path}.children[${i}]`));
    else if (n.type === 'pattern') {
      if (!CANDLE_PATTERNS.includes(n.pattern)) issues.push({ path, message: `알 수 없는 캔들 패턴 ${n.pattern}` });
    } else if (n.type === 'sequence') {
      if (!n.steps.length) issues.push({ path, message: '단계 블록에 단계가 없습니다' });
      n.steps.forEach((st, i) => {
        if (!st.rule.children.some((c) => !c.disabled)) issues.push({ path: `${path}.steps[${i}]`, message: `${i + 1}단계에 조건이 없습니다` });
        walk(st.rule, `${path}.steps[${i}].rule`);
      });
    } else {
      if (!COMPARATORS.includes(n.comparator)) issues.push({ path, message: '알 수 없는 비교 연산' });
      for (const side of ['left', 'right'] as const) checkOperand(n[side], `${path}.${side}`);
    }
  };
  walk(s.entry.rule, 'entry.rule');
  walk(s.exit.rule, 'exit.rule');
  if (s.screen) {
    walk(s.screen, 'screen');
    // 종목 조건은 '지금 이 종목이 대상인가'만 본다: 단계 블록·포지션 값은 쓸 수 없음
    const bad = (n: RuleNode): string | null => {
      if (n.type === 'sequence') return '종목 조건에는 단계 블록을 넣을 수 없습니다 (진입 조건에 넣으세요)';
      if (n.type === 'group') return n.children.map(bad).find(Boolean) ?? null;
      if (n.type === 'condition') {
        let pos = false;
        walkRuleOperands(n, (o) => (pos ||= o.kind === 'position'));
        if (pos) return '종목 조건에는 보유 포지션 값을 쓸 수 없습니다';
      }
      return null;
    };
    const msg = bad(s.screen);
    if (msg) issues.push({ path: 'screen', message: msg });
  }
  return issues;
}

/** 경고가 아닌 오류만 */
export const blockingIssues = (issues: ValidationIssue[]) => issues.filter((i) => !i.message.startsWith('[경고]'));
