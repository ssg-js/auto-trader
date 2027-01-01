import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  INDICATORS,
  strategyTemplates,
  TIMEFRAMES,
  prepareStrategySave,
  validateStrategy,
  type Strategy,
  type Timeframe,
} from '@auto-trader/core';
import { fetchKlines } from './binance/rest';
import { resolveUniverse } from './binance/universe';
import { BotManager, LIVE_CONFIRM_PHRASE, type CreateBotInput, type StopMode } from './bots/manager';
import { config } from './config';
import { Store } from './store';
import { canView, Viewer } from './viewer';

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
const viewer = new Viewer(config.dataDir);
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
  if (sameToken(header) || sameToken(query)) return;
  // 로그인으로 받은 보기 전용 출입증: 조회만
  if (viewer.check(header ?? query)) {
    if (canView(req.method, req.routeOptions.url)) return;
    return reply.code(403).send({ error: '보기 전용입니다. 봇을 조작하려면 설정에서 APP_TOKEN 을 입력하세요' });
  }
  return reply.code(401).send({ error: '접속 비밀번호(APP_TOKEN)가 맞지 않습니다' });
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

// ───────── 보기 전용 연결 (내 계정으로 로그인한 기기에서 봇 보기) — APP_TOKEN 으로만 바꿀 수 있음 ─────────
app.get('/api/viewer', async () => ({ account: viewer.link?.account ?? null, server: viewer.link?.server ?? null }));
app.put('/api/viewer', async (req) => {
  viewer.set(req.body as Parameters<Viewer['set']>[0]);
  return { ok: true };
});
app.delete('/api/viewer', async () => {
  viewer.clear();
  return { ok: true };
});

// ───────── 시세 ─────────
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

// 백테스트는 서버에서 하지 않음 — 항상 화면(브라우저)에서 계산 (web/src/local/backend.ts). 서버는 봇에만 자원을 씀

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
/** 보유 종목 처리 방법. 안 보내면(예전 화면) 그대로 두고 중지 */
const stopMode = (body: unknown): StopMode => {
  const mode = (body as { mode?: string } | undefined)?.mode;
  if (mode !== undefined && mode !== 'finish' && mode !== 'close' && mode !== 'keep') throw new Error('mode 는 finish · close · keep 중 하나여야 합니다');
  return mode ?? 'keep';
};
app.post('/api/bots/:id/stop', async (req) => bots.stop((req.params as { id: string }).id, stopMode(req.body)));
app.post('/api/bots/:id/close-position', async (req) =>
  bots.closePosition((req.params as { id: string }).id, (req.body as { symbol?: string } | undefined)?.symbol),
);
app.post('/api/bots/stop-all', async (req) => {
  await bots.stopAll(stopMode(req.body));
  return { ok: true };
});
app.delete('/api/bots/:id', async (req) => {
  await bots.remove((req.params as { id: string }).id);
  return { ok: true };
});

// ───────── 실시간 이벤트 (WebSocket) ─────────
app.register(async (scope) => {
  scope.get('/ws', { websocket: true }, (socket, req) => {
    // 보기 전용 연결은 출입증이 끝나면 끊음 → 화면이 새 출입증으로 다시 연결 (연결을 해제했으면 더는 못 봄)
    const until = viewer.check(req.headers.authorization?.replace(/^Bearer /, '') ?? (req.query as { token?: string }).token);
    const expire = until ? setTimeout(() => socket.close(), Math.max(0, until - Date.now())) : undefined;
    const onEvent = (e: unknown) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(e));
    bots.on('event', onEvent);
    socket.on('close', () => {
      clearTimeout(expire);
      bots.off('event', onEvent);
    });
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
