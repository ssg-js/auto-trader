import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  blockingIssues,
  INDICATORS,
  isMultiSymbol,
  runPortfolioBacktest,
  strategyTemplates,
  syntheticCandles,
  TIMEFRAME_MS,
  TIMEFRAMES,
  uid,
  validateStrategy,
  type Candle,
  type Strategy,
  type Timeframe,
} from '@auto-trader/core';
import { fetchKlineRange, fetchKlines } from './binance/rest';
import { mapLimit, resolveUniverse } from './binance/universe';
import { BotManager, LIVE_CONFIRM_PHRASE, type CreateBotInput } from './bots/manager';
import { config } from './config';
import { Store } from './store';

const store = new Store();
const bots = new BotManager(store);
const app = Fastify({ logger: { level: 'info' } });

await app.register(cors, { origin: true });
await app.register(websocket);

// ───────── 인증 (APP_TOKEN 설정 시) ─────────
app.addHook('onRequest', async (req, reply) => {
  if (!config.appToken || req.url === '/api/health') return;
  const header = req.headers.authorization?.replace(/^Bearer /, '');
  const query = (req.query as Record<string, string> | undefined)?.token;
  if (header !== config.appToken && query !== config.appToken) return reply.code(401).send({ error: 'unauthorized' });
});

app.setErrorHandler((err, _req, reply) => {
  const e = err as Error & { statusCode?: number };
  reply.code(e.statusCode && e.statusCode >= 400 ? e.statusCode : 400).send({ error: e.message });
});

// ───────── 메타 ─────────
app.get('/api/health', async () => ({ ok: true }));

app.get('/api/meta', async () => ({
  indicators: INDICATORS,
  timeframes: TIMEFRAMES,
  templates: strategyTemplates(),
  live: {
    enabled: config.live.enabled,
    testnet: config.binance.testnet,
    hasKeys: Boolean(config.binance.apiKey && config.binance.apiSecret),
    maxOrderQuote: config.live.maxOrderQuote,
    confirmPhrase: LIVE_CONFIRM_PHRASE,
  },
}));

// ───────── 시세 ─────────
const candleCache = new Map<string, { at: number; data: Candle[] }>();

const seedOf = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

async function loadCandles(q: { symbol: string; timeframe: Timeframe; from: number; to: number; source?: string }): Promise<Candle[]> {
  if (q.source === 'synthetic') {
    const n = Math.min(20_000, Math.max(50, Math.floor((q.to - q.from) / TIMEFRAME_MS[q.timeframe])));
    return syntheticCandles(n, q.timeframe, seedOf(q.symbol), 10 + (seedOf(q.symbol) % 1000));
  }
  const key = `${q.symbol}:${q.timeframe}:${q.from}:${q.to}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.data;
  const data = await fetchKlineRange(q.symbol, q.timeframe, q.from, q.to);
  candleCache.set(key, { at: Date.now(), data });
  while (candleCache.size > 400) candleCache.delete(candleCache.keys().next().value!);
  return data;
}

app.get('/api/candles', async (req) => {
  const q = req.query as { symbol: string; timeframe: Timeframe; limit?: string };
  return fetchKlines(q.symbol, q.timeframe, { limit: Number(q.limit ?? 500) });
});

// ───────── 전략 CRUD ─────────
app.get('/api/strategies', async () => store.listStrategies());
app.get('/api/strategies/:id', async (req, reply) => {
  const s = store.getStrategy((req.params as { id: string }).id);
  return s ?? reply.code(404).send({ error: 'not found' });
});

function saveStrategy(input: Strategy, id?: string) {
  const prev = id ? store.getStrategy(id) : undefined;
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
  return { strategy: store.putStrategy(s), warnings: issues.filter((i) => !errors.includes(i)) };
}

app.post('/api/strategies', async (req) => saveStrategy(req.body as Strategy));
app.put('/api/strategies/:id', async (req) => saveStrategy(req.body as Strategy, (req.params as { id: string }).id));
app.delete('/api/strategies/:id', async (req) => {
  store.deleteStrategy((req.params as { id: string }).id);
  return { ok: true };
});
app.post('/api/strategies/validate', async (req) => ({ issues: validateStrategy(req.body as Strategy) }));

// ───────── 대상 종목 미리보기 ─────────
app.post('/api/universe', async (req) => {
  const body = req.body as Pick<Strategy, 'universe' | 'symbol'>;
  const list = await resolveUniverse({ symbol: body.symbol ?? 'BTCUSDT', universe: body.universe }, 'mainnet');
  return { count: list.length, symbols: list.slice(0, 1000) };
});

// ───────── 백테스트 ─────────
const MAX_BACKTEST_SYMBOLS = 200;
/** 최근 백테스트의 캔들 (종목별 차트를 나중에 불러오기 위해) */
const runs = new Map<string, Record<string, Candle[]>>();

app.post('/api/backtest', async (req) => {
  const body = req.body as {
    strategy?: Strategy;
    strategyId?: string;
    from: number;
    to: number;
    source?: 'binance' | 'synthetic';
    config?: { initialCapital?: number; feeRate?: number; slippagePct?: number };
  };
  const strategy = body.strategy ?? (body.strategyId ? store.getStrategy(body.strategyId) : undefined);
  if (!strategy) throw new Error('전략이 필요합니다');
  const errors = blockingIssues(validateStrategy(strategy));
  if (errors.length) throw new Error(errors.map((e) => e.message).join(', '));

  // 대상 종목 (합성 데이터 + 전체 모드는 가짜 종목 이름)
  let symbols: string[];
  if (body.source === 'synthetic' && strategy.universe?.mode === 'all') {
    const n = Math.min(strategy.universe.maxSymbols ?? 100, 30);
    symbols = Array.from({ length: n }, (_, i) => `SYN${String(i + 1).padStart(2, '0')}USDT`);
  } else if (body.source === 'synthetic') {
    symbols = (await resolveUniverse(strategy).catch(() => null))?.map((u) => u.symbol) ?? [strategy.symbol];
    if (strategy.universe?.mode === 'list') symbols = strategy.universe.symbols ?? symbols;
  } else {
    symbols = (await resolveUniverse(strategy)).map((u) => u.symbol);
  }
  if (symbols.length > MAX_BACKTEST_SYMBOLS) symbols = symbols.slice(0, MAX_BACKTEST_SYMBOLS);

  const results = await mapLimit(symbols, 6, (symbol) =>
    loadCandles({ symbol, timeframe: strategy.timeframe, from: body.from, to: body.to, source: body.source }),
  );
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

  const result = runPortfolioBacktest(strategy, data, body.config);
  const runId = uid('bt');
  runs.set(runId, data);
  while (runs.size > 5) runs.delete(runs.keys().next().value!);

  // 처음 보여줄 차트: 단일이면 그 종목, 여러 종목이면 손익이 가장 큰 종목
  const top = isMultiSymbol(strategy)
    ? [...result.perSymbol].sort((a, b) => b.trades - a.trades || Math.abs(b.pnl) - Math.abs(a.pnl))[0]?.symbol
    : result.symbols[0];
  return { runId, result, chartSymbol: top, candles: data[top] ?? [], failed };
});

app.get('/api/backtest/:runId/candles', async (req, reply) => {
  const data = runs.get((req.params as { runId: string }).runId);
  const symbol = (req.query as { symbol: string }).symbol;
  if (!data?.[symbol]) return reply.code(404).send({ error: '백테스트 결과가 만료됐습니다. 다시 실행하세요' });
  return data[symbol];
});

// ───────── 봇 (모의투자 / 실전) ─────────
const botView = (id: string) => {
  const bot = store.getBot(id);
  if (!bot) return null;
  return { bot, trades: store.trades(id), equity: store.equity(id), logs: store.logs(id).slice(-200) };
};

app.get('/api/bots', async () => store.listBots());
app.get('/api/bots/:id', async (req, reply) => botView((req.params as { id: string }).id) ?? reply.code(404).send({ error: 'not found' }));
app.post('/api/bots', async (req) => bots.create(req.body as CreateBotInput));
app.post('/api/bots/:id/start', async (req) => bots.start((req.params as { id: string }).id));
app.post('/api/bots/:id/stop', async (req) => bots.stop((req.params as { id: string }).id));
app.post('/api/bots/:id/close-position', async (req) =>
  bots.closePosition((req.params as { id: string }).id, (req.body as { symbol?: string } | undefined)?.symbol),
);
app.post('/api/bots/stop-all', async () => {
  bots.stopAll();
  return { ok: true };
});
app.delete('/api/bots/:id', async (req) => {
  bots.remove((req.params as { id: string }).id);
  return { ok: true };
});

// ───────── 실시간 이벤트 (WebSocket) ─────────
app.register(async (scope) => {
  scope.get('/ws', { websocket: true }, (socket) => {
    const onEvent = (e: unknown) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(e));
    bots.on('event', onEvent);
    socket.on('close', () => bots.off('event', onEvent));
  });
});

// ───────── 기동/종료 ─────────
const shutdown = async () => {
  bots.shutdown();
  store.flush();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
app.log.info(`live trading: ${config.live.enabled ? 'ENABLED' : 'disabled'} · testnet: ${config.binance.testnet}`);
await bots.resume();
