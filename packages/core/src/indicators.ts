import type { Candle, IndicatorRef, IndicatorType, PriceField } from './types';

/**
 * 지표 카탈로그 — UI 의 블록 팔레트와 엔진이 같은 정의를 쓴다.
 * 새 지표를 추가하려면: 여기 메타데이터 + compute 함수만 추가하면 됨.
 */
export interface IndicatorParamDef {
  key: string;
  label: string;
  default: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface IndicatorDef {
  type: IndicatorType;
  label: string;
  description: string;
  params: IndicatorParamDef[];
  outputs: string[]; // 첫 번째가 기본 출력
  usesSource: boolean;
  /** 가격과 같은 축(true) / 오실레이터(false) — 차트 표시용 */
  overlay: boolean;
}

export const INDICATORS: Record<IndicatorType, IndicatorDef> = {
  SMA: {
    type: 'SMA',
    label: '단순이동평균 (SMA)',
    description: 'n 기간 단순 평균',
    params: [{ key: 'period', label: '기간', default: 20, min: 1, max: 500 }],
    outputs: ['value'],
    usesSource: true,
    overlay: true,
  },
  EMA: {
    type: 'EMA',
    label: '지수이동평균 (EMA)',
    description: '최근 값에 가중치를 둔 이동평균',
    params: [{ key: 'period', label: '기간', default: 20, min: 1, max: 500 }],
    outputs: ['value'],
    usesSource: true,
    overlay: true,
  },
  RSI: {
    type: 'RSI',
    label: 'RSI',
    description: '상대강도지수 (0~100, Wilder)',
    params: [{ key: 'period', label: '기간', default: 14, min: 2, max: 100 }],
    outputs: ['value'],
    usesSource: true,
    overlay: false,
  },
  MACD: {
    type: 'MACD',
    label: 'MACD',
    description: '이동평균 수렴·확산',
    params: [
      { key: 'fast', label: '단기', default: 12, min: 1 },
      { key: 'slow', label: '장기', default: 26, min: 1 },
      { key: 'signal', label: '시그널', default: 9, min: 1 },
    ],
    outputs: ['macd', 'signal', 'histogram'],
    usesSource: true,
    overlay: false,
  },
  BB: {
    type: 'BB',
    label: '볼린저 밴드',
    description: '이동평균 ± k·표준편차',
    params: [
      { key: 'period', label: '기간', default: 20, min: 2 },
      { key: 'stdDev', label: '표준편차 배수', default: 2, min: 0.1, step: 0.1 },
    ],
    outputs: ['middle', 'upper', 'lower'],
    usesSource: true,
    overlay: true,
  },
  ATR: {
    type: 'ATR',
    label: 'ATR',
    description: '평균 실제 변동폭 (Wilder)',
    params: [{ key: 'period', label: '기간', default: 14, min: 1 }],
    outputs: ['value'],
    usesSource: false,
    overlay: false,
  },
  STOCH: {
    type: 'STOCH',
    label: '스토캐스틱',
    description: '%K / %D (0~100)',
    params: [
      { key: 'kPeriod', label: '%K 기간', default: 14, min: 1 },
      { key: 'kSmooth', label: '%K 평활', default: 3, min: 1 },
      { key: 'dPeriod', label: '%D 기간', default: 3, min: 1 },
    ],
    outputs: ['k', 'd'],
    usesSource: false,
    overlay: false,
  },
  HIGHEST: {
    type: 'HIGHEST',
    label: '최고값 (n봉)',
    description: '최근 n 봉 중 가장 높은 값 (기본: 고가) — 쌍봉 꼭대기, 숏 손절 위치 등',
    params: [{ key: 'period', label: '기간', default: 2, min: 1, max: 500 }],
    outputs: ['value'],
    usesSource: true,
    overlay: true,
  },
  LOWEST: {
    type: 'LOWEST',
    label: '최저값 (n봉)',
    description: '최근 n 봉 중 가장 낮은 값 (기본: 저가) — 쌍바닥 바닥, 롱 손절 위치 등',
    params: [{ key: 'period', label: '기간', default: 2, min: 1, max: 500 }],
    outputs: ['value'],
    usesSource: true,
    overlay: true,
  },
  VOLUME_SMA: {
    type: 'VOLUME_SMA',
    label: '거래량 이동평균',
    description: '거래량의 n 기간 평균',
    params: [{ key: 'period', label: '기간', default: 20, min: 1 }],
    outputs: ['value'],
    usesSource: false,
    overlay: false,
  },
  DAY_CHANGE: {
    type: 'DAY_CHANGE',
    label: '당일 등락률 %',
    description: '오늘 첫 봉 시가 대비 지금 종가의 등락률(%). 하루는 UTC 0시(한국 오전 9시)에 시작 — Binance 일봉과 같은 기준',
    params: [],
    outputs: ['value'],
    usesSource: false,
    overlay: false,
  },
  RVOL: {
    type: 'RVOL',
    label: '상대 거래량 (배)',
    description: '오늘 지금까지 거래량 ÷ 지난 n일 같은 시각까지 거래량의 평균. 5 = 평소의 5배',
    params: [{ key: 'days', label: '비교 일수', default: 10, min: 1, max: 60 }],
    outputs: ['value'],
    usesSource: false,
    overlay: false,
  },
  VWAP: {
    type: 'VWAP',
    label: 'VWAP (당일 평균 체결가)',
    description: '오늘 거래된 가격을 거래량으로 가중한 평균. 매일 UTC 0시(한국 오전 9시)에 새로 시작. 일봉에서는 의미가 없음',
    params: [],
    outputs: ['value'],
    usesSource: false,
    overlay: true,
  },
  TAKER_BUY: {
    type: 'TAKER_BUY',
    label: '공격적 매수 비율 %',
    description: '최근 n봉 거래량 중 시장가로 산 거래량의 비율(0~100). 50보다 크면 사는 쪽이 더 급함',
    params: [{ key: 'period', label: '기간', default: 1, min: 1, max: 500 }],
    outputs: ['value'],
    usesSource: false,
    overlay: false,
  },
};

const DEFAULT_SOURCE: Partial<Record<IndicatorType, PriceField>> = { HIGHEST: 'high', LOWEST: 'low' };

export function defaultIndicatorRef(type: IndicatorType): IndicatorRef {
  const def = INDICATORS[type];
  return {
    type,
    params: Object.fromEntries(def.params.map((p) => [p.key, p.default])),
    output: def.outputs[0],
    ...(def.usesSource ? { source: DEFAULT_SOURCE[type] ?? ('close' as PriceField) } : {}),
  };
}

export function indicatorKey(ref: IndicatorRef): string {
  const params = Object.keys(ref.params)
    .sort()
    .map((k) => `${k}=${ref.params[k]}`)
    .join(',');
  return `${ref.type}(${params})${ref.source ? `@${ref.source}` : ''}`;
}

export function describeIndicator(ref: IndicatorRef): string {
  const def = INDICATORS[ref.type];
  if (ref.type === 'DAY_CHANGE') return '당일등락%';
  if (ref.type === 'RVOL') return `상대거래량(${ref.params.days ?? 10}일)`;
  if (ref.type === 'VWAP') return 'VWAP';
  if (ref.type === 'TAKER_BUY') return `공격적매수%(${ref.params.period ?? 1})`;
  const p = def.params.map((d) => ref.params[d.key] ?? d.default).join(',');
  const out = def.outputs.length > 1 ? `.${ref.output ?? def.outputs[0]}` : '';
  return `${ref.type}(${p})${out}`;
}

// ───────────────────────── 계산 함수 (NaN = 워밍업 구간) ─────────────────────────

type Series = number[];

export function sma(values: Series, period: number): Series {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: Series, period: number): Series {
  const out = new Array(values.length).fill(NaN);
  const k = 2 / (period + 1);
  let prev = NaN;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isNaN(v)) continue;
    if (Number.isNaN(prev)) {
      seedSum += v;
      seedCount++;
      if (seedCount === period) {
        prev = seedSum / period; // SMA 로 시드
        out[i] = prev;
      }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder 평활 (RMA) */
function rma(values: Series, period: number): Series {
  const out = new Array(values.length).fill(NaN);
  let prev = NaN;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isNaN(v)) continue;
    if (Number.isNaN(prev)) {
      seedSum += v;
      seedCount++;
      if (seedCount === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
      continue;
    }
    prev = (prev * (period - 1) + v) / period;
    out[i] = prev;
  }
  return out;
}

export function rsi(values: Series, period: number): Series {
  const gains: Series = [NaN];
  const losses: Series = [NaN];
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gains.push(Math.max(d, 0));
    losses.push(Math.max(-d, 0));
  }
  const ag = rma(gains, period);
  const al = rma(losses, period);
  return ag.map((g, i) => {
    const l = al[i];
    if (Number.isNaN(g) || Number.isNaN(l)) return NaN;
    if (l === 0) return g === 0 ? 50 : 100;
    return 100 - 100 / (1 + g / l);
  });
}

export function macd(values: Series, fast: number, slow: number, signal: number) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line = f.map((v, i) => v - s[i]);
  const sig = ema(line, signal);
  const hist = line.map((v, i) => v - sig[i]);
  return { macd: line, signal: sig, histogram: hist };
}

export function bollinger(values: Series, period: number, stdDev: number) {
  const mid = sma(values, period);
  const upper = new Array(values.length).fill(NaN);
  const lower = new Array(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - mid[i]) ** 2;
    const sd = Math.sqrt(sq / period);
    upper[i] = mid[i] + stdDev * sd;
    lower[i] = mid[i] - stdDev * sd;
  }
  return { middle: mid, upper, lower };
}

export function rolling(values: Series, period: number, pick: 'max' | 'min'): Series {
  const out = new Array(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let v = values[i];
    for (let j = i - period + 1; j < i; j++) v = pick === 'max' ? Math.max(v, values[j]) : Math.min(v, values[j]);
    out[i] = v;
  }
  return out;
}

export function atr(candles: Candle[], period: number): Series {
  const tr = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const pc = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  });
  return rma(tr, period);
}

export function stochastic(candles: Candle[], kPeriod: number, kSmooth: number, dPeriod: number) {
  const raw = new Array(candles.length).fill(NaN);
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      hh = Math.max(hh, candles[j].high);
      ll = Math.min(ll, candles[j].low);
    }
    raw[i] = hh === ll ? 50 : ((candles[i].close - ll) / (hh - ll)) * 100;
  }
  const k = smaSkipNaN(raw, kSmooth);
  const d = smaSkipNaN(k, dPeriod);
  return { k, d };
}

function smaSkipNaN(values: Series, period: number): Series {
  const first = values.findIndex((v) => !Number.isNaN(v));
  if (first < 0) return values.map(() => NaN);
  const part = sma(values.slice(first), period);
  return [...new Array(first).fill(NaN), ...part];
}

const DAY_MS = 86_400_000;

/** 당일 등락률 %: 같은 UTC 날짜의 첫 봉 시가 대비. 데이터가 하루 중간부터 시작하면 그날은 NaN */
export function dayChange(candles: Candle[]): Series {
  const out = new Array(candles.length).fill(NaN);
  let day = NaN;
  let open = NaN;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const d = Math.floor(c.openTime / DAY_MS);
    if (d !== day) {
      day = d;
      // 이 날의 첫 봉이 0시에 시작해야 '오늘 시가'를 정확히 앎 (중간부터면 모름)
      open = c.openTime === d * DAY_MS ? c.open : NaN;
    }
    out[i] = open > 0 ? (c.close / open - 1) * 100 : NaN;
  }
  return out;
}

/**
 * 상대 거래량: 오늘 지금 봉까지 누적 거래량 ÷ 지난 days 일의 '같은 시각까지' 누적 거래량 평균.
 * 하루 중 이른 시각에도 공정하게 비교된다. 비교할 날이 절반도 안 되면 NaN.
 */
export function relativeVolume(candles: Candle[], days: number): Series {
  const out = new Array(candles.length).fill(NaN);
  const byDay = new Map<number, Map<number, number>>(); // 날짜 → (하루 안 시각 → 그때까지 누적)
  let day = NaN;
  let cum = 0;
  let todayComplete = false;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const d = Math.floor(c.openTime / DAY_MS);
    const at = c.openTime - d * DAY_MS;
    if (d !== day) {
      day = d;
      cum = 0;
      todayComplete = at === 0; // 하루 중간부터 시작한 날은 누적이 틀리므로 쓰지 않음
      byDay.set(d, new Map());
    }
    cum += c.volume;
    if (!todayComplete) continue;
    byDay.get(d)!.set(at, cum);
    let sum = 0;
    let n = 0;
    for (let k = 1; k <= days; k++) {
      const v = byDay.get(d - k)?.get(at);
      if (v !== undefined) {
        sum += v;
        n++;
      }
    }
    if (n >= Math.ceil(days / 2) && sum > 0) out[i] = cum / (sum / n);
  }
  return out;
}

/** 당일 VWAP: 하루(UTC) 누적 (고가+저가+종가)/3 × 거래량 ÷ 누적 거래량. 하루 중간부터 시작한 날은 NaN */
export function vwap(candles: Candle[]): Series {
  const out = new Array(candles.length).fill(NaN);
  let day = NaN;
  let known = false;
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const d = Math.floor(c.openTime / DAY_MS);
    if (d !== day) {
      day = d;
      known = c.openTime === d * DAY_MS;
      pv = vol = 0;
    }
    pv += ((c.high + c.low + c.close) / 3) * c.volume;
    vol += c.volume;
    if (known && vol > 0) out[i] = pv / vol;
  }
  return out;
}

/** 공격적 매수 비율 %: 최근 period 봉의 시장가 매수량 합 ÷ 거래량 합. 자료가 없거나 거래가 없으면 NaN */
export function takerBuyRatio(candles: Candle[], period: number): Series {
  let buy = 0;
  let vol = 0;
  let missing = 0;
  const add = (c: Candle, sign: 1 | -1) => {
    const known = Number.isFinite(c.takerBuy);
    buy += known ? sign * c.takerBuy! : 0;
    vol += sign * c.volume;
    missing += known ? 0 : sign;
  };
  return candles.map((c, i) => {
    add(c, 1);
    if (i >= period) add(candles[i - period], -1);
    return i >= period - 1 && !missing && vol > 1e-9 ? Math.min(100, Math.max(0, (buy / vol) * 100)) : NaN;
  });
}

/** 지표 하나의 모든 출력 시계열 계산 */
export function computeIndicator(candles: Candle[], ref: IndicatorRef): Record<string, Series> {
  const src = (field: PriceField = 'close') => candles.map((c) => c[field]);
  const p = (key: string) => {
    const def = INDICATORS[ref.type].params.find((d) => d.key === key)!;
    return ref.params[key] ?? def.default;
  };
  switch (ref.type) {
    case 'SMA':
      return { value: sma(src(ref.source), p('period')) };
    case 'EMA':
      return { value: ema(src(ref.source), p('period')) };
    case 'RSI':
      return { value: rsi(src(ref.source), p('period')) };
    case 'MACD':
      return macd(src(ref.source), p('fast'), p('slow'), p('signal'));
    case 'BB':
      return bollinger(src(ref.source), p('period'), p('stdDev'));
    case 'ATR':
      return { value: atr(candles, p('period')) };
    case 'STOCH':
      return stochastic(candles, p('kPeriod'), p('kSmooth'), p('dPeriod'));
    case 'HIGHEST':
      return { value: rolling(src(ref.source ?? 'high'), p('period'), 'max') };
    case 'LOWEST':
      return { value: rolling(src(ref.source ?? 'low'), p('period'), 'min') };
    case 'VOLUME_SMA':
      return { value: sma(src('volume'), p('period')) };
    case 'DAY_CHANGE':
      return { value: dayChange(candles) };
    case 'RVOL':
      return { value: relativeVolume(candles, p('days')) };
    case 'VWAP':
      return { value: vwap(candles) };
    case 'TAKER_BUY':
      return { value: takerBuyRatio(candles, p('period')) };
  }
}

/**
 * 지표가 제대로 계산되려면 앞에 필요한 과거 봉 수 (백테스트·봇이 시작 전에 미리 받아 둠).
 * 이동평균류는 기간의 3배(EMA 수렴), 상대 거래량은 비교 일수 + 하루치.
 */
export function indicatorWarmupBars(ref: IndicatorRef, timeframeMs: number): number {
  const perDay = Math.max(1, Math.round(DAY_MS / timeframeMs));
  if (ref.type === 'RVOL') return ((ref.params.days ?? 10) + 1) * perDay;
  if (ref.type === 'DAY_CHANGE' || ref.type === 'VWAP') return perDay;
  const nums = Object.values(ref.params).filter((v) => Number.isFinite(v));
  return Math.ceil(Math.max(0, ...nums) * 3);
}

/** 같은 지표를 여러 번 참조해도 한 번만 계산하는 캐시 (캔들 배열 단위) */
export class IndicatorCache {
  private cache = new Map<string, Record<string, Series>>();
  constructor(public readonly candles: Candle[]) {}

  series(ref: IndicatorRef): Series {
    const key = indicatorKey(ref);
    let outs = this.cache.get(key);
    if (!outs) {
      outs = computeIndicator(this.candles, ref);
      this.cache.set(key, outs);
    }
    const name = ref.output ?? INDICATORS[ref.type].outputs[0];
    return outs[name] ?? outs[INDICATORS[ref.type].outputs[0]];
  }
}
