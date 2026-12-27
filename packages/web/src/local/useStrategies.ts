import { useCallback, useEffect, useState } from 'react';
import type { Strategy } from '@auto-trader/core';
import { localDb, syncQuietly, useOnSyncedChange } from './sync';

const read = (): Strategy[] => Object.values(localDb.all()).sort((a, b) => b.updatedAt - a.updatedAt);

/**
 * 이 기기의 전략 목록. 저장된 것을 첫 화면부터 바로 보여주고,
 * 다른 기기와 맞추는 일은 뒤에서 하다가 바뀐 게 있을 때만 다시 그린다 (응답을 기다리며 목록이 비지 않게).
 */
export function useLocalStrategies() {
  const [data, setData] = useState(read);
  const reload = useCallback(() => setData(read()), []);
  useOnSyncedChange(reload);
  useEffect(() => {
    syncQuietly();
  }, []);
  return { data, reload };
}
