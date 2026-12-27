import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fmt } from '../hooks';
import { account, localDb, logout, mergeIntoAccount, startLogin, syncNow, useSyncStatus } from '../local/sync';
import { Help } from './Help';

const LOGIN_FAILED: Record<string, string> = {
  cancel: '로그인을 취소했습니다.',
  expired: '로그인 시간이 지났습니다. 다시 눌러 주세요.',
  unready: '로그인 설정이 아직 끝나지 않았습니다 (서버 환경변수 확인 필요).',
  fail: 'Google 로그인에 실패했습니다. 잠시 뒤 다시 시도하세요.',
};

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** 설정 화면: Google 로그인 / 로그아웃 */
export function AccountCard() {
  const status = useSyncStatus();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  const count = Object.keys(localDb.all()).length;

  // Google 에서 돌아왔을 때 주소에 붙은 결과(?login=…)를 한 번만 보여주고 지움
  const result = params.get('login');
  useEffect(() => {
    if (!result) return;
    setMsg(LOGIN_FAILED[result]);
    setParams({}, { replace: true });
  }, [result, setParams]);

  const run = async (fn: () => Promise<void>, done?: string) => {
    setBusy(true);
    setMsg(undefined);
    try {
      await fn();
      setMsg(done);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    if (confirm('이 기기에서 로그아웃할까요? 전략은 이 기기와 계정에 모두 남고, 자동으로 맞추는 것만 멈춥니다.')) run(logout, '로그아웃했습니다');
  };

  const on = status.state !== 'off' && status.state !== 'confirm';
  return (
    <section className="card">
      <h3>
        내 계정 {on && <span className="sync-badge ok">로그인됨</span>} <Help topic="account" />
      </h3>

      {status.state === 'off' && (
        <>
          <p className="muted small">
            {account.hadOldCode()
              ? '16자리 동기화 코드 대신 로그인으로 바뀌었습니다. 쓰던 기기마다 같은 Google 계정으로 로그인하면 전략이 다시 자동으로 맞춰집니다.'
              : `로그인하면 PC와 휴대폰의 전략이 자동으로 맞춰집니다.${count ? ` 이 기기의 전략 ${count}개는 계정에 합쳐집니다.` : ''}`}
          </p>
          {status.message && <p className="small">⚠ {status.message}</p>}
          <button className="google-btn" onClick={startLogin}>
            <GoogleLogo /> Google로 로그인
          </button>
        </>
      )}

      {status.state === 'confirm' && (
        <>
          <p className="small">
            ⚠ 이 기기에는 <b>다른 계정에서 쓰던 전략 {count}개</b>가 있습니다. 합치면 지금 로그인한 계정의 모든 기기에 이 전략들이 나타납니다.
          </p>
          <div className="sync-row">
            <button className="btn primary" disabled={busy} onClick={() => run(mergeIntoAccount)}>
              지금 계정에 합치기
            </button>
            <button className="btn" disabled={busy} onClick={() => run(logout, '합치지 않고 로그아웃했습니다')}>
              합치지 않고 로그아웃
            </button>
          </div>
        </>
      )}

      {on && (
        <>
          <p className="muted small">
            Google 계정으로 로그인돼 있습니다. 같은 계정으로 로그인한 기기끼리 전략 {count}개를 자동으로 맞춥니다.
          </p>
          <p className="small muted">
            {status.state === 'syncing'
              ? '맞추는 중…'
              : status.state === 'error'
                ? `⚠ ${status.message}`
                : status.at
                  ? `마지막 동기화 ${fmt.time(status.at)}`
                  : ''}
          </p>
          <div className="sync-row">
            <button className="btn" disabled={busy || status.state === 'syncing'} onClick={() => run(syncNow, '최신 상태입니다')}>
              지금 맞추기
            </button>
            <button className="btn" disabled={busy} onClick={signOut}>
              로그아웃
            </button>
          </div>
        </>
      )}
      {msg && <p className="small muted">{msg}</p>}
    </section>
  );
}
