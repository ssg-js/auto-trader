import { HashRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { Toaster } from './components/Toast';
import { MetaContext, useAsync } from './hooks';
import { BacktestPage } from './pages/BacktestPage';
import { BotDetailPage } from './pages/BotDetailPage';
import { BotsPage } from './pages/BotsPage';
import { SettingsPage } from './pages/SettingsPage';
import { StrategiesPage } from './pages/StrategiesPage';
import { StrategyEditorPage } from './pages/StrategyEditorPage';

const NAV = [
  ['/strategies', '전략', '◇'],
  ['/backtest', '백테스트', '◷'],
  ['/bots', '봇', '▶'],
  ['/settings', '설정', '⚙'],
] as const;

export function App() {
  const { data: meta, error } = useAsync(api.meta);
  return (
    <MetaContext.Provider value={meta}>
      <HashRouter>
        <div className="shell">
          <nav className="nav">
            <div className="brand">
              <span className="logo">◢◤</span> Auto Trader
            </div>
            {NAV.map(([to, label, icon]) => (
              <NavLink key={to} to={to} className="nav-item">
                <span className="nav-icon">{icon}</span>
                <span>{label}</span>
              </NavLink>
            ))}
            <div className="nav-foot">
              {meta?.mode === 'browser' && <div className="net" title="서버 없이 이 브라우저 안에서 동작 중">브라우저 모드</div>}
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
                서버에 연결할 수 없습니다 ({error}). 서버를 실행하거나 <NavLink to="/settings">설정</NavLink>에서 주소를 확인하세요.
              </div>
            )}
            <Routes>
              <Route path="/" element={<Navigate to="/strategies" replace />} />
              <Route path="/strategies" element={<StrategiesPage />} />
              <Route path="/strategies/:id" element={<StrategyEditorPage />} />
              <Route path="/backtest" element={<BacktestPage />} />
              <Route path="/bots" element={<BotsPage />} />
              <Route path="/bots/:id" element={<BotDetailPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Routes>
          </main>
          <Toaster />
        </div>
      </HashRouter>
    </MetaContext.Provider>
  );
}
