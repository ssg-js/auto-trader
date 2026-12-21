import { describeIndicator } from './indicators';
import { basePattern, isCountPattern, patternCount, type CalcOp, type CandlePattern, type Comparator, type Operand, type PatternNode, type RuleNode } from './types';

export const PATTERN_LABEL: Record<CandlePattern, string> = {
  bullish: '양봉',
  bearish: '음봉',
  bullishEngulfing: '상승 장악형',
  bearishEngulfing: '하락 장악형',
  consecutiveBullish: '양봉 연속',
  consecutiveBearish: '음봉 연속',
};

/** 패턴 이름 + 개수. 예) 양봉, 음봉 3개 연속, 상승 장악형 */
export function patternName(node: Pick<PatternNode, 'pattern' | 'count'>): string {
  const base = basePattern(node.pattern);
  if (!isCountPattern(node.pattern)) return PATTERN_LABEL[base];
  const n = patternCount(node.pattern, node.count);
  return n > 1 ? `${PATTERN_LABEL[base]} ${n}개 연속` : PATTERN_LABEL[base];
}

const PRICE_LABEL = { open: '시가', high: '고가', low: '저가', close: '종가', volume: '거래량' } as const;
const POS_LABEL = { pnlPct: '수익률(%)', barsHeld: '보유 봉 수', drawdownFromPeakPct: '고점대비 하락(%)' } as const;

export const COMPARATOR_LABEL: Record<Comparator, string> = {
  '>': '>',
  '>=': '≥',
  '<': '<',
  '<=': '≤',
  crossesAbove: '상향 돌파',
  crossesBelow: '하향 돌파',
};

export const CALC_LABEL: Record<CalcOp, string> = { '+': '+', '-': '−', '*': '×', '/': '÷', min: '더 작은 값', max: '더 큰 값' };

/** 변수 id → 이름 (설명 문구에 이름을 쓰기 위해) */
export type VarNames = Record<string, string>;

export function describeOperand(op: Operand, vars: VarNames = {}): string {
  switch (op.kind) {
    case 'calc': {
      const a = describeOperand(op.a, vars);
      const b = describeOperand(op.b, vars);
      return op.op === 'min' || op.op === 'max' ? `${op.op}(${a}, ${b})` : `(${a} ${CALC_LABEL[op.op]} ${b})`;
    }
    case 'var':
      return `[${vars[op.varId] ?? '변수'}]`;
    case 'stepCandle':
      return `${op.step + 1}단계 캔들 ${PRICE_LABEL[op.field]}`;
    case 'stepRange':
      return `${op.from + 1}단계${op.afterFrom ? ' 다음 봉' : ''}~${op.to === undefined ? '지금' : `${op.to + 1}단계`} ${op.agg === 'max' ? '최고' : '최저'} ${op.of ? describeOperand(op.of, vars) : PRICE_LABEL[op.field ?? 'close']}`;
    case 'value':
      return String(op.value);
    case 'price':
      return PRICE_LABEL[op.field] + (op.offset ? `[${op.offset}봉 전]` : '');
    case 'indicator':
      return describeIndicator(op.indicator) + (op.offset ? `[${op.offset}봉 전]` : '');
    case 'position':
      return POS_LABEL[op.field];
  }
}

/** 사람이 읽는 규칙 문자열. 예: (RSI(14) 상향 돌파 30 AND 종가 > EMA(200)) */
export function describeRule(node: RuleNode, vars: VarNames = {}): string {
  if (node.type === 'pattern') {
    return `[${patternName(node)}${node.offset ? ` (기준 ${node.offset}봉 전)` : ''}]`;
  }
  if (node.type === 'sequence')
    return node.steps
      .map((s, i) => `${i + 1}) ${describeRule(s.rule, vars)}${i > 0 && s.withinBars ? ` (${s.withinBars}봉 내)` : ''}`)
      .join(' → ');
  if (node.type === 'condition')
    return `${describeOperand(node.left, vars)} ${COMPARATOR_LABEL[node.comparator]} ${describeOperand(node.right, vars)}`;
  const inner = node.children
    .filter((c) => !c.disabled)
    .map((c) => describeRule(c, vars))
    .join(` ${node.op} `);
  return `${node.negate ? 'NOT ' : ''}(${inner || '없음'})`;
}

export const varNames = (s: { variables?: { id: string; name: string }[] }): VarNames =>
  Object.fromEntries((s.variables ?? []).map((v) => [v.id, v.name || '이름 없는 변수']));
