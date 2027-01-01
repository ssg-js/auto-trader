import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { computeMetrics, describeUniverse, dirOf, hasScreen, isMultiSymbol, maxPositionsOf, positionValue, summarizeBySymbol, type Candle, type LevelLine, type TradeMarker } from '@auto-trader/core';
import { api, connection } from '../api';
import { ViewOnlyNotice } from '../components/BotViewLink';
import { EquityChart, overlayIndicators, paneIndicators, PriceChart } from '../components/Charts';
import { BotMetrics, BotSymbolTable, TradesTable } from '../components/Results';
import { StopBotDialog } from '../components/StopBotDialog';
import { RuleBuilder } from '../components/RuleBuilder';
import { Help, StrategyHelp } from '../components/Help';
import { OperandScopeProvider } from '../components/OperandEditor';
import { fmt, useAsync, useServerEvents } from '../hooks';

export function BotDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data, setData, reload, error } = useAsync(() => api.bot(id!), [id]);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [stopping, setStopping] = useState(false);

  const bot = data?.bot;
  const positions = bot?.positions ?? {};
  const watch = bot?.watch ?? {};
  const multi = bot ? isMultiSymbol(bot.strategy) : false;
  // 화면에 보여줄 종목: 직접 고른 것 → 보유 중 → 단계 진행 중 → 첫 종목
  const sym = picked ?? Object.keys(positions)[0] ?? Object.keys(watch)[0] ?? bot?.symbols?.[0] ?? bot?.strategy.symbol;

  useEffect(() => {
    if (!bot || !sym) return;
    let alive = true;
    const load = () =>
      api
        .candles(sym, bot.strategy.timeframe, 300)
        .then((c) => alive && setCandles(c))
        .catch(() => {});
    setCandles([]);
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot?.id, sym]);

  useServerEvents((e) => {
    if (!data) return;
    if (e.type === 'bot' && e.bot.id === id) setData({ ...data, bot: e.bot });
    if (e.type === 'log' && e.botId === id) setData({ ...data, logs: [...data.logs, e.log].slice(-200) });
    if (e.type === 'tick' && e.botId === id && bot) setData({ ...data, bot: { ...bot, prices: { ...bot.prices, [e.symbol]: e.price } } });
    if (e.type === 'trade' && e.botId === id) reload();
  });

  const pos = sym ? positions[sym] : undefined;
  const overlays = useMemo(() => (bot ? overlayIndicators(bot.strategy) : []), [bot?.strategy]);
  const panes = useMemo(() => (bot ? paneIndicators(bot.strategy) : []), [bot?.strategy]);
  const markers = useMemo<TradeMarker[]>(() => {
    const ms: TradeMarker[] = [];
    for (const t of data?.trades ?? []) {
      if (t.symbol !== sym) continue;
      const long = t.side !== 'short';
      if (t.partial) ms.push({ time: t.partial.time, side: long ? 'sell' : 'buy', price: t.partial.price, reason: 'takeProfit', kind: 'exit', partial: true });
      ms.push(
        { time: t.entryTime, side: long ? 'buy' : 'sell', price: t.entryPrice, kind: 'entry' },
        { time: t.exitTime, side: long ? 'sell' : 'buy', price: t.exitPrice, reason: t.exitReason, kind: 'exit' },
      );
    }
    if (pos?.partial) ms.push({ time: pos.partial.time, side: pos.side === 'short' ? 'buy' : 'sell', price: pos.partial.price, reason: 'takeProfit', kind: 'exit', partial: true });
    if (pos) ms.push({ time: pos.entryTime, side: pos.side === 'short' ? 'sell' : 'buy', price: pos.entryPrice, kind: 'entry' });
    const first = candles[0]?.openTime ?? 0;
    return ms.filter((m) => m.time >= first);
  }, [data?.trades, pos, candles, sym]);
  const levels = useMemo<LevelLine[]>(() => {
    if (!pos || !candles.length) return [];
    return [{ from: pos.entryTime, to: candles[candles.length - 1].openTime, stop: pos.stopPrice, take: pos.takePrice, entry: pos.entryPrice }];
  }, [pos, candles]);

  // 백테스트와 같은 계산식. 실전 봇은 원금 기록이 없어 첫 자산을 기준으로 함
  const metrics = useMemo(() => {
    if (!data) return undefined;
    const start = data.bot.paper?.initialCapital ?? data.equity[0]?.equity ?? 0;
    return computeMetrics(data.trades, data.equity, start, [], data.bot.strategy.timeframe);
  }, [data?.trades, data?.equity]);
  const bySymbol = useMemo(() => summarizeBySymbol(data?.trades ?? []), [data?.trades]);

  if (error) return <div className="page alert error">{error}</div>;
  if (!bot || !data) return <div className="page">불러오는 중…</div>;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await reload();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const prices = bot.prices ?? {};
  const posList = Object.values(positions);
  const unreal = posList.reduce((a, p) => {
    const px = prices[p.symbol];
    return px ? a + dirOf(p.side) * (px - p.entryPrice) * p.qty - p.entryFee : a;
  }, 0);
  const equity = bot.paper ? bot.paper.cash + posList.reduce((a, p) => a + positionValue(p, prices[p.symbol] ?? p.entryPrice), 0) : undefined;
  // 아직 들고 있는 종목에서 먼저 나눠 판 손익도 이미 번 돈
  const realized = data.trades.reduce((s, t) => s + t.pnl, 0) + posList.reduce((s, p) => s + (p.partial?.pnl ?? 0), 0);
  const watchList = Object.entries(watch).sort((a, b) => b[1].stage - a[1].stage || a[1].since - b[1].since);
  const trace = sym ? bot.traces?.[sym] : undefined;
  const maxPos = maxPositionsOf(bot.strategy);

  return (
    <div className={`page bot-detail ${bot.mode}`}>
      {bot.mode === 'live' && <div className="live-banner">LIVE — 실제 주문이 실행되는 봇입니다</div>}
      <ViewOnlyNotice />
      <header className="page-head">
        <div>
          <h1>
            <span className={`status-dot ${bot.status}`} /> {bot.name} <span className={`mode-pill ${bot.mode}`}>{bot.mode === 'live' ? 'LIVE' : 'PAPER'}</span>
            <StrategyHelp strategy={bot.strategy} label="이 봇의 전략 설명" />
          </h1>
          <p className="muted small">
            {multi ? `${describeUniverse(bot.strategy)} · 감시 ${bot.symbols?.length ?? '—'}개` : bot.strategy.symbol} · {bot.strategy.timeframe} ·{' '}
            {bot.strategy.side === 'short' ? '숏' : '롱'} · 전략 v{bot.strategy.version} 스냅샷
            {bot.lastCandleTime ? ` · 마지막 평가 ${fmt.time(bot.lastCandleTime)}` : ''}
          </p>
          {bot.lastError && <div className="alert error small">{bot.lastError}</div>}
          {bot.draining && <div className="alert info small">새 진입을 멈췄습니다. 보유 종목이 손절·목표가에 닿아 모두 정리되면 봇이 스스로 멈춥니다.</div>}
          {bot.status !== 'running' && posList.length > 0 && (
            <div className="alert warn small">
              봇이 멈춰 있어 보유 {posList.length}종목을 지켜보지 않고 있습니다.{' '}
              {bot.mode === 'live' ? '거래소에 걸어 둔 손절 주문만 동작합니다.' : '손절·목표가가 동작하지 않습니다.'} 다시 시작하면 이어서 지켜봅니다.
            </div>
          )}
        </div>
        {!connection.viewOnly && (
        <div className="head-actions">
          {bot.status === 'running' ? (
            <>
              {bot.draining && (
                <button className="btn" disabled={busy} onClick={() => act(() => api.startBot(bot.id))}>
                  ▶ 새 진입 다시 켜기
                </button>
              )}
              <button className="btn" disabled={busy} onClick={() => (posList.length ? setStopping(true) : act(() => api.stopBot(bot.id)))}>
                ■ 중지
              </button>
            </>
          ) : (
            <button className="btn primary" disabled={busy} onClick={() => act(() => api.startBot(bot.id))}>
              ▶ 시작
            </button>
          )}
          {posList.length > 0 && bot.status === 'running' && (
            <button className="btn danger" disabled={busy} onClick={() => confirm(`보유 ${posList.length}종목을 모두 시장가 청산할까요?`) && act(() => api.closePosition(bot.id))}>
              전체 청산
            </button>
          )}
          <button
            className="btn ghost danger"
            disabled={busy || bot.status === 'running'}
            onClick={async () => {
              if (confirm('봇과 기록을 삭제할까요?')) {
                try {
                  await api.deleteBot(bot.id);
                  nav('/bots');
                } catch (e) {
                  alert((e as Error).message);
                }
              }
            }}
          >
            삭제
          </button>
        </div>
        )}
      </header>

      <div className="metrics">
        <div className="metric">
          <div className="metric-label">보유 종목</div>
          <div className="metric-value">
            {posList.length} <span className="muted small">/ {maxPos}</span>
          </div>
          {multi && <div className="metric-sub">단계 진행 중 {watchList.length}개</div>}
        </div>
        <div className="metric">
          <div className="metric-label">평가 손익</div>
          <div className={`metric-value ${posList.length ? (unreal >= 0 ? 'up' : 'down') : ''}`}>{posList.length ? fmt.num(unreal) : '—'}</div>
        </div>
        <div className="metric">
          <div className="metric-label">실현 손익</div>
          <div className={`metric-value ${realized >= 0 ? 'up' : 'down'}`}>{fmt.num(realized)}</div>
          <div className="metric-sub">{data.trades.length}회 거래</div>
        </div>
        {equity !== undefined && bot.paper && (
          <div className="metric">
            <div className="metric-label">가상 자산</div>
            <div className="metric-value">{fmt.num(equity)}</div>
            <div className={`metric-sub ${equity >= bot.paper.initialCapital ? 'up' : 'down'}`}>{fmt.pct((equity / bot.paper.initialCapital - 1) * 100)}</div>
          </div>
        )}
      </div>

      <div className="two-col">
        <section className="card">
          <h3>
            보유 포지션 <Help topic="stopBot" />
          </h3>
          {posList.length === 0 ? (
            <div className="empty">보유 중인 종목이 없습니다</div>
          ) : (
            <div className="table-wrap">
              <table className="table sym-table">
                <thead>
                  <tr>
                    <th>종목</th>
                    <th className="r">진입가</th>
                    <th className="r">현재가</th>
                    <th className="r">손익</th>
                    <th className="r">손절 / 목표</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {posList.map((p) => {
                    const px = prices[p.symbol];
                    const pct = px ? ((dirOf(p.side) * (px - p.entryPrice)) / p.entryPrice) * 100 : undefined;
                    return (
                      <tr key={p.symbol} className={p.symbol === sym ? 'sel' : ''} onClick={() => setPicked(p.symbol)}>
                        <td>
                          <b>{p.symbol}</b> <span className="muted small">{p.side === 'short' ? '숏' : '롱'} · {p.barsHeld}봉{p.partial ? ' · 일부 익절함' : ''}</span>
                        </td>
                        <td className="r mono">{fmt.num(p.entryPrice, 4)}</td>
                        <td className="r mono">{fmt.num(px, 4)}</td>
                        <td className={`r mono ${pct !== undefined ? (pct >= 0 ? 'up' : 'down') : ''}`}>{fmt.pct(pct)}</td>
                        <td className="r mono small">
                          {p.stopPrice !== undefined ? fmt.num(p.stopPrice, 4) : '—'} / {p.takePrice !== undefined ? fmt.num(p.takePrice, 4) : '—'}
                          {bot.mode === 'live' && (
                            <span className={`guard-tag ${bot.guards?.[p.symbol]?.placed ? 'up' : 'down'}`}>{bot.guards?.[p.symbol]?.placed ? '거래소에 걸림 ✓' : '거래소에 없음'}</span>
                          )}
                        </td>
                        <td className="r">
                          {bot.status === 'running' && !connection.viewOnly && (
                            <button
                              className="btn sm ghost danger"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (confirm(`${p.symbol} 을(를) 시장가 청산할까요?`)) act(() => api.closePosition(bot.id, p.symbol));
                              }}
                            >
                              청산
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card">
          <h3>
            감시 목록 <Help topic="watchList" /> <span className="muted small">단계 블록이 진행 중인 종목</span>
          </h3>
          {watchList.length === 0 ? (
            <div className="empty">{bot.status === 'running' ? '지켜볼 자리가 생긴 종목이 아직 없습니다' : '봇이 실행 중일 때 표시됩니다'}</div>
          ) : (
            <div className="watch-list">
              {watchList.map(([s, w]) => (
                <button key={s} className={`watch-item ${s === sym ? 'sel' : ''}`} onClick={() => setPicked(s)}>
                  <b>{s}</b>
                  <span className="stage-bar">
                    {Array.from({ length: w.total }, (_, i) => (
                      <i key={i} className={i < w.stage ? 'on' : ''} />
                    ))}
                  </span>
                  <span className="small muted">
                    {w.stage}/{w.total} 단계 · {fmt.time(w.since)}부터
                  </span>
                  <span className="spacer" />
                  <span className="mono small">{fmt.num(prices[s], 4)}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="card">
        <div className="chart-head">
          <h3>차트</h3>
          <Help topic="chartLegend" />
          {multi && bot.symbols && (
            <select value={sym} onChange={(e) => setPicked(e.target.value)}>
              {bot.symbols.map((s) => (
                <option key={s} value={s}>
                  {s}
                  {positions[s] ? ' · 보유' : watch[s] ? ` · ${watch[s].stage}단계` : ''}
                </option>
              ))}
            </select>
          )}
          <span className="mono">{fmt.num(sym ? prices[sym] : undefined, 4)}</span>
        </div>
        {candles.length ? <PriceChart candles={candles} markers={markers} overlays={overlays} panes={panes} levels={levels} height={320} /> : <div className="empty">시세를 불러오는 중…</div>}
      </section>

      <div className="two-col">
        <section className="card">
          <h3>
            {sym} {pos ? '청산 조건' : '진입 조건'} 현재 상태 <span className="muted small">(마지막 봉 마감 기준)</span>
          </h3>
          {trace ? (
            <OperandScopeProvider strategy={bot.strategy}>
              {!pos && hasScreen(bot.strategy) && (
                <>
                  <div className="muted small">종목 조건</div>
                  <RuleBuilder node={bot.strategy.screen!} trace={trace} />
                  <div className="muted small" style={{ marginTop: 8 }}>
                    진입 조건
                  </div>
                </>
              )}
              <RuleBuilder node={pos ? bot.strategy.exit.rule : bot.strategy.entry.rule} trace={trace} allowPosition={!!pos} />
            </OperandScopeProvider>
          ) : (
            <div className="empty">{multi ? '단계 진행 중이거나 보유 중인 종목만 상세 상태를 보관합니다' : '첫 봉 마감을 기다리는 중'}</div>
          )}
        </section>
        <section className="card">
          <h3>로그</h3>
          <div className="logs">
            {[...data.logs].reverse().map((l, i) => (
              <div key={i} className={`log ${l.level}`}>
                <span className="mono muted">{fmt.time(l.time)}</span> {l.message}
              </div>
            ))}
          </div>
        </section>
      </div>

      {metrics && (
        <>
          <div className="section-label">
            성적 <Help topic="botMetrics" />
          </div>
          <BotMetrics m={metrics} hasEquity={data.equity.length > 0} />
        </>
      )}

      {multi && bySymbol.length > 0 && (
        <section className="card">
          <h3>
            종목별 성적 <span className="muted small">거래한 {bySymbol.length}개 · 누르면 위 차트가 바뀝니다</span>
          </h3>
          <BotSymbolTable rows={bySymbol} selected={sym} onSelect={setPicked} />
        </section>
      )}

      {data.equity.length > 1 && (
        <section className="card">
          <h3>자산 추이</h3>
          <EquityChart equity={data.equity} baseline={bot.paper?.initialCapital} />
        </section>
      )}

      <section className="card">
        <h3>거래 내역</h3>
        <TradesTable trades={data.trades} showSymbol={multi} />
      </section>

      {stopping && (
        <StopBotDialog
          count={posList.length}
          live={bot.mode === 'live'}
          draining={bot.draining}
          onClose={() => setStopping(false)}
          onStop={async (mode) => {
            try {
              await api.stopBot(bot.id, mode);
            } finally {
              await reload();
            }
          }}
        />
      )}
    </div>
  );
}
