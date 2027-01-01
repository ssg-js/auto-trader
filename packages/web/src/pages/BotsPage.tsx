import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { describeUniverse, dirOf, isMultiSymbol, positionValue } from '@auto-trader/core';
import { api, connection, type Bot, type BotMode } from '../api';
import { BotStrategyPicker } from '../components/BotStrategyPicker';
import { BotViewLink, ViewOnlyNotice } from '../components/BotViewLink';
import { Help } from '../components/Help';
import { NumInput } from '../components/NumInput';
import { StopBotDialog } from '../components/StopBotDialog';
import { fmt, useAsync, useMeta, useServerEvents } from '../hooks';

export function BotsPage() {
  const meta = useMeta();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { data: bots, setData: setBots, reload } = useAsync(api.bots);

  const [strategyId, setStrategyId] = useState('');
  const [mode, setMode] = useState<BotMode>('paper');
  const [capital, setCapital] = useState(10_000);
  const [confirmText, setConfirmText] = useState('');
  const [err, setErr] = useState<string>();
  const [stopping, setStopping] = useState(false);

  useServerEvents((e) => {
    if (e.type === 'bot') setBots((prev) => prev?.map((b) => (b.id === e.bot.id ? e.bot : b)));
  });

  const create = async () => {
    setErr(undefined);
    try {
      const bot = await api.createBot({
        strategyId,
        mode,
        paper: mode === 'paper' ? { initialCapital: capital } : undefined,
        confirm: mode === 'live' ? confirmText : undefined,
      });
      await api.startBot(bot.id).catch((e) => setErr(`생성됨, 시작 실패: ${e.message}`));
      nav(`/bots/${bot.id}`);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (connection.browserMode)
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>봇</h1>
            <p className="muted">실시간 시세로 전략을 실행합니다. 모의투자는 가상 자산, 실전은 내 Binance 계정.</p>
          </div>
        </header>
        <section className="card">
          <h3>
            지금은 브라우저 모드입니다 <Help topic="browserMode" />
          </h3>
          <p className="muted">
            봇은 창을 닫아도 24시간 시세를 지켜봐야 해서 매매 서버가 필요합니다. 지금은 전략 만들기와 백테스트로 먼저 검증하세요.
          </p>
          <p className="muted small">
            서버를 준비했다면 <Link to="/settings">설정</Link>에서 서버 주소를 연결하면 이 화면에서 모의투자를 시작할 수 있습니다.
          </p>
          <p className="muted small">
            다른 기기에서 이미 봇을 돌리고 있나요? 그 기기의 설정에서 <b>다른 기기에서도 내 봇 보기</b>를 연결하고, 여기서도 같은 Google 계정으로 로그인하면 봇이 보입니다.
          </p>
        </section>
      </div>
    );

  const liveOk = meta?.live.enabled;
  const running = bots?.filter((b) => b.status === 'running') ?? [];
  const held = running.reduce((n, b) => n + Object.keys(b.positions ?? {}).length, 0);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>봇</h1>
          <p className="muted">실시간 시세로 전략을 실행합니다. 모의투자는 가상 자산, 실전은 내 Binance 계정.</p>
        </div>
        {running.length > 0 && !connection.viewOnly && (
          <button
            className="btn danger"
            onClick={async () => {
              if (held > 0) return setStopping(true);
              if (confirm(`실행 중인 봇 ${running.length}개를 모두 중지할까요?`)) {
                await api.stopAll();
                reload();
              }
            }}
          >
            ■ 전체 중지
          </button>
        )}
      </header>

      <ViewOnlyNotice />
      <BotViewLink invite />

      {!connection.viewOnly && (
      <section className={`card create-bot ${mode}`}>
        <div className="section-label">
          실행 방식 <Help topic="modes" />
        </div>
        <div className="mode-switch">
          <button className={mode === 'paper' ? 'on paper' : ''} onClick={() => setMode('paper')}>
            <b>모의투자</b>
            <span>가상 자산 · 실시간 시세</span>
          </button>
          <button className={mode === 'live' ? 'on live' : ''} onClick={() => setMode('live')}>
            <b>실전</b>
            <span>{meta?.live.testnet ? 'Binance Testnet' : '실제 자금'}</span>
          </button>
        </div>

        <BotStrategyPicker value={strategyId} onChange={setStrategyId} wanted={params.get('strategy') ?? undefined} />

        <div className="form-grid">
          {mode === 'paper' && (
            <label>
              <span className="lbl">
                가상 자산 (USDT) <Help topic="paperCapital" />
              </span>
              <NumInput min={0} value={capital} onChange={(v) => setCapital(v ?? 0)} />
            </label>
          )}
        </div>

        {mode === 'live' && (
          <div className="live-box">
            {!liveOk ? (
              <div className="alert warn">
                서버에서 실전 매매가 꺼져 있습니다. <code>packages/server/.env</code> 에서 API 키와 <code>LIVE_TRADING_ENABLED=true</code> 를 설정하세요.
                {meta?.live.testnet && ' 현재 BINANCE_TESTNET=true 이므로 테스트넷 주문으로 먼저 검증됩니다.'}
              </div>
            ) : (
              <>
                <ul className="checklist small">
                  <li>주문 1건 최대 {meta?.live.maxOrderQuote} USDT 로 제한됩니다 (MAX_ORDER_QUOTE)</li>
                  <li>손절 또는 트레일링 스탑이 없는 전략은 실행할 수 없습니다</li>
                  <li>숏 전략은 아직 실전에서 실행할 수 없습니다 (현물 계정) — 모의투자로 검증하세요</li>
                  <li>전략은 생성 시점 버전으로 고정됩니다 — 수정 후엔 봇을 새로 만드세요</li>
                  <li>{meta?.live.testnet ? '테스트넷 모드: 실제 돈이 아닙니다' : '⚠ 메인넷: 실제 자금이 사용됩니다'}</li>
                </ul>
                <label>
                  확인 문구 입력: <b>{meta?.live.confirmPhrase}</b>
                  <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder={meta?.live.confirmPhrase} />
                </label>
              </>
            )}
          </div>
        )}

        {err && <div className="alert error">{err}</div>}
        <div className="row-end">
          <button
            className={`btn ${mode === 'live' ? 'danger' : 'primary'}`}
            disabled={!strategyId || (mode === 'live' && (!liveOk || confirmText !== meta?.live.confirmPhrase))}
            onClick={create}
          >
            {mode === 'live' ? '실전 봇 시작' : '모의투자 시작'}
          </button>
        </div>
      </section>
      )}

      <div className="bot-list">
        {bots?.map((b) => (
          <BotRow key={b.id} bot={b} />
        ))}
        {bots?.length === 0 && <div className="empty">아직 봇이 없습니다</div>}
      </div>

      {stopping && (
        <StopBotDialog
          count={held}
          live={running.some((b) => b.mode === 'live' && Object.keys(b.positions ?? {}).length > 0)}
          onClose={() => setStopping(false)}
          onStop={async (mode) => {
            try {
              await api.stopAll(mode);
            } finally {
              await reload();
            }
          }}
        />
      )}
    </div>
  );
}

function BotRow({ bot }: { bot: Bot }) {
  const positions = Object.values(bot.positions ?? {});
  const prices = bot.prices ?? {};
  const multi = isMultiSymbol(bot.strategy);
  const pos = positions[0];
  const price = pos ? prices[pos.symbol] : prices[bot.strategy.symbol];
  const upnl = pos && price ? ((dirOf(pos.side) * (price - pos.entryPrice)) / pos.entryPrice) * 100 : undefined;
  const equity = bot.paper ? bot.paper.cash + positions.reduce((a, p) => a + positionValue(p, prices[p.symbol] ?? p.entryPrice), 0) : undefined;
  const watching = Object.keys(bot.watch ?? {}).length;
  return (
    <Link to={`/bots/${bot.id}`} className={`card bot-row ${bot.mode}`}>
      <span className={`status-dot ${bot.status}`} />
      <div className="bot-main">
        <div className="bot-name">
          {bot.name} <span className={`mode-pill ${bot.mode}`}>{bot.mode === 'live' ? 'LIVE' : 'PAPER'}</span>
        </div>
        <div className="muted small">
          {multi ? describeUniverse(bot.strategy) : bot.strategy.symbol} · {bot.strategy.timeframe} · {bot.strategy.side === 'short' ? '숏' : '롱'} · {bot.status === 'running' ? (bot.draining ? '새 진입 멈춤 · 정리 중' : '실행 중') : bot.status === 'error' ? `오류: ${bot.lastError}` : '중지됨'}
        </div>
      </div>
      <div className="bot-stats">
        {multi ? (
          <div className="small">
            보유 {positions.length} · 감시 {watching}
          </div>
        ) : (
          <>
            <div className="mono">{fmt.num(price)}</div>
            {pos ? (
              <div className={`small mono ${upnl! >= 0 ? 'up' : 'down'}`}>
                {pos.side === 'short' ? '숏' : '롱'} {fmt.pct(upnl)}
              </div>
            ) : (
              <div className="small muted">대기</div>
            )}
          </>
        )}
        {equity !== undefined && bot.paper && (
          <div className={`small mono ${equity >= bot.paper.initialCapital ? 'up' : 'down'}`}>
            {fmt.pct((equity / bot.paper.initialCapital - 1) * 100)}
          </div>
        )}
      </div>
    </Link>
  );
}
