import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { describeOperand, describeRule, ind, newStrategy, TIMEFRAMES, validateStrategy, type Strategy, type Timeframe } from '@auto-trader/core';
import { api } from '../api';
import { Help, StrategyHelp } from '../components/Help';
import { OperandEditor, RuleBuilder } from '../components/RuleBuilder';

const POPULAR = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];

export function StrategyEditorPage() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const [s, setS] = useState<Strategy>();
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [showJson, setShowJson] = useState(false);

  useEffect(() => {
    if (isNew) setS(newStrategy());
    else api.strategy(id!).then(setS).catch((e) => setErr(e.message));
  }, [id, isNew]);

  const issues = useMemo(() => (s ? validateStrategy(s) : []), [s]);
  const blocking = issues.filter((i) => !i.message.startsWith('[경고]'));

  if (!s) return <div className="page">{err ? <div className="alert error">{err}</div> : '불러오는 중…'}</div>;

  const set = (patch: Partial<Strategy>) => setS({ ...s, ...patch });
  const long = s.side !== 'short';

  const save = async (then?: 'backtest') => {
    setSaving(true);
    setErr(undefined);
    try {
      const { strategy } = await api.saveStrategy(s, isNew);
      setS(strategy);
      if (then === 'backtest') nav(`/backtest?strategy=${strategy.id}`);
      else if (isNew) nav(`/strategies/${strategy.id}`, { replace: true });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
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
          <section className="card">
            <h3>기본 설정</h3>
            <div className="form-grid">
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
              <label className="span2">
                설명
                <input value={s.description ?? ''} onChange={(e) => set({ description: e.target.value })} placeholder="이 전략의 아이디어" />
              </label>
            </div>
          </section>

          <UniverseCard s={s} set={set} />

          <section className="card flow-step entry">
            <div className="step-head">
              <span className="step-dot up">1</span>
              <h3>{long ? '매수(롱 진입) 조건' : '숏 진입 조건'}</h3>
              <Help topic="entryRule" />
              <span className="muted small">봉이 마감될 때 아래 블록이 참이면 그 봉 종가(= 다음 봉 시가)에 진입</span>
            </div>
            <RuleBuilder node={s.entry.rule} onChange={(rule) => set({ entry: { ...s.entry, rule } })} />
            <div className="form-grid sizing">
              <label>
                <span className="lbl">
                  진입 금액 방식 <Help topic="sizing" />
                </span>
                <select
                  value={s.entry.sizing.type}
                  onChange={(e) =>
                    set({
                      entry: {
                        ...s.entry,
                        sizing: e.target.value === 'fixedQuote' ? { type: 'fixedQuote', value: 100 } : { type: 'percentOfEquity', value: 20 },
                      },
                    })
                  }
                >
                  <option value="percentOfEquity">가용 자산의 %</option>
                  <option value="fixedQuote">고정 금액 (USDT)</option>
                </select>
              </label>
              <label>
                {s.entry.sizing.type === 'percentOfEquity' ? '비율 (%)' : '금액 (USDT)'}
                <input
                  type="number"
                  value={s.entry.sizing.value}
                  onChange={(e) => set({ entry: { ...s.entry, sizing: { ...s.entry.sizing, value: Number(e.target.value) } } })}
                />
              </label>
            </div>
          </section>

          <section className="card flow-step exit">
            <div className="step-head">
              <span className="step-dot down">2</span>
              <h3>{long ? '매도(청산) 조건' : '숏 청산 조건'}</h3>
              <Help topic="exitRule" />
              <span className="muted small">보유 중일 때 — 지표 규칙 또는 가격 기반 익절/손절 중 먼저 충족되는 것</span>
            </div>
            <RuleBuilder node={s.exit.rule} allowPosition onChange={(rule) => set({ exit: { ...s.exit, rule } })} />
            <div className="form-grid risk">
              <label>
                <span className="lbl down">
                  손절 방식 <Help topic="stopLoss" />
                </span>
                <select
                  value={s.exit.stopLossAt ? 'level' : 'pct'}
                  onChange={(e) =>
                    set({
                      exit: {
                        ...s.exit,
                        stopLossAt: e.target.value === 'level' ? ind(long ? 'LOWEST' : 'HIGHEST', { period: 2 }) : undefined,
                        stopLossPct: e.target.value === 'level' ? undefined : (s.exit.stopLossPct ?? 3),
                      },
                    })
                  }
                >
                  <option value="pct">진입가 대비 %</option>
                  <option value="level">구조적 (진입 시점 가격/지표)</option>
                </select>
              </label>
              {s.exit.stopLossAt ? (
                <label className="span3">
                  <span className="down">손절가 = 신호 봉에서 계산한 값</span>
                  <OperandEditor value={s.exit.stopLossAt} only={['indicator', 'price']} onChange={(stopLossAt) => set({ exit: { ...s.exit, stopLossAt } })} />
                </label>
              ) : (
                <NumField label="손절 %" cls="down" value={s.exit.stopLossPct} onChange={(v) => set({ exit: { ...s.exit, stopLossPct: v } })} />
              )}
              <label>
                <span className="lbl up">
                  익절 방식 <Help topic="takeProfit" />
                </span>
                <select
                  value={s.exit.takeProfitRR ? 'rr' : 'pct'}
                  onChange={(e) =>
                    set({
                      exit: {
                        ...s.exit,
                        takeProfitRR: e.target.value === 'rr' ? 3 : undefined,
                        takeProfitPct: e.target.value === 'rr' ? undefined : (s.exit.takeProfitPct ?? 5),
                      },
                    })
                  }
                >
                  <option value="pct">진입가 대비 %</option>
                  <option value="rr">손익비 (손절 폭 × R)</option>
                </select>
              </label>
              {s.exit.takeProfitRR ? (
                <NumField label="R 배수" cls="up" value={s.exit.takeProfitRR} onChange={(v) => set({ exit: { ...s.exit, takeProfitRR: v } })} />
              ) : (
                <NumField label="익절 %" cls="up" value={s.exit.takeProfitPct} onChange={(v) => set({ exit: { ...s.exit, takeProfitPct: v } })} />
              )}
              <NumField label="트레일링 스탑 %" cls="down" help="trailing" value={s.exit.trailingStopPct} onChange={(v) => set({ exit: { ...s.exit, trailingStopPct: v } })} />
            </div>
          </section>

          <section className="card summary">
            <h3>요약</h3>
            <div className="mono small">
              <div>
                <b className={long ? 'up' : 'down'}>{long ? 'LONG' : 'SHORT'}</b> {describeRule(s.entry.rule)}
              </div>
              <div>
                <b className="muted">EXIT</b> {describeRule(s.exit.rule)}
                {s.exit.stopLossAt ? ` OR 손절 @ 진입 시 ${describeOperand(s.exit.stopLossAt)}` : ''}
                {s.exit.takeProfitRR ? ` OR 목표 = 손절 폭 × ${s.exit.takeProfitRR}` : ''}
                {s.exit.takeProfitPct ? ` OR 수익 ≥ ${s.exit.takeProfitPct}%` : ''}
                {s.exit.stopLossPct ? ` OR 손실 ≥ ${s.exit.stopLossPct}%` : ''}
                {s.exit.trailingStopPct ? ` OR 고점대비 -${s.exit.trailingStopPct}%` : ''}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

const UNIVERSE_MODES = [
  ['single', '단일 종목', '한 종목만 매매'],
  ['list', '여러 종목', '직접 고른 종목들을 동시에 감시'],
  ['all', '전체 종목', '거래대금 조건을 통과한 모든 종목 감시'],
] as const;

function UniverseCard({ s, set }: { s: Strategy; set: (p: Partial<Strategy>) => void }) {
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
    <section className="card">
      <h3>
        대상 종목 <Help topic="universe" />
      </h3>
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
            심볼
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
            종목 (쉼표·공백으로 구분, 앞쪽일수록 우선)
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
              기준 통화
              <select value={u.quote ?? 'USDT'} onChange={(e) => setU({ quote: e.target.value })}>
                {['USDT', 'USDC', 'FDUSD', 'BTC'].map((q) => (
                  <option key={q}>{q}</option>
                ))}
              </select>
            </label>
            <label>
              24시간 거래대금 하한
              <input type="number" value={u.minQuoteVolume24h ?? 0} onChange={(e) => setU({ minQuoteVolume24h: Number(e.target.value) })} />
            </label>
            <label>
              거래대금 상위 N 개
              <input type="number" min={1} max={1000} value={u.maxSymbols ?? 100} onChange={(e) => setU({ maxSymbols: Number(e.target.value) })} />
            </label>
            <label>
              제외 종목
              <input
                value={(u.exclude ?? []).join(', ')}
                placeholder="예: BTCUSDT"
                onChange={(e) => setU({ exclude: e.target.value.toUpperCase().split(/[\s,]+/).filter(Boolean) })}
              />
            </label>
          </>
        )}
        {mode !== 'single' && (
          <label>
            <span className="lbl">
              동시 보유 최대 종목 수 <Help topic="maxPositions" />
            </span>
            <input type="number" min={1} value={s.maxPositions ?? 3} onChange={(e) => set({ maxPositions: Math.max(1, Number(e.target.value)) })} />
          </label>
        )}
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

function NumField({
  label,
  cls,
  value,
  onChange,
  help,
}: {
  label: string;
  cls?: string;
  value?: number;
  onChange: (v: number | undefined) => void;
  help?: Parameters<typeof Help>[0]['topic'];
}) {
  return (
    <label>
      <span className={`lbl ${cls ?? ''}`}>
        {label} {help && <Help topic={help} />}
      </span>
      <input
        type="number"
        step="0.1"
        min={0}
        placeholder="사용 안 함"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
      />
    </label>
  );
}

function JsonEditor({ value, onChange }: { value: Strategy; onChange: (s: Strategy) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [err, setErr] = useState<string>();
  return (
    <section className="card">
      <p className="muted small">전략은 순수 JSON 입니다. 복사해서 공유하거나 붙여넣어 가져올 수 있어요.</p>
      <textarea
        className="json"
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange({ ...JSON.parse(e.target.value), id: value.id });
            setErr(undefined);
          } catch (x) {
            setErr((x as Error).message);
          }
        }}
      />
      {err && <div className="alert error small">{err}</div>}
    </section>
  );
}
