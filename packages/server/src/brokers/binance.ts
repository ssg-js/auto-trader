import { config } from '../config';
import { getSymbolRules, roundStep, SignedClient, type MarketOrderResponse } from '../binance/rest';
import type { Broker, Fill, Side } from './types';

/**
 * 실전 브로커. 안전장치:
 *  - LIVE_TRADING_ENABLED=false 면 주문 자체를 거부
 *  - 1회 주문 금액 MAX_ORDER_QUOTE 로 상한
 *  - 매도 수량은 LOT_SIZE 단위로 내림 + 실제 보유 잔고 이내
 *  - 최소 주문금액(NOTIONAL) 미만이면 주문하지 않음
 */
export class BinanceBroker implements Broker {
  readonly kind = 'live' as const;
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
  async open(side: Side, symbol: string, quoteAmount: number, refPrice: number): Promise<Fill> {
    if (side === 'short') throw new Error('실전 숏은 아직 지원하지 않습니다 (현물 계정). 숏 전략은 모의투자로 검증하세요');
    return this.marketBuy(symbol, quoteAmount, refPrice);
  }

  async close(side: Side, symbol: string, qty: number, refPrice: number): Promise<Fill> {
    if (side === 'short') throw new Error('실전 숏은 아직 지원하지 않습니다');
    return this.marketSell(symbol, qty, refPrice);
  }

  private async marketBuy(symbol: string, quoteAmount: number, refPrice: number): Promise<Fill> {
    this.guard();
    await this.ready;
    const rules = await getSymbolRules(symbol, this.client.net);
    const amount = Math.min(quoteAmount, config.live.maxOrderQuote);
    if (amount < rules.minNotional) throw new Error(`주문 금액 ${amount} < 최소 주문금액 ${rules.minNotional}`);
    const res = await this.client.marketOrder(symbol, 'BUY', { quoteOrderQty: amount.toFixed(2) });
    return toFill(res, rules.baseAsset, rules.quoteAsset, refPrice, 'BUY');
  }

  private async marketSell(symbol: string, qty: number, refPrice: number): Promise<Fill> {
    this.guard();
    await this.ready;
    const rules = await getSymbolRules(symbol, this.client.net);
    const bal = await this.client.balances();
    const free = bal[rules.baseAsset]?.free ?? 0;
    const sellQty = roundStep(Math.min(qty, free), rules.stepSize);
    if (sellQty < rules.minQty || sellQty * refPrice < rules.minNotional)
      throw new Error(`매도 수량 ${sellQty} 이 최소 주문 단위 미만입니다 (잔고 ${free})`);
    const res = await this.client.marketOrder(symbol, 'SELL', { quantity: String(sellQty) });
    return toFill(res, rules.baseAsset, rules.quoteAsset, refPrice, 'SELL');
  }
}

function toFill(res: MarketOrderResponse, base: string, quote: string, refPrice: number, side: 'BUY' | 'SELL'): Fill {
  const executed = +res.executedQty;
  const quoteQty = +res.cummulativeQuoteQty;
  const price = executed > 0 ? quoteQty / executed : refPrice;
  let fee = 0;
  let baseFee = 0;
  for (const f of res.fills ?? []) {
    const c = +f.commission;
    if (f.commissionAsset === quote) fee += c;
    else if (f.commissionAsset === base) {
      fee += c * +f.price;
      baseFee += c;
    }
    // BNB 등 다른 자산으로 낸 수수료는 quote 환산 불가 → 0 으로 기록 (TODO: BNB 시세로 환산)
  }
  return {
    price,
    qty: side === 'BUY' ? executed - baseFee : executed,
    quote: quoteQty,
    fee,
    time: res.transactTime,
    orderId: String(res.orderId),
  };
}
