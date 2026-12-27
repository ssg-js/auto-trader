import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fmt } from '../hooks';
import { account, localDb, logout, mergeIntoAccount, syncNow, useSyncStatus } from '../local/sync';
import { GoogleButton } from './GoogleButton';
import { Help } from './Help';

const LOGIN_FAILED: Record<string, string> = {
  cancel: '로그인을 취소했습니다.',
  expired: '로그인 시간이 지났습니다. 다시 눌러 주세요.',
  unready: '로그인 설정이 아직 끝나지 않았습니다 (서버 환경변수 확인 필요).',
  fail: 'Google 로그인에 실패했습니다. 잠시 뒤 다시 시도하세요.',
};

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
          <GoogleButton to="settings" />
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
