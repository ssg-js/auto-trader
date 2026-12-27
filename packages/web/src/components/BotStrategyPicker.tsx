import { useEffect, useState } from 'react';
import { describeUniverse, sameStrategyContent, type Strategy } from '@auto-trader/core';
import { api } from '../api';
import { useAsync } from '../hooks';
import { useLocalStrategies } from '../local/useStrategies';
import { Help, StrategyHelp } from './Help';
import { toast } from './Toast';

const summary = (s: Strategy) => `${describeUniverse(s)} · ${s.timeframe} · ${s.side === 'long' ? '롱' : '숏'}`;

/**
 * 봇에 쓸 전략 고르기.
 *  - 서버에 있는 전략: 바로 골라서 봇 시작
 *  - 이 기기에만 있는 전략: 스위치로 골라 서버에 올린 뒤 사용
 * wanted: 전략·백테스트 화면에서 "모의투자"로 넘어온 전략 (서버에 없으면 스위치를 미리 켜 둠)
 */
export function BotStrategyPicker({ value, onChange, wanted }: { value: string; onChange: (id: string) => void; wanted?: string }) {
  const { data: onServer, error, reload: reloadServer } = useAsync(api.serverStrategies);
  const { data: onDevice, reload: reloadDevice } = useLocalStrategies();
  const [picked, setPicked] = useState<Set<string>>(() => new Set(wanted ? [wanted] : []));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();

  // 처음 고를 전략: 넘어온 전략이 있으면 그것만 (없다고 다른 전략을 대신 고르면 엉뚱한 봇이 시작됨)
  useEffect(() => {
    if (!onServer || onServer.some((s) => s.id === value)) return;
    onChange(wanted ? (onServer.find((s) => s.id === wanted)?.id ?? '') : (onServer[0]?.id ?? ''));
  }, [onServer, value, wanted, onChange]);

  if (error) return <div className="alert error">서버의 전략을 불러오지 못했습니다: {error}</div>;
  if (!onServer) return <p className="muted small">전략을 불러오는 중…</p>;

  const deviceOnly = onDevice.filter((d) => !onServer.some((s) => s.id === d.id));
  const toUpload = deviceOnly.filter((s) => picked.has(s.id));

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(undefined);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = (list: Strategy[]) =>
    run(async () => {
      const failed: string[] = [];
      const done: Strategy[] = [];
      for (const s of list) {
        try {
          await api.uploadStrategy(s);
          done.push(s);
        } catch (e) {
          failed.push(`${s.name}: ${(e as Error).message}`);
        }
      }
      await reloadServer();
      if (done.length) {
        onChange((done.find((s) => s.id === wanted) ?? done[0]).id);
        toast(`전략 ${done.length}개를 서버에 올렸습니다`);
      }
      if (failed.length) throw new Error(`올리지 못한 전략 — ${failed.join(' / ')}`);
    });

  const remove = (s: Strategy, hasCopy: boolean) => {
    const note = hasCopy ? '이 기기의 전략은 그대로 남습니다.' : '⚠ 이 기기에는 사본이 없어서 되돌릴 수 없습니다.';
    if (!confirm(`"${s.name}" 전략을 서버에서 내릴까요?\n${note}\n이미 만든 봇은 영향을 받지 않습니다.`)) return;
    run(async () => {
      await api.removeServerStrategy(s.id);
      setPicked((p) => new Set([...p].filter((id) => id !== s.id)));
      if (s.id === value) onChange('');
      await reloadServer();
    });
  };

  const toggle = (id: string, on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="strategy-picker">
      <div className="section-label">
        서버에 있는 전략 <Help topic="serverStrategies" />
      </div>
      {onServer.length === 0 && <p className="muted small">아직 없습니다. 아래에서 봇에 쓸 전략을 골라 올리세요.</p>}
      {onServer.map((s) => {
        const mine = onDevice.find((d) => d.id === s.id);
        const changed = mine && !sameStrategyContent(mine, s);
        return (
          <div key={s.id} className={`pick-row ${s.id === value ? 'on' : ''}`}>
            <label>
              <input type="radio" name="bot-strategy" checked={s.id === value} onChange={() => onChange(s.id)} />
              <span className="pick-text">
                <b>{s.name}</b>
                <span className="muted small">{summary(s)}</span>
                {changed && <span className="pick-note">이 기기의 내용과 다릅니다. 봇은 서버에 있는 내용으로 시작합니다.</span>}
              </span>
            </label>
            <div className="pick-actions">
              <StrategyHelp strategy={s} label={`${s.name} 설명`} />
              {changed && (
                <button className="btn sm" disabled={busy} onClick={() => upload([mine])}>
                  이 기기 것으로 바꾸기
                </button>
              )}
              {!mine && (
                <button
                  className="btn sm"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api.importStrategies([s]);
                      reloadDevice();
                      toast('이 기기에 저장했습니다');
                    })
                  }
                >
                  이 기기로 가져오기
                </button>
              )}
              <button className="btn sm ghost danger" disabled={busy} onClick={() => remove(s, !!mine)}>
                내리기
              </button>
            </div>
          </div>
        );
      })}

      {deviceOnly.length > 0 && (
        <>
          <div className="section-label">이 기기에만 있는 전략</div>
          {deviceOnly.map((s) => (
            <div key={s.id} className="pick-row">
              <label>
                <input type="checkbox" role="switch" className="switch" checked={picked.has(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
                <span className="pick-text">
                  <b>{s.name}</b>
                  <span className="muted small">{summary(s)}</span>
                </span>
              </label>
              <div className="pick-actions">
                <StrategyHelp strategy={s} label={`${s.name} 설명`} />
              </div>
            </div>
          ))}
          <div className="row-end">
            <button className="btn" disabled={busy || !toUpload.length} onClick={() => upload(toUpload)}>
              {busy ? '처리 중…' : toUpload.length ? `고른 전략 ${toUpload.length}개 서버에 올리기` : '올릴 전략을 켜세요'}
            </button>
          </div>
        </>
      )}
      {err && <div className="alert error">{err}</div>}
    </div>
  );
}
