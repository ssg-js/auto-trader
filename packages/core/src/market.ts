import { runPortfolioBacktestSliced, warmupBars, type BacktestResult } from './backtest';
import { isMultiSymbol, staticSymbols, TIMEFRAME_MS, universeMode, type Candle, type Strategy, type Timeframe } from './types';
import { syntheticCandles } from './synthetic';
import { blockingIssues, uid, validateStrategy, type ValidationIssue } from './builders';

/**
 * Binance 공개 시세(키 불필요) 조회 + 백테스트 실행 준비.
 * 서버와 웹(브라우저 모드)이 같이 쓴다. 실제 HTTP 요청은 getJson 으로 주입받는다
 * (서버: api.binance.com + 재시도, 브라우저: data-api.binance.vision).
 * API 키가 필요한 주문·잔고 조회는 여기 없음 — 서버(packages/server/src/binance/)에만 있다.
 */
export type GetJson = <T>(path: string) => Promise<T>;

type RawKline = [number, string, string, string, string, string, number, ...unknown[]];

const toCandle = (k: RawKline): Candle => ({
  openTime: k[0],
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
  closeTime: k[6],
  takerBuy: k[9] === undefined ? undefined : +(k[9] as string),
});

/** 스테이블코인끼리의 페어는 '모든 종목' 감시에서 제외 (가격이 거의 안 움직임) */
const STABLE_BASES = new Set([
  'USDC', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'BUSD', 'AEUR', 'EUR', 'EURI', 'USD1', 'XUSD', 'BFUSD', 'USDE', 'RLUSD', 'PYUSD', 'UST', 'USDS',
]);

export interface UniverseEntry {
  symbol: string;
  baseAsset: string;
  quoteVolume24h: number;
}

interface MarketCache {
  at: number;
  data: { symbol: string; baseAsset: string; quoteAsset: string }[];
  vols: Map<string, number>;
}

export function createMarketData(getJson: GetJson) {
  let cache: MarketCache | null = null;

  async function fetchKlines(symbol: string, interval: Timeframe, opts: { startTime?: number; endTime?: number; limit?: number } = {}) {
    const q = new URLSearchParams({ symbol, interval, limit: String(opts.limit ?? 1000) });
    if (opts.startTime) q.set('startTime', String(opts.startTime));
    if (opts.endTime) q.set('endTime', String(opts.endTime));
    const raw = await getJson<RawKline[]>(`/api/v3/klines?${q}`);
    return raw.map(toCandle);
  }

  /** 기간 지정 과거 캔들 (1000개씩 페이지네이션). 마감되지 않은 마지막 봉은 제외 */
  async function fetchKlineRange(symbol: string, interval: Timeframe, from: number, to: number, maxCandles = 50_000, signal?: AbortSignal, onPart?: (ratio: number) => void) {
    const out: Candle[] = [];
    let cursor = from;
    while (cursor < to && out.length < maxCandles) {
      throwIfAborted(signal);
      const batch = await fetchKlines(symbol, interval, { startTime: cursor, endTime: to, limit: 1000 });
      if (!batch.length) break;
      out.push(...batch);
      cursor = batch[batch.length - 1].openTime + TIMEFRAME_MS[interval];
      if (batch.length < 1000) break;
      onPart?.(Math.min(1, (cursor - from) / (to - from)));
    }
    const now = Date.now();
    return out.filter((c) => c.closeTime < now);
  }

  /** 거래 가능한 현물 종목 + 24시간 거래대금 (10분 캐시) */
  async function loadMarket(): Promise<MarketCache> {
    if (cache && Date.now() - cache.at < 10 * 60_000) return cache;
    const [info, tickers] = await Promise.all([
      getJson<{ symbols: { symbol: string; status: string; baseAsset: string; quoteAsset: string; isSpotTradingAllowed: boolean }[] }>(
        '/api/v3/exchangeInfo?permissions=SPOT',
      ),
      getJson<{ symbol: string; quoteVolume: string }[]>('/api/v3/ticker/24hr?type=MINI'),
    ]);
    cache = {
      at: Date.now(),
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
  async function resolveUniverse(strategy: Pick<Strategy, 'universe' | 'symbol'>): Promise<UniverseEntry[]> {
    const fixed = staticSymbols(strategy);
    if (fixed) {
      if (universeMode(strategy) === 'single') return fixed.map((symbol) => ({ symbol, baseAsset: '', quoteVolume24h: NaN }));
      // 목록: 거래 가능한지 확인 (오타·상장폐지 걸러내기)
      const m = await loadMarket();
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
    const m = await loadMarket();
    return m.data
      .filter((s) => s.quoteAsset === quote && !STABLE_BASES.has(s.baseAsset) && !exclude.has(s.symbol))
      .map((s) => ({ symbol: s.symbol, baseAsset: s.baseAsset, quoteVolume24h: m.vols.get(s.symbol) ?? 0 }))
      .filter((s) => s.quoteVolume24h >= minVol)
      .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h)
      .slice(0, u.maxSymbols ?? 100);
  }

  return { fetchKlines, fetchKlineRange, resolveUniverse };
}

export type MarketData = ReturnType<typeof createMarketData>;

/** 취소 오류 (화면에서는 오류가 아니라 '취소함'으로 보여줌) */
export const CANCELLED_MSG = '백테스트를 취소했습니다';
export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    const err = new Error(CANCELLED_MSG);
    err.name = 'AbortError';
    throw err;
  }
}

/** 동시 실행 개수를 제한해 비동기 작업 (REST 가중치 한도 보호). signal 이 취소되면 새 작업을 시작하지 않음 */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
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

// ───────────────────────── 백테스트 실행 (종목 고르기 → 캔들 → 계산) ─────────────────────────

export interface BacktestRequest {
  from: number;
  to: number;
  source?: 'binance' | 'synthetic';
  config?: { initialCapital?: number; feeRate?: number; slippagePct?: number };
}

export interface BacktestResponse {
  runId: string;
  result: BacktestResult;
  chartSymbol: string;
  candles: Candle[];
  failed: string[];
}

/** 진행 상황: symbols(종목 고르는 중) → candles(시세 받는 중, done/total 종목) → compute(계산 중) */
export interface BacktestProgress {
  phase: 'symbols' | 'candles' | 'compute';
  done: number;
  total: number;
  /** 이 단계가 얼마나 됐는지 0~1 (candles: 받는 중인 종목의 일부까지 포함, compute: 계산한 봉 비율) */
  ratio?: number;
}

export const MAX_BACKTEST_SYMBOLS = 200;

const seedOf = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

/** 합성(가짜) 캔들 — 종목 이름으로 시드를 정해 항상 같은 모양 */
export function syntheticRange(symbol: string, timeframe: Timeframe, from: number, to: number): Candle[] {
  const n = Math.min(20_000, Math.max(50, Math.floor((to - from) / TIMEFRAME_MS[timeframe])));
  return syntheticCandles(n, timeframe, seedOf(symbol), 10 + (seedOf(symbol) % 1000));
}

/**
 * 백테스트 한 번 실행. 화면(브라우저)에서 실행된다 — 매매 서버는 백테스트를 하지 않음.
 * 반환값의 data 는 종목별 캔들 (나중에 다른 종목 차트를 보여주기 위해 보관용).
 */
export async function runBacktestJob(
  strategy: Strategy,
  req: BacktestRequest,
  deps: {
    market: MarketData;
    /** 캔들 받아오기 (기본: 거래소에서 바로). from 은 지표 준비 구간만큼 req.from 보다 앞 */
    loadCandles?: (symbol: string, from: number, to: number, signal?: AbortSignal, onPart?: (ratio: number) => void) => Promise<Candle[]>;
    concurrency?: number;
    /** 취소 신호 — 취소되면 남은 시세 요청을 멈추고 AbortError 를 던짐 */
    signal?: AbortSignal;
    onProgress?: (p: BacktestProgress) => void;
  },
): Promise<BacktestResponse & { data: Record<string, Candle[]> }> {
  const errors = blockingIssues(validateStrategy(strategy));
  if (errors.length) throw new Error(errors.map((e) => e.message).join(', '));
  // 자본이 0이면 수익률을 계산할 수 없음 (0으로 나누기 → 화면에 '—')
  const capital = req.config?.initialCapital;
  if (capital !== undefined && !(capital > 0)) throw new Error('초기 자본을 0보다 크게 입력하세요 (예: 10000)');
  const { signal, onProgress } = deps;
  onProgress?.({ phase: 'symbols', done: 0, total: 0 });

  // 대상 종목 (합성 데이터 + 전체 모드는 가짜 종목 이름)
  let symbols: string[];
  if (req.source === 'synthetic' && strategy.universe?.mode === 'all') {
    const n = Math.min(strategy.universe.maxSymbols ?? 100, 30);
    symbols = Array.from({ length: n }, (_, i) => `SYN${String(i + 1).padStart(2, '0')}USDT`);
  } else if (req.source === 'synthetic') {
    symbols = (await deps.market.resolveUniverse(strategy).catch(() => null))?.map((u) => u.symbol) ?? [strategy.symbol];
    if (strategy.universe?.mode === 'list') symbols = strategy.universe.symbols ?? symbols;
  } else {
    symbols = (await deps.market.resolveUniverse(strategy)).map((u) => u.symbol);
  }
  if (symbols.length > MAX_BACKTEST_SYMBOLS) symbols = symbols.slice(0, MAX_BACKTEST_SYMBOLS);
  throwIfAborted(signal);

  // 지표 준비 구간: 기간 시작 전 과거 봉을 더 받아 지표·단계 상태만 진행 (합성 데이터는 생략)
  const warmFrom = req.source === 'synthetic' ? req.from : req.from - warmupBars(strategy) * TIMEFRAME_MS[strategy.timeframe];
  const fetchRange =
    deps.loadCandles ??
    ((symbol: string, from: number, to: number, sig?: AbortSignal, onPart?: (ratio: number) => void) =>
      deps.market.fetchKlineRange(symbol, strategy.timeframe, from, to, undefined, sig, onPart));
  const load =
    req.source === 'synthetic'
      ? (symbol: string, _onPart: (ratio: number) => void) => Promise.resolve(syntheticRange(symbol, strategy.timeframe, req.from, req.to))
      : (symbol: string, onPart: (ratio: number) => void) => fetchRange(symbol, warmFrom, req.to, signal, onPart);
  let done = 0;
  const parts: number[] = symbols.map(() => 0);
  const reportCandles = () => {
    if (!signal?.aborted) onProgress?.({ phase: 'candles', done, total: symbols.length, ratio: parts.reduce((a, b) => a + b, 0) / symbols.length });
  };
  reportCandles();
  const results = await mapLimit(
    symbols,
    deps.concurrency ?? 6,
    async (sym, i) => {
      try {
        return await load(sym, (ratio) => {
          parts[i] = ratio;
          reportCandles();
        });
      } finally {
        done++;
        parts[i] = 1;
        reportCandles();
      }
    },
    signal,
  );
  throwIfAborted(signal);
  const data: Record<string, Candle[]> = {};
  const failed: string[] = [];
  symbols.forEach((sym, i) => {
    const r = results[i];
    if (r.status === 'fulfilled' && r.value.length >= 2) data[sym] = r.value;
    else failed.push(sym);
  });
  if (!Object.keys(data).length) {
    const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    throw new Error(first?.reason?.message ?? '해당 기간의 캔들 데이터가 없습니다');
  }

  // 계산은 조금씩 나눠 돌림 → 그동안에도 경과 시간·막대가 움직이고 취소가 바로 됨
  const reportCompute = (ratio: number) => onProgress?.({ phase: 'compute', done: 0, total: 0, ratio });
  reportCompute(0);
  const result = await runPortfolioBacktestSliced(
    strategy,
    data,
    { ...req.config, tradeFrom: req.source === 'synthetic' ? undefined : req.from },
    { onSlice: () => throwIfAborted(signal), onProgress: reportCompute },
  );
  // 화면에는 백테스트 기간만 보여줌 (준비 구간 제외)
  if (req.source !== 'synthetic') for (const s of Object.keys(data)) data[s] = data[s].filter((c) => c.openTime >= req.from);
  // 처음 보여줄 차트: 단일이면 그 종목, 여러 종목이면 거래가 가장 많은 종목
  const top = isMultiSymbol(strategy)
    ? [...result.perSymbol].sort((a, b) => b.trades - a.trades || Math.abs(b.pnl) - Math.abs(a.pnl))[0]?.symbol
    : result.symbols[0];
  return { runId: uid('bt'), result, chartSymbol: top, candles: data[top] ?? [], failed, data };
}

/**
 * 저장 직전 처리: id·버전·시각을 붙이고 검증. 막는 오류가 있으면 throw (statusCode 422).
 * 서버 저장소와 브라우저 저장소(localStorage)가 같이 쓴다.
 */
export function prepareStrategySave(input: Strategy, prev?: Strategy): { strategy: Strategy; warnings: ValidationIssue[] } {
  const now = Date.now();
  const s: Strategy = {
    ...input,
    id: prev?.id ?? input.id ?? uid('s'),
    version: (prev?.version ?? 0) + 1,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  };
  const issues = validateStrategy(s);
  const errors = blockingIssues(issues);
  if (errors.length) throw Object.assign(new Error(errors.map((e) => e.message).join(', ')), { statusCode: 422 });
  return { strategy: s, warnings: issues.filter((i) => !errors.includes(i)) };
}
