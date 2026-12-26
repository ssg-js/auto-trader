import { localDb, syncEnabled, syncQuietly } from './sync';
import {
  createMarketData,
  INDICATORS,
  prepareStrategySave,
  runBacktestJob,
  strategyTemplates,
  TIMEFRAMES,
  type BacktestProgress,
  type BacktestRequest,
  type Candle,
  type Strategy,
  type Timeframe,
} from '@auto-trader/core';

/**
 * 브라우저 모드 — 매매 서버 없이 이 브라우저 안에서만 동작.
 *  - 전략: 이 기기의 localStorage 에 저장
 *  - 백테스트: core 엔진을 브라우저에서 그대로 실행 (서버와 같은 코드)
 *  - 시세: Binance 공개 시세 주소(data-api.binance.vision, 키 불필요)를 직접 호출
 *  - 동기화 코드를 켜면 저장할 때마다 /api/sync 로 다른 기기와 맞춤 (./sync.ts)
 * API 키·주문은 전혀 다루지 않는다. 모의투자·실전 봇은 계속 켜져 있어야 하므로 매매 서버가 필요.
 */

const BINANCE_PUBLIC = 'https://data-api.binance.vision';

export const BROWSER_MODE_BOTS_MSG = '모의투자·실전 봇은 매매 서버가 있어야 합니다. 설정에서 서버 주소를 연결하세요.';

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BINANCE_PUBLIC + path);
  } catch (err) {
    throw new Error(`Binance 시세 연결 실패: ${(err as Error).message}`);
  }
  // 요청 한도 초과 → 잠깐 쉬고 한 번 더
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 5) * 1000));
    res = await fetch(BINANCE_PUBLIC + path);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.msg ?? `Binance HTTP ${res.status}`);
  return body as T;
}

const market = createMarketData(getJson);

// ───────── 전략 저장 (localStorage, ./sync.ts 의 localDb) ─────────

const readAll = localDb.all;
const writeAll = localDb.write;

const delay = <T>(v: T) => Promise.resolve(v);
/** 화면을 오래 붙잡지 않게: 동기화를 최대 3초만 기다리고 (그 뒤엔 백그라운드로 계속) 이 기기 데이터로 진행 */
const syncBeforeRead = () => Promise.race([syncQuietly(), new Promise((r) => setTimeout(r, 3000))]);

// ───────── 캔들 캐시 (같은 기간 반복 백테스트 빠르게) ─────────
const candleCache = new Map<string, { at: number; data: Candle[] }>();
async function loadCandles(symbol: string, timeframe: Timeframe, from: number, to: number, signal?: AbortSignal, onPart?: (ratio: number) => void) {
  const key = `${symbol}:${timeframe}:${from}:${to}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data;
  const data = await market.fetchKlineRange(symbol, timeframe, from, to, undefined, signal, onPart);
  candleCache.set(key, { at: Date.now(), data });
  while (candleCache.size > 200) candleCache.delete(candleCache.keys().next().value!);
  return data;
}
const runs = new Map<string, Record<string, Candle[]>>();

export const local = {
  meta: () =>
    delay({
      mode: 'browser' as const,
      indicators: INDICATORS,
      timeframes: [...TIMEFRAMES],
      templates: strategyTemplates(),
      live: { enabled: false, testnet: true, hasKeys: false, maxOrderQuote: 0, confirmPhrase: '' },
    }),

  strategies: async () => {
    if (syncEnabled()) await syncBeforeRead(); // 다른 기기에서 바꾼 것 먼저 받아오기 (실패하면 이 기기 것으로)
    return Object.values(readAll()).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  strategy: async (id: string) => {
    if (syncEnabled()) await syncBeforeRead();
    const s = readAll()[id];
    if (!s) throw new Error('not found');
    return s;
  },
  saveStrategy: async (input: Strategy, isNew: boolean) => {
    const db = readAll();
    const res = prepareStrategySave(input, isNew ? undefined : db[input.id]);
    db[res.strategy.id] = res.strategy;
    writeAll(db);
    syncQuietly();
    return res;
  },
  deleteStrategy: async (id: string) => {
    const db = readAll();
    delete db[id];
    writeAll(db);
    localDb.markDeleted(id);
    syncQuietly();
    return { ok: true };
  },
  /** 백업 파일에서 가져오기: 같은 id 는 덮어씀 (가져온 시각을 마지막 저장으로 — 동기화 때 다른 기기 것보다 우선) */
  importStrategies: async (list: Strategy[]) => {
    const db = readAll();
    const now = Date.now();
    const ok = list.filter((s) => s?.id && s.entry);
    for (const s of ok) db[s.id] = { ...s, updatedAt: now };
    writeAll(db);
    syncQuietly();
    return ok.length;
  },

  backtest: async (
    body: BacktestRequest & { strategy?: Strategy; strategyId?: string },
    opts: { signal?: AbortSignal; onProgress?: (p: BacktestProgress) => void } = {},
  ) => {
    const strategy = body.strategy ?? (body.strategyId ? readAll()[body.strategyId] : undefined);
    if (!strategy) throw new Error('전략이 필요합니다');
    const { data, ...res } = await runBacktestJob(strategy, body, {
      market,
      loadCandles: (symbol, from, to, signal, onPart) => loadCandles(symbol, strategy.timeframe, from, to, signal, onPart),
      concurrency: 4,
      ...opts,
    });
    runs.set(res.runId, data);
    while (runs.size > 3) runs.delete(runs.keys().next().value!);
    return res;
  },
  backtestCandles: async (runId: string, symbol: string) => {
    const data = runs.get(runId)?.[symbol];
    if (!data) throw new Error('백테스트 결과가 만료됐습니다. 다시 실행하세요');
    return data;
  },
  universe: async (s: Pick<Strategy, 'universe' | 'symbol'>) => {
    const list = await market.resolveUniverse({ symbol: s.symbol ?? 'BTCUSDT', universe: s.universe });
    return { count: list.length, symbols: list.slice(0, 1000) };
  },
  candles: (symbol: string, timeframe: string, limit = 300) => market.fetchKlines(symbol, timeframe as Timeframe, { limit }),
};
