import type { BacktestProgress, BacktestResult, Candle, EquityPoint, EvalTrace, IndicatorDef, IndicatorType, Position, Strategy, Trade, ValidationIssue } from '@auto-trader/core';

import { BROWSER_MODE_BOTS_MSG, local } from './local/backend';

/**
 * 연결 방식
 *  - 서버 모드: 우리 매매 서버(/api)를 부름. 웹(개발)은 vite 프록시로 같은 origin, 모바일 앱은 설정에서 입력한 주소.
 *  - 브라우저 모드: 서버 없이 이 브라우저 안에서 전략 저장·백테스트 (Vercel 같은 정적 배포용).
 *    VITE_STANDALONE=1 로 빌드했고 설정에서 서버 주소를 넣지 않았을 때. 봇(모의/실전)은 쓸 수 없다.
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
  /** 서버 없이 브라우저 안에서만 동작하는지 */
  get browserMode() {
    return import.meta.env.VITE_STANDALONE === '1' && !this.serverUrl;
  },
  wsUrl() {
    const base = this.serverUrl || window.location.origin;
    const u = new URL('/ws', base);
    u.protocol = u.protocol.replace('http', 'ws');
    if (this.token) u.searchParams.set('token', this.token);
    return u.toString();
  },
};

async function req<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${connection.serverUrl}/api${path}`, {
    method,
    signal,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(connection.token ? { authorization: `Bearer ${connection.token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

type BacktestRun = { runId: string; result: BacktestResult; chartSymbol: string; candles: Candle[]; failed: string[] };

/** 서버 백테스트: 진행률을 한 줄씩 받다가 마지막에 결과를 받음 (진행률을 모르는 예전 서버는 결과만 한 번에 옴) */
async function serverBacktest(body: unknown, opts: { signal?: AbortSignal; onProgress?: (p: BacktestProgress) => void }): Promise<BacktestRun> {
  const res = await fetch(`${connection.serverUrl}/api/backtest`, {
    method: 'POST',
    signal: opts.signal,
    headers: {
      'content-type': 'application/json',
      accept: 'application/x-ndjson, application/json',
      ...(connection.token ? { authorization: `Bearer ${connection.token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('ndjson')) {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    return data as BacktestRun;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest: string[] = []; // 아직 줄바꿈이 안 온 조각들 (결과 줄은 수 MB 라 이어 붙이기를 마지막에 한 번만)
  for (;;) {
    const { done, value } = await reader.read();
    const lines = (done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true })).split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
      const text = rest.join('') + lines[i];
      rest = [];
      if (!text) continue;
      const msg = JSON.parse(text) as { progress?: BacktestProgress; result?: BacktestRun; error?: string };
      if (msg.error) throw new Error(msg.error);
      if (msg.result) return msg.result;
      if (msg.progress) opts.onProgress?.(msg.progress);
    }
    rest.push(lines[lines.length - 1]);
    if (done) throw new Error('서버 연결이 끊겨 백테스트 결과를 받지 못했습니다. 다시 실행해 주세요');
  }
}

export type BotMode = 'paper' | 'live';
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
  meta: (): Promise<Meta> => (B() ? local.meta() : req<Meta>('GET', '/meta').then((m) => ({ ...m, mode: 'server' as const }))),
  health: () => req<{ ok: boolean }>('GET', '/health'),

  strategies: () => (B() ? local.strategies() : req<Strategy[]>('GET', '/strategies')),
  strategy: (id: string) => (B() ? local.strategy(id) : req<Strategy>('GET', `/strategies/${id}`)),
  saveStrategy: (s: Strategy, isNew: boolean) =>
    B()
      ? local.saveStrategy(s, isNew)
      : req<{ strategy: Strategy; warnings: ValidationIssue[] }>(isNew ? 'POST' : 'PUT', isNew ? '/strategies' : `/strategies/${s.id}`, s),
  deleteStrategy: (id: string) => (B() ? local.deleteStrategy(id) : req('DELETE', `/strategies/${id}`)),
  /** 백업 파일의 전략들을 지금 연결된 곳(브라우저 또는 서버)에 저장 */
  importStrategies: async (list: Strategy[]) => {
    if (B()) return local.importStrategies(list);
    for (const s of list) await req('POST', '/strategies', s);
    return list.length;
  },

  backtest: (body: {
    strategy?: Strategy;
    strategyId?: string;
    from: number;
    to: number;
    source: 'binance' | 'synthetic';
    config?: { initialCapital?: number; feeRate?: number; slippagePct?: number };
  }, opts: { signal?: AbortSignal; onProgress?: (p: BacktestProgress) => void } = {}) =>
    B()
      ? local.backtest(body, opts)
      : serverBacktest(body, opts),
  backtestCandles: (runId: string, symbol: string) =>
    B() ? local.backtestCandles(runId, symbol) : req<Candle[]>('GET', `/backtest/${runId}/candles?symbol=${symbol}`),
  universe: (s: Pick<Strategy, 'universe' | 'symbol'>) =>
    B()
      ? local.universe(s)
      : req<{ count: number; symbols: { symbol: string; quoteVolume24h: number }[] }>('POST', '/universe', { universe: s.universe, symbol: s.symbol }),

  candles: (symbol: string, timeframe: string, limit = 300) =>
    B() ? local.candles(symbol, timeframe, limit) : req<Candle[]>('GET', `/candles?symbol=${symbol}&timeframe=${timeframe}&limit=${limit}`),

  bots: () => (B() ? Promise.resolve([] as Bot[]) : req<Bot[]>('GET', '/bots')),
  bot: (id: string) => (B() ? noBots() : req<{ bot: Bot; trades: Trade[]; equity: EquityPoint[]; logs: BotLog[] }>('GET', `/bots/${id}`)),
  createBot: (body: { strategyId: string; mode: BotMode; name?: string; paper?: { initialCapital?: number }; confirm?: string }) =>
    B() ? noBots() : req<Bot>('POST', '/bots', body),
  startBot: (id: string) => (B() ? noBots() : req<Bot>('POST', `/bots/${id}/start`)),
  stopBot: (id: string) => (B() ? noBots() : req<Bot>('POST', `/bots/${id}/stop`)),
  closePosition: (id: string, symbol?: string) => (B() ? noBots() : req<Bot>('POST', `/bots/${id}/close-position`, symbol ? { symbol } : {})),
  stopAll: () => (B() ? noBots() : req('POST', '/bots/stop-all')),
  deleteBot: (id: string) => (B() ? noBots() : req('DELETE', `/bots/${id}`)),
};
