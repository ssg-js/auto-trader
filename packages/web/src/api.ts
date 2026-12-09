import type { BacktestResult, Candle, EquityPoint, EvalTrace, IndicatorDef, IndicatorType, Position, Strategy, Trade, ValidationIssue } from '@auto-trader/core';

/**
 * 서버 주소: 웹(개발)은 vite 프록시로 같은 origin, 모바일 앱은 설정 화면에서 입력한 주소 사용.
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
  wsUrl() {
    const base = this.serverUrl || window.location.origin;
    const u = new URL('/ws', base);
    u.protocol = u.protocol.replace('http', 'ws');
    if (this.token) u.searchParams.set('token', this.token);
    return u.toString();
  },
};

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${connection.serverUrl}/api${path}`, {
    method,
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
  indicators: Record<IndicatorType, IndicatorDef>;
  timeframes: string[];
  templates: Strategy[];
  live: { enabled: boolean; testnet: boolean; hasKeys: boolean; maxOrderQuote: number; confirmPhrase: string };
}

export const api = {
  meta: () => req<Meta>('GET', '/meta'),
  health: () => req<{ ok: boolean }>('GET', '/health'),

  strategies: () => req<Strategy[]>('GET', '/strategies'),
  strategy: (id: string) => req<Strategy>('GET', `/strategies/${id}`),
  saveStrategy: (s: Strategy, isNew: boolean) =>
    req<{ strategy: Strategy; warnings: ValidationIssue[] }>(isNew ? 'POST' : 'PUT', isNew ? '/strategies' : `/strategies/${s.id}`, s),
  deleteStrategy: (id: string) => req('DELETE', `/strategies/${id}`),

  backtest: (body: {
    strategy?: Strategy;
    strategyId?: string;
    from: number;
    to: number;
    source: 'binance' | 'synthetic';
    config?: { initialCapital?: number; feeRate?: number; slippagePct?: number };
  }) => req<{ runId: string; result: BacktestResult; chartSymbol: string; candles: Candle[]; failed: string[] }>('POST', '/backtest', body),
  backtestCandles: (runId: string, symbol: string) => req<Candle[]>('GET', `/backtest/${runId}/candles?symbol=${symbol}`),
  universe: (s: Pick<Strategy, 'universe' | 'symbol'>) =>
    req<{ count: number; symbols: { symbol: string; quoteVolume24h: number }[] }>('POST', '/universe', { universe: s.universe, symbol: s.symbol }),

  candles: (symbol: string, timeframe: string, limit = 300) =>
    req<Candle[]>('GET', `/candles?symbol=${symbol}&timeframe=${timeframe}&limit=${limit}`),

  bots: () => req<Bot[]>('GET', '/bots'),
  bot: (id: string) => req<{ bot: Bot; trades: Trade[]; equity: EquityPoint[]; logs: BotLog[] }>('GET', `/bots/${id}`),
  createBot: (body: { strategyId: string; mode: BotMode; name?: string; paper?: { initialCapital?: number }; confirm?: string }) =>
    req<Bot>('POST', '/bots', body),
  startBot: (id: string) => req<Bot>('POST', `/bots/${id}/start`),
  stopBot: (id: string) => req<Bot>('POST', `/bots/${id}/stop`),
  closePosition: (id: string, symbol?: string) => req<Bot>('POST', `/bots/${id}/close-position`, symbol ? { symbol } : {}),
  stopAll: () => req('POST', '/bots/stop-all'),
  deleteBot: (id: string) => req('DELETE', `/bots/${id}`),
};
