import { useEffect } from 'react';
import { HashRouter, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, connection } from './api';
import { NavIcon } from './components/NavIcon';
import { Toaster } from './components/Toast';
import { UpdateNotice } from './components/UpdateNotice';
import { MetaContext, useAsync } from './hooks';
import { useBotView } from './local/botView';
import { BacktestPage } from './pages/BacktestPage';
import { BotDetailPage } from './pages/BotDetailPage';
import { BotsPage } from './pages/BotsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AiStrategyPage } from './pages/AiStrategyPage';
import { StrategiesPage } from './pages/StrategiesPage';
import { StrategyEditorPage } from './pages/StrategyEditorPage';

const NAV = [
  ['/strategies', '전략', 'strategies'],
  ['/backtest', '백테스트', 'backtest'],
  ['/bots', '봇', 'bots'],
  ['/settings', '설정', 'settings'],
] as const;

/**
 * 화면을 옮기면 맨 위로. 긴 화면(전략 목록)을 내려 둔 채 짧은 화면(백테스트·봇)으로 가면
 * 아이폰 Safari 가 남은 스크롤 위치를 억지로 줄이면서 하단바·내용이 어긋나 보였다.
 */
function ScrollReset() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export function App() {
  // 로그인으로 봇 서버를 알게 되면(또는 연결이 풀리면) 봇 화면만 새로 그림 — 편집 중인 전략은 그대로
  const view = useBotView();
  const { data: online, error } = useAsync(api.meta, [view]);
  const { data: offline } = useAsync(api.offlineMeta);
  const meta = online ?? (error ? offline : undefined);
  return (
    <MetaContext.Provider value={meta}>
      <HashRouter>
        <ScrollReset />
        <div className="shell">
          <nav className="nav">
            <div className="brand">
              <span className="logo">◢◤</span> Auto Trader
            </div>
            {NAV.map(([to, label, icon]) => (
              <NavLink key={to} to={to} className="nav-item">
                <span className="nav-icon">
                  <NavIcon name={icon} />
                </span>
                <span>{label}</span>
              </NavLink>
            ))}
            <div className="nav-foot">
              {connection.browserMode && <div className="net" title="서버 없이 이 브라우저 안에서 동작 중">브라우저 모드</div>}
              {meta && meta.mode !== 'browser' && (
                <div className={`net ${meta.live.enabled ? (meta.live.testnet ? 'testnet' : 'mainnet') : ''}`}>
                  {meta.live.enabled ? (meta.live.testnet ? '실전: TESTNET' : '실전: MAINNET') : '실전 비활성'}
                </div>
              )}
            </div>
          </nav>
          <main className="main">
            {error && (
              <div className="alert error">
                매매 서버에 연결할 수 없습니다 ({error}). 전략과 백테스트는 그대로 쓸 수 있고 봇 화면만 안 됩니다.{' '}
                <NavLink to="/settings">설정</NavLink>에서 연결을 확인하세요.
              </div>
            )}
            <Routes>
              <Route path="/" element={<Navigate to="/strategies" replace />} />
              <Route path="/strategies" element={<StrategiesPage />} />
              <Route path="/strategies/ai" element={<AiStrategyPage />} />
              <Route path="/strategies/:id" element={<StrategyEditorPage />} />
              <Route path="/backtest" element={<BacktestPage />} />
              <Route path="/bots" element={<BotsPage key={view} />} />
              <Route path="/bots/:id" element={<BotDetailPage key={view} />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Routes>
          </main>
          <Toaster />
          <UpdateNotice />
        </div>
      </HashRouter>
    </MetaContext.Provider>
  );
}
