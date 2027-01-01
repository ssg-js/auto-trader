import type { BacktestProgress, BacktestRequest, Candle, EquityPoint, EvalTrace, IndicatorDef, IndicatorType, Position, Strategy, Trade, ValidationIssue } from '@auto-trader/core';

import { BROWSER_MODE_BOTS_MSG, local } from './local/backend';
import { botView } from './local/botView';

/**
 * 연결 방식
 *  - 전략·백테스트: 매매 서버 연결과 상관없이 항상 이 기기(브라우저)에서. 연결했다고 목록이 바뀌지 않는다.
 *  - 봇(모의/실전): 매매 서버(/api)에서. 봇에 쓸 전략은 봇 화면에서 골라 서버에 올린다 (uploadStrategy).
 *  - 보기 전용: 이 기기에 서버 주소가 없지만 로그인한 계정에 봇 서버가 연결돼 있을 때. 봇을 볼 수만 있다 (local/botView.ts).
 *  - 브라우저 모드: VITE_STANDALONE=1 로 빌드했고 위 둘 다 없을 때. 봇만 쓸 수 없다.
 */
const LS_URL = 'at.serverUrl';
const LS_TOKEN = 'at.token';

const ls = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) ?? '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* noop */
    }
  },
};

export const connection = {
  get serverUrl() {
    return ls.get(LS_URL).replace(/\/$/, '');
  },
  set serverUrl(v: string) {
    ls.set(LS_URL, v.trim());
  },
  get token() {
    return ls.get(LS_TOKEN);
  },
  set token(v: string) {
    ls.set(LS_TOKEN, v.trim());
  },
  /** 이 기기에 직접 연결한 서버가 없고, 로그인한 계정의 봇을 보기만 하는 상태 */
  get viewOnly() {
    return import.meta.env.VITE_STANDALONE === '1' && !this.serverUrl && !!botView.server();
  },
  /** 서버 없이 브라우저 안에서만 동작하는지 */
  get browserMode() {
    return import.meta.env.VITE_STANDALONE === '1' && !this.serverUrl && !botView.server();
  },
  /**
   * 요청을 보낼 서버와 비밀번호. 둘은 항상 같은 쪽에서 가져온다 —
   * 계정에서 받은 주소로 이 기기의 APP_TOKEN 이 나가면 안 됨
   */
  async target(): Promise<{ base: string; token: string }> {
    if (!this.viewOnly) return { base: this.serverUrl, token: this.token };
    const token = await botView.ticket();
    return { base: botView.server(), token };
  },
  async wsUrl() {
    const { base, token } = await this.target();
    const u = new URL('/ws', base || window.location.origin);
    u.protocol = u.protocol.replace('http', 'ws');
    if (token) u.searchParams.set('token', token);
    return u.toString();
  },
};

async function req<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, retried = false): Promise<T> {
  const view = connection.viewOnly;
  const { base, token } = await connection.target();
  const res = await fetch(`${base}/api${path}`, {
    method,
    signal,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (view && res.status === 401) {
    // 출입증이 막 끝났거나 연결이 바뀜 → 새로 받아 한 번만 다시
    botView.dropTicket();
    if (!retried) return req(method, path, body, signal, true);
    throw new Error('봇 서버에 이 계정이 연결돼 있지 않습니다. 비밀번호를 넣어 둔 기기의 설정에서 다시 연결하세요');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

export type BotMode = 'paper' | 'live';
/** 보유 종목이 있는 봇을 중지하는 방법: 새 진입만 멈춤 · 모두 팔고 중지 · 그대로 두고 중지 */
export type StopMode = 'finish' | 'close' | 'keep';
export interface Bot {
  id: string;
  name: string;
  mode: BotMode;
  strategy: Strategy;
  status: 'stopped' | 'running' | 'error';
  paper?: { initialCapital: number; cash: number; feeRate: number; slippagePct: number };
  positions: Record<string, Position>;
  symbols?: string[];
  prices?: Record<string, number>;
  watch?: Record<string, { stage: number; total: number; since: number }>;
  traces?: Record<string, EvalTrace>;
  createdAt: number;
  startedAt?: number;
  lastError?: string;
  lastCandleTime?: number;
  /** 새 진입은 멈추고 보유 종목만 정리하는 중 */
  draining?: boolean;
  /** 실전: 거래소에 걸어 둔 손절·익절 주문 */
  guards?: Record<string, { stop: number; take?: number; placed: boolean }>;
}
export interface BotLog {
  time: number;
  level: 'info' | 'warn' | 'error' | 'trade';
  message: string;
}
export interface Meta {
  /** server: 매매 서버에 연결됨 / browser: 서버 없이 브라우저 안에서 동작 */
  mode: 'server' | 'browser';
  indicators: Record<IndicatorType, IndicatorDef>;
  timeframes: string[];
  templates: Strategy[];
  live: { enabled: boolean; testnet: boolean; hasKeys: boolean; maxOrderQuote: number; confirmPhrase: string };
}

const B = () => connection.browserMode;
const noBots = (): Promise<never> => Promise.reject(new Error(BROWSER_MODE_BOTS_MSG));

export const api = {
  /** 지표·템플릿은 이 앱(core) 것, 실전 설정 상태는 서버 것 */
  meta: (): Promise<Meta> =>
    B() ? local.meta() : Promise.all([local.meta(), req<Meta>('GET', '/meta')]).then(([m, s]) => ({ ...m, live: s.live, mode: 'server' as const })),
  /** 서버에 연결하지 못했을 때도 전략·백테스트 화면은 쓸 수 있게 */
  offlineMeta: (): Promise<Meta> => local.meta(),

  // 이 기기의 전략
  strategies: local.strategies,
  strategy: local.strategy,
  saveStrategy: local.saveStrategy,
  deleteStrategy: local.deleteStrategy,
  importStrategies: local.importStrategies,

  // 매매 서버에 올려 둔 전략 (봇용)
  serverStrategies: () => (B() ? noBots() : req<Strategy[]>('GET', '/strategies')),
  /** 같은 id 는 서버 쪽을 덮어씀. 이미 만든 봇은 만들 때의 전략으로 계속 동작 */
  uploadStrategy: (s: Strategy) => (B() ? noBots() : req<{ strategy: Strategy; warnings: ValidationIssue[] }>('POST', '/strategies', s)),
  removeServerStrategy: (id: string) => (B() ? noBots() : req('DELETE', `/strategies/${id}`)),

  backtest: async (
    { strategyId, ...body }: BacktestRequest & { strategyId: string },
    opts: { signal?: AbortSignal; onProgress?: (p: BacktestProgress) => void } = {},
  ) => local.backtest(await local.strategy(strategyId), body, opts),
  backtestCandles: local.backtestCandles,
  universe: local.universe,

  candles: (symbol: string, timeframe: string, limit = 300) =>
    B() ? local.candles(symbol, timeframe, limit) : req<Candle[]>('GET', `/candles?symbol=${symbol}&timeframe=${timeframe}&limit=${limit}`),

  bots: () => (B() ? Promise.resolve([] as Bot[]) : req<Bot[]>('GET', '/bots')),
  bot: (id: string) => (B() ? noBots() : req<{ bot: Bot; trades: Trade[]; equity: EquityPoint[]; logs: BotLog[] }>('GET', `/bots/${id}`)),
  createBot: (body: { strategyId: string; mode: BotMode; name?: string; paper?: { initialCapital?: number }; confirm?: string }) =>
    B() ? noBots() : req<Bot>('POST', '/bots', body),
  startBot: (id: string) => (B() ? noBots() : req<Bot>('POST', `/bots/${id}/start`)),
  stopBot: (id: string, mode: StopMode = 'keep') => (B() ? noBots() : req<Bot>('POST', `/bots/${id}/stop`, { mode })),
  closePosition: (id: string, symbol?: string) => (B() ? noBots() : req<Bot>('POST', `/bots/${id}/close-position`, symbol ? { symbol } : {})),
  stopAll: (mode: StopMode = 'keep') => (B() ? noBots() : req('POST', '/bots/stop-all', { mode })),
  deleteBot: (id: string) => (B() ? noBots() : req('DELETE', `/bots/${id}`)),

  // 내 계정으로 로그인한 다른 기기에서 봇 보기 (이 기기에 APP_TOKEN 이 있을 때만)
  botViewer: () => req<{ account: string | null; server: string | null }>('GET', '/viewer'),
  /** 계정에는 주소만 저장하고, 봇 서버에는 어떤 계정의 출입증을 믿을지 등록 */
  linkBotView: async () => {
    const info = await botView.register(new URL(connection.serverUrl).origin);
    await req('PUT', '/viewer', info);
    await botView.refresh().catch(() => {});
  },
  /** 봇 서버 쪽을 먼저 지움 — 중간에 실패해도 더는 볼 수 없게 */
  unlinkBotView: async () => {
    await req('DELETE', '/viewer');
    await botView.unregister();
  },
};
