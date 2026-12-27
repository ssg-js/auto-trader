import { createHmac } from 'node:crypto';
import { createMarketData, type Candle, type Timeframe } from '@auto-trader/core';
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

  /** 주문이 들어갔는지 알 수 없는 오류 (응답을 못 받음, 서버 오류, 시간 초과) — 다시 보내지 말고 조회해야 함 */
  get uncertain() {
    return this.status === undefined || this.status >= 500 || this.code === -1006 || this.code === -1007;
  }
  /** 그런 주문이 없음 */
  get notFound() {
    return this.code === -2013;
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
  let body: any = null;
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch (err) {
    // 응답이 중간에 끊기거나 JSON 이 아님 → 정상 코드여도 결과를 알 수 없음
    throw new BinanceError(`Binance(${net}) 응답을 읽지 못함: ${(err as Error).message}`, res.ok ? undefined : res.status);
  }
  if (!res.ok) throw new BinanceError(body?.msg ?? `HTTP ${res.status}`, res.status, body?.code);
  return body as T;
}

/** 공개 시세(키 불필요) — 로직은 core/market.ts 를 같이 쓰고, 요청만 이 파일의 request(재시도 포함)로 보낸다 */
const markets = {
  mainnet: createMarketData((path) => request('mainnet', path)),
  testnet: createMarketData((path) => request('testnet', path)),
};
export const marketData = (net: Net = 'mainnet') => markets[net];

export function fetchKlines(
  symbol: string,
  interval: Timeframe,
  opts: { startTime?: number; endTime?: number; limit?: number; net?: Net } = {},
): Promise<Candle[]> {
  return markets[opts.net ?? 'mainnet'].fetchKlines(symbol, interval, opts);
}

/** 기간 지정 과거 캔들 (1000개씩 페이지네이션). 마감되지 않은 마지막 봉은 제외 */
export function fetchKlineRange(
  symbol: string,
  interval: Timeframe,
  from: number,
  to: number,
  net: Net = 'mainnet',
  maxCandles = 50_000,
  signal?: AbortSignal,
) {
  return markets[net].fetchKlineRange(symbol, interval, from, to, maxCandles, signal);
}

// ───────────────────────── 거래소 정보 (수량 단위 등) ─────────────────────────

export interface SymbolRules {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  stepSize: number;
  tickSize: number;
  minQty: number;
  minNotional: number;
  orderTypes: string[];
  ocoAllowed: boolean;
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
    tickSize: +(f('PRICE_FILTER').tickSize ?? 0.00000001),
    minQty: +(f('LOT_SIZE').minQty ?? 0),
    minNotional: +(f('NOTIONAL').minNotional ?? f('MIN_NOTIONAL').minNotional ?? 0),
    orderTypes: s.orderTypes ?? [],
    ocoAllowed: !!s.ocoAllowed,
  };
  rulesCache.set(key, rules);
  return rules;
}

export function roundStep(qty: number, step: number): number {
  const decimals = Math.max(0, Math.round(-Math.log10(step)));
  const units = Math.floor(qty / step + 1e-9); // 항상 내림 — 보유량 초과 주문 방지
  return units > 0 ? +(units * step).toFixed(decimals) : 0;
}

/** 주문에 넣을 숫자 — 단위에 맞춰 내리고 1e-7 같은 표기를 피함 */
export function stepText(n: number, step: number): string {
  return roundStep(n, step).toFixed(Math.max(0, Math.round(-Math.log10(step))));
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
    return request<T>(this.net, `${path}?${q}`, { method, headers: { 'X-MBX-APIKEY': this.apiKey }, signal: AbortSignal.timeout(10_000) });
  }

  async balances(): Promise<Record<string, { free: number; locked: number }>> {
    const acc = await this.signed<{ balances: { asset: string; free: string; locked: string }[] }>('GET', '/api/v3/account', {
      omitZeroBalances: 'true',
    });
    return Object.fromEntries(acc.balances.map((b) => [b.asset, { free: +b.free, locked: +b.locked }]));
  }

  marketOrder(symbol: string, side: 'BUY' | 'SELL', amount: { quoteOrderQty?: string; quantity?: string }, clientOrderId: string) {
    return this.signed<MarketOrderResponse>('POST', '/api/v3/order', {
      symbol,
      side,
      type: 'MARKET',
      newOrderRespType: 'FULL',
      newClientOrderId: clientOrderId,
      ...(amount.quoteOrderQty ? { quoteOrderQty: amount.quoteOrderQty } : {}),
      ...(amount.quantity ? { quantity: amount.quantity } : {}),
    });
  }

  /** 가격이 닿으면 시장가로 파는 손절 주문. take 가 있으면 익절과 묶어 하나가 체결되면 다른 하나는 취소(OCO) */
  placeStop(symbol: string, quantity: string, stop: { id: string; price: string }, take?: { id: string; price: string }) {
    if (!take)
      return this.signed('POST', '/api/v3/order', { symbol, side: 'SELL', type: 'STOP_LOSS', quantity, stopPrice: stop.price, newClientOrderId: stop.id });
    return this.signed('POST', '/api/v3/orderList/oco', {
      symbol,
      side: 'SELL',
      quantity,
      aboveType: 'TAKE_PROFIT', // 지정가로 걸면 일부만 체결됐을 때 손절이 먼저 사라질 수 있어 시장가로
      aboveStopPrice: take.price,
      aboveClientOrderId: take.id,
      belowType: 'STOP_LOSS',
      belowStopPrice: stop.price,
      belowClientOrderId: stop.id,
    });
  }

  /** 없는 주문이면 null */
  async order(symbol: string, clientOrderId: string): Promise<OrderInfo | null> {
    try {
      return await this.signed<OrderInfo>('GET', '/api/v3/order', { symbol, origClientOrderId: clientOrderId });
    } catch (err) {
      if (err instanceof BinanceError && err.notFound) return null;
      throw err;
    }
  }

  /** 묶음(OCO) 중 하나를 취소하면 거래소가 묶음 전체를 취소함 */
  cancel(symbol: string, clientOrderId: string) {
    return this.signed('DELETE', '/api/v3/order', { symbol, origClientOrderId: clientOrderId });
  }

  async fillsOf(symbol: string, orderId: number) {
    return this.signed<MarketOrderResponse['fills']>('GET', '/api/v3/myTrades', { symbol, orderId });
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

export interface OrderInfo {
  orderId: number;
  /** NEW · PENDING_NEW · PARTIALLY_FILLED · FILLED · CANCELED · EXPIRED · REJECTED … */
  status: string;
  executedQty: string;
  cummulativeQuoteQty: string;
  updateTime: number;
}
