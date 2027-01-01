import { useRef, useState } from 'react';
import type { Strategy } from '@auto-trader/core';
import { api, connection } from '../api';
import { Help } from '../components/Help';
import { AccountCard } from '../components/AccountCard';
import { BotViewLink } from '../components/BotViewLink';
import { useMeta } from '../hooks';
import { useBotView } from '../local/botView';
import { APP_VERSION } from '../local/update';

const standaloneBuild = import.meta.env.VITE_STANDALONE === '1';

export function SettingsPage() {
  const meta = useMeta();
  useBotView(); // 로그인으로 봇 연결이 바뀌면 아래 문구도 바뀌게
  const [url, setUrl] = useState(connection.serverUrl);
  const [token, setToken] = useState(connection.token);
  const [status, setStatus] = useState<string>();
  const [backupMsg, setBackupMsg] = useState<string>();
  const fileRef = useRef<HTMLInputElement>(null);

  const exportBackup = async () => {
    const list = await api.strategies();
    const blob = new Blob([JSON.stringify({ kind: 'auto-trader-strategies', exportedAt: Date.now(), strategies: list }, null, 2)], {
      type: 'application/json',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `auto-trader-전략-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setBackupMsg(`전략 ${list.length}개를 파일로 저장했습니다`);
  };

  const importBackup = async (file: File) => {
    try {
      const json = JSON.parse(await file.text());
      const list: Strategy[] = Array.isArray(json) ? json : (json.strategies ?? []);
      if (!list.length) throw new Error('파일에 전략이 없습니다');
      const n = await api.importStrategies(list);
      setBackupMsg(`전략 ${n}개를 가져왔습니다 (같은 전략은 덮어씀)`);
    } catch (e) {
      setBackupMsg(`가져오기 실패: ${(e as Error).message}`);
    }
  };

  const disconnect = () => {
    connection.serverUrl = '';
    connection.token = '';
    window.location.reload();
  };

  const save = async () => {
    // 주소 없이 저장하면 보기 전용 연결이 대신 성공해 비밀번호가 맞는 것처럼 보임
    if (standaloneBuild && token.trim() && !url.trim()) return setStatus('서버 주소도 넣어 주세요');
    // 연결에 실패하면 원래 값으로 되돌림 (틀린 주소·비밀번호가 남아 화면이 서버 모드로 바뀌지 않게)
    const prev = { url: connection.serverUrl, token: connection.token };
    connection.serverUrl = url.trim().replace(/\/+$/, '');
    connection.token = token.trim();
    try {
      await api.meta();
      setStatus('연결 성공 — 새로고침합니다');
      setTimeout(() => window.location.reload(), 600);
    } catch (e) {
      connection.serverUrl = prev.url;
      connection.token = prev.token;
      setStatus(`연결 실패: ${(e as Error).message}`);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>설정</h1>
      </header>

      {standaloneBuild && <AccountCard />}
      <BotViewLink />

      {standaloneBuild && (
        <section className="card">
          <h3>
            동작 방식: {connection.browserMode ? '브라우저 모드' : connection.viewOnly ? '봇 보기 전용' : '서버 연결됨'} <Help topic="browserMode" />
          </h3>
          <p className="muted small">
            {connection.browserMode
              ? '서버 없이 이 브라우저 안에서 전략 저장과 백테스트를 합니다. 모의투자 봇을 쓰려면 아래에 매매 서버 주소를 넣으세요.'
              : connection.viewOnly
                ? '로그인한 계정에 연결된 봇을 보기만 합니다. 이 기기에서 봇을 만들거나 멈추려면 아래에 서버 주소와 APP_TOKEN 을 직접 넣으세요.'
                : `매매 서버(${connection.serverUrl})에 연결돼 있습니다. 전략과 백테스트는 그대로 이 기기에서 쓰고, 봇에 쓸 전략만 봇 화면에서 골라 서버에 올립니다.`}
          </p>
          {connection.serverUrl && (
            <div className="row-end">
              <button className="btn" onClick={disconnect}>
                이 기기에서 서버 연결 끊기
              </button>
            </div>
          )}
        </section>
      )}

      <section className="card">
        <h3>전략 백업</h3>
        <p className="muted small">
          전략은 이 기기에 저장됩니다 (로그인하면 다른 기기와도 맞춰짐). 파일로 받아 두면 언제든 되돌릴 수 있습니다.
        </p>
        <div className="row-end">
          {backupMsg && <span className="small muted">{backupMsg}</span>}
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importBackup(f);
              e.target.value = '';
            }}
          />
          <button className="btn" onClick={() => fileRef.current?.click()}>
            파일에서 가져오기
          </button>
          <button className="btn primary" onClick={exportBackup}>
            파일로 내보내기
          </button>
        </div>
      </section>

      <section className="card">
        <h3>서버 연결</h3>
        <p className="muted small">
          {standaloneBuild
            ? '(선택) 매매 서버가 있으면 주소를 넣으세요. 연결해도 전략 목록은 바뀌지 않고 봇을 쓸 수 있게 됩니다.'
            : '웹(개발)은 비워두면 됩니다. 모바일 앱에서는 매매 서버 주소를 입력하세요 (예: https://trader.example.com).'}
        </p>
        <div className="form-grid">
          <label className="span2">
            <span className="lbl">
              서버 주소 <Help topic="serverUrl" />
            </span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={standaloneBuild ? "https://내-매매-서버-주소" : "(같은 origin)"} />
          </label>
          <label className="span2">
            <span className="lbl">
              APP_TOKEN <Help topic="appToken" />
            </span>
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="서버 .env 의 APP_TOKEN" />
          </label>
        </div>
        <div className="row-end">
          {status && <span className="small muted">{status}</span>}
          <button className="btn primary" onClick={save}>
            저장 & 연결 테스트
          </button>
        </div>
      </section>

      {meta?.mode === 'server' && (
        <section className="card">
          <h3>실전 매매 상태 (서버 설정)</h3>
          <table className="table kv">
            <tbody>
              <tr>
                <td>실전 매매</td>
                <td className={meta.live.enabled ? 'down' : 'muted'}>{meta.live.enabled ? '활성화됨' : '비활성화 (LIVE_TRADING_ENABLED=false)'}</td>
              </tr>
              <tr>
                <td>주문 네트워크</td>
                <td>{meta.live.testnet ? 'Testnet (가짜 돈)' : 'Mainnet (실제 자금)'}</td>
              </tr>
              <tr>
                <td>API 키</td>
                <td>{meta.live.hasKeys ? '설정됨' : '없음'}</td>
              </tr>
              <tr>
                <td>주문당 최대 금액</td>
                <td>{meta.live.maxOrderQuote} USDT</td>
              </tr>
            </tbody>
          </table>
          <p className="muted small">API 키는 서버에만 보관되고 앱/브라우저로 전송되지 않습니다. Binance 에서 키를 만들 때 출금 권한은 끄고, IP 제한을 거는 것을 권장합니다.</p>
        </section>
      )}
      <p className="muted small app-version">Auto Trader v{APP_VERSION}</p>
    </div>
  );
}
