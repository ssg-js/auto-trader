import { defaultIndicatorRef, INDICATORS } from './indicators';
import { sequencesOf, walkOperand } from './tree';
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
  ];
}

const GUIDE_LONG = `RSI가 30 아래로 내려가면 "많이 팔렸으니 곧 오른다"고 바로 사기 쉽지만, 실제로는 거기서 더 빠지는 경우가 많습니다. 이 전략은 RSI를 "지금 지켜볼 만한 자리인가"를 거르는 필터로만 쓰고, 진짜 진입은 캔들 모양과 볼린저 밴드로 방향이 바뀌는 걸 두 번 확인한 뒤에 합니다. 데이 트레이더 로스 카메론의 방식으로 소개된 RSI 쌍바닥 매매법을 블록으로 옮긴 것입니다.

① 첫 번째 바닥 (지켜볼 자리) — RSI가 30 아래이고, 하락 장악형이나 음봉 3연속이 나오면서 그 봉이 볼린저 밴드 하단 "밖"에서 끝납니다. 파는 힘이 평소보다 과하게 밀어붙였다는 뜻입니다. 아직 사지 않고 지켜보기만 합니다. (백테스트 차트의 노란 숫자 1)

② 상승 장악형 — 바로 앞 음봉을 통째로 덮는 큰 양봉입니다. 내리던 힘이 일단 멈추고 사는 쪽이 들어오기 시작했다는 신호입니다. 하지만 이만큼 세게 빠진 뒤에는 보통 한 번 더 눌리기 때문에 여기서도 아직 사지 않습니다.

③ 두 번째 바닥 + 상승 장악형 → 진입 — 다시 눌린 바닥이 이번에는 볼린저 밴드 "안"에서 멈추고, 그 자리에서 상승 장악형이 나오면 그 양봉이 끝날 때 롱으로 들어갑니다. 두 번째 바닥이 첫 번째보다 높든 낮든 상관없습니다. 처음엔 밴드 밖까지 밀렸는데 이번엔 안에서 버텼다는 것, 즉 파는 힘이 약해졌다는 것이 핵심입니다.

손절은 두 번째 바닥의 저가에 걸고(변수 「두 번째 바닥 저가」), 목표는 손절 폭의 3배로 잡습니다. 네 번 중 한 번만 맞아도 손해가 나지 않는 구조입니다 (수수료 제외).

이 템플릿에서 임의로 정한 값 (원래 설명에 없는 부분, 블록에서 바꿀 수 있음): ② 는 ① 이후 12봉 안에, ③ 은 ② 이후 24봉 안에 나와야 합니다. "두 번째 바닥이 밴드 안"은 장악형 양봉과 그 앞 음봉의 저가가 모두 하단 밴드 위에 있는 것으로 판정합니다.`;

const GUIDE_SHORT = `쌍바닥 전략을 위아래로 뒤집은 것입니다. RSI가 70 위로 올라갔다고 바로 팔지 않고, 꼭대기가 두 번 만들어지는 걸 확인한 뒤 숏(공매도)으로 들어갑니다.

① 첫 번째 꼭대기 (지켜볼 자리) — RSI 70 위이고, 상승 장악형이나 양봉 3연속이 나오면서 그 봉이 볼린저 밴드 상단 "밖"에서 끝납니다. 사는 힘이 과하게 밀어 올렸다는 뜻입니다.

② 하락 장악형 — 바로 앞 양봉을 통째로 덮는 큰 음봉. 오르던 힘이 일단 멈췄다는 신호입니다.

③ 두 번째 꼭대기 + 하락 장악형 → 진입 — 한 번 더 올라간 꼭대기가 이번엔 밴드 "안"에서 멈추고 하락 장악형이 나오면, 그 음봉이 끝날 때 숏으로 들어갑니다.

손절은 두 번째 꼭대기의 고가, 목표는 손절 폭의 3배. 숏은 아직 백테스트·모의투자에서만 실행됩니다 (실전은 선물 지원 후).

이 템플릿에서 임의로 정한 값: ② 는 ① 이후 12봉, ③ 은 ② 이후 24봉 안. "밴드 안"은 장악형 음봉과 그 앞 양봉의 고가가 모두 상단 밴드 아래인 것으로 판정합니다.`;

/**
 * 로스 카메론 RSI 쌍바닥 / 쌍봉 (1시간봉)
 *  1단계: RSI 30 아래 + (하락 장악형 또는 음봉 3연속) + 종가가 볼린저 하단 밖  → 지켜볼 자리 (첫 번째 바닥)
 *  2단계: 상승 장악형 (내리던 힘이 멈춤)
 *  3단계: 두 번째 바닥이 밴드 안에서 버티고 + 상승 장악형  → 이 봉이 끝나면 진입
 *  손절: 두 번째 바닥 저가 (최근 2봉 최저가), 목표: 손절 폭의 3배
 * 숏은 전부 뒤집기.
 */
export function rossCameronRsiTemplates(): Strategy[] {
  const bb = (out: 'upper' | 'lower', offset = 0): Operand => ({ ...ind('BB', { period: 20, stdDev: 2 }, out), ...(offset ? { offset } : {}) });
  const priceAt = (field: 'high' | 'low', offset = 0): Operand => ({ kind: 'price', field, ...(offset ? { offset } : {}) });
  const lowVar = uid('v');
  const highVar = uid('v');

  const long = newStrategy({
    name: 'RSI 쌍바닥 (로스 카메론) · 롱',
    guide: GUIDE_LONG,
    description: 'RSI 30↓ + 밴드 밖 첫 바닥 → 상승 장악형 → 밴드 안 두 번째 바닥에서 상승 장악형 시 진입. 손절 두 번째 바닥, 목표 3R',
    timeframe: '1h',
    side: 'long',
    entry: {
      rule: newGroup('AND', [
        newSequence([
          newStep(
            [
              newCondition(ind('RSI', { period: 14 }), '<', val(30)),
              newGroup('OR', [newPattern('bearishEngulfing'), newPattern('consecutiveBearish', 3)]),
              newCondition(price('close'), '<', bb('lower')),
            ],
            undefined,
            '첫 번째 바닥 (지켜볼 자리)',
          ),
          newStep([newPattern('bullishEngulfing')], 12, '상승 장악형'),
          newStep(
            [
              newPattern('bullishEngulfing'),
              newCondition(priceAt('low'), '>', bb('lower')),
              newCondition(priceAt('low', 1), '>', bb('lower', 1)),
            ],
            24,
            '두 번째 바닥 (밴드 안) + 상승 장악형',
          ),
        ]),
      ]),
      sizing: { type: 'percentOfEquity', value: 20 },
    },
    // 손절가를 변수로: 두 번째 바닥(장악형 양봉과 그 앞 음봉) 중 더 낮은 저가
    variables: [{ id: lowVar, name: '두 번째 바닥 저가', value: ind('LOWEST', { period: 2 }) }],
    exit: { rule: newGroup('OR', []), stopLossAt: { kind: 'var', varId: lowVar }, takeProfitRR: 3 },
  });

  const short = newStrategy({
    name: 'RSI 쌍봉 (로스 카메론) · 숏',
    guide: GUIDE_SHORT,
    description: 'RSI 70↑ + 밴드 밖 첫 꼭대기 → 하락 장악형 → 밴드 안 두 번째 꼭대기에서 하락 장악형 시 진입. 손절 두 번째 꼭대기, 목표 3R',
    timeframe: '1h',
    side: 'short',
    entry: {
      rule: newGroup('AND', [
        newSequence([
          newStep(
            [
              newCondition(ind('RSI', { period: 14 }), '>', val(70)),
              newGroup('OR', [newPattern('bullishEngulfing'), newPattern('consecutiveBullish', 3)]),
              newCondition(price('close'), '>', bb('upper')),
            ],
            undefined,
            '첫 번째 꼭대기 (지켜볼 자리)',
          ),
          newStep([newPattern('bearishEngulfing')], 12, '하락 장악형'),
          newStep(
            [
              newPattern('bearishEngulfing'),
              newCondition(priceAt('high'), '<', bb('upper')),
              newCondition(priceAt('high', 1), '<', bb('upper', 1)),
            ],
            24,
            '두 번째 꼭대기 (밴드 안) + 하락 장악형',
          ),
        ]),
      ]),
      sizing: { type: 'percentOfEquity', value: 20 },
    },
    variables: [{ id: highVar, name: '두 번째 꼭대기 고가', value: ind('HIGHEST', { period: 2 }) }],
    exit: { rule: newGroup('OR', []), stopLossAt: { kind: 'var', varId: highVar }, takeProfitRR: 3 },
  });
  return [long, short];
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
  if (sz.type === 'percentOfEquity' && sz.value > 100) issues.push({ path: 'entry.sizing', message: '자산 비율은 100% 이하' });
  const ex = s.exit;
  if (s.side !== 'long' && s.side !== 'short') issues.push({ path: 'side', message: '방향은 long 또는 short' });
  const hasStop = !!(ex.stopLossPct || ex.trailingStopPct || ex.stopLossAt);
  const hasExit = ex.rule.children.some((c) => !c.disabled) || ex.takeProfitPct || ex.takeProfitRR || ex.takeProfitAt || hasStop;
  if (!hasExit) issues.push({ path: 'exit', message: '청산 조건 또는 익절/손절 중 하나는 설정해야 합니다' });
  if (ex.takeProfitRR && !ex.stopLossAt && !ex.stopLossPct)
    issues.push({ path: 'exit.takeProfitRR', message: '손익비(R) 익절은 손절(구조적 또는 %)이 있어야 계산됩니다' });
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
  return issues;
}

/** 경고가 아닌 오류만 */
export const blockingIssues = (issues: ValidationIssue[]) => issues.filter((i) => !i.message.startsWith('[경고]'));
