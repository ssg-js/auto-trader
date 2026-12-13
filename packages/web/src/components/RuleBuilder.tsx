import {
  CANDLE_PATTERNS,
  COMPARATOR_LABEL,
  describeRule,
  COMPARATORS,
  defaultIndicatorRef,
  INDICATORS,
  newCondition,
  newGroup,
  newPattern,
  newSequence,
  newStep,
  PATTERN_LABEL,
  uid,
  type CandlePattern,
  type ConditionNode,
  type EvalTrace,
  type GroupNode,
  type IndicatorType,
  type Operand,
  type PatternNode,
  type RuleNode,
  type SequenceNode,
} from '@auto-trader/core';
import { fmt } from '../hooks';
import { Help } from './Help';
import { DndProvider, DragHandle, useDnd, useRuleDnd } from './dnd';

/**
 * 플로우차트형 블록 빌더.
 *  - 그룹(AND/OR/NOT): 하위 블록을 묶음, 무한 중첩
 *  - 조건: [좌변] [비교] [우변]
 *  - 캔들 패턴: 양봉/음봉/장악형/연속 캔들
 *  - 단계(순서): 1단계가 나온 "다음 캔들부터" 2단계, 그다음 3단계 … 를 기다림
 * trace 를 넘기면 각 블록이 현재 참/거짓인지, 단계가 어디까지 왔는지 표시된다 (봇 상세 화면).
 */
interface Props {
  node: GroupNode;
  onChange?: (n: GroupNode) => void;
  trace?: EvalTrace;
  /** 청산 규칙에서만 '포지션' operand 허용 */
  allowPosition?: boolean;
}

export function RuleBuilder(props: Props) {
  const { rootRef, preview, ctx, ghost } = useRuleDnd(props.node, props.onChange);
  return (
    <DndProvider value={ctx}>
      <div className={`rule-root ${ctx?.dragId ? 'dragging-active' : ''}`} ref={rootRef}>
        {/* 드래그 중에는 미리보기 트리를 그린다 (놓기 전까지 실제 전략은 그대로) */}
        <GroupBlock {...props} node={preview} depth={0} />
      </div>
      {ghost}
    </DndProvider>
  );
}

const dragLabel = (n: RuleNode) => {
  const t = describeRule(n);
  return t.length > 70 ? `${t.slice(0, 68)}…` : t;
};

const readOnly = (p: { onChange?: unknown }) => !p.onChange;

function cloneWithNewIds(n: RuleNode): RuleNode {
  switch (n.type) {
    case 'group':
      return { ...n, id: uid('g'), children: n.children.map(cloneWithNewIds) };
    case 'sequence':
      return {
        ...n,
        id: uid('q'),
        steps: n.steps.map((st) => ({ ...st, id: uid('st'), rule: cloneWithNewIds(st.rule) as GroupNode })),
      };
    default:
      return { ...structuredClone(n), id: uid(n.type === 'pattern' ? 'p' : 'c') };
  }
}

const GROUP_KINDS = [
  { label: 'AND', cls: 'and', hint: '안에 넣은 조건이 모두 맞아야 참', make: () => newGroup('AND', [newCondition()]) },
  { label: 'OR', cls: 'or', hint: '안에 넣은 조건 중 하나라도 맞으면 참', make: () => newGroup('OR', [newCondition()]) },
  { label: 'NOT', cls: 'not', hint: '안에 넣은 조건이 맞지 않을 때 참 (결과 뒤집기)', make: () => ({ ...newGroup('AND', [newCondition()]), negate: true }) },
] as const;

const traceClass = (t?: { result: boolean }) => (t ? (t.result ? 'pass' : 'fail') : '');

function GroupBlock({
  node,
  onChange,
  trace,
  allowPosition,
  depth,
  onRemove,
  inSequence,
}: Props & { depth: number; onRemove?: () => void; inSequence?: boolean }) {
  const ro = readOnly({ onChange });
  const set = (patch: Partial<GroupNode>) => onChange?.({ ...node, ...patch });
  const setChild = (i: number, c: RuleNode) => set({ children: node.children.map((x, j) => (j === i ? c : x)) });
  const removeChild = (i: number) => set({ children: node.children.filter((_, j) => j !== i) });
  const add = (c: RuleNode) => set({ children: [...node.children, c] });
  const t = trace?.[node.id];
  const dnd = useDnd();

  return (
    <div className={`blk group depth-${depth % 3} ${node.disabled ? 'off' : ''} ${traceClass(t)}`}>
      <div className="blk-head">
        <div className="seg">
          {(['AND', 'OR'] as const).map((op) => (
            <button key={op} className={node.op === op ? 'on' : ''} disabled={ro} onClick={() => set({ op })}>
              {op}
            </button>
          ))}
        </div>
        <button className={`chip ${node.negate ? 'chip-warn' : ''}`} disabled={ro} onClick={() => set({ negate: !node.negate })} title="결과 뒤집기">
          NOT
        </button>
        <span className="muted small">
          {node.negate ? '아래가 성립하지 않을 때' : node.op === 'AND' ? '모든 조건 충족' : '하나라도 충족'}
        </span>
        {depth === 0 && <Help topic="groupBlock" />}
        <span className="spacer" />
        {t && <span className={`badge ${t.result ? 'ok' : 'no'}`}>{t.result ? 'TRUE' : 'FALSE'}</span>}
        {!ro && onRemove && (
          <BlockMenu disabled={node.disabled} onToggle={() => set({ disabled: !node.disabled })} onRemove={onRemove} drag={{ id: node.id, label: dragLabel(node) }} />
        )}
      </div>

      <div className="blk-children" data-dnd-list={`group:${node.id}`}>
        {node.children.length === 0 && <div className="empty-slot">조건이 없습니다{!ro && ' — 아래에서 추가하세요'}</div>}
        {node.children.map((c, i) => {
          const common = {
            trace,
            onRemove: () => removeChild(i),
            onDuplicate: () => set({ children: [...node.children.slice(0, i + 1), cloneWithNewIds(c), ...node.children.slice(i + 1)] }),
          };
          return (
            <div
              className={`child ${dnd?.dragId === c.id ? 'dnd-placeholder' : ''}`}
              key={c.id}
              data-dnd-item=""
              data-dnd-id={c.id}
              data-dnd-kind="node"
            >
              {i > 0 && <div className="joint">{node.op}</div>}
              {c.type === 'group' && (
                <GroupBlock
                  node={c}
                  depth={depth + 1}
                  trace={trace}
                  allowPosition={allowPosition}
                  inSequence={inSequence}
                  onChange={ro ? undefined : (n) => setChild(i, n)}
                  onRemove={common.onRemove}
                />
              )}
              {c.type === 'condition' && (
                <ConditionBlock {...common} node={c} allowPosition={allowPosition} onChange={ro ? undefined : (n) => setChild(i, n)} />
              )}
              {c.type === 'pattern' && <PatternBlock {...common} node={c} onChange={ro ? undefined : (n) => setChild(i, n)} />}
              {c.type === 'sequence' && (
                <SequenceBlock {...common} node={c} allowPosition={allowPosition} onChange={ro ? undefined : (n) => setChild(i, n)} />
              )}
            </div>
          );
        })}
      </div>

      {!ro && (
        <div className="blk-foot">
          <button className="btn ghost sm" onClick={() => add(newCondition())}>
            + 조건
          </button>
          <button className="btn ghost sm" onClick={() => add(newPattern())}>
            + 캔들 패턴
          </button>
          {/* 묶음(그룹) 블록: 종류를 골라서 바로 만든다. 안에 조건 1개가 들어간 채로 생기고, 다른 블록을 끌어 넣을 수 있다 */}
          {GROUP_KINDS.map((g) => (
            <button key={g.label} className={`btn ghost sm add-group ${g.cls}`} title={g.hint} onClick={() => add(g.make())}>
              + {g.label} 묶음
            </button>
          ))}
          {!inSequence && (
            <button className="btn ghost sm" onClick={() => add(newSequence())} title="1단계 → 다음 캔들부터 2단계 → … 순서대로 기다림">
              + 단계(순서)
            </button>
          )}
          {depth === 0 && <Help topic="conditionBlock" />}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── 캔들 패턴 블록 ─────────────────────────

const PATTERN_HINT: Record<CandlePattern, string> = {
  bullish: '종가 > 시가',
  bearish: '종가 < 시가',
  bullishEngulfing: '음봉 다음, 그 몸통을 통째로 덮는 양봉',
  bearishEngulfing: '양봉 다음, 그 몸통을 통째로 덮는 음봉',
  consecutiveBullish: 'n 개 연속 양봉 (이 봉 포함)',
  consecutiveBearish: 'n 개 연속 음봉 (이 봉 포함)',
};

function PatternBlock({
  node,
  onChange,
  onRemove,
  onDuplicate,
  trace,
}: {
  node: PatternNode;
  onChange?: (n: PatternNode) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  trace?: EvalTrace;
}) {
  const ro = !onChange;
  const set = (patch: Partial<PatternNode>) => onChange?.({ ...node, ...patch });
  const t = trace?.[node.id];
  const consecutive = node.pattern.startsWith('consecutive');
  return (
    <div className={`blk cond pattern ${node.disabled ? 'off' : ''} ${traceClass(t)}`}>
      <div className="cond-row">
        <span className="blk-tag">캔들</span>
        <Help topic="patternBlock" />
        <select value={node.pattern} disabled={ro} onChange={(e) => set({ pattern: e.target.value as CandlePattern })}>
          {CANDLE_PATTERNS.map((p) => (
            <option key={p} value={p}>
              {PATTERN_LABEL[p]}
            </option>
          ))}
        </select>
        {consecutive && (
          <label className="param">
            <input type="number" min={1} max={20} value={node.count ?? 3} disabled={ro} onChange={(e) => set({ count: Math.max(1, Number(e.target.value)) })} />
            <span>개</span>
          </label>
        )}
        <Offset value={node.offset} disabled={ro} onChange={(offset) => set({ offset })} />
        <span className="muted small hint">{PATTERN_HINT[node.pattern]}</span>
        <span className="spacer" />
        {t && <span className={`badge ${t.result ? 'ok' : 'no'}`}>{t.result ? 'TRUE' : 'FALSE'}</span>}
        {!ro && (
          <BlockMenu
            disabled={node.disabled}
            onToggle={() => set({ disabled: !node.disabled })}
            onRemove={onRemove}
            onDuplicate={onDuplicate}
            drag={{ id: node.id, label: dragLabel(node) }}
          />
        )}
      </div>
    </div>
  );
}

// ───────────────────────── 단계(순서) 블록 ─────────────────────────

function SequenceBlock({
  node,
  onChange,
  onRemove,
  onDuplicate,
  trace,
  allowPosition,
}: {
  node: SequenceNode;
  onChange?: (n: SequenceNode) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  trace?: EvalTrace;
  allowPosition?: boolean;
}) {
  const ro = !onChange;
  const set = (patch: Partial<SequenceNode>) => onChange?.({ ...node, ...patch });
  const setStep = (i: number, patch: Partial<SequenceNode['steps'][number]>) =>
    set({ steps: node.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const t = trace?.[node.id];
  const stage = t?.stage ?? -1;
  const dnd = useDnd();

  return (
    <div className={`blk sequence ${node.disabled ? 'off' : ''} ${traceClass(t)}`}>
      <div className="blk-head">
        <span className="blk-tag seq">단계</span>
        <Help topic="sequenceBlock" />
        <span className="small">위에서부터 순서대로 — 각 단계는 이전 단계가 나온 <b>다음 캔들부터</b> 확인</span>
        <span className="spacer" />
        {t && (
          <span className={`badge ${t.result ? 'ok' : 'wait'}`}>
            {t.result ? '완료 → 신호' : `${stage}/${t.total} 단계 진행`}
          </span>
        )}
        {!ro && (
          <BlockMenu
            disabled={node.disabled}
            onToggle={() => set({ disabled: !node.disabled })}
            onRemove={onRemove}
            onDuplicate={onDuplicate}
            drag={{ id: node.id, label: dragLabel(node) }}
          />
        )}
      </div>
      <label className="check small">
        <input type="checkbox" checked={node.restartOnFirst ?? true} disabled={ro} onChange={(e) => set({ restartOnFirst: e.target.checked })} />
        기다리는 중 1단계 조건이 다시 나오면 1단계부터 다시 시작 (예: 새 첫 바닥)
      </label>

      <ol className="steps" data-dnd-list={`seq:${node.id}`}>
        {node.steps.map((st, i) => {
          const state = t ? (t.result || i < stage ? 'done' : i === stage ? 'waiting' : '') : '';
          return (
            <li
              key={st.id}
              className={`step ${state} ${dnd?.dragId === st.id ? 'dnd-placeholder' : ''}`}
              data-dnd-item=""
              data-dnd-id={st.id}
              data-dnd-kind="step"
            >
              <div className="step-bar">
                <span className="step-no">{i + 1}</span>
                <input
                  className="step-label"
                  value={st.label ?? ''}
                  disabled={ro}
                  placeholder={i === 0 ? '예: 첫 번째 바닥' : '이 단계 이름'}
                  onChange={(e) => setStep(i, { label: e.target.value || undefined })}
                />
                {i > 0 && (
                  <label className="param" title="이전 단계가 나온 뒤 이 봉 수 안에 나와야 함. 넘기면 처음부터">
                    <span>이전 단계 후</span>
                    <input
                      type="number"
                      min={0}
                      value={st.withinBars ?? ''}
                      placeholder="∞"
                      disabled={ro}
                      onChange={(e) => setStep(i, { withinBars: e.target.value === '' ? undefined : Math.max(1, Number(e.target.value)) })}
                    />
                    <span>봉 이내</span>
                  </label>
                )}
                {state === 'waiting' && <span className="badge wait">대기 중</span>}
                {state === 'done' && <span className="badge ok">✓</span>}
                <span className="spacer" />
                {!ro && node.steps.length > 1 && (
                  <span className="blk-menu">
                    <button className="icon danger" title="단계 삭제" onClick={() => set({ steps: node.steps.filter((_, j) => j !== i) })}>
                      ✕
                    </button>
                    <DragHandle id={st.id} kind="step" label={`${i + 1}단계${st.label ? ` · ${st.label}` : ''}`} />
                  </span>
                )}
              </div>
              <GroupBlock
                node={st.rule}
                depth={1}
                trace={trace}
                allowPosition={allowPosition}
                inSequence
                onChange={ro ? undefined : (rule) => setStep(i, { rule })}
              />
              {i < node.steps.length - 1 && <div className="step-arrow">↓ 다음 캔들부터</div>}
            </li>
          );
        })}
      </ol>
      {!ro && (
        <div className="blk-foot">
          <button className="btn ghost sm" onClick={() => set({ steps: [...node.steps, newStep([newPattern()], 10)] })}>
            + 단계 추가
          </button>
        </div>
      )}
    </div>
  );
}

function BlockMenu({
  disabled,
  onToggle,
  onRemove,
  onDuplicate,
  drag,
}: {
  disabled?: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onDuplicate?: () => void;
  drag?: { id: string; label: string };
}) {
  return (
    <span className="blk-menu">
      {onDuplicate && (
        <button className="icon" title="복제" onClick={onDuplicate}>
          ⧉
        </button>
      )}
      <button className="icon" title={disabled ? '켜기' : '끄기'} onClick={onToggle}>
        {disabled ? '○' : '●'}
      </button>
      <button className="icon danger" title="삭제" onClick={onRemove}>
        ✕
      </button>
      {drag && <DragHandle id={drag.id} kind="node" label={drag.label} />}
    </span>
  );
}

function ConditionBlock({
  node,
  onChange,
  onRemove,
  onDuplicate,
  trace,
  allowPosition,
}: {
  node: ConditionNode;
  onChange?: (n: ConditionNode) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  trace?: EvalTrace;
  allowPosition?: boolean;
}) {
  const ro = readOnly({ onChange });
  const set = (patch: Partial<ConditionNode>) => onChange?.({ ...node, ...patch });
  const t = trace?.[node.id];
  return (
    <div className={`blk cond ${node.disabled ? 'off' : ''} ${t ? (t.result ? 'pass' : 'fail') : ''}`}>
      <div className="cond-row">
        <OperandEditor value={node.left} onChange={ro ? undefined : (left) => set({ left })} allowPosition={allowPosition} />
        <select className="cmp" value={node.comparator} disabled={ro} onChange={(e) => set({ comparator: e.target.value as ConditionNode['comparator'] })}>
          {COMPARATORS.map((c) => (
            <option key={c} value={c}>
              {COMPARATOR_LABEL[c]}
            </option>
          ))}
        </select>
        <OperandEditor value={node.right} onChange={ro ? undefined : (right) => set({ right })} allowPosition={allowPosition} />
        <span className="spacer" />
        {t && (
          <span className={`badge ${t.result ? 'ok' : 'no'}`} title="현재 값 (좌 / 우)">
            {fmt.num(t.left)} / {fmt.num(t.right)}
          </span>
        )}
        {!ro && (
          <BlockMenu
            disabled={node.disabled}
            onToggle={() => set({ disabled: !node.disabled })}
            onRemove={onRemove}
            onDuplicate={onDuplicate}
            drag={{ id: node.id, label: dragLabel(node) }}
          />
        )}
      </div>
    </div>
  );
}

const KIND_LABEL = { indicator: '지표', price: '가격', value: '값', position: '포지션' } as const;
const PRICE_FIELDS = [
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

function defaultOperand(kind: Operand['kind']): Operand {
  switch (kind) {
    case 'indicator':
      return { kind, indicator: defaultIndicatorRef('EMA') };
    case 'price':
      return { kind, field: 'close' };
    case 'value':
      return { kind, value: 0 };
    case 'position':
      return { kind, field: 'pnlPct' };
  }
}

export function OperandEditor({
  value,
  onChange,
  allowPosition,
  only,
}: {
  value: Operand;
  onChange?: (o: Operand) => void;
  allowPosition?: boolean;
  only?: Operand['kind'][];
}) {
  const ro = !onChange;
  const kinds = (Object.keys(KIND_LABEL) as Operand['kind'][]).filter(
    (k) => (k !== 'position' || allowPosition || value.kind === 'position') && (!only || only.includes(k)),
  );
  return (
    <div className={`operand k-${value.kind}`}>
      <select className="kind" value={value.kind} disabled={ro} onChange={(e) => onChange?.(defaultOperand(e.target.value as Operand['kind']))}>
        {kinds.map((k) => (
          <option key={k} value={k}>
            {KIND_LABEL[k]}
          </option>
        ))}
      </select>

      {value.kind === 'value' && (
        <input className="num" type="number" step="any" value={value.value} disabled={ro} onChange={(e) => onChange?.({ ...value, value: Number(e.target.value) })} />
      )}

      {value.kind === 'price' && (
        <>
          <select value={value.field} disabled={ro} onChange={(e) => onChange?.({ ...value, field: e.target.value as typeof value.field })}>
            {PRICE_FIELDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          <Offset value={value.offset} disabled={ro} onChange={(offset) => onChange?.({ ...value, offset })} />
        </>
      )}

      {value.kind === 'position' && (
        <select value={value.field} disabled={ro} onChange={(e) => onChange?.({ ...value, field: e.target.value as typeof value.field })}>
          {POS_FIELDS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      )}

      {value.kind === 'indicator' &&
        (() => {
          const ref = value.indicator;
          const def = INDICATORS[ref.type];
          const setRef = (patch: Partial<typeof ref>) => onChange?.({ ...value, indicator: { ...ref, ...patch } });
          return (
            <>
              <select value={ref.type} disabled={ro} onChange={(e) => onChange?.({ ...value, indicator: defaultIndicatorRef(e.target.value as IndicatorType) })}>
                {Object.values(INDICATORS).map((d) => (
                  <option key={d.type} value={d.type}>
                    {d.label}
                  </option>
                ))}
              </select>
              {def.params.map((p) => (
                <label key={p.key} className="param" title={p.label}>
                  <span>{p.label}</span>
                  <input
                    type="number"
                    min={p.min}
                    max={p.max}
                    step={p.step ?? 1}
                    value={ref.params[p.key] ?? p.default}
                    disabled={ro}
                    onChange={(e) => setRef({ params: { ...ref.params, [p.key]: Number(e.target.value) } })}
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
              <Offset value={value.offset} disabled={ro} onChange={(offset) => onChange?.({ ...value, offset })} />
            </>
          );
        })()}
    </div>
  );
}

function Offset({ value, onChange, disabled }: { value?: number; onChange: (v: number | undefined) => void; disabled?: boolean }) {
  return (
    <label className="param" title="n 봉 전 값 (0 = 현재 봉)">
      <span>봉 전</span>
      <input type="number" min={0} value={value ?? 0} disabled={disabled} onChange={(e) => onChange(Number(e.target.value) || undefined)} />
    </label>
  );
}
