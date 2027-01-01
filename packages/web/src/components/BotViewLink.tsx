import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, connection } from '../api';
import { useAsync } from '../hooks';
import { account, loginAvailable, useSyncStatus } from '../local/sync';
import { useBotView } from '../local/botView';
import { Help } from './Help';
import { toast } from './Toast';

/** 보기 전용으로 보고 있을 때 봇 화면 위에 나오는 안내 */
export function ViewOnlyNotice() {
  if (!connection.viewOnly) return null;
  return (
    <div className="alert info small">
      보기 전용 <Help topic="botView" /> 내 계정에 연결된 봇을 보고 있습니다. 만들기·시작·중지·청산을 하려면{' '}
      <Link to="/settings">설정</Link>에서 서버 주소와 APP_TOKEN 을 넣으세요.
    </div>
  );
}

/**
 * APP_TOKEN 으로 연결한 기기에서: 내 계정으로 로그인한 다른 기기에서도 봇을 볼 수 있게 연결.
 * 봇 화면(invite)에서는 아직 연결하지 않았을 때만, 설정에서는 항상 보임
 */
export function BotViewLink({ invite }: { invite?: boolean }) {
  const status = useSyncStatus();
  const linkedServer = useBotView();
  const on = loginAvailable && !!connection.serverUrl;
  const { data, error, reload } = useAsync(() => (on ? api.botViewer() : Promise.resolve(undefined)), []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  if (!on) return null;

  const me = status.state === 'off' || status.state === 'confirm' ? '' : account.id();
  const linked = !!me && data?.account === me && data.server === linkedServer;
  if (invite && (linked || !data || !me)) return null;

  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    setMsg(undefined);
    try {
      await fn();
      toast(done);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      await reload();
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h3>
        다른 기기에서도 내 봇 보기 {linked && <span className="sync-badge ok">연결됨</span>} <Help topic="botView" />
      </h3>
      <p className="muted small">
        {!me
          ? '위의 내 계정에서 Google 로 로그인하면, 휴대폰 등 다른 기기에서도 로그인만으로 이 봇들을 볼 수 있게 연결할 수 있습니다.'
          : linked
            ? '같은 Google 계정으로 로그인한 기기의 봇 화면에 이 서버의 봇이 보입니다. 보기만 되고, 조작하려면 그 기기에도 APP_TOKEN 이 필요합니다.'
            : '연결하면 같은 Google 계정으로 로그인한 기기에서 이 봇들과 수익을 볼 수 있습니다. 보기만 되고, 비밀번호(APP_TOKEN)는 계정에 저장하지 않습니다.'}
      </p>
      {data?.account && !linked && me && <p className="small">⚠ 지금은 다른 계정이나 예전 주소로 연결돼 있습니다. 연결하면 이 계정으로 바뀝니다.</p>}
      {(msg || error) && <p className="small">⚠ {msg ?? `봇 서버에서 연결 상태를 확인하지 못했습니다 (${error})`}</p>}
      {me && data && (
        <div className="row-end">
          {linked ? (
            <button
              className="btn"
              disabled={busy}
              onClick={() => confirm('연결을 해제할까요? 로그인만 한 기기에서는 더 이상 봇이 보이지 않습니다. 봇은 계속 돕니다.') && run(api.unlinkBotView, '연결을 해제했습니다')}
            >
              연결 해제
            </button>
          ) : (
            <button className="btn primary" disabled={busy} onClick={() => run(api.linkBotView, '연결했습니다')}>
              {busy ? '연결 중…' : '내 계정에 연결'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
