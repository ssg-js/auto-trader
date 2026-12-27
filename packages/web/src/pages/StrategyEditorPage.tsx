import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  explainStrategy,
  ind,
  newCondition,
  newGroup,
  ruleRoots,
  newStrategy,
  operandText,
  parseStrategyJson,
  sequencesOf,
  TIMEFRAMES,
  uid,
  validateStrategy,
  walkOperand,
  walkRuleOperands,
  type Operand,
  type Sizing,
  type Strategy,
  type Timeframe,
  type Variable,
} from '@auto-trader/core';
import { api } from '../api';
import { Help, StrategyHelp } from '../components/Help';
import { toast } from '../components/Toast';
import { localDb, syncQuietly, useOnSyncedChange } from '../local/sync';
import { unsaved } from '../local/update';
import { NumInput } from '../components/NumInput';
import { OperandEditor, OperandScopeProvider } from '../components/OperandEditor';
import { RuleBuilder } from '../components/RuleBuilder';
import type { HelpTopic } from '../help';

const POPULAR = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];
/** 손절가·목표가·변수에 쓸 수 있는 값 종류 (포지션 값은 진입 전이라 불가) */
const PRICE_KINDS: Operand['kind'][] = ['indicator', 'price', 'value', 'calc', 'var', 'stepCandle', 'stepRange'];

/**
 * 전략 편집 화면 — 위에서 아래로 한 번에 읽히는 순서:
 *   ① 무엇을 거래할까 (종목·봉 주기·방향)
 *   ② 변수 (선택) — 캔들 가격의 차이·비율 같은 계산값에 이름을 붙여 여러 곳에서 씀
 *   ③ 언제 들어갈까 (진입 조건 + 진입 금액)
 *   ④ 언제 나올까 (손절 · 익절 · 트레일링 · 지표 청산)
 *   ⑤ 한눈에 보기
 */
export function StrategyEditorPage() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const [s, setS] = useState<Strategy>();
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const [notice, setNotice] = useState<string>();
  /** 불러오거나 저장한 그대로의 전략 (화면의 s 와 같으면 아직 안 고친 것) */
  const loaded = useRef<Strategy | undefined>(undefined);
  const current = useRef<Strategy | undefined>(undefined);
  current.current = s;
  useEffect(() => {
    unsaved.current = !!s && s !== loaded.current;
    return () => {
      unsaved.current = false;
    };
  }, [s]);

  useEffect(() => {
    const show = (x: Strategy) => {
      loaded.current = x;
      setS(x);
    };
    setNotice(undefined);
    if (isNew) return show(newStrategy());
    // 이 기기에 있으면 바로 열고 뒤에서 맞춤. 없을 때만 다른 기기 것을 기다림
    const mine = localDb.all()[id!];
    if (mine) {
      show(mine);
      syncQuietly();
    } else api.strategy(id!).then(show).catch((e) => setErr(e.message));
  }, [id, isNew]);

  // 열어 둔 사이 다른 기기에서 고친 내용이 들어오면: 아직 안 고쳤으면 새 내용으로, 고치는 중이면 알리기만
  useOnSyncedChange(
    useCallback(() => {
      const base = loaded.current;
      const latest = base && localDb.all()[base.id];
      if (!latest || latest.updatedAt <= base.updatedAt) return;
      if (current.current === base) {
        loaded.current = latest;
        setS(latest);
        toast('다른 기기에서 고친 내용으로 바꿨습니다');
      } else setNotice('다른 기기에서 이 전략을 고쳤습니다. 지금 저장하면 이 화면의 내용으로 바뀝니다. 새 내용을 보려면 저장하지 말고 전략 목록에서 다시 여세요.');
    }, []),
  );

  const issues = useMemo(() => (s ? validateStrategy(s) : []), [s]);
  const blocking = issues.filter((i) => !i.message.startsWith('[경고]'));

  if (!s) return <div className="page">{err ? <div className="alert error">{err}</div> : '불러오는 중…'}</div>;

  const set = (patch: Partial<Strategy>) => setS({ ...s, ...patch });
  const setExit = (patch: Partial<Strategy['exit']>) => set({ exit: { ...s.exit, ...patch } });
  const long = s.side !== 'short';

  const save = async (then?: 'backtest') => {
    setSaving(true);
    setErr(undefined);
    try {
      const { strategy } = await api.saveStrategy(s, isNew);
      loaded.current = strategy;
      setNotice(undefined);
      setS(strategy);
      toast('저장되었습니다');
      if (then === 'backtest') nav(`/backtest?strategy=${strategy.id}`);
      else if (isNew) nav(`/strategies/${strategy.id}`, { replace: true });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <OperandScopeProvider strategy={s}>
      <div className="page editor">
        <header className="page-head sticky">
          <div className="title-row">
            {/* 입력 칸이 글자 길이만큼만 커지도록 (도움말 ? 가 이름 바로 옆에 붙게) */}
            <span className="autosize" data-value={s.name || '전략 이름'}>
              <input className="title-input" size={1} value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="전략 이름" />
            </span>
            <StrategyHelp strategy={s} />
          </div>
          <div className="head-actions">
            <button className="btn ghost sm" onClick={() => setShowJson(!showJson)}>
              {showJson ? '블록' : 'JSON'}
            </button>
            <button className="btn" disabled={saving || blocking.length > 0} onClick={() => save('backtest')}>
              저장 후 백테스트
            </button>
            <button className="btn primary" disabled={saving || blocking.length > 0} onClick={() => save()}>
              {saving ? '저장 중…' : '저장'}
            </button>
          </div>
        </header>

        {err && <div className="alert error">{err}</div>}
        {notice && <div className="alert warn">{notice}</div>}
        {issues.length > 0 && (
          <div className={`alert ${blocking.length ? 'error' : 'warn'}`}>
            {issues.map((i) => (
              <div key={i.path + i.message}>• {i.message}</div>
            ))}
          </div>
        )}

        {showJson ? (
          <JsonEditor value={s} onChange={setS} />
        ) : (
          <>
            <TargetCard s={s} set={set} />
            <VariablesCard s={s} set={set} />

            {/* ③ 진입 */}
            <section className="card flow-step entry">
              <StepHead n={3} cls="up" title={long ? '언제 살까 — 진입 조건' : '언제 숏 할까 — 진입 조건'} help="entryRule">
                봉이 마감될 때 아래 블록이 참이면 그 봉 종가(= 다음 봉 시가)에 {long ? '매수' : '공매도'}
              </StepHead>
              <RuleBuilder node={s.entry.rule} onChange={(rule) => set({ entry: { ...s.entry, rule } })} />
              <div className="form-grid sizing">
                <label>
                  <span className="lbl">
                    진입 금액 방식 <Help topic="sizing" />
                  </span>
                  <select
                    value={s.entry.sizing.type}
                    onChange={(e) => {
                      const type = e.target.value as Sizing['type'];
                      const prev = s.entry.sizing;
                      // % 끼리 바꿀 땐 숫자를 그대로 두고, 금액 ↔ % 로 바꿀 땐 기본값으로
                      const value = type === 'fixedQuote' ? 100 : prev.type === 'fixedQuote' ? 20 : prev.value;
                      set({ entry: { ...s.entry, sizing: { type, value } } });
                    }}
                  >
                    <option value="percentOfEquity">총 자산의 %</option>
                    <option value="percentOfFree">남은 현금의 %</option>
                    <option value="fixedQuote">고정 금액 (USDT)</option>
                  </select>
                </label>
                <label>
                  {s.entry.sizing.type === 'fixedQuote' ? '금액 (USDT)' : '비율 (%)'}
                  <NumInput
                    min={0}
                    max={s.entry.sizing.type === 'fixedQuote' ? undefined : 100}
                    value={s.entry.sizing.value}
                    onChange={(v) => set({ entry: { ...s.entry, sizing: { ...s.entry.sizing, value: v ?? 0 } } })}
                  />
                </label>
              </div>
            </section>

            {/* ④ 청산 */}
            <section className="card flow-step exit">
              <StepHead n={4} cls="down" title="언제 나올까 — 청산" help="exitRule">
                아래 중 가장 먼저 일어나는 것으로 정리. 손절·익절은 가격이 닿는 즉시
              </StepHead>
              <div className="exit-rows">
                <StopRow s={s} setExit={setExit} />
                <TakeRow s={s} setExit={setExit} />
                <PartialRow s={s} setExit={setExit} />
                <div className="exit-row">
                  <span className="lbl exit-name">
                    트레일링 스탑 <Help topic="trailing" />
                  </span>
                  <div className="exit-body">
                    <label className="inline">
                      {long ? '최고가' : '최저가'}에서
                      <NumInput allowEmpty min={0} step={0.1} placeholder="사용 안 함" value={s.exit.trailingStopPct} onChange={(v) => setExit({ trailingStopPct: v })} />% 되돌아오면
                    </label>
                  </div>
                </div>
              </div>
              <h4 className="sub-head">
                지표로 청산 <span className="muted small">(선택) 봉이 마감될 때 아래가 참이면 청산</span>
              </h4>
              <RuleBuilder node={s.exit.rule} allowPosition onChange={(rule) => setExit({ rule })} />
            </section>

            <SummaryCard s={s} />
          </>
        )}
      </div>
    </OperandScopeProvider>
  );
}

function StepHead({ n, cls, title, help, children }: { n: number; cls?: string; title: string; help?: HelpTopic; children?: React.ReactNode }) {
  return (
    <div className="step-head">
      <span className={`step-dot ${cls ?? ''}`}>{n}</span>
      <h3>{title}</h3>
      {help && <Help topic={help} />}
      {children && <span className="muted small">{children}</span>}
    </div>
  );
}

// ───────────────────────── ① 무엇을 거래할까 ─────────────────────────

const UNIVERSE_MODES = [
  ['single', '단일 종목', '한 종목만 매매'],
  ['list', '여러 종목', '직접 고른 종목들을 동시에 감시'],
  ['all', '전체 종목', '거래대금 조건을 통과한 모든 종목 감시'],
] as const;

function TargetCard({ s, set }: { s: Strategy; set: (p: Partial<Strategy>) => void }) {
  const mode = s.universe?.mode ?? 'single';
  const u = s.universe ?? { mode: 'single' as const };
  const setU = (patch: Partial<NonNullable<Strategy['universe']>>) => set({ universe: { ...u, ...patch } });
  const [listText, setListText] = useState(() => (s.universe?.symbols ?? []).join(', '));
  const [preview, setPreview] = useState<{ count: number; symbols: { symbol: string; quoteVolume24h: number }[] } | string>();

  const changeMode = (m: 'single' | 'list' | 'all') => {
    setPreview(undefined);
    if (m === 'single') set({ universe: undefined, maxPositions: undefined });
    else if (m === 'list') {
      const symbols = u.symbols?.length ? u.symbols : [s.symbol, 'ETHUSDT', 'SOLUSDT'].filter((x, i, a) => a.indexOf(x) === i);
      setListText(symbols.join(', '));
      set({ universe: { mode: 'list', symbols }, maxPositions: s.maxPositions ?? 3 });
    } else set({ universe: { mode: 'all', quote: 'USDT', maxSymbols: 100, minQuoteVolume24h: 10_000_000 }, maxPositions: s.maxPositions ?? 3 });
  };

  return (
    <section className="card flow-step target">
      <StepHead n={1} title="무엇을 거래할까" help="universe" />
      <div className="mode-switch three">
        {UNIVERSE_MODES.map(([m, label, desc]) => (
          <button key={m} className={mode === m ? 'on paper' : ''} onClick={() => changeMode(m)}>
            <b>{label}</b>
            <span>{desc}</span>
          </button>
        ))}
      </div>

      <div className="form-grid">
        {mode === 'single' && (
          <label>
            <span className="lbl">
              심볼 <Help topic="symbol" />
            </span>
            <input list="symbols" value={s.symbol} onChange={(e) => set({ symbol: e.target.value.toUpperCase().trim() })} />
            <datalist id="symbols">
              {POPULAR.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </label>
        )}
        {mode === 'list' && (
          <label className="span4">
            <span className="lbl">
              종목 (쉼표·공백으로 구분, 앞쪽일수록 우선) <Help topic="symbolList" />
            </span>
            <textarea
              rows={2}
              value={listText}
              onChange={(e) => {
                setListText(e.target.value);
                setU({ symbols: e.target.value.toUpperCase().split(/[\s,]+/).filter(Boolean) });
              }}
              placeholder="BTCUSDT, ETHUSDT, SOLUSDT"
            />
          </label>
        )}
        {mode === 'all' && (
          <>
            <label>
              <span className="lbl">
                기준 통화 <Help topic="quoteCurrency" />
              </span>
              <select value={u.quote ?? 'USDT'} onChange={(e) => setU({ quote: e.target.value })}>
                {['USDT', 'USDC', 'FDUSD', 'BTC'].map((q) => (
                  <option key={q}>{q}</option>
                ))}
              </select>
            </label>
            <label>
              <span className="lbl">
                24시간 거래대금 하한 <Help topic="minVolume" />
              </span>
              <NumInput min={0} step={1_000_000} value={u.minQuoteVolume24h ?? 0} onChange={(v) => setU({ minQuoteVolume24h: v ?? 0 })} />
            </label>
            <label>
              <span className="lbl">
                거래대금 상위 N 개 <Help topic="topN" />
              </span>
              <NumInput integer min={1} max={1000} value={u.maxSymbols ?? 100} onChange={(v) => setU({ maxSymbols: v ?? 100 })} />
            </label>
            <label>
              <span className="lbl">
                제외 종목 <Help topic="exclude" />
              </span>
              <input
                value={(u.exclude ?? []).join(', ')}
                placeholder="예: BTCUSDT"
                onChange={(e) => setU({ exclude: e.target.value.toUpperCase().split(/[\s,]+/).filter(Boolean) })}
              />
            </label>
          </>
        )}
      </div>

      <ScreenBox s={s} set={set} />

      <div className="form-grid basics">
        <label>
          <span className="lbl">
            봉 주기 <Help topic="timeframe" />
          </span>
          <select value={s.timeframe} onChange={(e) => set({ timeframe: e.target.value as Timeframe })}>
            {TIMEFRAMES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="lbl">
            방향 <Help topic="side" />
          </span>
          <select value={s.side} onChange={(e) => set({ side: e.target.value as Strategy['side'] })}>
            <option value="long">롱 (오르면 수익)</option>
            <option value="short">숏 (내리면 수익 · 모의 전용)</option>
          </select>
        </label>
        {mode !== 'single' && (
          <label>
            <span className="lbl">
              동시 보유 최대 종목 수 <Help topic="maxPositions" />
            </span>
            <NumInput integer min={1} value={s.maxPositions ?? 3} onChange={(v) => set({ maxPositions: v ?? 1 })} />
          </label>
        )}
        <label className={mode !== 'single' ? '' : 'span2'}>
          설명 <span className="muted small">(선택)</span>
          <input value={s.description ?? ''} onChange={(e) => set({ description: e.target.value })} placeholder="이 전략의 아이디어" />
        </label>
      </div>

      {mode !== 'single' && (
        <div className="universe-foot">
          <p className="muted small">
            모든 종목을 같은 규칙으로 따로 평가하고, 신호가 난 종목에 진입합니다. 같은 봉에 여러 종목이 동시에 신호를 내면{' '}
            {mode === 'all' ? '거래대금이 큰 종목' : '목록 앞쪽 종목'}부터 남은 자리만큼 들어갑니다.
            {mode === 'all' && ' 목록은 봇을 시작할 때 거래소 기준으로 정해집니다.'}
          </p>
          <button
            className="btn sm"
            onClick={async () => {
              setPreview('불러오는 중…');
              try {
                setPreview(await api.universe(s));
              } catch (e) {
                setPreview(`조회 실패: ${(e as Error).message}`);
              }
            }}
          >
            대상 종목 미리보기
          </button>
        </div>
      )}
      {typeof preview === 'string' && <div className="muted small">{preview}</div>}
      {preview && typeof preview !== 'string' && (
        <div className="universe-preview">
          <b>{preview.count}개</b>
          {preview.symbols.slice(0, 60).map((x) => (
            <span className="pill" key={x.symbol} title={Number.isFinite(x.quoteVolume24h) ? `24h ${Math.round(x.quoteVolume24h).toLocaleString()}` : ''}>
              {x.symbol}
            </span>
          ))}
          {preview.count > 60 && <span className="muted small">외 {preview.count - 60}개</span>}
        </div>
      )}
    </section>
  );
}

/** 종목 조건: 대상 종목 중 '지금 이 조건을 통과한 종목'만 진입 후보 (당일 급등·거래량 급증 등) */
const SCREEN_PRESETS = [
  { label: '당일 10% 이상 상승', make: () => newCondition(ind('DAY_CHANGE'), '>=', { kind: 'value', value: 10 }) },
  { label: '거래량 평소 5배 이상', make: () => newCondition(ind('RVOL', { days: 10 }), '>=', { kind: 'value', value: 5 }) },
  { label: '당일 10% 이상 하락', make: () => newCondition(ind('DAY_CHANGE'), '<=', { kind: 'value', value: -10 }) },
];

function ScreenBox({ s, set }: { s: Strategy; set: (p: Partial<Strategy>) => void }) {
  const screen = s.screen ?? newGroup('AND', []);
  const on = screen.children.length > 0;
  const add = (make: () => ReturnType<typeof newCondition>) => set({ screen: { ...screen, children: [...screen.children, make()] } });
  return (
    <div className={`screen-box ${on ? 'on' : ''}`}>
      <div className="screen-head">
        <b>종목 조건</b> <span className="muted small">(선택)</span> <Help topic="screen" />
        <span className="spacer" />
        {on && (
          <button className="btn ghost sm" onClick={() => set({ screen: undefined })}>
            모두 지우기
          </button>
        )}
      </div>
      <p className="muted small">
        봉이 끝날 때마다 종목별로 확인해서, 지금 이 조건을 통과한 종목만 진입 후보가 됩니다. 보유 중인 종목의 청산에는 영향이 없습니다.
      </p>
      <div className="screen-presets">
        {SCREEN_PRESETS.map((p) => (
          <button key={p.label} className="chip" onClick={() => add(p.make)}>
            + {p.label}
          </button>
        ))}
      </div>
      {on && <RuleBuilder node={screen} noSequence onChange={(g) => set({ screen: g.children.length ? g : undefined })} />}
    </div>
  );
}

// ───────────────────────── ② 변수 ─────────────────────────

/** 변수가 전략 안에서 몇 번 쓰였는지 (지울 때 경고용) */
function varUsage(s: Strategy, varId: string): number {
  let n = 0;
  const count = (o: Operand) => o.kind === 'var' && o.varId === varId && n++;
  ruleRoots(s).forEach((r) => walkRuleOperands(r, count));
  for (const op of [s.exit.stopLossAt, s.exit.takeProfitAt]) if (op) walkOperand(op, count);
  for (const v of s.variables ?? []) if (v.id !== varId) walkOperand(v.value, count);
  return n;
}

/** 자주 쓰는 계산값 예시 — 눌러서 바로 변수로 추가 */
function presets(s: Strategy): { label: string; make: () => Omit<Variable, 'id'> }[] {
  const seq = sequencesOf(s).find((q) => q.where === 'entry');
  const price = (field: 'open' | 'high' | 'low' | 'close'): Operand => ({ kind: 'price', field });
  const out: { label: string; make: () => Omit<Variable, 'id'> }[] = [
    { label: '최근 2봉 최저가', make: () => ({ name: '최근 2봉 최저가', value: ind('LOWEST', { period: 2 }) }) },
    {
      label: '저가 − ATR × 0.5',
      make: () => ({
        name: '저가 아래 여유',
        value: { kind: 'calc', op: '-', a: price('low'), b: { kind: 'calc', op: '*', a: ind('ATR', { period: 14 }), b: { kind: 'value', value: 0.5 } } },
      }),
    },
    {
      label: '캔들 몸통 크기',
      make: () => ({
        name: '몸통 크기',
        value: { kind: 'calc', op: '-', a: { kind: 'calc', op: 'max', a: price('close'), b: price('open') }, b: { kind: 'calc', op: 'min', a: price('close'), b: price('open') } },
      }),
    },
  ];
  if (seq) {
    out.push(
      { label: '1단계 캔들 저가', make: () => ({ name: '첫 바닥 저가', value: { kind: 'stepCandle', seqId: seq.id, step: 0, field: 'low' } }) },
      {
        label: '넥라인 (1단계~지금 최고가)',
        make: () => ({ name: '넥라인', value: { kind: 'stepRange', seqId: seq.id, from: 0, field: 'high', agg: 'max' } }),
      },
    );
  }
  return out;
}

function VariablesCard({ s, set }: { s: Strategy; set: (p: Partial<Strategy>) => void }) {
  const vars = s.variables ?? [];
  const setVars = (variables: Variable[]) => set({ variables });
  const names = Object.fromEntries(vars.map((v) => [v.id, v.name]));
  const add = (v: Omit<Variable, 'id'>) => {
    let name = v.name;
    for (let i = 2; vars.some((x) => x.name === name); i++) name = `${v.name} ${i}`;
    setVars([...vars, { id: uid('v'), ...v, name }]);
  };

  return (
    <section className="card flow-step vars">
      <StepHead n={2} title="변수" help="variables">
        (선택) 캔들 가격의 차이·비율 같은 계산값에 이름을 붙여 조건·손절·익절에서 다시 씀
      </StepHead>
      {vars.length > 0 && (
        <div className="var-list">
          {vars.map((v, i) => (
            <div className="var-row" key={v.id}>
              <input
                className="var-name"
                value={v.name}
                placeholder="변수 이름"
                onChange={(e) => setVars(vars.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              />
              <span className="eq">=</span>
              <OperandEditor value={v.value} only={PRICE_KINDS} onChange={(value) => setVars(vars.map((x, j) => (j === i ? { ...x, value } : x)))} />
              <span className="spacer" />
              <button
                className="icon danger"
                title="변수 삭제"
                onClick={() => {
                  const used = varUsage(s, v.id);
                  if (used && !confirm(`"${v.name}" 변수를 ${used}곳에서 쓰고 있습니다. 지우면 그곳은 오류로 표시됩니다. 지울까요?`)) return;
                  setVars(vars.filter((x) => x.id !== v.id));
                }}
              >
                ✕
              </button>
              <div className="var-text muted small">= {operandText(v.value, names)}</div>
            </div>
          ))}
        </div>
      )}
      <div className="blk-foot var-foot">
        <button className="btn ghost sm" onClick={() => add({ name: `변수 ${vars.length + 1}`, value: { kind: 'price', field: 'low' } })}>
          + 변수 추가
        </button>
        <span className="muted small">예시:</span>
        {presets(s).map((p) => (
          <button key={p.label} className="chip" onClick={() => add(p.make())}>
            {p.label}
          </button>
        ))}
      </div>
    </section>
  );
}

// ───────────────────────── ④ 손절 · 익절 ─────────────────────────

type SetExit = (p: Partial<Strategy['exit']>) => void;

function StopRow({ s, setExit }: { s: Strategy; setExit: SetExit }) {
  const ex = s.exit;
  const long = s.side !== 'short';
  // 방식은 값과 따로 기억 (값을 지우거나 0 을 치는 중에 칸이 사라지지 않도록)
  const [mode, setMode] = useState(ex.stopLossAt ? 'at' : ex.stopLossPct !== undefined ? 'pct' : 'none');
  const names = Object.fromEntries((s.variables ?? []).map((v) => [v.id, v.name]));
  return (
    <div className="exit-row">
      <span className="lbl exit-name down">
        손절 <Help topic="stopLoss" />
      </span>
      <div className="exit-body">
        <select
          value={mode}
          onChange={(e) => {
            const m = e.target.value;
            setMode(m);
            setExit({
              stopLossPct: m === 'pct' ? (ex.stopLossPct || 3) : undefined,
              stopLossAt: m === 'at' ? (ex.stopLossAt ?? ind(long ? 'LOWEST' : 'HIGHEST', { period: 2 })) : undefined,
            });
          }}
        >
          <option value="none">사용 안 함</option>
          <option value="pct">진입가 대비 %</option>
          <option value="at">가격 지정 (값·계산식·변수)</option>
        </select>
        {mode === 'pct' && (
          <label className="inline">
            진입가보다
            <NumInput min={0} step={0.1} value={ex.stopLossPct} onChange={(v) => setExit({ stopLossPct: v })} />% {long ? '내려가면' : '올라가면'}
          </label>
        )}
        {mode === 'at' && ex.stopLossAt && (
          <>
            <OperandEditor value={ex.stopLossAt} only={PRICE_KINDS} onChange={(stopLossAt) => setExit({ stopLossAt })} />
            <div className="exit-text muted small">→ 진입 신호가 난 봉에서 잰 {operandText(ex.stopLossAt, names)}에 닿으면 손절</div>
          </>
        )}
      </div>
    </div>
  );
}

function TakeRow({ s, setExit }: { s: Strategy; setExit: SetExit }) {
  const ex = s.exit;
  const long = s.side !== 'short';
  const [mode, setMode] = useState(ex.takeProfitAt ? 'at' : ex.takeProfitRR !== undefined ? 'rr' : ex.takeProfitPct !== undefined ? 'pct' : 'none');
  const names = Object.fromEntries((s.variables ?? []).map((v) => [v.id, v.name]));
  return (
    <div className="exit-row">
      <span className="lbl exit-name up">
        익절 <Help topic="takeProfit" />
      </span>
      <div className="exit-body">
        <select
          value={mode}
          onChange={(e) => {
            const m = e.target.value;
            setMode(m);
            setExit({
              takeProfitPct: m === 'pct' ? (ex.takeProfitPct || 5) : undefined,
              takeProfitRR: m === 'rr' ? (ex.takeProfitRR || 2) : undefined,
              takeProfitAt: m === 'at' ? (ex.takeProfitAt ?? ind(long ? 'HIGHEST' : 'LOWEST', { period: 20 })) : undefined,
            });
          }}
        >
          <option value="none">사용 안 함</option>
          <option value="pct">진입가 대비 %</option>
          <option value="rr">손익비 (손절 폭 × R)</option>
          <option value="at">가격 지정 (값·계산식·변수)</option>
        </select>
        {mode === 'pct' && (
          <label className="inline">
            진입가보다
            <NumInput min={0} step={0.1} value={ex.takeProfitPct} onChange={(v) => setExit({ takeProfitPct: v })} />% {long ? '오르면' : '내리면'}
          </label>
        )}
        {mode === 'rr' && (
          <label className="inline">
            손절 폭의
            <NumInput min={0} step={0.5} value={ex.takeProfitRR} onChange={(v) => setExit({ takeProfitRR: v })} />배 {long ? '오르면' : '내리면'}
          </label>
        )}
        {mode === 'at' && ex.takeProfitAt && (
          <>
            <OperandEditor value={ex.takeProfitAt} only={PRICE_KINDS} onChange={(takeProfitAt) => setExit({ takeProfitAt })} />
            <div className="exit-text muted small">→ 진입 신호가 난 봉에서 잰 {operandText(ex.takeProfitAt, names)}에 닿으면 익절</div>
          </>
        )}
      </div>
    </div>
  );
}

function PartialRow({ s, setExit }: { s: Strategy; setExit: SetExit }) {
  const p = s.exit.partial;
  const long = s.side !== 'short';
  const mode = !p ? 'none' : p.pct !== undefined ? 'pct' : 'rr';
  const set = (x: Partial<NonNullable<Strategy['exit']['partial']>>) => setExit({ partial: { ...p!, ...x } });
  return (
    <div className="exit-row">
      <span className="lbl exit-name up">
        분할 익절 <Help topic="partial" />
      </span>
      <div className="exit-body">
        <select
          aria-label="분할 익절 방식"
          value={mode}
          onChange={(e) => {
            const m = e.target.value;
            if (m === 'none') return setExit({ partial: undefined });
            setExit({ partial: { ...(m === 'rr' ? { rr: p?.rr ?? 1 } : { pct: p?.pct ?? 3 }), sellPct: p?.sellPct ?? 50, breakeven: p ? p.breakeven : true } });
          }}
        >
          <option value="none">사용 안 함</option>
          <option value="rr">손익비 (손절 폭 × R)</option>
          <option value="pct">진입가 대비 %</option>
        </select>
        {p && (
          <>
            <label className="inline">
              {mode === 'rr' ? '손절 폭의' : '진입가보다'}
              {mode === 'rr' ? (
                <NumInput min={0} step={0.5} value={p.rr} onChange={(rr) => set({ rr })} />
              ) : (
                <NumInput min={0} step={0.1} value={p.pct} onChange={(pct) => set({ pct })} />
              )}
              {mode === 'rr' ? '배' : '%'} {long ? '오르면' : '내리면'}
            </label>
            <label className="inline">
              보유 수량의
              <NumInput min={1} max={99} step={5} value={p.sellPct} onChange={(v) => set({ sellPct: v ?? 0 })} />% 먼저 {long ? '팔기' : '정리'}
            </label>
            <label className="inline">
              <input type="checkbox" checked={!!p.breakeven} onChange={(e) => set({ breakeven: e.target.checked || undefined })} />
              판 뒤 손절가를 본전(진입가)으로
            </label>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── ⑤ 한눈에 보기 ─────────────────────────

function SummaryCard({ s }: { s: Strategy }) {
  const e = explainStrategy(s);
  return (
    <section className="card summary">
      <div className="step-head">
        <span className="step-dot">5</span>
        <h3>한눈에 보기</h3>
        <StrategyHelp strategy={s} label="자세한 전략 설명" />
        <span className="muted small">← 눌러서 자세한 설명</span>
      </div>
      <p className="guide-headline">{e.headline}</p>
      <ol className="flow small">
        {e.flow.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
      </ol>
    </section>
  );
}

function JsonEditor({ value, onChange }: { value: Strategy; onChange: (s: Strategy) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [err, setErr] = useState<string[]>([]);
  return (
    <section className="card">
      <p className="muted small">
        전략은 순수 JSON 입니다. 복사해서 공유하거나 붙여넣어 가져올 수 있어요. 매매법을 글로 적어 만들려면 <Link to="/strategies/ai">AI로 만들기</Link>를 쓰세요.
      </p>
      <textarea
        className="json"
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          // 형식이 틀리면 화면(블록)에는 반영하지 않고 어디가 틀렸는지만 알림
          const { strategy, errors } = parseStrategyJson(e.target.value);
          setErr(errors);
          if (strategy) onChange({ ...strategy, id: value.id, version: value.version, createdAt: value.createdAt, updatedAt: value.updatedAt });
        }}
      />
      {err.length > 0 && (
        <div className="alert error small">
          <b>아직 반영되지 않았습니다. 지금 저장하면 고치기 전 내용이 저장됩니다.</b>
          {err.slice(0, 8).map((e) => (
            <div key={e}>• {e}</div>
          ))}
        </div>
      )}
    </section>
  );
}
