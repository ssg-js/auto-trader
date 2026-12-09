import { createHmac } from 'node:crypto';
import { TIMEFRAME_MS, type Candle, type Timeframe } from '@auto-trader/core';
import { BINANCE_URLS, config } from '../config';

type Net = 'mainnet' | 'testnet';

export class BinanceError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: number,
  ) {
    super(message);
  }
}

async function request<T>(net: Net, path: string, init?: RequestInit, attempt = 0): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BINANCE_URLS[net].rest + path, init);
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).message;
    throw new BinanceError(`Binance(${net}) 연결 실패: ${cause}`);
  }
  // 요청 가중치 초과(429) → Retry-After 만큼 쉬고 재시도. 418 은 IP 차단이므로 재시도하지 않음
  if (res.status === 429 && attempt < 3 && (!init?.method || init.method === 'GET')) {
    const wait = Number(res.headers.get('retry-after') ?? 5) * 1000;
    await new Promise((r) => setTimeout(r, wait));
    return request<T>(net, path, init, attempt + 1);
  }
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new BinanceError(body?.msg ?? `HTTP ${res.status}`, res.status, body?.code);
  return body as T;
}

type RawKline = [number, string, string, string, string, string, number, ...unknown[]];

const toCandle = (k: RawKline): Candle => ({
  openTime: k[0],
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
  closeTime: k[6],
});

/** 공개 시세 — API 키 불필요 */
export async function fetchKlines(
  symbol: string,
  interval: Timeframe,
  opts: { startTime?: number; endTime?: number; limit?: number; net?: Net } = {},
): Promise<Candle[]> {
  const q = new URLSearchParams({ symbol, interval, limit: String(opts.limit ?? 1000) });
  if (opts.startTime) q.set('startTime', String(opts.startTime));
  if (opts.endTime) q.set('endTime', String(opts.endTime));
  const raw = await request<RawKline[]>(opts.net ?? 'mainnet', `/api/v3/klines?${q}`);
  return raw.map(toCandle);
}

/** 기간 지정 과거 캔들 (1000개씩 페이지네이션). 마감되지 않은 마지막 봉은 제외 */
export async function fetchKlineRange(
  symbol: string,
  interval: Timeframe,
  from: number,
  to: number,
  net: Net = 'mainnet',
  maxCandles = 50_000,
): Promise<Candle[]> {
  const out: Candle[] = [];
  let cursor = from;
  while (cursor < to && out.length < maxCandles) {
    const batch = await fetchKlines(symbol, interval, { startTime: cursor, endTime: to, limit: 1000, net });
    if (!batch.length) break;
    out.push(...batch);
    cursor = batch[batch.length - 1].openTime + TIMEFRAME_MS[interval];
    if (batch.length < 1000) break;
  }
  const now = Date.now();
  return out.filter((c) => c.closeTime < now);
}

// ───────────────────────── 거래소 정보 (수량 단위 등) ─────────────────────────

export interface SymbolRules {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  stepSize: number;
  minQty: number;
  minNotional: number;
}

const rulesCache = new Map<string, SymbolRules>();

export async function getSymbolRules(symbol: string, net: Net): Promise<SymbolRules> {
  const key = `${net}:${symbol}`;
  const hit = rulesCache.get(key);
  if (hit) return hit;
  const info = await request<{ symbols: any[] }>(net, `/api/v3/exchangeInfo?symbol=${symbol}`);
  const s = info.symbols[0];
  if (!s) throw new BinanceError(`Unknown symbol ${symbol}`);
  const f = (t: string) => s.filters.find((x: any) => x.filterType === t) ?? {};
  const rules: SymbolRules = {
    symbol,
    baseAsset: s.baseAsset,
    quoteAsset: s.quoteAsset,
    stepSize: +(f('LOT_SIZE').stepSize ?? 0.00000001),
    minQty: +(f('LOT_SIZE').minQty ?? 0),
    minNotional: +(f('NOTIONAL').minNotional ?? f('MIN_NOTIONAL').minNotional ?? 0),
  };
  rulesCache.set(key, rules);
  return rules;
}

export function roundStep(qty: number, step: number): number {
  const decimals = Math.max(0, Math.round(-Math.log10(step)));
  const units = Math.floor(qty / step + 1e-9); // 항상 내림 — 보유량 초과 주문 방지
  return units > 0 ? +(units * step).toFixed(decimals) : 0;
}

// ───────────────────────── 서명 API (실전 주문) ─────────────────────────

export class SignedClient {
  private timeOffset = 0;
  constructor(
    private apiKey: string,
    private apiSecret: string,
    public readonly net: Net,
  ) {
    if (!apiKey || !apiSecret) throw new BinanceError('BINANCE_API_KEY / BINANCE_API_SECRET 가 설정되지 않았습니다');
  }

  static fromEnv(): SignedClient {
    return new SignedClient(config.binance.apiKey, config.binance.apiSecret, config.binance.testnet ? 'testnet' : 'mainnet');
  }

  async syncTime() {
    const { serverTime } = await request<{ serverTime: number }>(this.net, '/api/v3/time');
    this.timeOffset = serverTime - Date.now();
  }

  private async signed<T>(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string | number> = {}): Promise<T> {
    const q = new URLSearchParams(
      Object.entries({ ...params, recvWindow: 5000, timestamp: Date.now() + this.timeOffset }).map(([k, v]) => [k, String(v)]),
    );
    q.set('signature', createHmac('sha256', this.apiSecret).update(q.toString()).digest('hex'));
    return request<T>(this.net, `${path}?${q}`, { method, headers: { 'X-MBX-APIKEY': this.apiKey } });
  }

  async balances(): Promise<Record<string, { free: number; locked: number }>> {
    const acc = await this.signed<{ balances: { asset: string; free: string; locked: string }[] }>('GET', '/api/v3/account', {
      omitZeroBalances: 'true',
    });
    return Object.fromEntries(acc.balances.map((b) => [b.asset, { free: +b.free, locked: +b.locked }]));
  }

  marketOrder(symbol: string, side: 'BUY' | 'SELL', amount: { quoteOrderQty?: string; quantity?: string }) {
    return this.signed<MarketOrderResponse>('POST', '/api/v3/order', {
      symbol,
      side,
      type: 'MARKET',
      newOrderRespType: 'FULL',
      ...(amount.quoteOrderQty ? { quoteOrderQty: amount.quoteOrderQty } : {}),
      ...(amount.quantity ? { quantity: amount.quantity } : {}),
    });
  }
}

export interface MarketOrderResponse {
  orderId: number;
  status: string;
  executedQty: string;
  cummulativeQuoteQty: string;
  transactTime: number;
  fills: { price: string; qty: string; commission: string; commissionAsset: string }[];
}
