import { describeIndicator } from './indicators';
import type { CandlePattern, Comparator, Operand, RuleNode } from './types';

export const PATTERN_LABEL: Record<CandlePattern, string> = {
  bullish: '양봉',
  bearish: '음봉',
  bullishEngulfing: '상승 장악형',
  bearishEngulfing: '하락 장악형',
  consecutiveBullish: '양봉 연속',
  consecutiveBearish: '음봉 연속',
};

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

export function describeOperand(op: Operand): string {
  switch (op.kind) {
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
export function describeRule(node: RuleNode): string {
  if (node.type === 'pattern') {
    const n = node.pattern.startsWith('consecutive') ? ` ${node.count ?? 3}개` : '';
    return `[${PATTERN_LABEL[node.pattern]}${n}${node.offset ? ` ${node.offset}봉 전` : ''}]`;
  }
  if (node.type === 'sequence')
    return node.steps
      .map((s, i) => `${i + 1}) ${describeRule(s.rule)}${i > 0 && s.withinBars ? ` (${s.withinBars}봉 내)` : ''}`)
      .join(' → ');
  if (node.type === 'condition')
    return `${describeOperand(node.left)} ${COMPARATOR_LABEL[node.comparator]} ${describeOperand(node.right)}`;
  const inner = node.children
    .filter((c) => !c.disabled)
    .map(describeRule)
    .join(` ${node.op} `);
  return `${node.negate ? 'NOT ' : ''}(${inner || '없음'})`;
}
