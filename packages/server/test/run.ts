import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newCondition, newGroup, newStrategy, val, type Strategy } from '@auto-trader/core';
import { FakeBinance } from './fakeBinance';

// 실제 키·네트워크를 쓰지 않는다 (fetch 를 가짜 거래소로 바꿈)
Object.assign(process.env, { LIVE_TRADING_ENABLED: 'true', BINANCE_TESTNET: 'true', BINANCE_API_KEY: 'test', BINANCE_API_SECRET: 'test', MAX_ORDER_QUOTE: '100' });
const { BotManager, LIVE_CONFIRM_PHRASE } = await import('../src/bots/manager');
const { BinanceBroker } = await import('../src/brokers/binance');
const { Store } = await import('../src/store');
type Mode = 'live' | 'paper';

BinanceBroker.waits = [5, 5, 10];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 봇 1개 + 가짜 거래소. 전략: 항상 진입, 손절 5%, 익절 10% */
async function setup(mode: Mode = 'live', exit: Partial<Strategy['exit']> = {}) {
  const ex = new FakeBinance();
  ex.install();
  const dir = mkdtempSync(join(tmpdir(), 'at-test-'));
  const strategy: Strategy = {
    ...newStrategy({
      symbol: 'AAAUSDT',
      timeframe: '1m',
      universe: undefined,
      entry: { rule: newGroup('AND', [newCondition(val(1), '>', val(0))]), sizing: { type: 'fixedQuote', value: 50 } },
      exit: { rule: newGroup('OR', []), stopLossPct: 5, takeProfitPct: 10, ...exit },
    }),
    id: 's',
  };
  /** 서버를 새로 켠 것처럼: 디스크에 남은 것만으로 시작 */
  const boot = () => {
    const store = new Store(dir);
    const m = new BotManager(store);
    let feed: ((e: unknown) => void) | undefined;
    const stream = { subscribeMany: (_s: string[], _t: string, cb: (e: unknown) => void) => ((feed = cb), () => (feed = undefined)), close() {} };
    Object.assign(m, { streams: { mainnet: stream, testnet: stream } });
    const bot = () => store.listBots()[0];
    return {
      m,
      store,
      bot,
      runner: () => (m as any).runners.get(bot().id),
      tend: () => (m as any).runners.get(bot().id).tend(),
      /** 시세 1개. closed 면 봉 마감 평가까지 */
      tick: async (price: number, closed = false) => {
        const t = Math.floor(Date.now() / 60_000) * 60_000;
        feed?.({ symbol: 'AAAUSDT', timeframe: '1m', closed, candle: { openTime: t, closeTime: t + 59_999, open: price, high: price, low: price, close: price, volume: 1 } });
        if (closed) {
          const r = (m as any).runners.get(bot().id);
          clearTimeout(r.flushTimer);
          r.flushTimer = undefined;
          await r.flush();
        }
        for (let i = 0; i < 200 && (m as any).runners.get(bot().id)?.acting.size; i++) await sleep(5);
        await sleep(2);
      },
    };
  };
  const s = boot();
  s.store.putStrategy(strategy);
  const { id } = s.m.create({ strategyId: 's', mode, confirm: LIVE_CONFIRM_PHRASE });
  await s.m.start(id);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { ex, boot, id, ...s, trades: () => s.store.trades(id), text: () => s.store.logs(id).map((l) => l.message).join('\n') };
}

const cleanups: (() => void)[] = [];
const tests: [string, () => Promise<void>][] = [];
const test = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);
const BUY = 'POST /api/v3/order';
const OCO = 'POST /api/v3/orderList/oco';

test('매수하면 거래소에 손절·익절이 걸린다', async () => {
  const t = await setup();
  await t.tick(100, true);
  assert.equal(t.ex.open('STOP_LOSS')[0].stopPrice, 95);
  assert.equal(t.ex.open('TAKE_PROFIT')[0].stopPrice, 110);
  assert.equal(t.bot().guards!.AAAUSDT.placed, true);
  assert.ok(t.ex.orders.every((o) => /^[.A-Z:/a-z0-9_-]{1,36}$/.test(o.clientOrderId)), '거래소가 받는 번호 형식');
});

test('서버가 꺼진 동안 거래소가 손절 → 다시 켜면 손익이 기록되고 또 팔지 않는다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.m.shutdown();
  t.ex.move(94);
  assert.equal(t.ex.coin.locked, 0);
  const n = t.boot();
  await n.m.resume();
  assert.equal(n.bot().status, 'running');
  assert.deepEqual(n.bot().positions, {});
  const [trade] = n.store.trades(t.id);
  assert.equal(trade.exitReason, 'stopLoss');
  assert.equal(trade.exitPrice, 94);
  assert.ok(trade.pnl < 0);
  assert.equal(t.ex.orders.filter((o) => o.side === 'SELL' && o.type === 'MARKET').length, 0);
});

test('매수 응답이 끊겨도 두 번 사지 않고, 체결된 것을 찾아 기록한다', async () => {
  for (const kind of ['lost', 'badjson'] as const) {
    const t = await setup();
    t.ex.faults.push({ match: BUY, kind });
    await t.tick(100, true);
    assert.equal(t.ex.orders.filter((o) => o.side === 'BUY').length, 1, kind);
    assert.ok(Math.abs(t.bot().positions.AAAUSDT.qty - 0.5 * 0.999) < 1e-9);
    assert.equal(t.ex.open('STOP_LOSS').length, 1);
    assert.deepEqual(t.bot().pending, {});
  }
});

test('매수 요청이 도착하지 않았으면 포지션을 만들지 않는다', async () => {
  const t = await setup();
  t.ex.faults.push({ match: BUY, kind: 'drop' });
  await t.tick(100, true);
  assert.deepEqual([t.bot().positions, t.bot().pending], [{}, {}]);
  assert.match(t.text(), /들어가지 않았습니다/);
});

test('조회까지 끊기면 새로 사지 않고 기다렸다가, 연결되면 확정한다', async () => {
  const t = await setup();
  t.ex.faults.push({ match: BUY, kind: 'lost' }, ...Array.from({ length: 3 }, () => ({ match: 'GET /api/v3/order', kind: 'drop' as const })));
  await t.tick(100, true);
  assert.ok(t.bot().pending!.AAAUSDT);
  await t.tick(100, true);
  assert.equal(t.ex.orders.filter((o) => o.side === 'BUY').length, 1, '결과를 모르는 동안 또 사면 안 됨');
  await t.tend();
  assert.ok(t.bot().positions.AAAUSDT);
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
});

test('매수 직후 서버가 죽어도(기록 전) 다시 켜면 포지션을 되찾고 손절을 건다', async () => {
  const t = await setup();
  t.ex.faults.push({ match: BUY, kind: 'lost' });
  BinanceBroker.waits = [100, 100, 100];
  const going = t.tick(100, true);
  await sleep(30); // 주문은 체결됐지만 봇은 아직 모름 → 이때 디스크에 남은 것으로 새 서버를 켬
  const n = t.boot();
  t.runner().stop('죽음', true);
  await n.m.resume();
  assert.ok(n.bot().positions.AAAUSDT);
  assert.ok(t.ex.open('STOP_LOSS').length >= 1);
  assert.equal(t.ex.orders.filter((o) => o.side === 'BUY').length, 1);
  BinanceBroker.waits = [5, 5, 10];
  await going;
});

test('손절가에 닿으면: 예약 주문을 취소하고 팔고, 거래소가 먼저 팔았으면 그 결과만 기록', async () => {
  const a = await setup();
  await a.tick(100, true);
  a.ex.price = 94; // 거래소 예약 주문이 아직 발동 전
  await a.tick(94);
  assert.equal(a.trades().length, 1);
  assert.equal(a.ex.open().length, 0);
  assert.ok(a.ex.coin.free < 0.001);

  const b = await setup();
  await b.tick(100, true);
  b.ex.move(94);
  await b.tick(94);
  assert.equal(b.trades().length, 1);
  assert.equal(b.ex.orders.filter((o) => o.side === 'SELL' && o.type === 'MARKET').length, 0);
});

test('매도가 거절되면 손절을 다시 걸어 무방비로 두지 않는다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.ex.faults.push({ match: BUY, kind: 'reject' });
  await t.m.closePosition(t.id);
  assert.ok(t.bot().positions.AAAUSDT);
  assert.equal(t.trades().length, 0);
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
});

test('매도 응답이 끊겨도 두 번 팔지 않는다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.ex.faults.push({ match: BUY, kind: 'lost' });
  await t.m.closePosition(t.id);
  assert.equal(t.trades().length, 1);
  assert.equal(t.ex.orders.filter((o) => o.side === 'SELL' && o.type === 'MARKET').length, 1);
});

test('손절 주문을 못 걸면 화면에 알리고 다시 건다. 밖에서 취소해도 다시 건다', async () => {
  const t = await setup();
  t.ex.faults.push({ match: OCO, kind: 'reject' });
  await t.tick(100, true);
  assert.match(t.bot().lastError!, /손절 주문을 걸지 못함/);
  await t.tend();
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
  assert.equal(t.bot().lastError, undefined);
  t.ex.cancelAll();
  await t.tend();
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
  // 손절 주문의 응답만 끊김 → 이미 걸린 것을 알아보고 겹쳐 걸지 않음
  const u = await setup();
  u.ex.faults.push({ match: OCO, kind: 'lost' });
  await u.tick(100, true);
  await u.tend();
  assert.equal(u.ex.count(OCO), 1);
  assert.equal(u.bot().guards!.AAAUSDT.placed, true);
});

test('손절이 일부만 체결되면 나머지를 계속 들고 손절도 다시 건다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.ex.move(94, 0.5);
  t.ex.price = 96;
  await t.tend();
  assert.equal(t.trades().length, 1);
  assert.ok(Math.abs(t.bot().positions.AAAUSDT.qty - 0.25) < 0.002);
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
});

test('트레일링: 가격이 오르면 거래소 손절도 따라 올라간다', async () => {
  const t = await setup('live', { stopLossPct: undefined, takeProfitPct: undefined, trailingStopPct: 5 });
  await t.tick(100, true);
  assert.equal(t.ex.open('STOP_LOSS')[0].stopPrice, 95);
  t.ex.move(120);
  await t.tick(120);
  await t.tend();
  assert.deepEqual(t.ex.open('STOP_LOSS').map((o) => o.stopPrice), [114]);
  t.ex.move(113);
  await t.tend();
  assert.equal(t.trades()[0].exitReason, 'trailingStop');
});

test('밖에서 직접 판 코인은 다시 켤 때 보유 목록에서 빠진다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.m.shutdown();
  t.ex.cancelAll();
  t.ex.coin = { free: 0, locked: 0 };
  const n = t.boot();
  await n.m.resume();
  assert.deepEqual(n.bot().positions, {});
  assert.deepEqual(n.store.trades(t.id), []);
});

test('손절을 걸 수 없을 만큼 작은 금액이면 사지 않는다', async () => {
  const t = await setup('live', { stopLossPct: 95 });
  await t.tick(100, true);
  assert.equal(t.ex.orders.length, 0);
  assert.match(t.text(), /진입 안 함/);
});

test('중지 방법: 새 진입만 멈추기 → 정리되면 스스로 중지', async () => {
  for (const mode of ['paper', 'live'] as const) {
    const t = await setup(mode);
    await t.tick(100, true);
    await t.m.stop(t.id, 'finish');
    assert.equal(t.bot().status, 'running');
    assert.equal(t.bot().draining, true);
    // 서버가 재시작돼도 정리 중 상태가 이어짐
    if (mode === 'live') {
      t.m.shutdown();
      const n = t.boot();
      await n.m.resume();
      assert.equal(n.bot().draining, true);
      t.ex.price = 111;
      await n.tick(111);
      await sleep(20);
      assert.deepEqual([n.bot().status, n.bot().positions, n.bot().draining], ['stopped', {}, undefined]);
      continue;
    }
    await t.tick(111);
    await sleep(20);
    assert.deepEqual([t.bot().status, t.bot().positions, t.bot().draining], ['stopped', {}, undefined]);
    assert.equal(t.m.isRunning(t.id), false);
  }
  // 정리 중 다시 시작 = 새 진입 재개
  const t = await setup('paper');
  await t.tick(100, true);
  await t.m.stop(t.id, 'finish');
  await t.m.start(t.id);
  assert.equal(t.bot().draining, undefined);
});

test('중지 방법: 모두 팔고 중지 — 못 팔면 멈추지 않는다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.ex.faults.push({ match: BUY, kind: 'reject' });
  await assert.rejects(t.m.stop(t.id, 'close'), /멈추지 않았습니다/);
  assert.equal(t.bot().status, 'running');
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
  await t.m.stop(t.id, 'close');
  assert.equal(t.bot().status, 'stopped');
  assert.equal(t.trades()[0].exitReason, 'manual');
  assert.equal(t.ex.open().length, 0);
});

test('중지 방법: 그대로 두기 — 실전은 거래소 손절이 남고, 들고 있는 봇은 삭제할 수 없다', async () => {
  const t = await setup();
  await t.tick(100, true);
  await t.m.stop(t.id, 'keep');
  assert.equal(t.bot().status, 'stopped');
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
  await assert.rejects(t.m.remove(t.id), /삭제할 수 없습니다/);
  // 모의 봇은 삭제 가능
  const p = await setup('paper');
  await p.tick(100, true);
  await p.m.remove(p.id);
  assert.equal(p.store.listBots().length, 0);
});

test('켤 때 거래소에 연결할 수 없으면 error 로 두고, 연결되면 이어서 지켜본다', async () => {
  const t = await setup();
  await t.tick(100, true);
  t.m.shutdown();
  t.ex.offline = true;
  const n = t.boot();
  await n.m.resume();
  assert.equal(n.bot().status, 'error');
  assert.ok(n.bot().positions.AAAUSDT, '연결 실패로 기록을 지우면 안 됨');
  t.ex.offline = false;
  await n.m.start(t.id);
  assert.equal(n.bot().status, 'running');
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
});

const PART = { partial: { rr: 1, sellPct: 50, breakeven: true }, takeProfitPct: 20 };
const SELL = (t: { ex: FakeBinance }) => t.ex.orders.filter((o) => o.side === 'SELL' && o.type === 'MARKET');

test('분할 익절: 절반 팔고 남은 수량에 본전 손절을 다시 건다 → 정리하면 거래 1건', async () => {
  const t = await setup('live', PART);
  await t.tick(100, true);
  t.ex.move(105);
  await t.tick(105);
  assert.equal(SELL(t).length, 1);
  const pos = t.bot().positions.AAAUSDT;
  assert.ok(Math.abs(pos.qty - 0.25) < 0.002);
  assert.equal(t.trades().length, 0, '아직 들고 있으므로 거래 기록 없음');
  const [stop] = t.ex.open('STOP_LOSS');
  assert.equal(t.ex.open('STOP_LOSS').length, 1);
  assert.equal(stop.stopPrice, 100);
  assert.ok(Math.abs(stop.qty - pos.qty) < 0.002);
  await t.tick(106); // 다시 닿아도 또 나눠 팔지 않음
  assert.equal(SELL(t).length, 1);
  t.ex.move(100);
  await t.tend();
  assert.deepEqual(t.bot().positions, {});
  const [trade] = t.trades();
  assert.equal(t.trades().length, 1);
  assert.equal(trade.exitReason, 'stopLoss');
  assert.ok(trade.pnl > 0 && trade.partial!.pnl > trade.pnl);
  assert.ok(Math.abs(trade.pnl - (t.ex.usdt - 1000)) < 0.06, `기록 ${trade.pnl} / 실제 ${t.ex.usdt - 1000}`);
});

test('분할 익절: 매도 응답이 끊겨도 두 번 팔지 않고, 서버가 죽었다 켜져도 일부만 판 것으로 되찾는다', async () => {
  const t = await setup('live', PART);
  await t.tick(100, true);
  t.ex.move(105);
  t.ex.faults.push({ match: BUY, kind: 'lost' }, ...Array.from({ length: 3 }, () => ({ match: 'GET /api/v3/order', kind: 'drop' as const })));
  // 취소 확인에도 같은 조회를 쓰므로, 취소가 끝난 뒤부터 끊기게 한다
  const drops = t.ex.faults.splice(1);
  const seen = t.ex.orders.length;
  const going = t.tick(105);
  while (t.ex.orders.length === seen) await sleep(0);
  t.ex.faults.push(...drops);
  await going;
  assert.equal(t.bot().pending!.AAAUSDT?.part, true);
  await t.tick(107);
  assert.equal(SELL(t).length, 1, '결과를 모르는 동안 또 팔면 안 됨');
  t.m.shutdown();
  const n = t.boot();
  await n.m.resume();
  assert.equal(SELL(t).length, 1);
  assert.ok(Math.abs(n.bot().positions.AAAUSDT.qty - 0.25) < 0.002);
  assert.equal(n.bot().positions.AAAUSDT.partialPrice, undefined);
  assert.deepEqual(t.ex.open('STOP_LOSS').map((o) => o.stopPrice), [100]);
});

test('분할 익절: 매도가 거절되면 원래 손절을 전체 수량에 다시 건다', async () => {
  const t = await setup('live', PART);
  await t.tick(100, true);
  t.ex.move(105);
  t.ex.faults.push({ match: BUY, kind: 'reject' });
  await t.tick(105);
  assert.equal(SELL(t).length, 0);
  assert.deepEqual(t.ex.open('STOP_LOSS').map((o) => o.stopPrice), [95]);
  assert.ok(t.ex.open('STOP_LOSS')[0].qty > 0.49);
});

test('분할 익절: 나누면 최소 금액이 안 되면 사지 않고, 산 뒤라면 나누지 않는다. 모의투자도 같은 흐름', async () => {
  const t = await setup('live', { ...PART, partial: { ...PART.partial, sellPct: 5 } }); // 50 USDT 의 5% = 2.5
  await t.tick(100, true);
  assert.equal(t.ex.orders.length, 0);
  assert.match(t.text(), /분할 익절로 나누면 금액이 작아/);

  const u = await setup('live', PART);
  await u.tick(100, true);
  u.bot().strategy.exit.partial!.sellPct = 5;
  u.ex.move(105);
  await u.tick(105);
  assert.equal(SELL(u).length, 0);
  assert.equal(u.ex.open('STOP_LOSS').length, 1);
  assert.match(u.text(), /분할 익절을 건너뜁니다/);

  const p = await setup('paper', PART);
  const start = p.bot().paper!.cash;
  await p.tick(100, true);
  await p.tick(106);
  assert.ok(p.bot().positions.AAAUSDT.partial);
  await p.tick(99);
  const [trade] = p.trades();
  assert.ok(trade.partial);
  assert.ok(Math.abs(p.bot().paper!.cash - start - trade.pnl) < 1e-6);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    failed++;
    console.error(`✗ ${name}\n  ${(e as Error).stack?.split('\n').slice(0, 14).join('\n  ')}`);
  }
}
await sleep(300); // 미뤄 둔 저장이 끝난 뒤 폴더 삭제
cleanups.forEach((f) => f());
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
