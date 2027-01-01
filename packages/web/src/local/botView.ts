import { useSyncExternalStore } from 'react';
import { account, loginAvailable, onAccountChange } from './sync';

/**
 * 로그인만으로 봇 보기 (보기 전용).
 * 계정에는 봇 서버 주소만 있고, 로그인한 기기는 /api/bot-view(Vercel 함수)에서 몇 분짜리 출입증을 받아 봇 서버를 조회한다.
 * 봇 서버는 이 출입증으로 조회만 허용한다 — 조작하려면 이 기기에 APP_TOKEN 을 넣어야 한다.
 */
const URL_ = '/api/bot-view';
const LS_VIEW = 'at.botView';

interface View {
  account: string;
  server: string;
}
interface Info {
  account: string;
  server: string | null;
  ticket?: string;
  /** 남은 시간(초). 기기 시계가 틀려도 되게 남은 시간으로 받음 */
  expiresIn?: number;
}

/** 지난번에 알아 둔 주소 (앱을 열자마자 봇 화면이 바로 뜨게). 다른 계정 것이면 안 씀 */
let view: View | null = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(LS_VIEW) ?? 'null') as View | null;
    return loginAvailable && v?.server && v.account === account.id() ? v : null;
  } catch {
    return null;
  }
})();
let ticket: { value: string; until: number } | null = null;

const listeners = new Set<() => void>();
function setView(next: View | null) {
  if (next?.server === view?.server && next?.account === view?.account) return;
  view = next;
  ticket = null;
  try {
    if (next) localStorage.setItem(LS_VIEW, JSON.stringify(next));
    else localStorage.removeItem(LS_VIEW);
  } catch {
    /* 저장 못 해도 이번에는 볼 수 있음 */
  }
  listeners.forEach((fn) => fn());
}

async function call<T>(method: string, body?: unknown): Promise<T> {
  const res = await fetch(URL_, {
    method,
    cache: 'no-store',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

let loading: Promise<void> | null = null;
/** 계정에 연결된 봇 서버와 새 출입증 받기 */
function refresh(): Promise<void> {
  if (!loginAvailable || !account.id()) {
    setView(null);
    return Promise.resolve();
  }
  loading ??= call<Info>('GET')
    .then((r) => {
      if (r.account !== account.id()) return; // 그 사이 계정이 바뀜
      setView(r.server ? { account: r.account, server: r.server } : null);
      if (r.server && r.ticket) ticket = { value: r.ticket, until: Date.now() + (r.expiresIn ?? 0) * 1000 };
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export const botView = {
  /** 계정에 연결된 봇 서버 주소 */
  server: () => view?.server ?? '',
  refresh,
  /** 아직 쓸 수 있는 출입증. 곧 끝나면 새로 받음 */
  async ticket(): Promise<string> {
    if (!ticket || ticket.until - Date.now() < 30_000) await refresh();
    if (!ticket) throw new Error('이 계정에 연결된 봇 서버가 없습니다');
    return ticket.value;
  },
  /** 봇 서버가 거절한 출입증은 버림 */
  dropTicket() {
    ticket = null;
  },
  /** 계정에 봇 서버 주소를 적고, 봇 서버에 등록할 내용을 받음 */
  async register(server: string) {
    const r = await call<{ account: string; server: string; publicKey: string }>('PUT', { account: account.id(), server });
    return r;
  },
  async unregister() {
    await call('DELETE');
    setView(null);
  },
};

/** 계정에 연결된 봇 서버가 바뀌면 화면을 다시 그림 */
export const useBotView = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => view?.server ?? '',
  );

const quietly = () => void refresh().catch(() => {}); // 오프라인이면 알아 둔 주소로 계속
if (loginAvailable) {
  onAccountChange(quietly);
  if (account.id()) quietly();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') quietly();
  });
}
