import { Link } from 'react-router-dom';
import { fmt } from '../hooks';
import { loginAvailable, syncNow, useSyncStatus } from '../local/sync';

/** 로그인·동기화 상태 한 줄 */
export function SyncBadge() {
  const s = useSyncStatus();
  if (!loginAvailable) return null;
  if (s.state === 'off')
    return (
      <Link to="/settings" className="sync-badge link">
        {s.message ? `⚠ ${s.message}` : '로그인하면 PC와 휴대폰의 전략이 자동으로 맞춰집니다 →'}
      </Link>
    );
  if (s.state === 'confirm')
    return (
      <Link to="/settings" className="sync-badge error">
        ⚠ 다른 계정으로 로그인했습니다 — 눌러서 전략을 합칠지 고르세요
      </Link>
    );
  if (s.state === 'syncing') return <span className="sync-badge">⟳ 다른 기기와 맞추는 중…</span>;
  if (s.state === 'error')
    return (
      <button className="sync-badge error" title={s.message} onClick={() => syncNow().catch(() => {})}>
        ⚠ 동기화 실패 — 눌러서 다시 시도
      </button>
    );
  return (
    <Link to="/settings" className="sync-badge ok">
      ☁ 로그인됨{s.at ? ` · ${fmt.time(s.at)}` : ''}
    </Link>
  );
}
