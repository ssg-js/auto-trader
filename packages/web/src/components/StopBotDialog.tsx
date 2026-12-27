import { useState } from 'react';
import type { StopMode } from '../api';
import { Modal } from './Help';

/** 보유 종목이 있는 봇을 중지할 때: 들고 있는 코인을 어떻게 할지 고른다 */
export function StopBotDialog({
  count,
  live,
  draining,
  onStop,
  onClose,
}: {
  /** 보유 종목 수 */
  count: number;
  /** 실전 봇이 있음 */
  live: boolean;
  /** 이미 새 진입을 멈춘 상태 */
  draining?: boolean;
  onStop: (mode: StopMode) => Promise<void>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<StopMode>(draining ? 'close' : 'finish');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const options: { id: StopMode; title: string; desc: string; warn?: boolean }[] = [
    ...(draining
      ? []
      : [{ id: 'finish' as const, title: '새 진입만 멈추기 (추천)', desc: '들고 있는 종목은 손절·목표가까지 계속 지켜보고, 모두 정리되면 봇이 스스로 멈춥니다.' }]),
    { id: 'close', title: '모두 시장가로 팔고 중지', desc: '지금 가격에 바로 정리합니다. 거래가 적은 코인은 보이는 가격보다 불리하게 팔릴 수 있습니다.' },
    {
      id: 'keep',
      title: '그대로 두고 중지',
      desc: live
        ? '거래소에 걸어 둔 손절·익절 주문은 남아 있지만, 봇은 더 이상 지켜보지 않습니다. 청산 규칙과 트레일링은 동작하지 않습니다.'
        : '손절과 목표가가 동작하지 않습니다. 가격이 크게 떨어져도 팔지 않습니다.',
      warn: true,
    },
  ];
  const label = { finish: '새 진입 멈추기', close: `${count}종목 팔고 중지`, keep: '그대로 두고 중지' }[mode];
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onStop(mode);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title={`보유 중인 ${count}종목을 어떻게 할까요?`} onClose={onClose}>
      <div className="stop-options" role="radiogroup">
        {options.map((o) => (
          <label key={o.id} className={`stop-option ${mode === o.id ? 'on' : ''} ${o.warn ? 'warn' : ''}`}>
            <input type="radio" name="stop-mode" checked={mode === o.id} disabled={busy} onChange={() => setMode(o.id)} />
            <span>
              <b>{o.title}</b>
              <span className="muted small">{o.desc}</span>
            </span>
          </label>
        ))}
      </div>
      {live && mode === 'close' && <div className="alert error">실제 돈으로 산 코인을 시장가로 팝니다.</div>}
      {error && <div className="alert error">{error}</div>}
      <div className="row-end stop-actions">
        <button className="btn ghost" disabled={busy} onClick={onClose}>
          취소
        </button>
        <button className={`btn ${mode === 'finish' ? 'primary' : 'danger'}`} disabled={busy} onClick={run}>
          {busy ? '처리 중…' : label}
        </button>
      </div>
    </Modal>
  );
}
