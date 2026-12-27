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

/** 거래소에 걸어 둔 손절(·익절) 주문. 서버가 꺼져 있어도 거래소가 실행한다 */
export interface Guard {
  stopId: string;
  takeId?: string;
  stop: number;
  take?: number;
  stopReason: 'stopLoss' | 'trailingStop';
  /** 주문을 보낸 시각 */
  at: number;
  /** 거래소가 받았다고 확인됨 */
  placed: boolean;
}

/** open: 걸려 있음 · filled: 체결됨 · none: 없거나 취소됨 */
export type GuardState = { state: 'open' } | { state: 'none' } | { state: 'filled'; fill: Fill; reason: 'stopLoss' | 'trailingStop' | 'takeProfit' };

/** 주문을 보냈는데 들어갔는지 확인하지 못함. 다시 보내면 두 번 살 수 있으므로 나중에 같은 번호로 조회해야 한다 */
export class OrderUnknownError extends Error {}

/** 실전 전용 기능 (모의투자는 서버가 직접 지켜보므로 필요 없음) */
export interface LiveOps {
  /** 보낸 지 이만큼 지난 주문이 조회되지 않으면 안 들어간 것으로 확정 (거래소는 5초 넘은 요청을 거부함) */
  readonly settleMs: number;
  /** 주문 번호로 체결 결과 조회. 없거나 체결이 0 이면 null */
  lookup(symbol: string, id: string): Promise<Fill | null>;
  /** 진입 전에 손절 주문을 걸 수 있는 종목·금액인지 확인. 안 되면 이유 */
  /** share: 산 수량 중 이 비율만 남아도 손절을 걸 수 있어야 함 (분할 익절) */
  guardProblem(symbol: string, quote: number, price: number, stop: number | undefined, take: number | undefined, share?: number): Promise<string | null>;
  placeGuard(symbol: string, qty: number, g: Guard): Promise<void>;
  guardState(symbol: string, g: Guard): Promise<GuardState>;
  /** 취소하고 최종 상태를 돌려줌 (취소 직전에 체결됐으면 filled) */
  releaseGuard(symbol: string, g: Guard): Promise<GuardState>;
  /** 거래소에 실제로 있는 코인 수량 (주문에 묶인 것 포함) */
  holding(symbol: string): Promise<{ qty: number; minNotional: number }>;
}

export interface Broker {
  readonly kind: 'paper' | 'live';
  readonly live?: LiveOps;
  /** 진입 금액 계산용: 사용 가능한 quote(USDT) */
  freeQuote(): Promise<number>;
  /** 포지션 열기 — 롱: 매수, 숏: 공매도 */
  open(side: Side, symbol: string, quoteAmount: number, refPrice: number, id: string): Promise<Fill>;
  /** 포지션 닫기 — 롱: 매도, 숏: 환매수. entryPrice 는 숏 증거금 정산용 */
  close(side: Side, symbol: string, qty: number, refPrice: number, entryPrice: number, id: string): Promise<Fill>;
}
