import { INDICATORS } from './indicators';
import { PATTERN_LABEL } from './describe';
import { walkOperand, walkRuleOperands } from './tree';
import {
  hasScreen,
  isMultiSymbol,
  maxPositionsOf,
  universeMode,
  basePattern,
  isCountPattern,
  patternCount,
  type Comparator,
  type GroupNode,
  type Operand,
  type RuleNode,
  type Strategy,
} from './types';

/**
 * 전략 JSON 을 처음 보는 사람도 읽을 수 있는 문장으로 풀어준다.
 * 어떤 전략이든(템플릿이든 직접 만든 것이든) 블록 구조 그대로 설명하므로, 설명과 실제 동작이 어긋나지 않는다.
 */

export interface ExplainLine {
  text: string;
  depth: number;
  kind: 'group' | 'step' | 'cond' | 'pattern' | 'note';
  /** 보충 설명 (작게 표시) */
  hint?: string;
}

export interface StrategyExplanation {
  /** 한 줄 요약 */
  headline: string;
  /** 기본 정보 표 */
  facts: { label: string; value: string }[];
  /** 종목 조건 (지금 대상에 드는 종목만 진입). 없으면 빈 배열 */
  screen: ExplainLine[];
  /** 진입 조건 트리 */
  entry: ExplainLine[];
  /** 청산 방법 (먼저 오는 것으로 청산) */
  exit: ExplainLine[];
  /** 거래 하나가 처음부터 끝까지 어떻게 진행되는지 */
  flow: string[];
  /** 숫자로 보는 손절·목표 예시 */
  example?: string;
  /** 쓰인 지표가 무엇인지 한 줄씩 */
  indicatorNotes: string[];
  /** 변수: 이름 = 계산 방법 */
  variables: { name: string; text: string }[];
  cautions: string[];
}

const PRICE = { open: '시가', high: '고가', low: '저가', close: '종가', volume: '거래량' } as const;
const POS = { pnlPct: '보유 수익률(%)', barsHeld: '보유한 봉 수', drawdownFromPeakPct: '최고점 대비 하락폭(%)' } as const;

const OUTPUT_NAME: Record<string, string> = {
  upper: '상단',
  middle: '중심선',
  lower: '하단',
  macd: 'MACD선',
  signal: '시그널선',
  histogram: '히스토그램',
  k: '%K',
  d: '%D',
};

const ago = (offset?: number) => (offset ? `${offset}봉 전 ` : '');

const CALC_TEXT = { '+': '+', '-': '−', '*': '×', '/': '÷' } as const;

/** 변수 이름표 (operandText 가 변수 이름을 쓸 수 있게). explainStrategy 가 채운다 */
let VAR_NAMES: Record<string, string> = {};

export function operandText(op: Operand, vars: Record<string, string> = VAR_NAMES): string {
  switch (op.kind) {
    case 'calc': {
      const a = operandText(op.a, vars);
      const b = operandText(op.b, vars);
      if (op.op === 'min') return `${a}와(과) ${b} 중 더 작은 값`;
      if (op.op === 'max') return `${a}와(과) ${b} 중 더 큰 값`;
      return `(${a} ${CALC_TEXT[op.op]} ${b})`;
    }
    case 'var':
      return `「${vars[op.varId] ?? '지워진 변수'}」`;
    case 'stepCandle':
      return `${op.step + 1}단계가 나온 캔들의 ${PRICE[op.field]}`;
    case 'stepRange':
      return `${op.from + 1}단계 캔들${op.afterFrom ? ' 다음 봉' : ''}부터 ${op.to === undefined ? '지금' : `${op.to + 1}단계 캔들`}까지 가장 ${op.agg === 'max' ? '높은' : '낮은'} ${op.of ? operandText(op.of, vars) : PRICE[op.field ?? 'close']}`;
    case 'value':
      return op.value.toLocaleString('en-US');
    case 'price':
      return `${ago(op.offset)}${PRICE[op.field]}`;
    case 'position':
      return POS[op.field];
    case 'indicator': {
      const r = op.indicator;
      const p = (k: string) => r.params[k] ?? INDICATORS[r.type].params.find((d) => d.key === k)?.default;
      const src = r.source && r.source !== 'close' ? `(${PRICE[r.source]} 기준)` : '';
      let t: string;
      switch (r.type) {
        case 'SMA':
          t = `${p('period')}봉 단순이동평균${src}`;
          break;
        case 'EMA':
          t = `${p('period')}봉 지수이동평균(EMA)${src}`;
          break;
        case 'RSI':
          t = `RSI(${p('period')})`;
          break;
        case 'MACD':
          t = `MACD ${OUTPUT_NAME[r.output ?? 'macd']}(${p('fast')},${p('slow')},${p('signal')})`;
          break;
        case 'BB':
          t = `볼린저 밴드 ${OUTPUT_NAME[r.output ?? 'middle']}(${p('period')}봉, ${p('stdDev')}σ)`;
          break;
        case 'ATR':
          t = `ATR(${p('period')})`;
          break;
        case 'STOCH':
          t = `스토캐스틱 ${OUTPUT_NAME[r.output ?? 'k']}(${p('kPeriod')},${p('kSmooth')},${p('dPeriod')})`;
          break;
        case 'HIGHEST':
          t = `최근 ${p('period')}봉 중 가장 높은 ${PRICE[r.source ?? 'high']}`;
          break;
        case 'LOWEST':
          t = `최근 ${p('period')}봉 중 가장 낮은 ${PRICE[r.source ?? 'low']}`;
          break;
        case 'VOLUME_SMA':
          t = `${p('period')}봉 평균 거래량`;
          break;
        case 'DAY_CHANGE':
          t = '당일 등락률(%, 오늘 시가 대비)';
          break;
        case 'RVOL':
          t = `상대 거래량(지난 ${p('days')}일 같은 시각 대비 배수)`;
          break;
        case 'VWAP':
          t = 'VWAP(오늘 평균 체결가)';
          break;
        case 'TAKER_BUY':
          t = p('period') > 1 ? `최근 ${p('period')}봉 공격적 매수 비율(%)` : '공격적 매수 비율(%)';
          break;
      }
      return `${ago(op.offset)}${t}`;
    }
  }
}

const CMP_TEXT: Record<Comparator, (l: string, r: string) => string> = {
  '>': (l, r) => `${l} 값이 ${r}보다 큼`,
  '>=': (l, r) => `${l} 값이 ${r} 이상`,
  '<': (l, r) => `${l} 값이 ${r}보다 작음`,
  '<=': (l, r) => `${l} 값이 ${r} 이하`,
  crossesAbove: (l, r) => `${l} 값이 ${r} 위로 올라섬`,
  crossesBelow: (l, r) => `${l} 값이 ${r} 아래로 내려감`,
};

const CMP_HINT: Partial<Record<Comparator, string>> = {
  crossesAbove: '직전 봉에는 아래(또는 같음)였다가 이번 봉에서 위로 — 뚫고 올라가는 "그 순간"에만 참',
  crossesBelow: '직전 봉에는 위(또는 같음)였다가 이번 봉에서 아래로 — 뚫고 내려가는 "그 순간"에만 참',
};

const PATTERN_HINT: Record<string, string> = {
  bullish: '종가가 시가보다 높은 캔들',
  bearish: '종가가 시가보다 낮은 캔들',
  bullishEngulfing: '음봉 바로 다음에, 그 음봉의 몸통을 통째로 덮는 양봉 — 내리던 힘을 사는 쪽이 한 번에 뒤집었다는 뜻',
  bearishEngulfing: '양봉 바로 다음에, 그 양봉의 몸통을 통째로 덮는 음봉 — 오르던 힘을 파는 쪽이 한 번에 뒤집었다는 뜻',
  consecutiveBullish: '이번 봉까지 포함해 양봉이 연달아 나옴',
  consecutiveBearish: '이번 봉까지 포함해 음봉이 연달아 나옴',
  bullishRun: '이번 봉까지 포함해 양봉(종가 > 시가)이 연달아 나옴',
  bearishRun: '이번 봉까지 포함해 음봉(종가 < 시가)이 연달아 나옴',
};

/** 지표 자체를 처음 보는 사람용 한 줄 설명 */
const INDICATOR_HINT: Partial<Record<string, string>> = {
  RSI: 'RSI: 최근 상승·하락의 세기를 0~100 으로 표시. 보통 30 아래는 "많이 팔림", 70 위는 "많이 오름"',
  BB: '볼린저 밴드: 평균선 위아래로 평소 움직이는 폭을 그린 띠. 가격은 대부분 띠 안에 있고, 밖으로 나가면 평소보다 과하게 움직인 것',
  EMA: '이동평균: 최근 n개 봉의 평균 가격. 가격이 평균선 위면 상승 흐름, 아래면 하락 흐름으로 봄',
  SMA: '이동평균: 최근 n개 봉의 평균 가격. 가격이 평균선 위면 상승 흐름, 아래면 하락 흐름으로 봄',
  MACD: 'MACD: 단기·장기 이동평균의 차이. 시그널선을 위로 뚫으면 상승 전환 신호로 봄',
  STOCH: '스토캐스틱: 최근 n봉 고가~저가 범위에서 현재 종가 위치(0~100)',
  ATR: 'ATR: 봉 하나가 평균적으로 움직이는 폭(변동성)',
  DAY_CHANGE: '당일 등락률: 오늘 첫 시가(UTC 0시 = 한국 오전 9시) 대비 지금 가격이 몇 % 올랐는지. 10 = 10% 상승',
  RVOL: '상대 거래량: 오늘 지금까지 거래량이 평소(지난 며칠 같은 시각까지) 거래량의 몇 배인지. 5 = 평소의 5배',
  VWAP: 'VWAP: 오늘(한국 오전 9시부터) 거래된 가격을 거래량으로 가중한 평균. 가격이 위에 있으면 오늘 산 사람들이 평균적으로 이익이라는 뜻',
  TAKER_BUY: '공격적 매수 비율: 거래량 중 기다리지 않고 시장가로 산 비율. 50보다 크면 사는 쪽이 더 급하다는 뜻',
};

function addHint(op: Operand, out: Set<string>) {
  walkOperand(op, (o) => o.kind === 'indicator' && INDICATOR_HINT[o.indicator.type] && out.add(INDICATOR_HINT[o.indicator.type]!));
}

function indicatorHints(n: RuleNode, out: Set<string>) {
  walkRuleOperands(n, (o) => addHint(o, out));
}

function explainNode(n: RuleNode, depth: number, out: ExplainLine[]): void {
  if (n.disabled) return;
  switch (n.type) {
    case 'condition':
      out.push({ kind: 'cond', depth, text: CMP_TEXT[n.comparator](operandText(n.left), operandText(n.right)), hint: CMP_HINT[n.comparator] });
      return;
    case 'pattern': {
      const when = ago(n.offset);
      const base = basePattern(n.pattern);
      const cnt = isCountPattern(n.pattern) ? patternCount(n.pattern, n.count) : 1;
      const text = !isCountPattern(n.pattern)
        ? `${when}${PATTERN_LABEL[base]} 캔들이 나옴`
        : cnt > 1
          ? `${when}${PATTERN_LABEL[base]}이 ${cnt}개 연속으로 나옴`
          : `${when}${PATTERN_LABEL[base]}이 나옴`;
      out.push({ kind: 'pattern', depth, text, hint: PATTERN_HINT[cnt > 1 ? `${base}Run` : base] });
      return;
    }
    case 'group':
      return explainGroup(n, depth, out);
    case 'sequence': {
      const steps = n.steps.filter((s) => !s.rule.disabled);
      out.push({
        kind: 'note',
        depth,
        text: `아래 ${steps.length}단계를 순서대로 기다립니다`,
        hint:
          '한 단계가 충족된 "다음 캔들부터" 다음 단계를 확인합니다. 마지막 단계가 충족되는 봉에서 신호가 납니다.' +
          ((n.restartOnFirst ?? true) ? ' 기다리는 도중 1단계 상황이 다시 나오면 1단계부터 새로 셉니다.' : ''),
      });
      steps.forEach((st, i) => {
        const when = i === 0 ? '' : st.withinBars ? ` — ${i}단계 다음 캔들부터 ${st.withinBars}봉 안에 (넘기면 처음부터)` : ` — ${i}단계 다음 캔들부터 (기한 없음)`;
        out.push({ kind: 'step', depth, text: `${i + 1}단계${st.label ? ` · ${st.label}` : ''}${when}` });
        explainGroup(st.rule, depth + 1, out, true);
      });
      return;
    }
  }
}

function explainGroup(g: GroupNode, depth: number, out: ExplainLine[], inline = false): void {
  const kids = g.children.filter((c) => !c.disabled);
  if (!kids.length) {
    out.push({ kind: 'note', depth, text: '(조건 없음 — 이 부분은 절대 참이 되지 않음)' });
    return;
  }
  // 조건이 하나뿐이고 뒤집기가 없으면 머리말 없이 바로
  if (kids.length === 1 && !g.negate) return explainNode(kids[0], depth, out);
  const head = g.negate
    ? `아래가 ${g.op === 'AND' ? '모두 맞는' : '하나라도 맞는'} 상황이 "아닐 때"`
    : g.op === 'AND'
      ? '아래를 모두 만족'
      : '아래 중 하나 이상 만족';
  out.push({ kind: 'group', depth, text: head });
  const d = inline ? depth : depth + 1;
  kids.forEach((c) => explainNode(c, inline ? d + 1 : d, out));
}

function universeText(s: Strategy): string {
  const u = s.universe;
  switch (universeMode(s)) {
    case 'single':
      return s.symbol;
    case 'list':
      return `${(u?.symbols ?? []).join(', ')} (${(u?.symbols ?? []).length}개)`;
    case 'all': {
      const vol = u?.minQuoteVolume24h ? `, 24시간 거래대금 ${u.minQuoteVolume24h.toLocaleString('en-US')} 이상` : '';
      return `${u?.quote ?? 'USDT'} 마켓 전체 중 거래대금 상위 ${u?.maxSymbols ?? 100}개${vol}`;
    }
  }
}

const TF_TEXT: Record<string, string> = {
  '1m': '1분',
  '3m': '3분',
  '5m': '5분',
  '15m': '15분',
  '30m': '30분',
  '1h': '1시간',
  '2h': '2시간',
  '4h': '4시간',
  '6h': '6시간',
  '12h': '12시간',
  '1d': '일',
};

export function explainStrategy(s: Strategy): StrategyExplanation {
  VAR_NAMES = Object.fromEntries((s.variables ?? []).map((v) => [v.id, v.name || '이름 없는 변수']));
  const long = s.side !== 'short';
  const tf = `${TF_TEXT[s.timeframe] ?? s.timeframe}봉`;
  const multi = isMultiSymbol(s);
  const sz = s.entry.sizing;
  const sizing =
    sz.type === 'percentOfEquity' ? `총 자산의 ${sz.value}%` : sz.type === 'percentOfFree' ? `남은 현금의 ${sz.value}%` : `${sz.value.toLocaleString('en-US')} USDT 고정`;
  const ex = s.exit;

  const entry: ExplainLine[] = [];
  explainGroup(s.entry.rule, 0, entry);
  const screen: ExplainLine[] = [];
  if (hasScreen(s)) explainGroup(s.screen!, 0, screen);
  const hints = new Set<string>();
  if (s.screen) indicatorHints(s.screen, hints);
  indicatorHints(s.entry.rule, hints);
  indicatorHints(s.exit.rule, hints);
  for (const op of [s.exit.stopLossAt, s.exit.takeProfitAt, ...(s.variables ?? []).map((v) => v.value)]) if (op) addHint(op, hints);

  // ── 청산 ──
  const exit: ExplainLine[] = [];
  // 손절·목표가가 변수면 그 변수가 무엇인지 풀어서 같이 보여준다
  const varDef = (op?: Operand) => {
    if (op?.kind !== 'var') return '';
    const v = s.variables?.find((x) => x.id === op.varId);
    return v ? `「${v.name}」 = ${operandText(v.value)}. ` : '';
  };
  if (ex.stopLossAt)
    exit.push({
      kind: 'cond',
      depth: 0,
      text: `손절: 진입 신호가 난 봉에서 잰 "${operandText(ex.stopLossAt)}" 가격에 닿으면`,
      hint: `${varDef(ex.stopLossAt)}손절가는 진입하는 순간 고정됩니다. 그 가격이 이미 ${long ? '현재가보다 위' : '현재가보다 아래'}라면(이미 뚫림) 진입하지 않습니다.`,
    });
  else if (ex.stopLossPct)
    exit.push({ kind: 'cond', depth: 0, text: `손절: 진입가보다 ${ex.stopLossPct}% ${long ? '내려가면' : '올라가면'}` });
  if (ex.takeProfitAt)
    exit.push({
      kind: 'cond',
      depth: 0,
      text: `익절: 진입 신호가 난 봉에서 잰 "${operandText(ex.takeProfitAt)}" 가격에 닿으면`,
      hint: `${varDef(ex.takeProfitAt)}목표가도 진입하는 순간 고정됩니다. 그 가격이 이미 ${long ? '현재가보다 아래' : '현재가보다 위'}라면(이미 지나침) 진입하지 않습니다.`,
    });
  else if (ex.takeProfitRR)
    exit.push({
      kind: 'cond',
      depth: 0,
      text: `익절: 손절 폭의 ${ex.takeProfitRR}배만큼 ${long ? '오르면' : '내리면'} (손익비 1:${ex.takeProfitRR})`,
      hint: `목표가 = 진입가 ${long ? '+' : '−'} (진입가와 손절가의 거리) × ${ex.takeProfitRR}`,
    });
  else if (ex.takeProfitPct) exit.push({ kind: 'cond', depth: 0, text: `익절: 진입가보다 ${ex.takeProfitPct}% ${long ? '오르면' : '내리면'}` });
  if (ex.partial) {
    const { rr, pct, sellPct, breakeven } = ex.partial;
    exit.push({
      kind: 'cond',
      depth: 0,
      text: `분할 익절: ${rr ? `손절 폭의 ${rr}배만큼` : `진입가보다 ${pct}%`} ${long ? '오르면' : '내리면'} ${sellPct}%만 먼저 ${long ? '팔기' : '정리'}${breakeven ? ', 남은 수량의 손절가는 본전(진입가)으로' : ''}`,
      hint: '한 번만 실행됩니다. 남은 수량은 나머지 청산 조건으로 정리하고, 거래 기록에는 합쳐서 1건으로 남습니다.',
    });
  }
  if (ex.trailingStopPct)
    exit.push({
      kind: 'cond',
      depth: 0,
      text: `트레일링 스탑: 보유 중 가장 ${long ? '높았던' : '낮았던'} 가격에서 ${ex.trailingStopPct}% ${long ? '내려오면' : '올라오면'}`,
      hint: '수익이 나는 동안 손절선이 따라 올라가서, 번 것을 일부 지켜줍니다',
    });
  if (ex.rule.children.some((c) => !c.disabled)) {
    exit.push({ kind: 'group', depth: 0, text: '지표 규칙: 봉이 마감될 때 아래가 참이면' });
    const rule: ExplainLine[] = [];
    explainGroup(ex.rule, 1, rule);
    exit.push(...rule);
  }

  // ── 흐름 ──
  const flow: string[] = [];
  flow.push(`${tf}이 하나 끝날 때마다 ${multi ? '대상 종목 각각의' : s.symbol} 차트를 확인합니다. 봉이 진행 중일 때는 진입 판단을 하지 않습니다 (중간의 흔들림에 속지 않기 위해).`);
  if (screen.length)
    flow.push('먼저 그 종목이 지금 "종목 조건"을 통과하는지 봅니다. 통과한 종목만 진입 후보가 되고, 통과하지 못한 종목은 진입 조건이 맞아도 들어가지 않습니다. 진입 조건의 단계 진행은 종목 조건과 상관없이 계속 이어집니다.');
  flow.push(`진입 조건이 참이 되면 그 봉이 끝난 가격(= 다음 봉 시작 가격)으로 ${long ? '매수(롱)' : '공매도(숏)'}합니다. 진입 금액은 ${sizing}입니다.`);
  if (multi)
    flow.push(
      `동시에 최대 ${maxPositionsOf(s)}종목까지 보유합니다. 같은 순간 여러 종목에서 신호가 나면 ${
        universeMode(s) === 'all' ? '거래대금이 큰 종목' : '목록 앞쪽 종목'
      }부터 빈자리만큼 들어갑니다.`,
    );
  if (exit.length) flow.push('보유하는 동안 아래 "청산" 중 가장 먼저 일어나는 것으로 포지션을 정리합니다. 손절·익절은 봉이 끝나길 기다리지 않고 가격이 닿는 즉시 실행됩니다.');
  flow.push('청산 후 다시 처음부터 진입 조건을 기다립니다.');

  // ── 숫자 예시 ──
  let example: string | undefined;
  if (ex.takeProfitRR && (ex.stopLossAt || ex.stopLossPct)) {
    const entryP = 100;
    const stop = long ? 98 : 102;
    const take = entryP + (long ? 1 : -1) * 2 * ex.takeProfitRR;
    example = `예) ${long ? '롱' : '숏'} 진입가 100, 손절가 ${stop}라면 → 손절 폭 2 → 목표가 ${take}. 지면 -2%, 이기면 +${(2 * ex.takeProfitRR).toFixed(0)}% (수수료 제외). 그래서 ${Math.ceil(100 / (1 + ex.takeProfitRR))}% 정도만 이겨도 본전이 됩니다.`;
  }

  const cautions: string[] = [];
  if (!long) cautions.push('숏 전략은 지금은 백테스트·모의투자에서만 실행됩니다 (실전은 선물 지원 후).');
  if (!ex.stopLossPct && !ex.stopLossAt && !ex.trailingStopPct) cautions.push('손절이 없습니다. 실전 모드에서는 실행할 수 없습니다.');
  cautions.push('과거 차트에서 잘 맞았다고 앞으로도 맞는다는 보장은 없습니다. 백테스트 → 모의투자로 충분히 확인한 뒤 실전에 쓰세요.');

  const facts = [
    { label: '대상 종목', value: universeText(s) },
    ...(screen.length ? [{ label: '종목 조건', value: '아래 "종목 조건"을 통과한 종목만 (봉마다 다시 확인)' }] : []),
    { label: '봉 주기', value: tf },
    { label: '방향', value: long ? '롱 — 가격이 오르면 수익' : '숏 — 가격이 내리면 수익' },
    { label: '1회 진입 금액', value: sizing },
    ...(multi ? [{ label: '동시 보유', value: `최대 ${maxPositionsOf(s)}종목` }] : []),
  ];

  const exitNames = [
    ex.stopLossAt || ex.stopLossPct ? '손절' : '',
    ex.takeProfitRR || ex.takeProfitPct || ex.takeProfitAt ? '익절' : '',
    ex.trailingStopPct ? '트레일링 스탑' : '',
    ex.rule.children.some((c) => !c.disabled) ? '지표 규칙' : '',
  ].filter(Boolean);
  const where = (multi ? `여러 종목의 ${tf}에서` : `${s.symbol} ${tf}에서`) + (screen.length ? ' 종목 조건을 통과한 종목만,' : '');
  const headline = `${where} 진입 조건이 맞으면 ${long ? '롱(매수)' : '숏(공매도)'}으로 들어가고, ${
    exitNames.length ? `${exitNames.join(' · ')} 중 먼저 오는 것으로 정리합니다.` : '청산 조건이 아직 없습니다.'
  }`;

  const variables = (s.variables ?? []).map((v) => ({ name: v.name || '이름 없는 변수', text: operandText(v.value) }));
  return { headline, facts, screen, entry, exit, flow, example, indicatorNotes: [...hints], variables, cautions };
}
