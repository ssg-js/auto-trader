import type { Broker, Fill, Side } from './types';

export interface PaperAccount {
  initialCapital: number;
  cash: number;
  feeRate: number;
  slippagePct: number;
}

/**
 * 가상 자산 브로커 — 실시간 시세로 체결을 시뮬레이션 (백테스트와 같은 수수료/슬리피지/증거금 모델).
 * 숏: 진입 금액을 증거금으로 묶고, 청산 시 증거금 + (진입가 - 청산가) × 수량 을 돌려받는다.
 */
export class PaperBroker implements Broker {
  readonly kind = 'paper' as const;
  constructor(private account: PaperAccount) {}

  async freeQuote() {
    return this.account.cash;
  }

  async open(side: Side, _symbol: string, quoteAmount: number, refPrice: number): Promise<Fill> {
    const d = side === 'short' ? -1 : 1;
    const spend = Math.min(quoteAmount, this.account.cash);
    const price = refPrice * (1 + (d * this.account.slippagePct) / 100);
    const qty = spend / (price * (1 + this.account.feeRate));
    const fee = qty * price * this.account.feeRate;
    this.account.cash -= qty * price + fee;
    return { price, qty, quote: qty * price, fee, time: Date.now(), orderId: `paper-${Date.now()}` };
  }

  async close(side: Side, _symbol: string, qty: number, refPrice: number, entryPrice: number): Promise<Fill> {
    const d = side === 'short' ? -1 : 1;
    const price = refPrice * (1 - (d * this.account.slippagePct) / 100);
    const fee = qty * price * this.account.feeRate;
    this.account.cash += qty * entryPrice + d * qty * (price - entryPrice) - fee;
    return { price, qty, quote: qty * price, fee, time: Date.now(), orderId: `paper-${Date.now()}` };
  }
}
