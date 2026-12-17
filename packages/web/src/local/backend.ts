import {
  createMarketData,
  INDICATORS,
  prepareStrategySave,
  runBacktestJob,
  strategyTemplates,
  TIMEFRAMES,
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
 * API 키·주문은 전혀 다루지 않는다. 모의투자·실전 봇은 계속 켜져 있어야 하므로 매매 서버가 필요.
 */

const BINANCE_PUBLIC = 'https://data-api.binance.vision';
const LS_STRATEGIES = 'at.local.strategies';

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

// ───────── 전략 저장 (localStorage) ─────────

function readAll(): Record<string, Strategy> {
  try {
    return JSON.parse(localStorage.getItem(LS_STRATEGIES) ?? '{}');
  } catch {
    return {};
  }
}
function writeAll(db: Record<string, Strategy>) {
  try {
    localStorage.setItem(LS_STRATEGIES, JSON.stringify(db));
  } catch (e) {
    throw new Error(`브라우저 저장 공간에 저장하지 못했습니다: ${(e as Error).message}`);
  }
}

const delay = <T>(v: T) => Promise.resolve(v);

// ───────── 캔들 캐시 (같은 기간 반복 백테스트 빠르게) ─────────
const candleCache = new Map<string, { at: number; data: Candle[] }>();
async function loadCandles(symbol: string, timeframe: Timeframe, from: number, to: number) {
  const key = `${symbol}:${timeframe}:${from}:${to}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data;
  const data = await market.fetchKlineRange(symbol, timeframe, from, to);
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

  strategies: () => delay(Object.values(readAll()).sort((a, b) => b.updatedAt - a.updatedAt)),
  strategy: async (id: string) => {
    const s = readAll()[id];
    if (!s) throw new Error('not found');
    return s;
  },
  saveStrategy: async (input: Strategy, isNew: boolean) => {
    const db = readAll();
    const res = prepareStrategySave(input, isNew ? undefined : db[input.id]);
    db[res.strategy.id] = res.strategy;
    writeAll(db);
    return res;
  },
  deleteStrategy: async (id: string) => {
    const db = readAll();
    delete db[id];
    writeAll(db);
    return { ok: true };
  },
  /** 백업 파일에서 가져오기: 같은 id 는 덮어씀 */
  importStrategies: async (list: Strategy[]) => {
    const db = readAll();
    for (const s of list) if (s?.id && s.entry) db[s.id] = s;
    writeAll(db);
    return list.length;
  },

  backtest: async (body: BacktestRequest & { strategy?: Strategy; strategyId?: string }) => {
    const strategy = body.strategy ?? (body.strategyId ? readAll()[body.strategyId] : undefined);
    if (!strategy) throw new Error('전략이 필요합니다');
    const { data, ...res } = await runBacktestJob(strategy, body, {
      market,
      loadCandles: (symbol) => loadCandles(symbol, strategy.timeframe, body.from, body.to),
      concurrency: 4,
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
