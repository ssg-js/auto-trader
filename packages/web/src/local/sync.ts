import { useEffect, useState } from 'react';
import { mergeSync, normalizeSyncCode, type Strategy, type SyncData } from '@auto-trader/core';

/**
 * 브라우저 모드의 기기 간 동기화 (클라이언트 쪽).
 * 이 기기의 전략·지운 기록을 /api/sync(Vercel 함수)로 보내고, 저장소와 합친 결과를 받아 덮어쓴다.
 * 합치는 규칙은 core/sync.ts 의 mergeSync — 서버와 같은 함수.
 */

const LS_STRATEGIES = 'at.local.strategies';
const LS_DELETED = 'at.local.deleted';
const LS_CODE = 'at.sync.code';
const LS_LAST = 'at.sync.last';

const SYNC_URL = '/api/sync';
const TIMEOUT_MS = 8000;

// ───────── 이 기기의 저장 공간 ─────────

function readJson<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') ?? fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch (e) {
    throw new Error(`브라우저 저장 공간에 저장하지 못했습니다: ${(e as Error).message}`);
  }
}

export const localDb = {
  all: (): Record<string, Strategy> => readJson(LS_STRATEGIES, {}),
  write: (db: Record<string, Strategy>) => writeJson(LS_STRATEGIES, db),
  deleted: (): Record<string, number> => readJson(LS_DELETED, {}),
  markDeleted: (id: string) => writeJson(LS_DELETED, { ...localDb.deleted(), [id]: Date.now() }),
  snapshot: (): SyncData => ({ strategies: Object.values(localDb.all()), deleted: localDb.deleted() }),
  /** 합친 결과로 덮어씀 (그 사이 이 기기에서 바뀐 것도 한 번 더 합쳐서 잃지 않게) */
  apply: (remote: SyncData) => {
    const merged = mergeSync(remote, localDb.snapshot());
    localDb.write(Object.fromEntries(merged.strategies.map((s) => [s.id, s])));
    writeJson(LS_DELETED, merged.deleted);
  },
};

// ───────── 동기화 상태 ─────────

export interface SyncStatus {
  state: 'off' | 'syncing' | 'ok' | 'error';
  /** 마지막 성공 시각 */
  at?: number;
  message?: string;
}

let status: SyncStatus = { state: 'off' };
const listeners = new Set<(s: SyncStatus) => void>();
const setStatus = (s: SyncStatus) => {
  status = s;
  listeners.forEach((fn) => fn(s));
};

export function useSyncStatus() {
  const [s, setS] = useState(status);
  useEffect(() => {
    listeners.add(setS);
    setS(status);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}

export const syncCode = {
  get: () => {
    try {
      return localStorage.getItem(LS_CODE) ?? '';
    } catch {
      return '';
    }
  },
  set: (code: string) => {
    localStorage.setItem(LS_CODE, normalizeSyncCode(code));
    setStatus({ state: 'ok', at: lastAt() });
  },
  clear: () => {
    localStorage.removeItem(LS_CODE);
    localStorage.removeItem(LS_LAST);
    setStatus({ state: 'off' });
  },
};

const lastAt = () => Number(localStorage.getItem(LS_LAST)) || undefined;
if (syncCode.get()) status = { state: 'ok', at: lastAt() };

export const syncEnabled = () => !!syncCode.get();

// 다른 기기에서 바뀐 내용이 들어왔을 때 (목록 화면 새로고침용)
const changeListeners = new Set<() => void>();
export function useOnSyncedChange(fn: () => void) {
  useEffect(() => {
    changeListeners.add(fn);
    return () => {
      changeListeners.delete(fn);
    };
  }, [fn]);
}

// ───────── 동기화 실행 (동시에 여러 번 불려도 한 번씩 차례로) ─────────

let inFlight: Promise<void> | null = null;
let again = false;

async function runOnce() {
  const code = syncCode.get();
  if (!code) return;
  setStatus({ ...status, state: 'syncing' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(SYNC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, ...localDb.snapshot() }),
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    if (syncCode.get() !== code) return; // 그 사이 코드가 바뀜
    const before = JSON.stringify(localDb.snapshot());
    localDb.apply(body as SyncData);
    localStorage.setItem(LS_LAST, String(Date.now()));
    setStatus({ state: 'ok', at: Date.now() });
    if (JSON.stringify(localDb.snapshot()) !== before) changeListeners.forEach((fn) => fn());
  } catch (e) {
    const msg = (e as Error).name === 'AbortError' ? '응답이 없습니다 (인터넷 연결 확인)' : (e as Error).message;
    setStatus({ state: 'error', at: status.at, message: msg });
    throw new Error(msg);
  } finally {
    clearTimeout(timer);
  }
}

/** 지금 동기화. 실패하면 throw (이 기기 데이터는 그대로) */
export function syncNow(): Promise<void> {
  if (!syncEnabled()) return Promise.resolve();
  if (inFlight) {
    again = true;
    return inFlight;
  }
  inFlight = runOnce().finally(() => {
    inFlight = null;
    if (again) {
      again = false;
      syncNow().catch(() => {});
    }
  });
  return inFlight;
}

/** 화면 표시 전에 최신으로 — 실패해도 이 기기 데이터로 계속 */
export const syncQuietly = () => syncNow().catch(() => {});

// 앱으로 돌아올 때(탭 전환·홈 화면 앱 재실행) 다시 맞춤
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncQuietly();
  });
}
