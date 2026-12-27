import { describeRule, describeUniverse, hasScreen, uid, varNames, type Strategy } from '@auto-trader/core';
import { useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { StrategyHelp } from '../components/Help';
import { LoginInvite } from '../components/LoginInvite';
import { SyncBadge } from '../components/SyncBadge';
import { toast } from '../components/Toast';
import { useMeta } from '../hooks';
import { useLocalStrategies } from '../local/useStrategies';

export function StrategiesPage() {
  const meta = useMeta();
  const nav = useNavigate();
  const { data, reload } = useLocalStrategies();

  // 이 화면에서 로그인하고 돌아왔을 때 (?login=ok)
  const [params, setParams] = useSearchParams();
  const loggedIn = params.get('login') === 'ok';
  useEffect(() => {
    if (!loggedIn) return;
    toast('로그인했습니다');
    setParams({}, { replace: true });
  }, [loggedIn, setParams]);

  const fromTemplate = async (t: Strategy) => {
    const { strategy } = await api.saveStrategy({ ...structuredClone(t), id: uid('s') }, true);
    nav(`/strategies/${strategy.id}`);
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>전략</h1>
          <p className="muted">블록을 조립해 매수·매도 조건을 만들고, 백테스트 → 모의투자 → 실전 순서로 검증하세요.</p>
          <SyncBadge />
        </div>
        <div className="new-actions">
          <Link to="/strategies/ai" className="btn">
            AI로 만들기
          </Link>
          <Link to="/strategies/new" className="btn primary">
            + 새 전략
          </Link>
        </div>
      </header>

      <LoginInvite />

      <div className="cards">
        {data.map((s) => (
          <div className="card strategy-card" key={s.id}>
            <div className="card-top">
              <span className="title-row">
                <Link to={`/strategies/${s.id}`} className="card-title">
                  {s.name}
                </Link>
                <StrategyHelp strategy={s} />
              </span>
              <span className="pill">
                {describeUniverse(s)} · {s.timeframe} · {s.side === 'short' ? '숏' : '롱'}
              </span>
            </div>
            {s.description && <p className="muted small">{s.description}</p>}
            <div className="rule-summary">
              {hasScreen(s) && (
                <div>
                  <b className="muted">종목</b> <code>{describeRule(s.screen!, varNames(s))}</code>
                </div>
              )}
              <div>
                <b className={s.side === 'short' ? 'down' : 'up'}>진입</b> <code>{describeRule(s.entry.rule, varNames(s))}</code>
              </div>
              <div>
                <b className="muted">청산</b> <code>{describeRule(s.exit.rule, varNames(s))}</code>
                {s.exit.stopLossAt ? <span className="tag">구조적 손절</span> : null}
                {s.exit.takeProfitRR ? <span className="tag">목표 {s.exit.takeProfitRR}R</span> : null}
                {s.exit.partial ? <span className="tag">분할 익절 {s.exit.partial.sellPct}%</span> : null}
                {s.exit.takeProfitAt ? <span className="tag">목표가 지정</span> : null}
                {s.variables?.length ? <span className="tag">변수 {s.variables.length}</span> : null}
                {s.exit.takeProfitPct ? <span className="tag">익절 {s.exit.takeProfitPct}%</span> : null}
                {s.exit.stopLossPct ? <span className="tag">손절 {s.exit.stopLossPct}%</span> : null}
                {s.exit.trailingStopPct ? <span className="tag">트레일링 {s.exit.trailingStopPct}%</span> : null}
              </div>
            </div>
            <div className="card-actions">
              <Link className="btn sm" to={`/backtest?strategy=${s.id}`}>
                백테스트
              </Link>
              <Link className="btn sm" to={`/bots?strategy=${s.id}`}>
                모의투자
              </Link>
              <span className="spacer" />
              <button
                className="btn sm ghost danger"
                onClick={async () => {
                  if (confirm(`"${s.name}" 전략을 삭제할까요?`)) {
                    await api.deleteStrategy(s.id);
                    reload();
                  }
                }}
              >
                삭제
              </button>
            </div>
          </div>
        ))}
      </div>

      {data.length === 0 && <div className="empty">아직 전략이 없습니다. 아래 템플릿으로 시작하거나, 매매법을 글로 적어 AI로 만들어 보세요.</div>}

      {meta && (
        <section className="section">
          <h2>템플릿</h2>
          <div className="cards">
            {meta.templates.map((t) => (
              <div className="card template" key={t.name}>
                <div className="title-row">
                  <div className="card-title">{t.name}</div>
                  <StrategyHelp strategy={t} />
                </div>
                <p className="muted small">{t.description}</p>
                <button className="btn sm" onClick={() => fromTemplate(t)}>
                  이 템플릿으로 만들기
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
