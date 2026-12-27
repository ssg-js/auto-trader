import { blockingIssues, rossCameronSurgeTemplate, uid, validateStrategy, type ValidationIssue } from './builders';
import { defaultIndicatorRef, INDICATORS } from './indicators';
import {
  CALC_OPS,
  CANDLE_PATTERNS,
  COMPARATORS,
  PICKABLE_PATTERNS,
  TIMEFRAMES,
  type GroupNode,
  type IndicatorType,
  type Operand,
  type PriceField,
  type RuleNode,
  type SequenceStep,
  type Strategy,
  type Variable,
} from './types';

/**
 * AI 로 전략 만들기 — 말로 쓴 매매법을 ChatGPT·Claude 같은 AI 에게 보내 전략 JSON 을 받는다.
 *  - aiStrategyPrompt: AI 에게 보낼 글 (형식 설명 + 예시 + 사용자의 매매법). 지표·봉 주기 목록은 정의에서 만들어 늘 최신
 *  - parseStrategyJson: AI 답변에서 JSON 을 꺼내 빠진 칸을 채우고 검사. 잘못된 곳은 어디인지 알려 줌
 */

// ───────────────────────── AI 에게 보낼 글 ─────────────────────────

/** 예시로 보여 줄 전략: 저장용 필드를 빼고, 무작위 id 를 읽기 쉬운 이름으로 */
function exampleJson(): string {
  const { id: _id, version: _v, createdAt: _c, updatedAt: _u, guide: _g, ...rest } = rossCameronSurgeTemplate();
  const names = new Map<string, string>();
  return JSON.stringify(rest).replace(/"([a-z]{1,2})_[0-9a-z]{6,8}"/g, (raw, prefix: string) => {
    if (!names.has(raw)) names.set(raw, `"${prefix}${names.size + 1}"`);
    return names.get(raw)!;
  });
}

export function aiStrategyPrompt(idea: string): string {
  const indicators = Object.values(INDICATORS)
    .map((d) => {
      const params = d.params.map((p) => `${p.key}=${p.default}`).join(', ') || '없음';
      return `- ${d.type}: ${d.description} | params: ${params} | output: ${d.outputs.join(' / ')}${d.usesSource ? ' | source 지정 가능' : ''}`;
    })
    .join('\n');
  return `너는 매매 전략을 정해진 JSON 형식으로 옮기는 도우미다. 맨 아래 "내 매매법"을 읽고 이 형식의 전략 JSON 하나를 만들어라.

# 답하는 방법
- \`\`\`json 코드 블록 하나로 전체 JSON 을 답한다. 주석(//)이나 "..." 같은 생략은 쓰지 않는다.
- 내 매매법에 없는 값은 흔히 쓰는 값으로 정하고, 무엇을 임의로 정했는지 guide 에 한국어로 적는다.
- 이 형식으로 표현할 수 없는 조건은 지어내지 말고 뺀 다음, 코드 블록 아래에 무엇을 뺐는지 한국어로 알려 준다.
- 아래에 없는 지표·필드·값은 만들지 않는다.

# 동작 방식
- 봉이 마감될 때마다 조건을 평가하고, 참이면 다음 봉 시가에 진입한다. 봉이 진행 중일 때는 판단하지 않는다.
- 손절·익절 가격은 봉 안에서 닿으면 바로 체결된다. 한 종목에 포지션은 하나뿐이고 물타기·분할 매수는 없다. 나눠 파는 것은 분할 익절(partial) 한 번만 된다.
- 전략 하나는 봉 주기 하나만 쓴다.

# 전략 (최상위)
- name, description(한 줄), guide(해설)
- timeframe: ${TIMEFRAMES.join(' | ')}
- side: "long"(오르면 수익) | "short"(내리면 수익)
- symbol: 예 "BTCUSDT" (한 종목일 때 사용)
- universe: {"mode":"single"} | {"mode":"list","symbols":["BTCUSDT","ETHUSDT"]} | {"mode":"all","quote":"USDT","minQuoteVolume24h":1000000,"maxSymbols":100} (거래대금 상위 종목 전체)
- maxPositions: 동시에 보유할 최대 종목 수
- screen(선택): group. 종목을 고르는 조건(예: 당일 10% 이상 상승). sequence 와 position 값은 쓸 수 없음
- variables(선택): [{"id","name","value":값}] 여러 곳에서 다시 쓸 계산값
- entry: {"rule":group, "sizing":{"type":"percentOfEquity"(총 자산의 %) | "percentOfFree"(남은 현금의 %) | "fixedQuote"(USDT 금액),"value":숫자}}
- exit: {"rule":group(없으면 children 을 빈 배열로), 그리고 필요한 것만: "stopLossPct", "takeProfitPct", "trailingStopPct"(모두 % 숫자), "stopLossAt":값(손절가), "takeProfitAt":값(목표가), "takeProfitRR":숫자(손절 폭의 몇 배), "partial":{"rr":숫자(손절 폭의 몇 배) 또는 "pct":숫자(진입가 대비 %), "sellPct":먼저 팔 비율 1~99, "breakeven":true 면 판 뒤 손절가를 진입가로 옮김}}
  손절은 반드시 하나 넣는다. stopLossAt 과 takeProfitAt 은 진입 신호가 난 봉에서 계산해 고정된다. partial 은 최종 익절보다 가까운 곳에서 일부만 먼저 파는 분할 익절이다.

# 조건 블록 (모든 블록에 겹치지 않는 id 필요)
- group: {"id","type":"group","op":"AND"|"OR","children":[블록...]} "negate":true 면 결과를 뒤집음
- condition: {"id","type":"condition","left":값,"comparator":${COMPARATORS.map((c) => `"${c}"`).join('|')},"right":값} crossesAbove 는 이 봉에서 위로 돌파, crossesBelow 는 아래로 돌파
- pattern: {"id","type":"pattern","pattern":${PICKABLE_PATTERNS.map((c) => `"${c}"`).join('|')},"count":연속 개수(bullish·bearish 만),"offset":몇 봉 전} 차례로 양봉, 음봉, 상승 장악형, 하락 장악형
- sequence: {"id","type":"sequence","restartOnFirst":true,"steps":[{"id","label","withinBars":앞 단계 뒤 몇 봉 안에,"rule":group}...]}
  "A 가 나온 뒤에 B, 그 뒤에 C" 처럼 순서가 있는 조건. 한 봉에 한 단계만 진행하고, 마지막 단계가 충족된 봉에서 참이 된다.

# 값
- {"kind":"value","value":30}
- {"kind":"price","field":"open|high|low|close|volume","offset":0} offset 은 몇 봉 전 (0 = 방금 마감한 봉)
- {"kind":"indicator","indicator":{"type","params":{},"output","source"},"offset":0}
- {"kind":"calc","op":${CALC_OPS.map((c) => `"${c}"`).join('|')},"a":값,"b":값}
- {"kind":"var","varId":변수 id}
- {"kind":"stepCandle","seqId":sequence 의 id,"step":0부터,"field":"low"} 그 단계가 충족된 캔들의 가격
- {"kind":"stepRange","seqId","from":단계,"to":단계(없으면 지금 봉까지),"afterFrom":true 면 from 다음 봉부터,"field":"low","agg":"min|max"} 구간의 최저·최고. field 대신 "of":값 을 쓰면 그 값의 최저·최고
- {"kind":"position","field":"pnlPct|barsHeld|drawdownFromPeakPct"} exit.rule 에서만. 수익률 %, 보유 봉 수, 최고점 대비 하락 %

# 지표
${indicators}

# 예시
급등 종목(당일 10% 이상 상승, 거래량 평소의 5배 이상)에서 RSI 쌍바닥을 기다렸다가 사는 전략이다. 형식만 참고하고 내용은 따라 하지 마라.
\`\`\`json
${exampleJson()}
\`\`\`

# 내 매매법
${idea.trim() || '(여기에 매매법을 적으세요)'}
`;
}

/** 검사에서 걸렸을 때 AI 에게 그대로 다시 보낼 글 */
export function aiFixPrompt(errors: string[]): string {
  return `방금 준 전략 JSON 을 넣어 보니 아래 문제가 있다. 앞에서 설명한 형식에 맞게 고쳐서, 전체 JSON 을 \`\`\`json 코드 블록 하나로 다시 답해라.\n\n${errors.map((e) => `- ${e}`).join('\n')}\n`;
}

// ───────────────────────── AI 답변 읽기 ─────────────────────────

export interface ParsedStrategy {
  /** 저장할 수 있는 전략. errors 가 있으면 없음 */
  strategy?: Strategy;
  errors: string[];
  warnings: string[];
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const num = (x: unknown): number | undefined => {
  const n = typeof x === 'string' && x.trim() ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x : undefined);
const FIELDS: readonly PriceField[] = ['open', 'high', 'low', 'close', 'volume'];

/** 답변에서 JSON 부분만: ```json 블록 → 없으면 첫 { 부터 마지막 } 까지 */
function findJson(answer: string): unknown {
  const blocks = [...answer.matchAll(/```[a-zA-Z]*\s*([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.includes('{'));
  const start = answer.indexOf('{');
  const whole = start < 0 ? '' : answer.slice(start, answer.lastIndexOf('}') > start ? answer.lastIndexOf('}') + 1 : undefined);
  let error: Error | undefined;
  for (const raw of [...blocks.sort((a, b) => b.length - a.length), whole]) {
    if (!raw.trim()) continue;
    try {
      // 휴대폰에서 복사하면 따옴표가 둥근 모양으로 바뀌는 경우가 있음
      return JSON.parse(raw);
    } catch (e) {
      error ??= e as Error;
      try {
        return JSON.parse(raw.replace(/[“”]/g, '"').replace(/\u00a0/g, ' '));
      } catch {
        /* 다음 후보 */
      }
    }
  }
  throw new Error(error ? `JSON 을 읽을 수 없습니다. 답변이 중간에 잘렸거나 형식이 틀렸습니다 (${error.message})` : '붙여넣은 글에 JSON 이 없습니다. AI 답변의 코드 블록을 통째로 복사하세요');
}

/** 전략 JSON (또는 JSON 이 들어 있는 글)을 읽어 빠진 칸을 채우고 검사한다. 어떤 입력에도 예외를 던지지 않음 */
export function parseStrategyJson(answer: string): ParsedStrategy {
  const errors: string[] = [];
  let raw: unknown;
  try {
    raw = findJson(answer);
  } catch (e) {
    return { errors: [(e as Error).message], warnings: [] };
  }
  if (Array.isArray(raw)) raw = raw[0];
  if (isObj(raw) && isObj(raw.strategy)) raw = raw.strategy;
  if (!isObj(raw)) return { errors: ['전략 JSON 은 { } 로 감싼 객체여야 합니다'], warnings: [] };

  const usedIds = new Set<string>();
  const fail = (path: string, message: string) => void errors.push(`${path}: ${message}`);
  const newId = (x: unknown, prefix: string, path: string, referenced = false) => {
    const id = text(x) ?? uid(prefix);
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
    if (referenced) fail(path, `id "${id}" 이(가) 겹칩니다`);
    return uid(prefix);
  };
  const oneOf = <T extends string>(x: unknown, list: readonly T[], path: string, fallback?: T): T => {
    if (list.includes(x as T)) return x as T;
    if (x === undefined && fallback !== undefined) return fallback;
    fail(path, `${JSON.stringify(x) ?? '빈 값'} 은(는) 쓸 수 없습니다 (가능: ${list.join(', ')})`);
    return fallback ?? list[0];
  };

  const operand = (x: unknown, path: string): Operand => {
    const n = num(x);
    if (n !== undefined) return { kind: 'value', value: n };
    const zero: Operand = { kind: 'value', value: 0 };
    if (!isObj(x)) {
      fail(path, '값이 없습니다');
      return zero;
    }
    const off = num(x.offset);
    if (off !== undefined && (off < 0 || !Number.isInteger(off))) fail(`${path}.offset`, '0 이상의 정수여야 합니다');
    const offset = off ? { offset: off } : {};
    switch (x.kind) {
      case 'value': {
        const v = num(x.value);
        if (v === undefined) fail(`${path}.value`, '숫자가 아닙니다');
        return { kind: 'value', value: v ?? 0 };
      }
      case 'price':
        return { kind: 'price', field: oneOf(x.field, FIELDS, `${path}.field`, 'close'), ...offset };
      case 'indicator': {
        const i = isObj(x.indicator) ? x.indicator : {};
        const def = Object.hasOwn(INDICATORS, String(i.type)) ? INDICATORS[i.type as IndicatorType] : undefined;
        if (!def) {
          fail(`${path}.indicator.type`, `모르는 지표 ${JSON.stringify(i.type) ?? ''} (가능: ${Object.keys(INDICATORS).join(', ')})`);
          return zero;
        }
        const ref = defaultIndicatorRef(def.type);
        const given = isObj(i.params) ? i.params : {};
        for (const key of Object.keys(given)) if (!def.params.some((p) => p.key === key)) fail(`${path}.indicator.params`, `${def.type} 에 없는 설정 "${key}"`);
        for (const p of def.params) {
          if (given[p.key] === undefined) continue;
          const v = num(given[p.key]);
          if (v === undefined || v < (p.min ?? -Infinity) || v > (p.max ?? Infinity)) fail(`${path}.indicator.params.${p.key}`, `${p.min ?? ''}~${p.max ?? ''} 사이의 숫자여야 합니다`);
          else ref.params[p.key] = v;
        }
        if (i.output !== undefined) ref.output = oneOf(i.output, def.outputs, `${path}.indicator.output`);
        if (def.usesSource && i.source !== undefined) ref.source = oneOf(i.source, FIELDS, `${path}.indicator.source`);
        return { kind: 'indicator', indicator: ref, ...offset };
      }
      case 'position':
        return { kind: 'position', field: oneOf(x.field, ['pnlPct', 'barsHeld', 'drawdownFromPeakPct'] as const, `${path}.field`) };
      case 'calc':
        return { kind: 'calc', op: oneOf(x.op, CALC_OPS, `${path}.op`), a: operand(x.a, `${path}.a`), b: operand(x.b, `${path}.b`) };
      case 'var':
        return { kind: 'var', varId: String(x.varId ?? '') };
      case 'stepCandle':
        return { kind: 'stepCandle', seqId: String(x.seqId ?? ''), step: num(x.step) ?? 0, field: oneOf(x.field, FIELDS, `${path}.field`, 'close') };
      case 'stepRange':
        return {
          kind: 'stepRange',
          seqId: String(x.seqId ?? ''),
          from: num(x.from) ?? 0,
          ...(num(x.to) !== undefined ? { to: num(x.to) } : {}),
          ...(x.afterFrom === true ? { afterFrom: true } : {}),
          ...(x.of !== undefined && x.of !== null ? { of: operand(x.of, `${path}.of`) } : { field: oneOf(x.field, FIELDS, `${path}.field`, 'close') }),
          agg: oneOf(x.agg, ['max', 'min'] as const, `${path}.agg`),
        };
      default:
        fail(`${path}.kind`, `모르는 값 종류 ${JSON.stringify(x.kind) ?? ''}`);
        return zero;
    }
  };

  const rule = (x: unknown, path: string): RuleNode | null => {
    if (!isObj(x)) {
      fail(path, '블록이 아닙니다');
      return null;
    }
    const common = { ...(text(x.label) ? { label: x.label as string } : {}), ...(x.disabled === true ? { disabled: true } : {}) };
    switch (x.type) {
      case 'group':
        return {
          id: newId(x.id, 'g', path),
          type: 'group',
          op: oneOf(x.op, ['AND', 'OR'] as const, `${path}.op`, 'AND'),
          ...(x.negate === true ? { negate: true } : {}),
          children: (Array.isArray(x.children) ? x.children : []).map((c, i) => rule(c, `${path}.children[${i}]`)).filter((c): c is RuleNode => !!c),
          ...common,
        };
      case 'condition':
        return {
          id: newId(x.id, 'c', path),
          type: 'condition',
          left: operand(x.left, `${path}.left`),
          comparator: oneOf(x.comparator, COMPARATORS, `${path}.comparator`),
          right: operand(x.right, `${path}.right`),
          ...common,
        };
      case 'pattern': {
        const count = num(x.count);
        const offset = num(x.offset);
        return {
          id: newId(x.id, 'p', path),
          type: 'pattern',
          pattern: oneOf(x.pattern, CANDLE_PATTERNS, `${path}.pattern`),
          ...(count ? { count } : {}),
          ...(offset ? { offset } : {}),
          ...common,
        };
      }
      case 'sequence':
        return {
          id: newId(x.id, 'q', path, true),
          type: 'sequence',
          restartOnFirst: x.restartOnFirst !== false,
          steps: (Array.isArray(x.steps) ? x.steps : []).map((st, i): SequenceStep => {
            const p = `${path}.steps[${i}]`;
            const o = isObj(st) ? st : {};
            const within = num(o.withinBars);
            return {
              id: newId(o.id, 'st', p),
              ...(text(o.label) ? { label: o.label as string } : {}),
              ...(within ? { withinBars: within } : {}),
              rule: group(o.rule, `${p}.rule`),
            };
          }),
          ...common,
        };
      default:
        fail(`${path}.type`, `모르는 블록 종류 ${JSON.stringify(x.type) ?? ''} (가능: group, condition, pattern, sequence)`);
        return null;
    }
  };
  /** 묶음이 와야 하는 자리: 블록 하나만 있으면 묶음으로 감싼다 */
  const group = (x: unknown, path: string, op: 'AND' | 'OR' = 'AND'): GroupNode => {
    const empty: GroupNode = { id: uid('g'), type: 'group', op, children: [] };
    if (x === undefined || x === null) return empty;
    const n = rule(x, path);
    if (!n) return empty;
    return n.type === 'group' ? n : { ...empty, children: [n] };
  };

  const entry = isObj(raw.entry) ? raw.entry : {};
  const exit = isObj(raw.exit) ? raw.exit : {};
  const sizing = isObj(entry.sizing) ? entry.sizing : {};
  const u = isObj(raw.universe) ? raw.universe : undefined;
  const now = Date.now();
  const list = (x: unknown) => (Array.isArray(x) ? x.map((v) => String(v).replace(/[^A-Za-z0-9]/g, '').toUpperCase()).filter(Boolean) : undefined);
  const pct = (key: string) => {
    const v = exit[key];
    if (v === undefined || v === null || v === 0) return {};
    const n = num(v);
    if (n === undefined || n < 0) fail(`exit.${key}`, '0보다 큰 숫자여야 합니다');
    return { [key]: n };
  };

  const strategy: Strategy = {
    id: text(raw.id) ?? uid('s'),
    name: text(raw.name) ?? 'AI 로 만든 전략',
    ...(text(raw.description) ? { description: raw.description as string } : {}),
    ...(text(raw.guide) ? { guide: raw.guide as string } : {}),
    symbol: list([raw.symbol ?? 'BTCUSDT'])![0] ?? 'BTCUSDT',
    ...(u
      ? {
          universe: {
            mode: oneOf(u.mode, ['single', 'list', 'all'] as const, 'universe.mode', 'single'),
            ...(list(u.symbols) ? { symbols: list(u.symbols) } : {}),
            ...(text(u.quote) ? { quote: u.quote as string } : {}),
            ...(num(u.minQuoteVolume24h) !== undefined ? { minQuoteVolume24h: num(u.minQuoteVolume24h) } : {}),
            ...(num(u.maxSymbols) !== undefined ? { maxSymbols: num(u.maxSymbols) } : {}),
            ...(list(u.exclude) ? { exclude: list(u.exclude) } : {}),
          },
        }
      : {}),
    ...(raw.screen ? { screen: group(raw.screen, 'screen') } : {}),
    ...(Array.isArray(raw.variables) && raw.variables.length
      ? {
          variables: raw.variables.map((v, i): Variable => {
            const o = isObj(v) ? v : {};
            return { id: newId(o.id, 'v', `variables[${i}]`, true), name: text(o.name) ?? `변수 ${i + 1}`, value: operand(o.value, `variables[${i}].value`) };
          }),
        }
      : {}),
    ...(num(raw.maxPositions) !== undefined ? { maxPositions: num(raw.maxPositions) } : {}),
    timeframe: oneOf(raw.timeframe, TIMEFRAMES, 'timeframe', '1h'),
    side: oneOf(raw.side, ['long', 'short'] as const, 'side', 'long'),
    entry: {
      rule: group(entry.rule, 'entry.rule'),
      sizing: {
        type: oneOf(sizing.type, ['percentOfEquity', 'percentOfFree', 'fixedQuote'] as const, 'entry.sizing.type', 'percentOfEquity'),
        value: num(sizing.value) ?? 20,
      },
    },
    exit: {
      rule: group(exit.rule, 'exit.rule', 'OR'),
      ...pct('takeProfitPct'),
      ...pct('stopLossPct'),
      ...pct('trailingStopPct'),
      ...pct('takeProfitRR'),
      ...(isObj(exit.partial)
        ? {
            partial: {
              ...(num(exit.partial.rr) ? { rr: num(exit.partial.rr) } : num(exit.partial.pct) ? { pct: num(exit.partial.pct) } : {}),
              sellPct: num(exit.partial.sellPct) ?? 50,
              ...(exit.partial.breakeven === true ? { breakeven: true } : {}),
            },
          }
        : {}),
      ...(exit.stopLossAt ? { stopLossAt: operand(exit.stopLossAt, 'exit.stopLossAt') } : {}),
      ...(exit.takeProfitAt ? { takeProfitAt: operand(exit.takeProfitAt, 'exit.takeProfitAt') } : {}),
    },
    version: num(raw.version) ?? 1,
    createdAt: num(raw.createdAt) ?? now,
    updatedAt: num(raw.updatedAt) ?? now,
  };

  // 형식이 맞을 때만 내용 검사 (형식 오류가 있으면 엉뚱한 안내가 섞임)
  const issues: ValidationIssue[] = errors.length ? [] : validateStrategy(strategy);
  const blocking = blockingIssues(issues);
  errors.push(...blocking.map((i) => `${i.path}: ${i.message}`));
  const warnings = issues.filter((i) => !blocking.includes(i)).map((i) => i.message.replace('[경고] ', ''));
  return { ...(errors.length ? {} : { strategy }), errors: [...new Set(errors)], warnings };
}
