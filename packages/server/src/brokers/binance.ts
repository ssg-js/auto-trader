import { config } from '../config';
import { BinanceError, getSymbolRules, roundStep, SignedClient, stepText, type MarketOrderResponse, type OrderInfo, type SymbolRules } from '../binance/rest';
import { OrderUnknownError, type Broker, type Fill, type Guard, type GuardState, type LiveOps, type Side } from './types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ACTIVE = new Set(['NEW', 'PENDING_NEW', 'PARTIALLY_FILLED', 'PENDING_CANCEL']);

/**
 * 실전 브로커. 안전장치:
 *  - LIVE_TRADING_ENABLED=false 면 주문 자체를 거부
 *  - 1회 주문 금액 MAX_ORDER_QUOTE 로 상한
 *  - 매도 수량은 LOT_SIZE 단위로 내림 + 실제 보유 잔고 이내
 *  - 최소 주문금액(NOTIONAL) 미만이면 주문하지 않음
 *  - 주문은 한 번만 보냄. 응답을 못 받으면 다시 보내지 않고 주문 번호로 조회 (두 번 사는 것 방지)
 *  - 매수 뒤 손절·익절을 거래소에 걸어 둠 (서버가 꺼져도 손절)
 */
export class BinanceBroker implements Broker, LiveOps {
  /** 응답을 못 받은 주문을 조회하는 간격. 합이 5초(요청 유효 시간)를 넘어야 '안 들어감'을 확정할 수 있음 */
  static waits = [500, 1500, 5000];

  readonly kind = 'live' as const;
  readonly live: LiveOps = this;
  readonly settleMs = BinanceBroker.waits.reduce((a, b) => a + b, 0);
  private client = SignedClient.fromEnv();
  private ready: Promise<void>;

  constructor() {
    this.ready = this.client.syncTime();
  }

  private guard() {
    if (!config.live.enabled) throw new Error('실전 매매가 비활성화되어 있습니다 (LIVE_TRADING_ENABLED=false)');
  }

  async freeQuote() {
    await this.ready;
    const b = await this.client.balances();
    return b.USDT?.free ?? 0;
  }

  /** 현물 계정이라 숏(공매도)은 불가 — 선물 브로커 추가 전까지 차단 */
  async open(side: Side, symbol: string, quoteAmount: number, refPrice: number, id: string): Promise<Fill> {
    if (side === 'short') throw new Error('실전 숏은 아직 지원하지 않습니다 (현물 계정). 숏 전략은 모의투자로 검증하세요');
    return this.marketBuy(symbol, quoteAmount, id);
  }

  async close(side: Side, symbol: string, qty: number, refPrice: number, _entryPrice: number, id: string): Promise<Fill> {
    if (side === 'short') throw new Error('실전 숏은 아직 지원하지 않습니다');
    return this.marketSell(symbol, qty, refPrice, id);
  }

  private async marketBuy(symbol: string, quoteAmount: number, id: string): Promise<Fill> {
    this.guard();
    await this.ready;
    const rules = await getSymbolRules(symbol, this.client.net);
    const amount = Math.min(quoteAmount, config.live.maxOrderQuote);
    if (amount < rules.minNotional) throw new Error(`주문 금액 ${amount} < 최소 주문금액 ${rules.minNotional}`);
    return this.sendOnce(rules, id, 'BUY', () => this.client.marketOrder(symbol, 'BUY', { quoteOrderQty: amount.toFixed(2) }, id));
  }

  private async marketSell(symbol: string, qty: number, refPrice: number, id: string): Promise<Fill> {
    this.guard();
    await this.ready;
    const rules = await getSymbolRules(symbol, this.client.net);
    const bal = await this.client.balances();
    const free = bal[rules.baseAsset]?.free ?? 0;
    const sellQty = roundStep(Math.min(qty, free), rules.stepSize);
    if (sellQty < rules.minQty || sellQty * refPrice < rules.minNotional)
      throw new Error(`매도 수량 ${sellQty} 이 최소 주문 단위 미만입니다 (잔고 ${free})`);
    return this.sendOnce(rules, id, 'SELL', () => this.client.marketOrder(symbol, 'SELL', { quantity: stepText(sellQty, rules.stepSize) }, id));
  }

  /** 주문을 딱 한 번 보낸다. 결과를 모르면 같은 번호로 조회해서 확정 */
  private async sendOnce(rules: SymbolRules, id: string, side: 'BUY' | 'SELL', send: () => Promise<MarketOrderResponse>): Promise<Fill> {
    let fill: Fill | null;
    try {
      const res = await send();
      fill = +res.executedQty > 0 ? toFill(res, res.fills ?? [], res.transactTime, rules, side) : null;
    } catch (err) {
      if (!(err instanceof BinanceError) || !err.uncertain) throw err;
      fill = await this.findSent(rules.symbol, id, err);
      if (!fill) throw new Error(`주문이 거래소에 들어가지 않았습니다 (${err.message})`);
    }
    if (!fill) throw new Error('주문이 체결되지 않았습니다 (호가 부족)');
    return fill;
  }

  private async findSent(symbol: string, id: string, cause: Error): Promise<Fill | null> {
    let reachable = false;
    for (const ms of BinanceBroker.waits) {
      await sleep(ms);
      reachable = false;
      try {
        const o = await this.client.order(symbol, id);
        reachable = true;
        if (o && !ACTIVE.has(o.status)) return +o.executedQty > 0 ? await this.fillOf(symbol, o) : null;
        if (o) reachable = false; // 아직 체결 중
      } catch {
        /* 다음 차례에 다시 조회 */
      }
    }
    if (reachable) return null;
    throw new OrderUnknownError(`주문 결과를 확인하지 못했습니다 (${cause.message}). 다시 보내지 않고 계속 확인합니다`);
  }

  private async fillOf(symbol: string, o: OrderInfo): Promise<Fill> {
    const rules = await getSymbolRules(symbol, this.client.net);
    const trades = await this.client.fillsOf(symbol, o.orderId);
    return toFill(o, trades, o.updateTime, rules, (trades as { isBuyer?: boolean }[])[0]?.isBuyer ? 'BUY' : 'SELL');
  }

  // ───────── 실전 전용 (LiveOps) ─────────

  async lookup(symbol: string, id: string): Promise<Fill | null> {
    await this.ready;
    const o = await this.client.order(symbol, id);
    if (o && ACTIVE.has(o.status)) throw new OrderUnknownError('아직 체결 중인 주문입니다');
    return o && +o.executedQty > 0 ? this.fillOf(symbol, o) : null;
  }

  async guardProblem(symbol: string, quote: number, price: number, stop: number | undefined, take: number | undefined, share = 1) {
    const rules = await getSymbolRules(symbol, this.client.net);
    if (stop === undefined) return '손절가가 없습니다';
    if (!rules.orderTypes.includes('STOP_LOSS') || (take !== undefined && (!rules.ocoAllowed || !rules.orderTypes.includes('TAKE_PROFIT'))))
      return '거래소가 이 종목의 손절 예약 주문을 지원하지 않습니다';
    const spend = Math.min(quote, config.live.maxOrderQuote);
    const atStop = roundStep((spend / price) * 0.998 * share, rules.stepSize) * stop; // 수수료·단위 맞춤으로 줄어드는 만큼 여유
    if (atStop < rules.minNotional * 1.02) return `${share < 1 ? '분할 익절로 나누면 ' : ''}금액이 작아 손절 주문을 걸 수 없습니다 (손절가 기준 ${atStop.toFixed(2)} < 최소 ${rules.minNotional} USDT)`;
    return null;
  }

  async placeGuard(symbol: string, qty: number, g: Guard) {
    this.guard();
    await this.ready;
    const rules = await getSymbolRules(symbol, this.client.net);
    const free = (await this.client.balances())[rules.baseAsset]?.free ?? 0;
    const amount = roundStep(Math.min(qty, free), rules.stepSize);
    if (amount < rules.minQty) throw new Error(`걸어 둘 수량이 없습니다 (잔고 ${free})`);
    await this.client.placeStop(
      symbol,
      stepText(amount, rules.stepSize),
      { id: g.stopId, price: stepText(g.stop, rules.tickSize) },
      g.takeId && g.take !== undefined ? { id: g.takeId, price: stepText(g.take, rules.tickSize) } : undefined,
    );
  }

  async guardState(symbol: string, g: Guard): Promise<GuardState> {
    await this.ready;
    const legs = [{ id: g.stopId, reason: g.stopReason }, ...(g.takeId ? [{ id: g.takeId, reason: 'takeProfit' as const }] : [])];
    let active = false;
    for (const leg of legs) {
      const o = await this.client.order(symbol, leg.id);
      if (!o) continue;
      if (ACTIVE.has(o.status)) active = true;
      else if (+o.executedQty > 0) return { state: 'filled', fill: await this.fillOf(symbol, o), reason: leg.reason };
    }
    return { state: active ? 'open' : 'none' };
  }

  async releaseGuard(symbol: string, g: Guard): Promise<GuardState> {
    await this.ready;
    let failure = '';
    try {
      await this.client.cancel(symbol, g.stopId);
    } catch (err) {
      failure = (err as Error).message; // 이미 체결됐거나 응답을 못 받음 → 아래에서 실제 상태로 판단
    }
    for (let i = 0; i < 5; i++) {
      const s = await this.guardState(symbol, g);
      if (s.state !== 'open') return s;
      await sleep(BinanceBroker.waits[0]);
    }
    throw new Error(`거래소에 걸어 둔 손절 주문을 취소하지 못했습니다 ${failure}`);
  }

  async holding(symbol: string) {
    await this.ready;
    const rules = await getSymbolRules(symbol, this.client.net);
    const b = (await this.client.balances())[rules.baseAsset];
    return { qty: (b?.free ?? 0) + (b?.locked ?? 0), minNotional: rules.minNotional };
  }
}

function toFill(
  res: { orderId: number; executedQty: string; cummulativeQuoteQty: string },
  fills: MarketOrderResponse['fills'],
  time: number,
  rules: SymbolRules,
  side: 'BUY' | 'SELL',
): Fill {
  const executed = +res.executedQty;
  const quoteQty = +res.cummulativeQuoteQty;
  let fee = 0;
  let baseFee = 0;
  for (const f of fills) {
    const c = +f.commission;
    if (f.commissionAsset === rules.quoteAsset) fee += c;
    else if (f.commissionAsset === rules.baseAsset) {
      fee += c * +f.price;
      baseFee += c;
    }
    // BNB 등 다른 자산으로 낸 수수료는 quote 환산 불가 → 0 으로 기록 (TODO: BNB 시세로 환산)
  }
  return {
    price: quoteQty / executed,
    qty: side === 'BUY' ? executed - baseFee : executed,
    quote: quoteQty,
    fee,
    time,
    orderId: String(res.orderId),
  };
}
