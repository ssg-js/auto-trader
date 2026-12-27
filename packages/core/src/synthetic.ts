import { TIMEFRAME_MS, type Candle, type Timeframe } from './types';

/** 결정적(seed) 랜덤 워크 캔들 — 테스트 및 거래소 연결 없이 UI 데모용 */
export function syntheticCandles(count: number, timeframe: Timeframe = '1h', seed = 42, start = 30_000): Candle[] {
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const step = TIMEFRAME_MS[timeframe];
  const t0 = Math.floor(Date.now() / step) * step - count * step;
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < count; i++) {
    const drift = Math.sin(i / 120) * 0.0015; // 완만한 추세 사이클
    const open = price;
    const close = open * (1 + drift + (rand() - 0.5) * 0.02);
    const high = Math.max(open, close) * (1 + rand() * 0.006);
    const low = Math.min(open, close) * (1 - rand() * 0.006);
    const volume = 50 + rand() * 150;
    // 오른 봉일수록 사는 쪽이 많게 (난수를 더 뽑지 않아 가격 모양은 그대로)
    const takerBuy = volume * Math.min(0.95, Math.max(0.05, 0.5 + (close / open - 1) * 20));
    out.push({ openTime: t0 + i * step, open, high, low, close, volume, closeTime: t0 + (i + 1) * step - 1, takerBuy });
    price = close;
  }
  return out;
}
