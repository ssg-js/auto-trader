import { staticSymbols, universeMode, type Strategy } from '@auto-trader/core';
import { BINANCE_URLS } from '../config';
import { BinanceError } from './rest';

type Net = 'mainnet' | 'testnet';

/** 스테이블코인끼리의 페어는 '모든 종목' 감시에서 제외 (가격이 거의 안 움직임) */
const STABLE_BASES = new Set([
  'USDC', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'BUSD', 'AEUR', 'EUR', 'EURI', 'USD1', 'XUSD', 'BFUSD', 'USDE', 'RLUSD', 'PYUSD', 'UST', 'USDS',
]);

export interface UniverseEntry {
  symbol: string;
  baseAsset: string;
  quoteVolume24h: number;
}

let cache: { at: number; net: Net; data: { symbol: string; baseAsset: string; quoteAsset: string }[]; vols: Map<string, number> } | null = null;

async function getJson<T>(net: Net, path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BINANCE_URLS[net].rest + path);
  } catch (err) {
    throw new BinanceError(`Binance(${net}) 연결 실패: ${(err as { cause?: { code?: string } }).cause?.code ?? (err as Error).message}`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new BinanceError(body?.msg ?? `HTTP ${res.status}`, res.status, body?.code);
  return body as T;
}

/** 거래 가능한 현물 종목 + 24시간 거래대금 (10분 캐시) */
async function loadMarket(net: Net) {
  if (cache && cache.net === net && Date.now() - cache.at < 10 * 60_000) return cache;
  const [info, tickers] = await Promise.all([
    getJson<{ symbols: { symbol: string; status: string; baseAsset: string; quoteAsset: string; isSpotTradingAllowed: boolean }[] }>(
      net,
      '/api/v3/exchangeInfo?permissions=SPOT',
    ),
    getJson<{ symbol: string; quoteVolume: string }[]>(net, '/api/v3/ticker/24hr?type=MINI'),
  ]);
  cache = {
    at: Date.now(),
    net,
    data: info.symbols.filter((s) => s.status === 'TRADING' && s.isSpotTradingAllowed !== false),
    vols: new Map(tickers.map((t) => [t.symbol, +t.quoteVolume])),
  };
  return cache;
}

/**
 * 전략의 '대상 종목'을 실제 심볼 목록으로 바꾼다. 반환 순서 = 우선순위 (여러 종목에서 동시에 신호가 나면 앞쪽 먼저).
 *  - single / list: 그대로 (list 는 입력 순서)
 *  - all: 조건을 통과한 종목을 24시간 거래대금 내림차순으로
 */
export async function resolveUniverse(strategy: Pick<Strategy, 'universe' | 'symbol'>, net: Net = 'mainnet'): Promise<UniverseEntry[]> {
  const fixed = staticSymbols(strategy);
  if (fixed) {
    if (universeMode(strategy) === 'single') return fixed.map((symbol) => ({ symbol, baseAsset: '', quoteVolume24h: NaN }));
    // 목록: 거래 가능한지 확인 (오타·상장폐지 걸러내기)
    const m = await loadMarket(net);
    const known = new Map(m.data.map((s) => [s.symbol, s]));
    const missing = fixed.filter((s) => !known.has(s));
    if (missing.length === fixed.length) throw new Error(`거래 가능한 종목이 없습니다: ${missing.join(', ')}`);
    return fixed
      .filter((s) => known.has(s))
      .map((symbol) => ({ symbol, baseAsset: known.get(symbol)!.baseAsset, quoteVolume24h: m.vols.get(symbol) ?? 0 }));
  }

  const u = strategy.universe!;
  const quote = (u.quote ?? 'USDT').toUpperCase();
  const minVol = u.minQuoteVolume24h ?? 0;
  const exclude = new Set((u.exclude ?? []).map((x) => x.toUpperCase()));
  const m = await loadMarket(net);
  return m.data
    .filter((s) => s.quoteAsset === quote && !STABLE_BASES.has(s.baseAsset) && !exclude.has(s.symbol))
    .map((s) => ({ symbol: s.symbol, baseAsset: s.baseAsset, quoteVolume24h: m.vols.get(s.symbol) ?? 0 }))
    .filter((s) => s.quoteVolume24h >= minVol)
    .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h)
    .slice(0, u.maxSymbols ?? 100);
}

/** 동시 실행 개수를 제한해 비동기 작업 (REST 가중치 한도 보호) */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: 'fulfilled', value: await fn(items[i], i) };
      } catch (reason) {
        out[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
