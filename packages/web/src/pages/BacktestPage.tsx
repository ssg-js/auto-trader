import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { describeUniverse, isMultiSymbol, type BacktestProgress, type BacktestResult, type Candle } from '@auto-trader/core';
import { api } from '../api';
import { EquityChart, overlayIndicators, paneIndicators, PriceChart } from '../components/Charts';
import { Help, StrategyHelp } from '../components/Help';
import { LoadingOverlay, type OverlayStage } from '../components/LoadingOverlay';
import { NumInput } from '../components/NumInput';
import { MetricsGrid, SymbolTable, TradesTable } from '../components/Results';
import { fmt } from '../hooks';
import { useLocalStrategies } from '../local/useStrategies';

const DAY = 86_400_000;
/** 이보다 오래 걸리면 로딩 창을 띄움 (금방 끝나는 실행에서 창이 깜빡이지 않게) */
const OVERLAY_DELAY_MS = 500;
/** 막대를 100%로 채우는 시간 → 창이 사라지는 시간 (styles.css 의 transition·animation 과 맞춤) */
const FILL_MS = 300;
const FADE_MS = 280;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PRESETS = [
  ['7일', 7],
  ['30일', 30],
  ['90일', 90],
  ['180일', 180],
  ['1년', 365],
] as const;

const daysAgo = (d: number) => fmt.date(Date.now() - d * DAY);

/**
 * 고친 설정을 이 창(앱)을 닫을 때까지 기억 — sessionStorage. 새로 열면 기본값부터 시작.
 * 빠른 선택(오늘까지 n일)은 날짜 대신 일수로 기억해서, 날이 바뀌어도 "오늘까지"가 유지된다.
 */
interface Settings {
  strategyId?: string;
  preset?: number;
  from: string;
  to: string;
  source: 'binance' | 'synthetic';
  capital: number;
  feePct: number;
  slip: number;
}
const SS_SETTINGS = 'at.backtest.settings';
function loadSettings(): Settings {
  const base: Settings = { from: daysAgo(90), to: daysAgo(0), source: 'binance', capital: 10_000, feePct: 0.1, slip: 0.05 };
  try {
    const saved = { ...base, ...(JSON.parse(sessionStorage.getItem(SS_SETTINGS) ?? '{}') as Partial<Settings>) };
    if (saved.preset) Object.assign(saved, { from: daysAgo(saved.preset), to: daysAgo(0) });
    if (!(saved.capital > 0)) saved.capital = base.capital; // 칸을 비워 둔 채 나갔으면 기본값
    return saved;
  } catch {
    return base;
  }
}

export function BacktestPage() {
  const [saved] = useState(loadSettings);
  const [params, setParams] = useSearchParams();
  const { data: strategies } = useLocalStrategies();
  const strategyId = params.get('strategy') ?? (strategies.find((s) => s.id === saved.strategyId) ?? strategies[0])?.id ?? '';
  const strategy = strategies.find((s) => s.id === strategyId);

  const [to, setTo] = useState(saved.to);
  const [from, setFrom] = useState(saved.from);
  const [source, setSource] = useState(saved.source);
  const [capital, setCapital] = useState(saved.capital);
  const [feePct, setFeePct] = useState(saved.feePct);
  const [slip, setSlip] = useState(saved.slip);
  const [running, setRunning] = useState(false);
  // 지금 기간이 빠른 선택(오늘까지 n일)과 같으면 그 버튼을 켠다. 직접 고른 기간이면 아무것도 안 켬
  const activePreset = useMemo(() => {
    const today = fmt.date(Date.now());
    if (to !== today) return undefined;
    return PRESETS.find(([, d]) => daysAgo(d) === from)?.[1];
  }, [from, to]);
  useEffect(() => {
    const now: Settings = { strategyId, preset: activePreset, from, to, source, capital, feePct, slip };
    try {
      sessionStorage.setItem(SS_SETTINGS, JSON.stringify(now));
    } catch {
      /* 저장 공간을 못 쓰면 기억만 안 함 */
    }
  }, [strategyId, activePreset, from, to, source, capital, feePct, slip]);
  const [err, setErr] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [overlay, setOverlay] = useState<{ stage: OverlayStage; progress?: BacktestProgress; startedAt: number } | null>(null);
  /** 지금 실행 중인 백테스트 (취소하면 비워서, 늦게 도착한 결과를 버림) */
  const job = useRef<AbortController | null>(null);
  const [res, setRes] = useState<{ runId: string; result: BacktestResult; failed: string[] }>();
  const [chart, setChart] = useState<{ symbol: string; candles: Candle[] }>();

  const showSymbol = async (symbol: string) => {
    if (!res) return;
    try {
      setChart({ symbol, candles: await api.backtestCandles(res.runId, symbol) });
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const forChart = useMemo(() => {
    if (!res || !chart) return { markers: [], stages: [], levels: [] };
    const mine = <T extends { symbol?: string }>(xs: T[]) => xs.filter((x) => !x.symbol || x.symbol === chart.symbol);
    return { markers: mine(res.result.markers), stages: mine(res.result.stages), levels: mine(res.result.levels) };
  }, [res, chart]);
  const multi = res ? res.result.symbols.length > 1 || (strategy ? isMultiSymbol(strategy) : false) : false;

  const overlays = useMemo(() => (strategy ? overlayIndicators(strategy) : []), [strategy]);
  const panes = useMemo(() => (strategy ? paneIndicators(strategy) : []), [strategy]);

  const run = async () => {
    if (!strategyId) return;
    const ac = new AbortController();
    job.current = ac;
    setRunning(true);
    setErr(undefined);
    setNotice(undefined);
    let progress: BacktestProgress | undefined;
    let shown = false;
    const startedAt = Date.now();
    let painted: BacktestProgress | undefined;
    let paintTimer: ReturnType<typeof setInterval> | undefined;
    const paint = () => {
      painted = progress;
      setOverlay({ stage: 'running', progress, startedAt });
    };
    const showTimer = setTimeout(() => {
      shown = true;
      paint();
      // 진행률은 일정한 간격으로만 화면에 반영 — 너무 자주 바꾸면 막대 움직임이 계속 처음부터 다시 시작돼 멈춰 보임
      paintTimer = setInterval(() => job.current === ac && painted !== progress && paint(), 200);
    }, OVERLAY_DELAY_MS);
    try {
      const r = await api.backtest(
        {
          strategyId,
          from: new Date(from).getTime(),
          to: new Date(to).getTime() + DAY - 1,
          source,
          config: { initialCapital: capital, feeRate: feePct / 100, slippagePct: slip },
        },
        {
          signal: ac.signal,
          onProgress: (p) => {
            progress = p;
          },
        },
      );
      clearTimeout(showTimer);
      clearInterval(paintTimer);
      if (job.current !== ac) return; // 취소된 실행
      // 로딩 창이 떠 있었으면: 막대를 끝까지 채우고 → 창이 사라진 뒤에 결과를 보여줌
      if (shown) {
        setOverlay({ stage: 'done', progress, startedAt });
        await sleep(FILL_MS);
        setOverlay({ stage: 'closing', progress, startedAt });
        await sleep(FADE_MS);
        if (job.current !== ac) return;
      }
      setRes({ runId: r.runId, result: r.result, failed: r.failed });
      setChart({ symbol: r.chartSymbol, candles: r.candles });
    } catch (e) {
      if (job.current === ac && !ac.signal.aborted) setErr((e as Error).message);
    } finally {
      clearTimeout(showTimer);
      clearInterval(paintTimer);
      if (job.current === ac) {
        job.current = null;
        setOverlay(null);
        setRunning(false);
      }
    }
  };

  const cancel = useCallback(() => {
    const ac = job.current;
    if (!ac) return;
    job.current = null;
    ac.abort();
    setNotice('백테스트를 취소했습니다. 기간을 줄이거나 종목 수를 줄이면 더 빨리 끝납니다.');
    setRunning(false);
    setOverlay((o) => (o ? { ...o, stage: 'cancelled' } : o));
    setTimeout(() => setOverlay((o) => (o?.stage === 'cancelled' && !job.current ? null : o)), FADE_MS);
  }, []);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>
            백테스트 <span className="mode-pill paper">TEST</span> <Help topic="backtest" />
          </h1>
          <p className="muted">과거 실제 시세에 전략을 돌려 봅니다. 신호는 봉 마감에 판단하고 다음 봉 시가에 체결 (미래 데이터 참조 없음).</p>
        </div>
      </header>

      <section className="card">
        <div className="form-grid bt-form">
          <label className="span2">
            <span className="lbl">
              전략 <StrategyHelp strategy={strategy} label="선택한 전략 설명" />
            </span>
            <select value={strategyId} onChange={(e) => setParams({ strategy: e.target.value })}>
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            {(() => {
              const cur = strategies.find((x) => x.id === strategyId);
              return cur ? <span className="muted small">{describeUniverse(cur)} · {cur.timeframe} · {cur.side === 'long' ? '롱' : '숏'}</span> : null;
            })()}
          </label>
          <label>
            <span className="lbl">
              시작일 <Help topic="period" />
            </span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            종료일
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <div className="span2 presets">
            {PRESETS.map(([l, d]) => (
              <button
                key={l}
                className={`chip${activePreset === d ? ' on' : ''}`}
                aria-pressed={activePreset === d}
                onClick={() => {
                  setTo(daysAgo(0));
                  setFrom(daysAgo(d));
                }}
              >
                {l}
              </button>
            ))}
          </div>
          <label>
            <span className="lbl">
              데이터 <Help topic="dataSource" />
            </span>
            <select value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
              <option value="binance">실제 시세</option>
              <option value="synthetic">합성 (데모)</option>
            </select>
          </label>
          <label>
            <span className="lbl">
              초기 자본 (USDT) <Help topic="capital" />
            </span>
            <NumInput min={0} value={capital} onChange={(v) => setCapital(v ?? 0)} />
          </label>
          <label>
            <span className="lbl">
              수수료 % <Help topic="fee" />
            </span>
            <NumInput min={0} step={0.01} value={feePct} onChange={(v) => setFeePct(v ?? 0)} />
          </label>
          <label>
            <span className="lbl">
              슬리피지 % <Help topic="slippage" />
            </span>
            <NumInput min={0} step={0.01} value={slip} onChange={(v) => setSlip(v ?? 0)} />
          </label>
        </div>
        <div className="row-end">
          {strategies.length === 0 && (
            <span className="muted small">
              먼저 <Link to="/strategies">전략</Link>을 만들어 주세요
            </span>
          )}
          <button className="btn primary" disabled={!strategyId || running} onClick={run}>
            {running ? '실행 중…' : '백테스트 실행'}
          </button>
        </div>
      </section>

      {err && <div className="alert error">{err}</div>}
      {notice && <div className="alert info">{notice}</div>}
      {overlay && <LoadingOverlay stage={overlay.stage} progress={overlay.progress} startedAt={overlay.startedAt} onCancel={cancel} />}

      {res && (
        <>
          <div className="section-label">
            결과 요약 <Help topic="metrics" />
          </div>
          <MetricsGrid m={res.result.metrics} />
          {multi && (
            <section className="card">
              <h3>
                종목별 결과{' '}
                <span className="muted small">
                  {res.result.symbols.length}개 종목 · 동시 보유 최대 {res.result.maxPositions} <Help topic="maxPositions" />
                  {res.result.missedBySlots > 0 && ` · 한도 때문에 놓친 신호 ${res.result.missedBySlots}회`}
                  {res.failed.length > 0 && ` · 데이터 없음 ${res.failed.length}개`}
                </span>
              </h3>
              <SymbolTable rows={res.result.perSymbol} selected={chart?.symbol} onSelect={showSymbol} />
            </section>
          )}
          {chart && (
            <section className="card">
              <div className="chart-head">
                <h3>{multi ? chart.symbol : '가격 · 매매 시점'}</h3>
                <span className="muted small">{chart.candles.length.toLocaleString()} 봉</span>
                {multi && <span className="muted small">— 위 표에서 종목을 누르면 차트가 바뀝니다</span>}
                <Help topic="chartLegend" />
              </div>
              <PriceChart candles={chart.candles} markers={forChart.markers} overlays={overlays} panes={panes} stages={forChart.stages} levels={forChart.levels} />
              {forChart.stages.length > 0 && (
                <p className="muted small legend">
                  <span className="dot yellow" /> 숫자 = 단계 블록이 그 단계까지 충족된 봉 (1 = 지켜볼 자리) · 파랑/보라 화살표 = 진입 · TP/SL = 익절/손절 · 점선 = 손절가·목표가
                  {res.result.skipped > 0 && ` · 손절가가 이미 뚫려 건너뛴 신호 ${res.result.skipped}회`}
                </p>
              )}
              {panes.length > 0 && <p className="muted small legend">아래 칸 = RSI · 빨간 점선 70 (과매수) · 초록 점선 30 (과매도)</p>}
            </section>
          )}
          <section className="card">
            <h3>자산 곡선</h3>
            <EquityChart equity={res.result.equity} baseline={res.result.config.initialCapital} />
          </section>
          <section className="card">
            <h3>거래 내역</h3>
            <TradesTable trades={res.result.trades} showSymbol={multi} />
          </section>
          <div className="next-step card">
            <div>
              <b>다음 단계: 모의투자</b>
              <div className="muted small">과거 데이터 과적합을 피하려면, 실시간 시세로 가상 자산을 굴려 한동안 지켜보세요.</div>
            </div>
            <Link className="btn primary" to={`/bots?strategy=${strategyId}`}>
              모의투자 시작 →
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
