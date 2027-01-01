import { useEffect, useState } from 'react';
import { mergeSync, type Strategy, type SyncData } from '@auto-trader/core';

/**
 * 로그인과 기기 간 동기화 (클라이언트 쪽).
 * Google 로 로그인하면(api/auth/*) 세션은 HttpOnly 쿠키에 있고, 여기엔 계정 id 만 기억한다.
 * 로그인한 동안 이 기기의 전략·지운 기록을 /api/sync(Vercel 함수)로 보내고, 저장소와 합친 결과를 받아 덮어쓴다.
 * 합치는 규칙은 core/sync.ts 의 mergeSync — 서버와 같은 함수.
 */

const LS_STRATEGIES = 'at.local.strategies';
const LS_DELETED = 'at.local.deleted';
const LS_ACCOUNT = 'at.account';
/** 이 기기 전략을 마지막으로 맞춘 계정 — 로그아웃해도 남겨 두고, 다른 계정으로 로그인하면 섞기 전에 물어봄 */
const LS_OWNER = 'at.account.owner';
const LS_LAST = 'at.sync.last';
/** 예전 동기화 코드 (로그인으로 바뀜). 있던 기기에 안내만 하고, 로그인하면 지움 */
const LS_OLD_CODE = 'at.sync.code';

/** 로그인은 Vercel 에 올린 웹에서만 (매매 서버를 같이 띄운 개발 화면에는 함수가 없음) */
export const loginAvailable = import.meta.env.VITE_STANDALONE === '1';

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
  /** off: 로그인 안 함 · confirm: 다른 계정으로 로그인해서 합칠지 확인 필요 */
  state: 'off' | 'confirm' | 'syncing' | 'ok' | 'error';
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

const ls = (key: string) => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const lastAt = () => Number(ls(LS_LAST)) || undefined;

export const account = {
  id: () => ls(LS_ACCOUNT),
  hadOldCode: () => !!ls(LS_OLD_CODE),
};
if (account.id()) status = { state: 'ok', at: lastAt() };

export const syncEnabled = () => loginAvailable && !!account.id();

const accountListeners = new Set<() => void>();
/** 로그인·로그아웃으로 이 기기의 계정이 바뀔 때 */
export const onAccountChange = (fn: () => void) => void accountListeners.add(fn);

/** 다른 계정으로 로그인했고 이 기기에 전략이 있어서 확인을 기다리는 계정 id */
let pending = '';

function signIn(id: string) {
  pending = '';
  if (ls(LS_OWNER) !== id) localStorage.removeItem(LS_LAST);
  localStorage.setItem(LS_ACCOUNT, id);
  localStorage.setItem(LS_OWNER, id);
  localStorage.removeItem(LS_OLD_CODE);
  setStatus({ state: 'ok', at: lastAt() });
  accountListeners.forEach((fn) => fn());
}
function signedOut(message?: string) {
  pending = '';
  localStorage.removeItem(LS_ACCOUNT);
  setStatus({ state: 'off', message });
  accountListeners.forEach((fn) => fn());
}

let checking: Promise<void> | null = null;
/** 로그인 상태 확인 (앱을 열 때 한 번). 새로 로그인했으면 바로 동기화 */
export function checkLogin(): Promise<void> {
  if (!loginAvailable) return Promise.resolve();
  checking ??= (async () => {
    const res = await fetch('/api/auth/me', { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    const id: string | null = body.account ?? null;
    if (!id) return account.id() ? signedOut('로그인이 만료됐습니다. 다시 로그인하세요.') : undefined;
    if (id === account.id()) return;
    const owner = ls(LS_OWNER);
    if (owner && owner !== id && Object.keys(localDb.all()).length) {
      localStorage.removeItem(LS_ACCOUNT);
      pending = id;
      setStatus({ state: 'confirm' });
      return;
    }
    signIn(id);
    await syncNow();
  })().finally(() => {
    checking = null;
  });
  return checking;
}

/** 다른 계정의 전략이 있는 기기에서 "합치기"를 고름 */
export async function mergeIntoAccount() {
  if (!pending) return;
  signIn(pending);
  await syncNow();
}

/** Google 로그인 시작. 끝나면 to 화면으로 돌아옴 */
export const startLogin = (to: 'strategies' | 'settings') => window.location.assign(`/api/auth/login?to=${to}`);

export async function logout() {
  const res = await fetch('/api/auth/logout', { method: 'POST' });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  signedOut();
}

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
  const id = account.id();
  if (!id) return;
  setStatus({ ...status, state: 'syncing' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(SYNC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: id, ...localDb.snapshot() }),
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (account.id() !== id) return; // 그 사이 로그아웃하거나 계정이 바뀜
    if (res.status === 401) return signedOut('로그인이 만료됐습니다. 다시 로그인하세요.');
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    const before = JSON.stringify(localDb.snapshot());
    localDb.apply(body as SyncData);
    localStorage.setItem(LS_LAST, String(Date.now()));
    setStatus({ state: 'ok', at: Date.now() });
    if (JSON.stringify(localDb.snapshot()) !== before) changeListeners.forEach((fn) => fn());
  } catch (e) {
    if (account.id() !== id) return;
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

checkLogin().catch(() => {}); // 오프라인이면 기억해 둔 계정으로 계속
