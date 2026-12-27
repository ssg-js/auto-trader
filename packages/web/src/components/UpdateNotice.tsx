import { useState } from 'react';
import { unsaved, useNewVersion } from '../local/update';

/** 쓰는 중에 새 버전이 배포되면 화면 아래에 알리고, 사용자가 누를 때 새로고침 */
export function UpdateNotice() {
  const found = useNewVersion();
  const [later, setLater] = useState<string>();
  if (!found || later === found.build) return null;

  const refresh = () => {
    if (unsaved.current && !confirm('저장하지 않은 전략이 있습니다. 새로고침하면 고친 내용이 사라집니다. 계속할까요?')) return;
    window.location.reload();
  };
  return (
    <div className="update-notice" role="status">
      <div>
        <b>새 버전이 나왔습니다</b> <span className="muted small">v{found.version}</span>
        <div className="muted small">새로고침하면 바로 적용됩니다.</div>
      </div>
      <div className="update-actions">
        <button className="btn sm ghost" onClick={() => setLater(found.build)}>
          나중에
        </button>
        <button className="btn sm primary" onClick={refresh}>
          새로고침
        </button>
      </div>
    </div>
  );
}
