import { useState } from 'react';
import { api, connection } from '../api';
import { useMeta } from '../hooks';

export function SettingsPage() {
  const meta = useMeta();
  const [url, setUrl] = useState(connection.serverUrl);
  const [token, setToken] = useState(connection.token);
  const [status, setStatus] = useState<string>();

  const save = async () => {
    connection.serverUrl = url;
    connection.token = token;
    try {
      await api.meta();
      setStatus('연결 성공 — 새로고침합니다');
      setTimeout(() => window.location.reload(), 600);
    } catch (e) {
      setStatus(`연결 실패: ${(e as Error).message}`);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>설정</h1>
      </header>

      <section className="card">
        <h3>서버 연결</h3>
        <p className="muted small">웹(개발)은 비워두면 됩니다. 모바일 앱에서는 매매 서버 주소를 입력하세요 (예: https://trader.example.com).</p>
        <div className="form-grid">
          <label className="span2">
            서버 주소
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="(같은 origin)" />
          </label>
          <label className="span2">
            APP_TOKEN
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

      {meta && (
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
    </div>
  );
}
