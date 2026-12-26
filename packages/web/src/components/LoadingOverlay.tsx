import { useEffect, useState } from 'react';
import type { BacktestProgress } from '@auto-trader/core';

/** 로딩 창 단계: running(진행 중) → done(막대 100%까지 채움) → closing(사라지는 모션). 취소하면 cancelled(막대는 그대로 두고 사라짐) */
export type OverlayStage = 'running' | 'done' | 'closing' | 'cancelled';

/** 진행률 % (모르면 undefined → 왔다 갔다 하는 막대) */
export function progressPct(p: BacktestProgress | undefined, stage: OverlayStage): number | undefined {
  if (stage === 'done' || stage === 'closing') return 100;
  if (!p) return undefined;
  if (p.phase === 'symbols') return 3;
  if (p.phase === 'compute') return 80 + 18 * (p.ratio ?? 0);
  return 5 + 75 * (p.ratio ?? (p.total ? p.done / p.total : 0));
}

function progressText(p: BacktestProgress | undefined, stage: OverlayStage) {
  if (stage === 'cancelled') return '취소했습니다';
  if (stage !== 'running') return '완료';
  if (!p) return '백테스트 실행 중…';
  if (p.phase === 'symbols') return '대상 종목 고르는 중…';
  if (p.phase === 'compute') return `전략 계산 중 · ${Math.round((p.ratio ?? 0) * 100)}%`;
  return p.total > 1 ? `시세 받는 중 · ${p.done} / ${p.total} 종목` : `시세 받는 중 · ${Math.round((p.ratio ?? 0) * 100)}%`;
}

/** 화면 전체를 덮는 반투명 로딩 창 + 진행 막대 + 취소 버튼 */
export function LoadingOverlay({
  progress,
  stage,
  startedAt,
  onCancel,
}: {
  progress?: BacktestProgress;
  stage: OverlayStage;
  /** 실행을 누른 시각 (경과 시간 표시) */
  startedAt: number;
  onCancel: () => void;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 200); // 초가 늦게 넘어가거나 건너뛰어 보이지 않게 자주 확인
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && stage === 'running' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [onCancel, stage]);

  const pct = progressPct(progress, stage);
  const secs = Math.floor((Date.now() - startedAt) / 1000);
  return (
    <div className={`loading-backdrop ${stage === 'closing' || stage === 'cancelled' ? 'closing' : ''}`} role="alertdialog" aria-live="polite" aria-label="백테스트 진행 중">
      <div className="loading-card">
        <div className="loading-title">
          <span>{progressText(progress, stage)}</span>
          <span className="muted small mono">{secs}초</span>
        </div>
        <div
          className={`progress ${pct === undefined ? 'indeterminate' : ''}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct === undefined ? undefined : Math.round(pct)}
        >
          <div className="progress-fill" style={pct === undefined ? undefined : { width: `${pct}%` }} />
        </div>
        <p className="muted small">5분봉이거나 종목이 많으면 시세를 받는 데 시간이 걸립니다.</p>
        <button className="btn" onClick={onCancel} disabled={stage !== 'running'}>
          취소
        </button>
      </div>
    </div>
  );
}
