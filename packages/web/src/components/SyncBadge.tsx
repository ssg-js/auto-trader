import { Link } from 'react-router-dom';
import { connection } from '../api';
import { fmt } from '../hooks';
import { syncEnabled, syncNow, useSyncStatus } from '../local/sync';

/** 브라우저 모드에서 기기 간 동기화 상태 한 줄 (동기화를 켠 경우만) */
export function SyncBadge() {
  const s = useSyncStatus();
  if (!connection.browserMode || !syncEnabled() || s.state === 'off') return null;
  if (s.state === 'syncing') return <span className="sync-badge">⟳ 다른 기기와 맞추는 중…</span>;
  if (s.state === 'error')
    return (
      <button className="sync-badge error" title={s.message} onClick={() => syncNow().catch(() => {})}>
        ⚠ 동기화 실패 — 눌러서 다시 시도
      </button>
    );
  return (
    <Link to="/settings" className="sync-badge ok">
      ☁ 동기화 켜짐{s.at ? ` · ${fmt.time(s.at)}` : ''}
    </Link>
  );
}
