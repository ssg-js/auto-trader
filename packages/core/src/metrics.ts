import { TIMEFRAME_MS, type Candle, type EquityPoint, type Timeframe, type Trade } from './types';

export interface Metrics {
  initialCapital: number;
  finalEquity: number;
  totalReturnPct: number;
  /** 같은 기간 단순 보유(Buy & Hold) 수익률 — 전략이 의미 있는지 비교 기준 */
  buyAndHoldPct: number;
  maxDrawdownPct: number;
  tradeCount: number;
  winRatePct: number;
  profitFactor: number;
  avgTradePct: number;
  avgBarsHeld: number;
  totalFees: number;
  /** 연율화 샤프 (무위험수익률 0 가정) */
  sharpe: number;
}

export function computeMetrics(
  trades: Trade[],
  equity: EquityPoint[],
  initialCapital: number,
  candles: Candle[],
  timeframe: Timeframe,
): Metrics {
  const finalEquity = equity.length ? equity[equity.length - 1].equity : initialCapital;

  let peak = initialCapital;
  let mdd = 0;
  for (const p of equity) {
    peak = Math.max(peak, p.equity);
    mdd = Math.max(mdd, (peak - p.equity) / peak);
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = trades.filter((t) => t.pnl <= 0).reduce((s, t) => s - t.pnl, 0);

  const rets: number[] = [];
  for (let i = 1; i < equity.length; i++) rets.push(equity[i].equity / equity[i - 1].equity - 1);
  const mean = rets.reduce((s, r) => s + r, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length || 1));
  const barsPerYear = (365 * 86_400_000) / TIMEFRAME_MS[timeframe];

  const first = candles[0]?.open;
  const last = candles[candles.length - 1]?.close;

  return {
    initialCapital,
    finalEquity,
    totalReturnPct: (finalEquity / initialCapital - 1) * 100,
    buyAndHoldPct: first && last ? (last / first - 1) * 100 : 0,
    maxDrawdownPct: mdd * 100,
    tradeCount: trades.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    avgTradePct: trades.length ? trades.reduce((s, t) => s + t.pnlPct, 0) / trades.length : 0,
    avgBarsHeld: trades.length ? trades.reduce((s, t) => s + t.barsHeld, 0) / trades.length : 0,
    totalFees: trades.reduce((s, t) => s + t.fees, 0),
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(barsPerYear) : 0,
  };
}

export interface SymbolTrades {
  symbol: string;
  trades: number;
  wins: number;
  pnl: number;
}

/** 거래 기록을 종목별로 합침 (봇 화면의 종목별 성적) */
export function summarizeBySymbol(trades: Trade[]): SymbolTrades[] {
  const by = new Map<string, SymbolTrades>();
  for (const t of trades) {
    const r = by.get(t.symbol) ?? { symbol: t.symbol, trades: 0, wins: 0, pnl: 0 };
    r.trades++;
    if (t.pnl > 0) r.wins++;
    r.pnl += t.pnl;
    by.set(t.symbol, r);
  }
  return [...by.values()];
}
