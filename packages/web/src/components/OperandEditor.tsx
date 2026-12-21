import { createContext, useContext, type ReactNode } from 'react';
import {
  CALC_OPS,
  defaultIndicatorRef,
  INDICATORS,
  sequencesOf,
  type CalcOp,
  type IndicatorType,
  type Operand,
  type PriceField,
  type SequenceInfo,
  type Strategy,
  type Variable,
} from '@auto-trader/core';
import { NumInput } from './NumInput';

/**
 * 값(Operand) 편집기 — 조건의 좌변/우변, 손절가·목표가, 변수에서 공통으로 쓴다.
 *
 * 값 종류
 *   지표 · 가격 · 값(숫자) · 계산식(값 두 개를 + − × ÷ / 더 작은·큰 값) · 변수
 *   · 단계 캔들(n단계가 나온 그 캔들의 가격) · 단계 구간(n단계부터 지금까지 최고/최저) · 포지션(청산 전용)
 *
 * 변수·단계 블록 목록은 OperandScope 로 내려받는다 (전략 편집 화면이 제공).
 */
export interface Scope {
  variables: Variable[];
  sequences: SequenceInfo[];
}

const OperandScope = createContext<Scope>({ variables: [], sequences: [] });

export function OperandScopeProvider({ strategy, children }: { strategy: Strategy; children: ReactNode }) {
  return <OperandScope.Provider value={{ variables: strategy.variables ?? [], sequences: sequencesOf(strategy) }}>{children}</OperandScope.Provider>;
}

export const useOperandScope = () => useContext(OperandScope);

const KIND_LABEL: Record<Operand['kind'], string> = {
  indicator: '지표',
  price: '가격',
  value: '값',
  calc: '계산식',
  var: '변수',
  stepCandle: '단계 캔들',
  stepRange: '단계 구간',
  position: '포지션',
};

export const PRICE_FIELDS = [
  ['close', '종가'],
  ['open', '시가'],
  ['high', '고가'],
  ['low', '저가'],
  ['volume', '거래량'],
] as const;
const POS_FIELDS = [
  ['pnlPct', '수익률 %'],
  ['barsHeld', '보유 봉 수'],
  ['drawdownFromPeakPct', '고점대비 하락 %'],
] as const;
const CALC_LABEL: Record<CalcOp, string> = { '+': '+', '-': '−', '*': '×', '/': '÷', min: '작은 값', max: '큰 값' };

/** 종류를 바꿀 때의 기본값. 계산식은 지금 값을 그대로 감싸서 (지금 값 × 1) 로 시작 */
function convert(kind: Operand['kind'], current: Operand, scope: Scope): Operand {
  const seq = scope.sequences[0];
  switch (kind) {
    case 'indicator':
      return { kind, indicator: defaultIndicatorRef('EMA') };
    case 'price':
      return { kind, field: 'close' };
    case 'value':
      return { kind, value: 0 };
    case 'position':
      return { kind, field: 'pnlPct' };
    case 'calc':
      return { kind, op: '*', a: current, b: { kind: 'value', value: 1 } };
    case 'var':
      return { kind, varId: scope.variables[0]?.id ?? '' };
    case 'stepCandle':
      return { kind, seqId: seq?.id ?? '', step: 0, field: 'low' };
    case 'stepRange':
      return { kind, seqId: seq?.id ?? '', from: 0, field: 'high', agg: 'max' };
  }
}

export function OperandEditor({
  value,
  onChange,
  allowPosition,
  only,
  exclude,
  depth = 0,
}: {
  value: Operand;
  onChange?: (o: Operand) => void;
  allowPosition?: boolean;
  /** 고를 수 있는 종류 제한 */
  only?: Operand['kind'][];
  /** 빼고 보여줄 종류 (예: 변수 편집에서 자기 자신 참조 방지용은 아니고, 단순 숨김) */
  exclude?: Operand['kind'][];
  depth?: number;
}) {
  const ro = !onChange;
  const scope = useOperandScope();
  const kinds = (Object.keys(KIND_LABEL) as Operand['kind'][]).filter((k) => {
    if (k === value.kind) return true;
    if (only && !only.includes(k)) return false;
    if (exclude?.includes(k)) return false;
    if (k === 'position') return !!allowPosition;
    if (k === 'var') return scope.variables.length > 0;
    if (k === 'stepCandle' || k === 'stepRange') return scope.sequences.length > 0;
    if (k === 'calc') return depth < 4; // 너무 깊은 중첩 방지
    return true;
  });
  const set = (o: Operand) => onChange?.(o);

  return (
    <div className={`operand k-${value.kind}`}>
      <select className="kind" value={value.kind} disabled={ro} onChange={(e) => set(convert(e.target.value as Operand['kind'], value, scope))}>
        {kinds.map((k) => (
          <option key={k} value={k}>
            {KIND_LABEL[k]}
          </option>
        ))}
      </select>

      {value.kind === 'value' && <NumInput className="num" step={1} value={value.value} disabled={ro} onChange={(v) => set({ ...value, value: v ?? 0 })} />}

      {value.kind === 'price' && (
        <>
          <FieldSelect value={value.field} disabled={ro} onChange={(field) => set({ ...value, field })} />
          <Offset value={value.offset} disabled={ro} onChange={(offset) => set({ ...value, offset })} />
        </>
      )}

      {value.kind === 'position' && (
        <select value={value.field} disabled={ro} onChange={(e) => set({ ...value, field: e.target.value as typeof value.field })}>
          {POS_FIELDS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      )}

      {value.kind === 'indicator' && <IndicatorFields value={value} ro={ro} set={set} />}

      {value.kind === 'calc' && (
        <span className={`calc depth-${depth % 2}`}>
          <span className="paren">(</span>
          <OperandEditor value={value.a} onChange={ro ? undefined : (a) => set({ ...value, a })} allowPosition={allowPosition} only={only} exclude={exclude} depth={depth + 1} />
          <select className="calc-op" value={value.op} disabled={ro} onChange={(e) => set({ ...value, op: e.target.value as CalcOp })}>
            {CALC_OPS.map((o) => (
              <option key={o} value={o}>
                {CALC_LABEL[o]}
              </option>
            ))}
          </select>
          <OperandEditor value={value.b} onChange={ro ? undefined : (b) => set({ ...value, b })} allowPosition={allowPosition} only={only} exclude={exclude} depth={depth + 1} />
          <span className="paren">)</span>
          {!ro && (
            <button type="button" className="icon" title="계산식 풀기 (왼쪽 값만 남김)" onClick={() => set(value.a)}>
              ⤺
            </button>
          )}
        </span>
      )}

      {value.kind === 'var' && (
        <select value={value.varId} disabled={ro} onChange={(e) => set({ ...value, varId: e.target.value })}>
          {!scope.variables.some((v) => v.id === value.varId) && <option value={value.varId}>(지워진 변수)</option>}
          {scope.variables.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name || '이름 없는 변수'}
            </option>
          ))}
        </select>
      )}

      {(value.kind === 'stepCandle' || value.kind === 'stepRange') && (
        <StepFields value={value} ro={ro} set={set} sequences={scope.sequences} />
      )}
    </div>
  );
}

function FieldSelect({ value, onChange, disabled, noVolume }: { value: string; onChange: (f: (typeof PRICE_FIELDS)[number][0]) => void; disabled?: boolean; noVolume?: boolean }) {
  return (
    <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as (typeof PRICE_FIELDS)[number][0])}>
      {PRICE_FIELDS.filter(([k]) => !noVolume || k !== 'volume').map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </select>
  );
}

function IndicatorFields({ value, ro, set }: { value: Extract<Operand, { kind: 'indicator' }>; ro: boolean; set: (o: Operand) => void }) {
  const ref = value.indicator;
  const def = INDICATORS[ref.type];
  const setRef = (patch: Partial<typeof ref>) => set({ ...value, indicator: { ...ref, ...patch } });
  return (
    <>
      <select value={ref.type} disabled={ro} onChange={(e) => set({ ...value, indicator: defaultIndicatorRef(e.target.value as IndicatorType) })}>
        {Object.values(INDICATORS).map((d) => (
          <option key={d.type} value={d.type}>
            {d.label}
          </option>
        ))}
      </select>
      {def.params.map((p) => (
        <label key={p.key} className="param" title={p.label}>
          <span>{p.label}</span>
          <NumInput
            min={p.min}
            max={p.max}
            step={p.step ?? 1}
            integer={!p.step}
            value={ref.params[p.key] ?? p.default}
            disabled={ro}
            onChange={(v) => setRef({ params: { ...ref.params, [p.key]: v ?? p.default } })}
          />
        </label>
      ))}
      {def.outputs.length > 1 && (
        <select value={ref.output ?? def.outputs[0]} disabled={ro} onChange={(e) => setRef({ output: e.target.value })}>
          {def.outputs.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )}
      {def.usesSource && (
        <select value={ref.source ?? 'close'} disabled={ro} onChange={(e) => setRef({ source: e.target.value as typeof ref.source })} title="입력 가격">
          {PRICE_FIELDS.filter(([k]) => k !== 'volume').map(([k, l]) => (
            <option key={k} value={k}>
              @{l}
            </option>
          ))}
        </select>
      )}
      <Offset value={value.offset} disabled={ro} onChange={(offset) => set({ ...value, offset })} />
    </>
  );
}

function StepFields({
  value,
  ro,
  set,
  sequences,
}: {
  value: Extract<Operand, { kind: 'stepCandle' | 'stepRange' }>;
  ro: boolean;
  set: (o: Operand) => void;
  sequences: SequenceInfo[];
}) {
  const seq = sequences.find((q) => q.id === value.seqId);
  const steps = seq?.steps ?? [];
  const stepOptions = steps.map((st, i) => (
    <option key={st.id} value={i}>
      {i + 1}단계{st.label ? ` · ${st.label.slice(0, 14)}` : ''}
    </option>
  ));
  return (
    <>
      {(sequences.length > 1 || !seq) && (
        <select value={value.seqId} disabled={ro} onChange={(e) => set({ ...value, seqId: e.target.value })} title="어느 단계 블록인지">
          {!seq && <option value={value.seqId}>(지워진 단계 블록)</option>}
          {sequences.map((q, i) => (
            <option key={q.id} value={q.id}>
              {q.where === 'entry' ? '진입' : '청산'} 단계블록 {i + 1}
            </option>
          ))}
        </select>
      )}
      {value.kind === 'stepCandle' ? (
        <>
          <select value={value.step} disabled={ro} onChange={(e) => set({ ...value, step: Number(e.target.value) })}>
            {stepOptions}
          </select>
          <span className="small muted">캔들의</span>
          <FieldSelect value={value.field} disabled={ro} noVolume onChange={(field) => set({ ...value, field })} />
        </>
      ) : (
        <>
          <select value={value.from} disabled={ro} onChange={(e) => set({ ...value, from: Number(e.target.value) })}>
            {stepOptions}
          </select>
          <select
            value={value.afterFrom ? 'after' : 'from'}
            disabled={ro}
            title="시작 단계 캔들을 구간에 넣을지"
            onChange={(e) => set({ ...value, afterFrom: e.target.value === 'after' || undefined })}
          >
            <option value="from">캔들부터</option>
            <option value="after">다음 봉부터</option>
          </select>
          <select
            value={value.to === undefined ? 'now' : value.to}
            disabled={ro}
            onChange={(e) => set({ ...value, to: e.target.value === 'now' ? undefined : Number(e.target.value) })}
          >
            <option value="now">지금</option>
            {stepOptions}
          </select>
          <span className="small muted">까지</span>
          <select value={value.agg} disabled={ro} onChange={(e) => set({ ...value, agg: e.target.value as 'max' | 'min' })}>
            <option value="max">최고</option>
            <option value="min">최저</option>
          </select>
          <select
            value={value.of ? 'of' : (value.field ?? 'close')}
            disabled={ro}
            title="구간에서 무엇의 최고/최저를 볼지"
            onChange={(e) =>
              e.target.value === 'of'
                ? set({ ...value, field: undefined, of: { kind: 'indicator', indicator: defaultIndicatorRef('RSI') } })
                : set({ ...value, of: undefined, field: e.target.value as PriceField })
            }
          >
            {PRICE_FIELDS.filter(([k]) => k !== 'volume').map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
            <option value="of">지표 값…</option>
          </select>
          {value.of && (
            <OperandEditor
              value={value.of}
              onChange={ro ? undefined : (of) => set({ ...value, of })}
              only={['indicator', 'price', 'calc', 'value']}
              depth={3}
            />
          )}
        </>
      )}
    </>
  );
}

export function Offset({
  value,
  onChange,
  disabled,
  prefix,
}: {
  value?: number;
  onChange: (v: number | undefined) => void;
  disabled?: boolean;
  /** 있으면 "[prefix] [n]봉 전" 형태로 표시 (예: 캔들 패턴의 "기준 [0]봉 전") */
  prefix?: string;
}) {
  const input = <NumInput integer min={0} value={value ?? 0} disabled={disabled} onChange={(v) => onChange(v || undefined)} />;
  if (prefix)
    return (
      <label className="param" title="몇 봉 전 캔들을 기준으로 볼지 (0 = 지금 막 끝난 봉)">
        <span>{prefix}</span>
        {input}
        <span>봉 전</span>
      </label>
    );
  return (
    <label className="param" title="n 봉 전 값 (0 = 현재 봉)">
      <span>봉 전</span>
      {input}
    </label>
  );
}
