import { useState } from 'react';
import { formatSyncCode, generateSyncCode, isValidSyncCode } from '@auto-trader/core';
import { fmt } from '../hooks';
import { localDb, syncCode, syncNow, useSyncStatus } from '../local/sync';
import { Help } from './Help';

/** 설정 화면: 기기 간 동기화 켜기/끄기 (브라우저 모드 전용) */
export function SyncCard() {
  const status = useSyncStatus();
  const [code, setCode] = useState(syncCode.get());
  const [input, setInput] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();

  const count = () => Object.keys(localDb.all()).length;

  const connect = async (c: string, kind: 'new' | 'join') => {
    setBusy(true);
    setMsg(undefined);
    const before = count();
    syncCode.set(c);
    setCode(syncCode.get());
    try {
      await syncNow();
      setMsg(
        kind === 'new'
          ? `이 기기의 전략 ${before}개를 올렸습니다. 다른 기기의 설정 화면에서 위 코드를 입력하세요.`
          : `연결했습니다. 이 기기 전략 ${before}개와 합쳐서 이제 ${count()}개입니다.`,
      );
      if (kind === 'new') setShow(true);
    } catch (e) {
      setMsg(`코드는 저장했지만 아직 동기화하지 못했습니다: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      setInput('');
    }
  };

  const turnOff = () => {
    if (!confirm('이 기기에서 동기화를 끕니다. 전략은 이 기기와 저장소에 그대로 남고, 코드를 다시 입력하면 이어서 쓸 수 있습니다.')) return;
    syncCode.clear();
    setCode('');
    setShow(false);
    setMsg('이 기기의 동기화를 껐습니다');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatSyncCode(code));
      setMsg('코드를 복사했습니다');
    } catch {
      setShow(true);
      setMsg('복사하지 못했습니다. 코드를 길게 눌러 직접 복사하세요.');
    }
  };

  return (
    <section className="card">
      <h3>
        기기 간 동기화 {code ? <span className="sync-badge ok">켜짐</span> : <span className="sync-badge">꺼짐</span>} <Help topic="sync" />
      </h3>

      {!code ? (
        <>
          <p className="muted small">
            PC와 휴대폰에서 같은 전략을 보려면 동기화 코드를 씁니다. 한 기기에서 코드를 만들고, 다른 기기에서 그 코드를 입력하면 저장할 때마다 자동으로 맞춰집니다.
          </p>
          <div className="sync-row">
            <button className="btn primary" disabled={busy} onClick={() => connect(generateSyncCode(), 'new')}>
              새 동기화 코드 만들기
            </button>
          </div>
          <div className="sync-row">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="다른 기기의 코드 입력 (XXXX-XXXX-XXXX-XXXX)"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
            />
            <button className="btn" disabled={busy || !isValidSyncCode(input)} onClick={() => connect(input, 'join')}>
              연결
            </button>
          </div>
          {input && !isValidSyncCode(input) && <p className="muted small">코드는 글자·숫자 16자리입니다 (하이픈은 있어도 없어도 됨)</p>}
        </>
      ) : (
        <>
          <p className="muted small">
            저장·삭제할 때마다, 그리고 앱을 다시 열 때마다 다른 기기와 맞춥니다. 같은 전략을 양쪽에서 고쳤다면 나중에 저장한 쪽이 남습니다.
          </p>
          <div className="sync-code">{show ? formatSyncCode(code) : `${formatSyncCode(code).slice(0, 4)}-••••-••••-••••`}</div>
          <p className="muted small">이 코드를 아는 사람은 전략을 보고 바꿀 수 있습니다. 내 기기에만 입력하세요.</p>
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
            <button className="btn" onClick={() => setShow((v) => !v)}>
              {show ? '코드 숨기기' : '코드 보기'}
            </button>
            <button className="btn" onClick={copy}>
              복사
            </button>
            <button
              className="btn"
              disabled={busy || status.state === 'syncing'}
              onClick={() => syncNow().then(() => setMsg('최신 상태입니다'), (e) => setMsg((e as Error).message))}
            >
              지금 동기화
            </button>
            <button className="btn" onClick={turnOff}>
              끄기
            </button>
          </div>
        </>
      )}
      {msg && <p className="small muted">{msg}</p>}
    </section>
  );
}
