/** 테스트용 가짜 Binance — 실제 네트워크로 나가지 않고 주문·잔고·예약 주문(OCO)을 흉내 낸다 */
interface Order {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  side: string;
  type: string;
  status: string;
  qty: number;
  stopPrice: number;
  executedQty: string;
  cummulativeQuoteQty: string;
  updateTime: number;
  list?: number;
}

const FEE = 0.001;

export class FakeBinance {
  price = 100;
  usdt = 1000;
  coin = { free: 0, locked: 0 };
  orders: Order[] = [];
  /** 다음 요청을 어떻게 망가뜨릴지: lost = 처리하고 응답만 끊김, drop = 도착 전에 끊김, reject = 거절 */
  faults: { match: string; kind: 'lost' | 'drop' | 'reject' | 'badjson' }[] = [];
  /** 켜면 모든 요청이 끊김 */
  offline = false;
  calls: string[] = [];
  private seq = 0;

  install() {
    globalThis.fetch = ((url: string, init?: RequestInit) => this.handle(String(url), init?.method ?? 'GET')) as typeof fetch;
  }

  count(match: string) {
    return this.calls.filter((c) => c.startsWith(match)).length;
  }
  open(type?: string) {
    return this.orders.filter((o) => o.status === 'NEW' && (!type || o.type === type));
  }

  /** 가격을 움직이고, 닿은 예약 주문을 체결 */
  move(price: number, fillRatio = 1) {
    this.price = price;
    for (const o of this.open()) {
      if (o.status !== 'NEW') continue; // 짝이 먼저 체결돼 취소됨
      if (o.type === 'STOP_LOSS' ? price > o.stopPrice : price < o.stopPrice) continue;
      this.release(o);
      const qty = o.qty * fillRatio;
      this.fill(o, qty, fillRatio < 1 ? 'EXPIRED' : 'FILLED');
    }
  }
  /** 사용자가 거래소 앱에서 직접 취소한 상황 */
  cancelAll() {
    for (const o of this.open()) if (o.status === 'NEW') this.release(o, 'CANCELED');
  }

  private release(o: Order, status = 'EXPIRED') {
    this.coin.free += o.qty;
    this.coin.locked -= o.qty;
    for (const x of this.orders) if (x === o || (o.list && x.list === o.list)) x.status = status;
  }
  private fill(o: Order, qty: number, status = 'FILLED') {
    const quote = qty * this.price;
    if (o.side === 'BUY') {
      this.usdt -= quote;
      this.coin.free += qty * (1 - FEE);
    } else {
      this.coin.free -= qty;
      this.usdt += quote * (1 - FEE);
    }
    Object.assign(o, { status, executedQty: String(qty), cummulativeQuoteQty: String(quote), updateTime: Date.now() });
  }
  private trades(o: Order) {
    const buy = o.side === 'BUY';
    const qty = +o.executedQty;
    return qty ? [{ price: String(+o.cummulativeQuoteQty / qty), qty: o.executedQty, commission: String(buy ? qty * FEE : +o.cummulativeQuoteQty * FEE), commissionAsset: buy ? 'AAA' : 'USDT', isBuyer: buy }] : [];
  }
  private add(q: URLSearchParams, type: string, id: string, qty: number, stopPrice = 0, list?: number) {
    const o: Order = { symbol: q.get('symbol')!, orderId: ++this.seq, clientOrderId: id, side: q.get('side')!, type, status: 'NEW', qty, stopPrice, executedQty: '0', cummulativeQuoteQty: '0', updateTime: Date.now(), list };
    this.orders.push(o);
    return o;
  }

  private async handle(url: string, method: string): Promise<Response> {
    const u = new URL(url);
    const key = `${method} ${u.pathname}`;
    this.calls.push(key);
    const i = this.faults.findIndex((f) => key === f.match);
    const fault = i >= 0 ? this.faults.splice(i, 1)[0].kind : undefined;
    if (this.offline || fault === 'drop') throw new TypeError('fetch failed');
    if (fault === 'reject') return this.json({ code: -2010, msg: 'Account has insufficient balance for requested action.' }, 400);
    const [body, status] = this.route(key, u.searchParams);
    if (fault === 'lost') throw new TypeError('socket hang up');
    if (fault === 'badjson') return new Response('<html>502</html>', { status: 200 });
    return this.json(body, status);
  }
  private json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status });
  }

  private route(key: string, q: URLSearchParams): [unknown, number?] {
    const bad = (code: number, msg: string): [unknown, number] => [{ code, msg }, 400];
    const find = () => [...this.orders].reverse().find((o) => o.clientOrderId === q.get('origClientOrderId'));
    const lock = (qty: number) => {
      this.coin.free -= qty;
      this.coin.locked += qty;
    };
    switch (key) {
      case 'GET /api/v3/time':
        return [{ serverTime: Date.now() }];
      case 'GET /api/v3/exchangeInfo':
        return [
          {
            symbols: [
              {
                symbol: 'AAAUSDT',
                status: 'TRADING',
                baseAsset: 'AAA',
                quoteAsset: 'USDT',
                isSpotTradingAllowed: true,
                ocoAllowed: true,
                orderTypes: ['MARKET', 'STOP_LOSS', 'TAKE_PROFIT'],
                filters: [
                  { filterType: 'PRICE_FILTER', tickSize: '0.01000000' },
                  { filterType: 'LOT_SIZE', stepSize: '0.00100000', minQty: '0.00100000' },
                  { filterType: 'NOTIONAL', minNotional: '5.00000000' },
                ],
              },
            ],
          },
        ];
      case 'GET /api/v3/ticker/24hr':
        return [[{ symbol: 'AAAUSDT', quoteVolume: '1000000000' }]];
      case 'GET /api/v3/klines': {
        const step = 60_000;
        const now = Math.floor(Date.now() / step) * step;
        return [Array.from({ length: 501 }, (_, k) => [now - (501 - k) * step, '100', '100', '100', '100', '10', now - (500 - k) * step - 1, '0', 0, '0', '0', '0'])];
      }
      case 'GET /api/v3/account':
        return [{ balances: [{ asset: 'USDT', free: String(this.usdt), locked: '0' }, { asset: 'AAA', free: String(this.coin.free), locked: String(this.coin.locked) }] }];
      case 'GET /api/v3/order': {
        const o = find();
        return o ? [o] : bad(-2013, 'Order does not exist.');
      }
      case 'GET /api/v3/myTrades':
        return [this.trades(this.orders.find((o) => o.orderId === Number(q.get('orderId')))!)];
      case 'POST /api/v3/order': {
        const id = q.get('newClientOrderId')!;
        const type = q.get('type')!;
        const qty = q.get('quantity') ? +q.get('quantity')! : +q.get('quoteOrderQty')! / this.price;
        if (q.get('side') === 'SELL' && qty > this.coin.free + 1e-9) return bad(-2010, 'Account has insufficient balance for requested action.');
        if (type === 'STOP_LOSS') {
          if (+q.get('stopPrice')! >= this.price) return bad(-2010, 'Stop price would trigger immediately.');
          lock(qty);
          return [this.add(q, type, id, qty, +q.get('stopPrice')!)];
        }
        const o = this.add(q, type, id, qty);
        this.fill(o, qty);
        return [{ ...o, transactTime: Date.now(), fills: this.trades(o) }];
      }
      case 'POST /api/v3/orderList/oco': {
        const qty = +q.get('quantity')!;
        if (qty > this.coin.free + 1e-9) return bad(-2010, 'Account has insufficient balance for requested action.');
        if (+q.get('belowStopPrice')! >= this.price || +q.get('aboveStopPrice')! <= this.price) return bad(-2010, 'The relationship of the prices for the orders is not correct.');
        const list = ++this.seq;
        lock(qty);
        this.add(q, 'TAKE_PROFIT', q.get('aboveClientOrderId')!, qty, +q.get('aboveStopPrice')!, list);
        this.add(q, 'STOP_LOSS', q.get('belowClientOrderId')!, qty, +q.get('belowStopPrice')!, list);
        return [{ orderListId: list }];
      }
      case 'DELETE /api/v3/order': {
        const o = find();
        if (!o || o.status !== 'NEW') return bad(-2011, 'Unknown order sent.');
        this.release(o, 'CANCELED');
        return [o];
      }
    }
    throw new Error(`가짜 거래소에 없는 요청: ${key}`);
  }
}
