import { createHash, timingSafeEqual } from 'node:crypto';
import { PassThrough } from 'node:stream';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  INDICATORS,
  strategyTemplates,
  TIMEFRAMES,
  prepareStrategySave,
  validateStrategy,
  runBacktestJob,
  type BacktestProgress,
  type BacktestRequest,
  type Candle,
  type Strategy,
  type Timeframe,
} from '@auto-trader/core';
import { fetchKlineRange, fetchKlines, marketData } from './binance/rest';
import { resolveUniverse } from './binance/universe';
import { BotManager, LIVE_CONFIRM_PHRASE, type CreateBotInput } from './bots/manager';
import { config } from './config';
import { Store } from './store';

// ───────── 기동 전 안전 점검 ─────────
// 인터넷에 공개되는 운영 서버, 실전 매매가 켜진 서버는 접속 비밀번호(APP_TOKEN) 없이 켜지지 않음
const MIN_TOKEN = 16;
const refuse = (msg: string) => {
  console.error(`\n[시작 거부] ${msg}\n`);
  process.exit(1);
};
if ((config.production || config.live.enabled) && config.appToken.length < MIN_TOKEN)
  refuse(
    `${config.live.enabled ? '실전 매매(LIVE_TRADING_ENABLED)가 켜져' : '운영 모드(NODE_ENV=production)라'} APP_TOKEN 이 필요합니다. ` +
      `${MIN_TOKEN}자 이상 무작위 값으로 설정하세요 (예: openssl rand -hex 24).`,
  );

const store = new Store();
const bots = new BotManager(store);
const app = Fastify({
  logger: {
    level: 'info',
    // 실시간 연결은 주소에 ?token= 이 붙으므로, 비밀번호가 로그에 남지 않게 가림
    serializers: {
      req: (req) => ({ method: req.method, url: req.url?.replace(/([?&]token=)[^&]*/g, '$1***'), remoteAddress: req.ip }),
    },
  },
});

// 기본값은 GET·HEAD·POST 만 허용 → 웹(Vercel)에서 전략 수정·봇 삭제가 막히므로 직접 적음
await app.register(cors, { origin: config.allowedOrigins ?? true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] });
await app.register(websocket);

// ───────── 인증 (APP_TOKEN 설정 시) ─────────
app.addHook('onRequest', async (req, reply) => {
  if (!config.appToken || req.url === '/api/health') return;
  const header = req.headers.authorization?.replace(/^Bearer /, '');
  const query = (req.query as Record<string, string> | undefined)?.token;
  if (!sameToken(header) && !sameToken(query)) return reply.code(401).send({ error: '접속 비밀번호(APP_TOKEN)가 맞지 않습니다' });
});

/** 글자를 하나씩 비교하면 걸린 시간으로 비밀번호를 추측할 수 있어 → 항상 같은 시간에 비교 */
function sameToken(v: string | undefined) {
  if (!v) return false;
  const a = createHash('sha256').update(v).digest();
  const b = createHash('sha256').update(config.appToken).digest();
  return timingSafeEqual(a, b);
}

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

async function loadCandles(
  q: { symbol: string; timeframe: Timeframe; from: number; to: number },
  signal?: AbortSignal,
  onPart?: (ratio: number) => void,
): Promise<Candle[]> {
  const key = `${q.symbol}:${q.timeframe}:${q.from}:${q.to}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.data;
  const data = await fetchKlineRange(q.symbol, q.timeframe, q.from, q.to, 'mainnet', undefined, signal, onPart);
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
  const { strategy, warnings } = prepareStrategySave(input, id ? store.getStrategy(id) : undefined);
  return { strategy: store.putStrategy(strategy), warnings };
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
const NDJSON = 'application/x-ndjson';
/** 최근 백테스트의 캔들 (종목별 차트를 나중에 불러오기 위해) */
const runs = new Map<string, Record<string, Candle[]>>();

app.post('/api/backtest', async (req, reply) => {
  const body = req.body as BacktestRequest & { strategy?: Strategy; strategyId?: string };
  const strategy = body.strategy ?? (body.strategyId ? store.getStrategy(body.strategyId) : undefined);
  if (!strategy) throw new Error('전략이 필요합니다');
  // 화면에서 취소하면(연결 끊김) 남은 시세 요청을 멈춤
  const ac = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) ac.abort();
  });
  const run = async (onProgress?: (p: BacktestProgress) => void) => {
    const { data, ...res } = await runBacktestJob(strategy, body, {
      market: marketData('mainnet'),
      loadCandles: (symbol, from, to, signal, onPart) => loadCandles({ symbol, timeframe: strategy.timeframe, from, to }, signal, onPart),
      signal: ac.signal,
      onProgress,
    });
    runs.set(res.runId, data);
    while (runs.size > 5) runs.delete(runs.keys().next().value!);
    return res;
  };
  if (!req.headers.accept?.includes(NDJSON)) return run();

  // 진행률을 보여주는 화면: 한 줄에 JSON 하나씩 { progress } … 마지막에 { result } 또는 { error }
  const out = new PassThrough();
  const line = (v: unknown) => !ac.signal.aborted && out.write(JSON.stringify(v) + '\n');
  run((progress) => line({ progress }))
    .then((result) => line({ result }))
    .catch((e: Error) => line({ error: e.message }))
    .finally(() => out.end());
  return reply.type(NDJSON).header('cache-control', 'no-store').send(out);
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
app.log.info(`접속 허용: ${config.allowedOrigins?.join(', ') ?? '모두 (개발 모드)'} · 비밀번호: ${config.appToken ? '설정됨' : '없음'}`);
app.log.info(`live trading: ${config.live.enabled ? 'ENABLED' : 'disabled'} · testnet: ${config.binance.testnet}`);
await bots.resume();
