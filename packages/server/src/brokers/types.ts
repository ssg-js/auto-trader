/**
 * 브로커 = "주문을 어디로 보내느냐"만 다른 부분.
 * 전략 판단 로직(core)은 동일하고, 모의(PaperBroker)와 실전(BinanceBroker)만 갈아끼운다.
 */
export type Side = 'long' | 'short';

export interface Fill {
  price: number; // 평균 체결가
  qty: number; // 실제 체결된 base 수량 (수수료 반영)
  quote: number; // 체결 금액 (quote)
  fee: number; // quote 환산 수수료
  time: number;
  orderId?: string;
}

export interface Broker {
  readonly kind: 'paper' | 'live';
  /** 진입 금액 계산용: 사용 가능한 quote(USDT) */
  freeQuote(): Promise<number>;
  /** 포지션 열기 — 롱: 매수, 숏: 공매도 */
  open(side: Side, symbol: string, quoteAmount: number, refPrice: number): Promise<Fill>;
  /** 포지션 닫기 — 롱: 매도, 숏: 환매수. entryPrice 는 숏 증거금 정산용 */
  close(side: Side, symbol: string, qty: number, refPrice: number, entryPrice: number): Promise<Fill>;
}
