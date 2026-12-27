import assert from 'node:assert/strict';
import {
  createContext,
  decideOnClose,
  dayChange,
  relativeVolume,
  vwap,
  takerBuyRatio,
  warmupBars,
  IndicatorCache,
  type EvalContext,
  ema,
  evalNode,
  ind,
  newCondition,
  newGroup,
  newPattern,
  newSequence,
  newStep,
  newStrategy,
  matchPattern,
  rossCameronRsiTemplates,
  runPortfolioBacktest,
  runPortfolioBacktestSliced,
  runBacktestJob,
  createMarketData,
  type BacktestProgress,
  explainStrategy,
  describeRule,
  moveItem,
  findLocation,
  price,
  rsi,
  runBacktest,
  sma,
  strategyTemplates,
  syntheticCandles,
  val,
  validateStrategy,
  mergeSync,
  computeMetrics,
  summarizeBySymbol,
  riskLevels,
  checkRiskExit,
  aiStrategyPrompt,
  parseStrategyJson,
  INDICATORS,
  sameStrategyContent,
  type Candle,
  type Strategy,
} from '../src/index';

const tests: [string, () => void | Promise<void>][] = [];
const test = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

const mk = (closes: number[]): Candle[] =>
  closes.map((c, i) => ({ openTime: i * 60_000, open: c, high: c, low: c, close: c, volume: 1, closeTime: i * 60_000 + 59_999 }));

test('SMA', () => {
  const r = sma([1, 2, 3, 4, 5], 3);
  assert.ok(Number.isNaN(r[1]));
  close(r[2], 2);
  close(r[4], 4);
});

test('EMA 는 SMA 로 시드', () => {
  const r = ema([2, 4, 6, 8], 3);
  close(r[2], 4);
  close(r[3], 8 * 0.5 + 4 * 0.5);
});

test('RSI 단조 상승 = 100, 범위 0~100', () => {
  const up = rsi([1, 2, 3, 4, 5, 6, 7, 8], 3);
  close(up[7], 100);
  const rnd = rsi(syntheticCandles(300).map((c) => c.close), 14);
  assert.ok(rnd.slice(20).every((v) => v >= 0 && v <= 100));
});

test('crossesAbove 는 교차한 봉에서만 true', () => {
  const candles = mk([10, 9, 8, 11, 12]);
  const cond = newCondition(price('close'), 'crossesAbove', val(10));
  const at = (i: number) => evalNode(cond, { ...createContext(candles), index: i });
  assert.deepEqual([1, 2, 3, 4].map(at), [false, false, true, false]);
});

test('빈 그룹은 false, NaN 비교는 false', () => {
  const candles = mk([1, 2, 3]);
  assert.equal(evalNode(newGroup('AND', []), createContext(candles)), false);
  assert.equal(evalNode(newCondition(ind('SMA', { period: 50 }), '<', val(999)), createContext(candles)), false);
});

test('NOT 그룹', () => {
  const g = newGroup('AND', [newCondition(price('close'), '>', val(100))]);
  g.negate = true;
  assert.equal(evalNode(g, createContext(mk([1, 2]))), true);
});

test('백테스트: 신호 다음 봉 시가에 체결 (미래 참조 없음)', () => {
  const candles = mk([10, 10, 11, 12, 13, 9, 8]).map((c, i, a) => ({ ...c, open: i ? a[i - 1].close : c.close }));
  const s = newStrategy({
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(10.5))]), sizing: { type: 'percentOfEquity', value: 100 } },
    exit: { rule: newGroup('OR', [newCondition(price('close'), '<', val(10))]) },
  });
  const r = runBacktest(s, candles, { feeRate: 0, slippagePct: 0, initialCapital: 1000 });
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].entryTime, candles[3].openTime); // 봉2 마감 신호 → 봉3 시가
  assert.equal(r.trades[0].entryPrice, 11);
  assert.equal(r.trades[0].exitPrice, 9); // 봉5 마감(9) 신호 → 봉6 시가(9)
  close(r.metrics.finalEquity, 1000 * (9 / 11));
});

test('백테스트: 손절은 봉 내부 저가로 판정, 손절 우선', () => {
  const candles: Candle[] = [
    { openTime: 0, open: 100, high: 100, low: 100, close: 100, volume: 1, closeTime: 1 },
    { openTime: 2, open: 100, high: 120, low: 90, close: 100, volume: 1, closeTime: 3 },
  ];
  const s = newStrategy({
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 100 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 5, takeProfitPct: 10 },
  });
  const r = runBacktest(s, candles, { feeRate: 0, slippagePct: 0 });
  assert.equal(r.trades[0].exitReason, 'stopLoss');
  close(r.trades[0].exitPrice, 95);
});

test('템플릿 백테스트: 자산 = 초기자본 + 손익 합계, 검증 통과', () => {
  const candles = syntheticCandles(3000, '1h');
  for (const s of strategyTemplates()) {
    assert.equal(validateStrategy(s).filter((i) => !i.message.startsWith('[경고]')).length, 0, s.name);
    const r = runBacktest(s, candles);
    const pnl = r.trades.reduce((a, t) => a + t.pnl, 0);
    close(r.metrics.finalEquity, r.config.initialCapital + pnl, 1e-4);
    console.log(
      `   ${s.name}: 거래 ${r.metrics.tradeCount}회, 수익률 ${r.metrics.totalReturnPct.toFixed(2)}%, ` +
        `MDD ${r.metrics.maxDrawdownPct.toFixed(2)}%, 승률 ${r.metrics.winRatePct.toFixed(1)}%, B&H ${r.metrics.buyAndHoldPct.toFixed(2)}%`,
    );
  }
});

const ohlc = (rows: [number, number, number, number][]): Candle[] =>
  rows.map(([o, h, l, c], i) => ({ openTime: i * 3_600_000, open: o, high: h, low: l, close: c, volume: 1, closeTime: i * 3_600_000 + 3_599_999 }));

test('캔들 패턴: 장악형 / 연속 음봉', () => {
  const cs = ohlc([
    [10, 10.5, 9, 9.5], // 음
    [9.5, 9.6, 8.8, 9], // 음
    [9, 9.1, 8, 8.2], // 음
    [8.2, 9.5, 8.1, 9.3], // 양: 앞 음봉(9→8.2) 몸통을 덮음 → 상승 장악형
    [9.3, 9.4, 8.9, 9.1], // 음 (작음) → 장악형 아님
  ]);
  assert.equal(matchPattern(cs, 2, 'consecutiveBearish', 3), true);
  assert.equal(matchPattern(cs, 3, 'consecutiveBearish', 3), false);
  assert.equal(matchPattern(cs, 3, 'bullishEngulfing'), true);
  assert.equal(matchPattern(cs, 4, 'bearishEngulfing'), false);
  assert.equal(matchPattern(cs, 4, 'bearish'), true);
});

test('캔들 패턴: 음봉 n개 연속 == 예전 consecutiveBearish', () => {
  const cs = ohlc([
    [10, 10.5, 9, 9.5], // 음
    [9.5, 9.6, 8.8, 9], // 음
    [9, 9.1, 8, 8.2], // 음
    [8.2, 9.5, 8.1, 9.3], // 양
    [9.3, 9.4, 8.9, 9.1], // 음
    [9.1, 9.2, 8.5, 8.6], // 음
    [8.6, 8.7, 8.0, 8.1], // 음
  ]);
  for (let i = 0; i < cs.length; i++) {
    assert.equal(matchPattern(cs, i, 'bearish', 3), matchPattern(cs, i, 'consecutiveBearish', 3), `i=${i}`);
    assert.equal(matchPattern(cs, i, 'bullish', 2), matchPattern(cs, i, 'consecutiveBullish', 2), `i=${i}`);
    // 개수 없는 예전 consecutive* 는 3개, 양봉/음봉은 1개
    assert.equal(matchPattern(cs, i, 'consecutiveBearish'), matchPattern(cs, i, 'bearish', 3), `i=${i}`);
  }
  assert.equal(matchPattern(cs, 2, 'bearish', 3), true);
  assert.equal(matchPattern(cs, 1, 'bearish', 3), false); // 앞에 봉이 모자람
  assert.equal(matchPattern(cs, 4, 'bearish', 3), false);
  assert.equal(matchPattern(cs, 6, 'bearish', 3), true);
  assert.equal(matchPattern(cs, 4, 'bearish'), true); // 기본 1개
  assert.equal(describeRule(newPattern('bearish', 3)), '[음봉 3개 연속]');
  assert.equal(describeRule({ ...newPattern('consecutiveBullish'), offset: 1 }), '[양봉 3개 연속 (기준 1봉 전)]');
  assert.equal(describeRule(newPattern('bullish')), '[양봉]');
});

test('단계 블록: 순서대로, 다음 캔들부터, 시간 초과 시 처음으로', () => {
  // 1단계: 종가 < 5, 2단계: 종가 > 7 (3봉 이내)
  const seq = newSequence([
    newStep([newCondition(price('close'), '<', val(5))]),
    newStep([newCondition(price('close'), '>', val(7))], 3),
  ]);
  const run = (closes: number[]) => {
    const cs = mk(closes);
    const ctx = createContext(cs);
    return closes.map((_, i) => evalNode(seq, { ...ctx, index: i }));
  };
  // 같은 봉에서 1·2단계 동시 충족 불가 → 다음 봉에서 2단계
  assert.deepEqual(run([6, 4, 8, 6]), [false, false, true, false]);
  // 2단계가 3봉 안에 안 나오면 리셋 → 이후 8 이 나와도 false
  assert.deepEqual(run([4, 6, 6, 6, 8]), [false, false, false, false, false]);
  // 기다리는 중 1단계 다시 → 재시작 후 진행
  assert.deepEqual(run([4, 6, 6, 4, 6, 8]), [false, false, false, false, false, true]);
});

test('같은 봉 재평가는 단계를 진행시키지 않음 (트레이스/라이브 안전)', () => {
  const seq = newSequence([newStep([newCondition(price('close'), '<', val(5))]), newStep([newCondition(price('close'), '<', val(5))])]);
  const cs = mk([4, 4]);
  const ctx = createContext(cs);
  evalNode(seq, { ...ctx, index: 0 });
  evalNode(seq, { ...ctx, index: 0 });
  assert.equal(evalNode(seq, { ...ctx, index: 1 }), true);
});

test('숏 + 구조적 손절 + 3R 익절', () => {
  // 봉0 신호 → 봉1 시가 100 숏 진입, 손절 = 봉0 고가 102 → R=2, 목표 94
  const cs = ohlc([
    [101, 102, 99, 100],
    [100, 101, 97, 98],
    [98, 99, 93, 95], // 저가 93 ≤ 94 → 익절
  ]);
  const s = newStrategy({
    side: 'short',
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 100 } },
    exit: { rule: newGroup('OR', []), stopLossAt: ind('HIGHEST', { period: 1 }), takeProfitRR: 3 },
  });
  const r = runBacktest(s, cs, { feeRate: 0, slippagePct: 0, initialCapital: 1000 });
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].exitReason, 'takeProfit');
  close(r.trades[0].exitPrice, 94);
  close(r.trades[0].pnlPct, 6);
  close(r.metrics.finalEquity, 1060);
});

test('구조적 손절가가 이미 뚫렸으면 진입하지 않음', () => {
  const cs = ohlc([
    [100, 101, 99, 100],
    [98, 99, 97, 98], // 시가 98 < 손절 99(봉0 저가) → 스킵
  ]);
  const s = newStrategy({
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(99.5))]), sizing: { type: 'percentOfEquity', value: 100 } },
    exit: { rule: newGroup('OR', []), stopLossAt: ind('LOWEST', { period: 1 }), takeProfitRR: 3 },
  });
  const r = runBacktest(s, cs, { feeRate: 0, slippagePct: 0 });
  assert.equal(r.trades.length, 0);
  assert.equal(r.skipped, 1);
});

test('로스 카메론 템플릿: 검증 통과, 합성 데이터 실행 + 손익 정합성', () => {
  const candles = syntheticCandles(8000, '1h', 7);
  for (const s of rossCameronRsiTemplates()) {
    assert.equal(validateStrategy(s).filter((i) => !i.message.startsWith('[경고]')).length, 0, s.name);
    const r = runBacktest(s, candles);
    const pnl = r.trades.reduce((a, t) => a + t.pnl, 0);
    close(r.metrics.finalEquity, r.config.initialCapital + pnl, 1e-4);
    for (const t of r.trades) assert.ok(['stopLoss', 'takeProfit', 'endOfData'].includes(t.exitReason));
    console.log(
      `   ${s.name}: 1단계 ${r.stages.filter((x) => x.stage === 1).length}회, 2단계 ${r.stages.filter((x) => x.stage === 2).length}회, ` +
        `진입 ${r.trades.length}회 (스킵 ${r.skipped}), 승률 ${r.metrics.winRatePct.toFixed(1)}%, 수익률 ${r.metrics.totalReturnPct.toFixed(2)}%`,
    );
  }
});

test('로스 카메론 쌍바닥: 손으로 만든 캔들로 단계·바닥·손절·목표 확인', () => {
  const [long] = rossCameronRsiTemplates();
  const rows: [number, number, number, number][] = [];
  const push = (o: number, h: number, l: number, c: number) => rows.push([o, h, l, c]);
  const lastRsi = () => rsi(rows.map((x) => x[3]), 14).at(-1)!;
  let p = 100;
  for (let i = 0; i < 40; i++) {
    const o = p;
    p += i % 2 ? -0.4 : 0.6; // 지그재그 상승 (RSI 30~70)
    push(o, Math.max(o, p) + 0.2, Math.min(o, p) - 0.2, p);
  }
  // 음봉을 RSI 가 30 아래로 갈 때까지 (3개 이상이어야 의미 있음)
  let n = 0;
  do push(p, p + 0.1, p - 1.2, (p -= 1)), n++;
  while (lastRsi() >= 30);
  assert.ok(n >= 3, `음봉 ${n}개`);
  const watchAt = rows.length - 1;
  push(p, p + 0.2, p - 2, p - 1); // 첫 번째 바닥
  p -= 1;
  push(p, p + 3.6, p - 0.1, p + 3.5); // 상승 장악형 (RSI 30 위로)
  p += 3.5;
  assert.ok(lastRsi() >= 30);
  push(p, p + 0.5, p - 0.3, p + 0.3);
  p += 0.3;
  const second = p - 1.8;
  push(p, p + 0.1, second, p - 1.2); // 두 번째 바닥
  p -= 1.2;
  push(p, p + 0.2, p - 0.4, p - 0.3); // 바닥 다음 캔들 (저가가 바닥보다 높음)
  p -= 0.3;
  push(p - 0.1, p + 2.5, p - 0.2, p + 2.4); // 다음다음 캔들: 상승 장악형 → 신호
  const signalAt = rows.length - 1;
  p += 2.4;
  for (let i = 0; i < 30; i++) push(p, p + 1.2, p - 0.3, (p += 1));
  const cs = ohlc(rows);
  const r = runBacktest(long, cs, { feeRate: 0, slippagePct: 0 });
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.equal(t.entryTime, cs[signalAt + 1].openTime);
  assert.ok(watchAt < signalAt);
  assert.equal(t.exitReason, 'takeProfit');
  close(t.exitPrice, t.entryPrice + (t.entryPrice - second) * 3, 1e-6); // 손절 = 두 번째 바닥, 목표 3R

  // 같은 모양인데 바닥 바로 다음 캔들이 장악형이면 진입하지 않음 (다음다음 캔들부터)
  const early = rows.slice(0, signalAt - 1).concat([[rows[signalAt - 2][3] - 0.1, rows[signalAt - 2][3] + 2.5, rows[signalAt - 2][3] - 0.2, rows[signalAt - 2][3] + 2.4]]);
  const r2 = runBacktest(long, ohlc(early), { feeRate: 0, slippagePct: 0 });
  assert.equal(r2.trades.length + r2.skipped, 0);
});

test('단계 구간: 다음 봉부터 · 지표 값의 최저', () => {
  const cs = ohlc([
    [10, 11, 9, 10],
    [10, 10, 5, 6], // 1단계 (저가 5)
    [6, 8, 6, 7.5], // 2단계: 1단계 다음 봉부터 최저 저가 = 6
  ]);
  const seq = newSequence([newStep([newCondition(price('close'), '<', val(7))]), newStep([newCondition(price('close'), '>', val(7))])]);
  const s = newStrategy({
    entry: { rule: newGroup('AND', [seq]), sizing: { type: 'percentOfEquity', value: 10 } },
    exit: { rule: newGroup('OR', []), stopLossAt: { kind: 'stepRange', seqId: seq.id, from: 0, afterFrom: true, field: 'low', agg: 'min' } },
  });
  assert.equal(validateStrategy(s).filter((i) => !i.message.startsWith('[경고]')).length, 0);
  const ctx = { candles: cs, index: 0, cache: new IndicatorCache(cs), seq: {} } as EvalContext;
  let d: ReturnType<typeof decideOnClose> | undefined;
  for (let i = 0; i < cs.length; i++) d = decideOnClose(s, { ...ctx, index: i });
  assert.equal(d!.action, 'enter');
  assert.equal(d!.action === 'enter' && d!.stopPrice, 6);
  // of: 구간 동안 종가×2 의 최고 (1단계 캔들 포함) = max(12, 15) = 15
  const of = { kind: 'stepRange', seqId: seq.id, from: 0, of: { kind: 'calc', op: '*', a: price('close'), b: val(2) }, agg: 'max' } as const;
  const s2 = { ...s, exit: { ...s.exit, stopLossAt: of } };
  const ctx2 = { ...ctx, seq: {} };
  for (let i = 0; i < cs.length; i++) d = decideOnClose(s2, { ...ctx2, index: i });
  assert.equal(d!.action === 'enter' && d!.stopPrice, 15);
});

test('당일 등락률·상대 거래량', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const t0 = 20_000 * D; // UTC 0시
  // 12일치 1시간봉: 평소 거래량 시간당 10, 마지막 날 3시까지 시간당 50
  const cs: Candle[] = [];
  for (let d = 0; d < 12; d++)
    for (let h = 0; h < 24; h++) {
      const last = d === 11;
      if (last && h > 3) break;
      const open = last ? 100 + h * 4 : 100;
      cs.push({ openTime: t0 + d * D + h * H, closeTime: t0 + d * D + (h + 1) * H - 1, open, high: open + 5, low: open - 1, close: last ? open + 4 : 100, volume: last ? 50 : 10 });
    }
  const ch = dayChange(cs);
  close(ch.at(-1)!, 16); // 오늘 시가 100 → 종가 116
  close(ch[0], 0);
  const rv = relativeVolume(cs, 10);
  close(rv.at(-1)!, 5); // 4시간 누적 200 ÷ 평소 4시간 누적 40
  assert.ok(Number.isNaN(rv[24 * 3])); // 지난날이 10일의 절반도 안 되면 계산 안 함
  close(rv[24 * 5 + 7], 1);
  // 하루 중간부터 시작한 데이터는 그날 값을 모름
  const mid = cs.slice(5);
  assert.ok(Number.isNaN(dayChange(mid)[0]));
  assert.ok(Number.isNaN(relativeVolume(mid, 1)[0]));
  close(relativeVolume(mid, 1)[19 + 24 + 2], 1);
});

test('준비 구간: 기간 앞 과거 봉으로 지표만 계산, 매매·자산은 기간부터', () => {
  const cs = syntheticCandles(600, '1h', 5);
  const s = newStrategy({
    entry: { rule: newGroup('AND', [newCondition(ind('RVOL', { days: 10 }), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 10 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 2, takeProfitPct: 2 },
  });
  assert.equal(warmupBars(s), 11 * 24);
  const from = cs[300].openTime;
  const r = runBacktest(s, cs, { tradeFrom: from });
  assert.equal(r.from, from);
  assert.ok(r.equity.length === 300);
  assert.ok(r.trades.every((t) => t.entryTime >= from));
  assert.ok(r.trades.length > 0);
});

test('종목 조건: 통과한 종목·시점에만 진입, 진입 조건 안의 필터와 결과가 같음', () => {
  const filter = () => [newCondition(ind('DAY_CHANGE'), '>=', val(0.3)), newCondition(ind('RVOL', { days: 3 }), '>=', val(0.9))];
  let kept = 0;
  let all = 0;
  for (const base of strategyTemplates().filter((t) => !t.screen)) {
    const cs = syntheticCandles(5000, base.timeframe, 7);
    // 예전 방식: 진입 조건 그룹 안에 필터를 같이 넣음 / 새 방식: 종목 조건으로 분리
    const inEntry = { ...base, entry: { ...base.entry, rule: newGroup('AND', [...base.entry.rule.children, ...filter()]) } };
    const screened = { ...base, screen: newGroup('AND', filter()) };
    const a = runBacktest(inEntry, cs);
    const b = runBacktest(screened, cs);
    assert.deepEqual(
      b.trades.map((t) => [t.entryTime, t.exitTime, t.exitReason]),
      a.trades.map((t) => [t.entryTime, t.exitTime, t.exitReason]),
      base.name,
    );
    kept += b.trades.length;
    all += runBacktest(base, cs).trades.length;
  }
  assert.ok(kept > 0 && kept < all, `${kept} / ${all}`);
  const cs = syntheticCandles(1500, '1h', 7);
  const dc = dayChange(cs);
  const base = strategyTemplates().find((t) => t.name.includes('로스 카메론') && t.side === 'long')!;
  const screened = { ...base, screen: newGroup('AND', filter()) };
  assert.equal(warmupBars(screened), Math.max(warmupBars(base), 4 * 24));

  // 단순 진입(항상 참) + 종목 조건 → 신호 봉(체결 전 봉)의 당일 등락률이 모두 기준 이상
  const always = newStrategy({
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 10 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 1, takeProfitPct: 1 },
    screen: newGroup('AND', [newCondition(ind('DAY_CHANGE'), '>=', val(1))]),
  });
  const r = runBacktest(always, cs, { feeRate: 0, slippagePct: 0 });
  assert.ok(r.trades.length > 0);
  for (const t of r.trades) {
    const i = cs.findIndex((c) => c.openTime === t.entryTime);
    assert.ok(dc[i - 1] >= 1, `신호 봉 당일 등락 ${dc[i - 1]}`);
  }
  // 꺼진(disabled) 조건만 있으면 종목 조건 없음과 같음
  const off = { ...always, screen: newGroup('AND', [{ ...newCondition(ind('DAY_CHANGE'), '>=', val(99)), disabled: true }]) };
  assert.equal(runBacktest(off, cs).trades.length, runBacktest({ ...always, screen: undefined }, cs).trades.length);
  // 단계 블록·포지션 값은 종목 조건에 못 넣음
  assert.ok(validateStrategy({ ...always, screen: newGroup('AND', [newSequence()]) }).some((i) => i.path === 'screen'));
  // 설명에 종목 조건이 따로 나옴
  const e = explainStrategy(screened);
  assert.ok(e.screen.length === 3 && e.screen.some((l) => l.text.includes('당일')));
});

test('여러 종목: 동시 보유 한도, 우선순위, 자산 정합성', () => {
  // 세 종목 모두 봉0 마감에 신호 → 봉1 시가 진입. 한도 2 → 목록 순서상 앞 2개만
  const up = (base: number) => mk([base, base, base * 1.1, base * 1.2]).map((c, i, a) => ({ ...c, open: i ? a[i - 1].close : c.close }));
  const s = newStrategy({
    universe: { mode: 'list', symbols: ['AAAUSDT', 'BBBUSDT', 'CCCUSDT'] },
    maxPositions: 2,
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 50 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 50 },
  });
  const r = runPortfolioBacktest(s, { AAAUSDT: up(10), BBBUSDT: up(20), CCCUSDT: up(30) }, { feeRate: 0, slippagePct: 0, initialCapital: 1000 });
  assert.deepEqual([...new Set(r.trades.map((t) => t.symbol))].sort(), ['AAAUSDT', 'BBBUSDT']);
  assert.ok(r.missedBySlots > 0);
  assert.equal(r.perSymbol.find((p) => p.symbol === 'CCCUSDT')!.trades, 0);
  const pnl = r.trades.reduce((a, t) => a + t.pnl, 0);
  close(r.metrics.finalEquity, 1000 + pnl, 1e-6);
  // 각 500 투입, 10→12 / 20→24 = +20% → +100 씩
  close(pnl, 200, 1e-6);
});

test('진입 금액: 총 자산의 % 는 같은 크기, 남은 현금의 % 는 점점 작게', () => {
  const syms = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT'];
  const flat = Object.fromEntries(syms.map((x) => [x, mk([10, 10, 10, 10])]));
  const spent = (type: 'percentOfEquity' | 'percentOfFree', value = 20) => {
    const s = newStrategy({
      universe: { mode: 'list', symbols: syms },
      maxPositions: 3,
      entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(0))]), sizing: { type, value } },
      exit: { rule: newGroup('OR', []), stopLossPct: 50 },
    });
    const r = runPortfolioBacktest(s, flat, { feeRate: 0, slippagePct: 0, initialCapital: 10_000 });
    return syms.map((x) => Math.round(r.trades.filter((t) => t.symbol === x).reduce((a, t) => a + t.qty * t.entryPrice, 0)));
  };
  assert.deepEqual(spent('percentOfEquity'), [2000, 2000, 2000]);
  assert.deepEqual(spent('percentOfFree'), [2000, 1600, 1280]);
  assert.deepEqual(spent('percentOfEquity', 60), [6000, 4000, 0]); // 남은 현금보다 많이 쓰지 않음

  const s = newStrategy({ entry: { rule: newGroup('AND', [newCondition()]), sizing: { type: 'percentOfFree', value: 20 } } });
  assert.ok(explainStrategy(s).facts.some((p) => p.value === '남은 현금의 20%'));
  const issue = (sizing: unknown) => validateStrategy({ ...s, entry: { ...s.entry, sizing: sizing as typeof s.entry.sizing } }).some((i) => i.path === 'entry.sizing');
  assert.equal(issue({ type: 'percentOfFree', value: 20 }), false);
  assert.equal(issue({ type: 'percentOfFree', value: 120 }), true);
  assert.equal(issue({ type: 'oops', value: 20 }), true);
});

test('여러 종목: 시작 시각이 달라도 타임라인 병합', () => {
  const a = syntheticCandles(500, '1h', 1);
  const b = syntheticCandles(300, '1h', 2).map((c, i) => ({ ...c, openTime: a[200 + i].openTime, closeTime: a[200 + i].closeTime }));
  const s = { ...strategyTemplates()[1], universe: { mode: 'list' as const, symbols: ['AUSDT', 'BUSDT'] }, maxPositions: 2 };
  const r = runPortfolioBacktest(s, { AUSDT: a, BUSDT: b });
  assert.equal(r.equity.length, 500);
  close(r.metrics.finalEquity, r.config.initialCapital + r.trades.reduce((x, t) => x + t.pnl, 0), 1e-4);
});

test('전략 설명: 블록 구조를 그대로 풀어씀', () => {
  for (const s of strategyTemplates()) {
    const e = explainStrategy(s);
    assert.ok(e.headline && e.entry.length > 0 && e.flow.length >= 3, s.name);
  }
  const [long] = rossCameronRsiTemplates();
  const e = explainStrategy(long);
  assert.equal(e.entry.filter((l) => l.kind === 'step').length, 3);
  assert.ok(e.exit.some((l) => l.text.includes('「두 번째 바닥」')));
  assert.deepEqual(e.variables.map((v) => v.name), ['첫 번째 바닥', '두 번째 바닥']);
  assert.ok(long.guide && long.guide.includes('두 번째 바닥'));
});

test('블록 이동: 같은 목록 순서 변경, 다른 그룹으로, 금지 규칙', () => {
  const a = newCondition(price('close'), '>', val(1));
  const b = newCondition(price('close'), '>', val(2));
  const inner = newGroup('OR', [newCondition(price('close'), '>', val(3))]);
  const seq = newSequence([newStep([newPattern()]), newStep([newPattern('bearish')])]);
  const root = newGroup('AND', [a, b, inner, seq]);
  const ids = (g: { children: { id: string }[] }) => g.children.map((c) => c.id);

  // b 를 맨 앞으로
  const r1 = moveItem(root, b.id, `group:${root.id}`, 0)!;
  assert.deepEqual(ids(r1), [b.id, a.id, inner.id, seq.id]);
  assert.deepEqual(ids(root), [a.id, b.id, inner.id, seq.id]); // 원본 불변
  // a 를 안쪽 OR 그룹 끝으로
  const r2 = moveItem(root, a.id, `group:${inner.id}`, 9)!;
  assert.deepEqual(ids(r2), [b.id, inner.id, seq.id]);
  assert.equal(findLocation(r2, a.id)!.list, `group:${inner.id}`);
  assert.equal(findLocation(r2, a.id)!.index, 1);
  // 블록을 단계의 조건 그룹 안으로
  const r3 = moveItem(root, b.id, `group:${seq.steps[1].rule.id}`, 0)!;
  assert.equal(findLocation(r3, b.id)!.list, `group:${seq.steps[1].rule.id}`);
  // 단계 순서 바꾸기
  const r4 = moveItem(root, seq.steps[1].id, `seq:${seq.id}`, 0)!;
  const seq4 = r4.children.find((c) => c.id === seq.id) as typeof seq;
  assert.deepEqual(seq4.steps.map((s) => s.id), [seq.steps[1].id, seq.steps[0].id]);
  // 금지: 그룹을 자기 안으로 / 단계를 그룹 목록으로 / 블록을 단계 목록으로 / 단계 블록을 단계 안으로
  assert.equal(moveItem(root, inner.id, `group:${inner.id}`, 0), null);
  assert.equal(moveItem(root, seq.steps[0].id, `group:${root.id}`, 0), null);
  assert.equal(moveItem(root, a.id, `seq:${seq.id}`, 0), null);
  const wrap = newGroup('AND', [seq]);
  const root2 = newGroup('AND', [wrap, newSequence()]);
  const other = root2.children[1] as typeof seq;
  assert.equal(moveItem(root2, wrap.id, `group:${other.steps[0].rule.id}`, 0), null);
});

test('계산식·변수·단계 캔들/구간 값으로 손절·목표가 정하기', () => {
  const cs = ohlc([
    [6, 6.5, 5.5, 6],
    [6, 6, 3, 4], // 1단계: 종가 < 5  (이 캔들 저가 3 = 첫 바닥)
    [4, 9, 4, 8], // 2단계: 종가 > 1단계 저가×2(=6) → 신호. 1단계~지금 최고가 = 9 (넥라인)
    [8, 8.5, 7.5, 8.2], // 시가 8 에 진입
    [8.2, 9.5, 8, 9.2], // 고가 9.5 ≥ 9 → 익절
  ]);
  const seq = newSequence([
    newStep([newCondition(price('close'), '<', val(5))]),
    newStep([
      newCondition(price('close'), '>', {
        kind: 'calc',
        op: '*',
        a: { kind: 'stepCandle', seqId: '', step: 0, field: 'low' },
        b: val(2),
      }),
    ]),
  ]);
  // seqId 채우기
  const cond = seq.steps[1].rule.children[0] as { right: { a: { seqId: string } } };
  cond.right.a.seqId = seq.id;
  const s = newStrategy({
    variables: [{ id: 'v1', name: '첫 바닥 저가', value: { kind: 'stepCandle', seqId: seq.id, step: 0, field: 'low' } }],
    entry: { rule: newGroup('AND', [seq]), sizing: { type: 'percentOfEquity', value: 100 } },
    exit: {
      rule: newGroup('OR', []),
      stopLossAt: { kind: 'var', varId: 'v1' },
      takeProfitAt: { kind: 'stepRange', seqId: seq.id, from: 0, field: 'high', agg: 'max' },
    },
  });
  assert.deepEqual(validateStrategy(s).filter((i) => !i.message.startsWith('[경고]')), []);
  const r = runBacktest(s, cs, { feeRate: 0, slippagePct: 0, initialCapital: 1000 });
  assert.equal(r.trades.length, 1);
  assert.equal(r.levels[0].stop, 3);
  assert.equal(r.levels[0].take, 9);
  assert.equal(r.trades[0].exitReason, 'takeProfit');
  close(r.trades[0].exitPrice, 9);

  // 목표가가 이미 지나친 값이면 진입하지 않음
  const s2 = { ...s, exit: { ...s.exit, takeProfitAt: val(7.5) } };
  const r2 = runBacktest(s2, cs, { feeRate: 0, slippagePct: 0 });
  assert.equal(r2.trades.length, 0);
  assert.equal(r2.skipped, 1);

  // 설명 문구
  const e = explainStrategy(s);
  assert.ok(e.variables[0].text.includes('1단계가 나온 캔들의 저가'));
  assert.ok(e.exit.some((l) => l.text.includes('「첫 바닥 저가」')));
  assert.ok(e.exit.some((l) => l.text.includes('1단계 캔들부터 지금까지 가장 높은 고가')));
});

test('변수 검증: 순환 참조·지워진 변수·없는 단계·포지션 값', () => {
  const base = newStrategy();
  const msgs = (x: Partial<typeof base>) => validateStrategy({ ...base, ...x }).map((i) => i.message).join(' | ');
  assert.match(
    msgs({ variables: [{ id: 'a', name: 'A', value: { kind: 'var', varId: 'b' } }, { id: 'b', name: 'B', value: { kind: 'var', varId: 'a' } }] }),
    /자기 자신/,
  );
  assert.match(msgs({ exit: { ...base.exit, stopLossAt: { kind: 'var', varId: 'zz' } } }), /지워진 변수/);
  assert.match(msgs({ exit: { ...base.exit, stopLossAt: { kind: 'stepCandle', seqId: 'nope', step: 0, field: 'low' } } }), /단계 블록이 없습니다/);
  assert.match(msgs({ exit: { ...base.exit, takeProfitAt: { kind: 'position', field: 'pnlPct' } } }), /포지션/);
  assert.match(msgs({ variables: [{ id: 'a', name: 'X', value: val(1) }, { id: 'b', name: 'X', value: val(2) }] }), /겹칩니다/);
});

test('계산식은 상향 돌파(직전 봉 비교)에도 적용', () => {
  // 종가가 (1봉 전 종가 × 1.1) 을 상향 돌파
  const cs = mk([10, 10, 10, 12]);
  const cond = newCondition(price('close'), 'crossesAbove', { kind: 'calc', op: '*', a: { kind: 'price', field: 'close', offset: 1 }, b: val(1.1) });
  const at = (i: number) => evalNode(cond, { ...createContext(cs), index: i });
  assert.deepEqual([1, 2, 3].map(at), [false, false, true]);
});

let failed = 0;
test('기기 간 동기화: 합치기 규칙', () => {
  const now = Date.now();
  const st = (id: string, updatedAt: number, name = id, version = 1): Strategy => ({ ...newStrategy(), id, name, updatedAt, version });
  // 같은 전략: 나중에 저장한 쪽이 이김 (기기 A 가 더 최근)
  const phone = { strategies: [st('a', now - 100, '폰'), st('b', now - 50)], deleted: {} };
  const pc = { strategies: [st('a', now - 10, 'PC'), st('c', now - 5)], deleted: {} };
  const m = mergeSync(phone, pc, now);
  assert.deepEqual(m.strategies.map((s) => s.id).sort(), ['a', 'b', 'c']);
  assert.equal(m.strategies.find((s) => s.id === 'a')!.name, 'PC');
  // 순서 바꿔도 같은 결과
  assert.equal(mergeSync(pc, phone, now).strategies.find((s) => s.id === 'a')!.name, 'PC');
  // 시각이 같으면 version 큰 쪽
  assert.equal(mergeSync({ strategies: [st('x', 5, 'v1', 1)] }, { strategies: [st('x', 5, 'v2', 2)] }, now).strategies[0].name, 'v2');
  // 지운 기록이 마지막 저장보다 늦으면 지워짐, 이르면(지운 뒤 다시 저장) 살아남음
  assert.equal(mergeSync(pc, { strategies: [], deleted: { c: now - 1 } }, now).strategies.some((s) => s.id === 'c'), false);
  assert.equal(mergeSync(pc, { strategies: [], deleted: { c: now - 1000 } }, now).strategies.some((s) => s.id === 'c'), true);
  // 지운 기록은 양쪽 중 늦은 시각, 180일 지난 기록은 정리
  const d = mergeSync({ deleted: { q: now - 10, old: now - 200 * 864e5 } }, { deleted: { q: now - 5 } }, now).deleted;
  assert.deepEqual(d, { q: now - 5 });
  // 이상한 입력은 무시
  assert.deepEqual(mergeSync(null, { strategies: [null as unknown as Strategy, { id: 1 } as unknown as Strategy] }, now).strategies, []);
});

test('서버에 올린 전략과 기기 전략 비교: 저장 정보·키 순서는 무시, 내용 차이만', () => {
  const a = newStrategy({ name: 'A' });
  const uploaded = JSON.parse(JSON.stringify({ ...a, version: 9, createdAt: 1, updatedAt: 2 })) as Strategy;
  assert.equal(sameStrategyContent(a, uploaded), true);
  assert.equal(sameStrategyContent(a, Object.fromEntries(Object.entries(uploaded).reverse()) as unknown as Strategy), true);
  assert.equal(sameStrategyContent(a, { ...uploaded, exit: { ...uploaded.exit, stopLossPct: 7.5 } }), false);
  assert.equal(sameStrategyContent(a, { ...uploaded, name: 'B' }), false);
});

test('백테스트 실행: 진행률 알림, 취소하면 남은 시세 요청을 멈춤', async () => {
  const s = newStrategy({
    universe: { mode: 'list', symbols: ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT', 'EEEUSDT', 'FFFUSDT'] },
    entry: { rule: newGroup('AND', [newCondition(price('close'), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 10 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 5 },
  });
  const market = createMarketData(async () => ({}) as never);
  market.resolveUniverse = async (x) => (x.universe?.symbols ?? []).map((symbol) => ({ symbol, baseAsset: '', quoteVolume24h: 1 }));
  const candles = syntheticCandles(200, '1h');
  const span = { from: candles[60].openTime, to: candles[199].closeTime };

  // 끝까지: symbols → candles 0..6 → compute
  const seen: BacktestProgress[] = [];
  const r = await runBacktestJob(s, span, {
    market,
    loadCandles: async () => candles,
    concurrency: 2,
    onProgress: (p) => seen.push(p),
  });
  assert.equal(r.result.symbols.length, 6);
  assert.deepEqual(seen.map((p) => p.phase)[0], 'symbols');
  assert.equal(seen.at(-1)!.phase, 'compute');
  assert.deepEqual(seen.filter((p) => p.phase === 'candles').map((p) => p.done), [0, 1, 2, 3, 4, 5, 6]);

  // 초기 자본 0 → 수익률을 못 구하므로 실행하지 않고 안내
  await assert.rejects(runBacktestJob(s, { ...span, config: { initialCapital: 0 } }, { market, loadCandles: async () => candles }), /초기 자본/);

  // 두 번째 종목을 받는 중에 취소 → AbortError, 남은 종목은 요청하지 않음
  const ac = new AbortController();
  const asked: string[] = [];
  await assert.rejects(
    runBacktestJob(s, span, {
      market,
      concurrency: 1,
      signal: ac.signal,
      loadCandles: async (sym) => {
        asked.push(sym);
        if (asked.length === 2) ac.abort();
        return candles;
      },
    }),
    (e: Error) => e.name === 'AbortError',
  );
  assert.deepEqual(asked, ['AAAUSDT', 'BBBUSDT']);
});

test('백테스트 나눠 계산: 결과가 같고, 계산 중 진행률·다른 작업·취소가 됨', async () => {
  const s = newStrategy({
    universe: { mode: 'list', symbols: ['AAAUSDT', 'BBBUSDT', 'CCCUSDT'] },
    entry: { rule: newGroup('AND', [newCondition(ind('RSI', { period: 14 }), 'crossesAbove', val(30))]), sizing: { type: 'percentOfEquity', value: 10 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 3, takeProfitPct: 3 },
  });
  const data = Object.fromEntries(['AAAUSDT', 'BBBUSDT', 'CCCUSDT'].map((k, i) => [k, syntheticCandles(15_000, '1h', i + 1)]));
  const cfg = { tradeFrom: data.AAAUSDT[100].openTime };
  const whole = runPortfolioBacktest(s, data, cfg);
  assert.ok(whole.trades.length > 0);

  const ratios: number[] = [];
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  const sliced = await runPortfolioBacktestSliced(s, data, cfg, { sliceMs: 0, onProgress: (r) => ratios.push(r) }); // 0 = 매번 쉼 (컴퓨터 속도와 무관하게 확인)
  clearInterval(timer);
  assert.deepEqual(sliced, whole);
  assert.ok(ticks > 0, '계산 중에도 다른 타이머가 돌아야 함');
  assert.ok(ratios.every((r, i) => r > 0 && r <= 1 && (i === 0 || r >= ratios[i - 1])));

  let slices = 0;
  await assert.rejects(
    runPortfolioBacktestSliced(s, data, cfg, {
      sliceMs: 0,
      onSlice: () => {
        if (++slices === 2) throw new Error('멈춤');
      },
    }),
    /멈춤/,
  );
  assert.equal(slices, 2);
});

test('거래소에 걸 손절·목표가: 실제 청산 판단(checkRiskExit)과 같은 가격', () => {
  const exits: Partial<Strategy['exit']>[] = [
    { stopLossPct: 5 },
    { stopLossPct: 5, takeProfitPct: 10 },
    { trailingStopPct: 4 },
    { stopLossPct: 5, trailingStopPct: 4, takeProfitPct: 30 },
    { stopLossPct: 2, trailingStopPct: 8 },
  ];
  for (const side of ['long', 'short'] as const)
    for (const exit of exits)
      for (const stopPrice of [undefined, side === 'long' ? 97 : 103]) {
        const s = newStrategy({ side, exit: { rule: newGroup('OR', []), ...exit } });
        const pos = { symbol: 'A', side, qty: 1, entryPrice: 100, entryTime: 0, barsHeld: 0, peakPrice: side === 'long' ? 106 : 94, entryFee: 0, stopPrice };
        const lv = riskLevels(s, pos);
        const at = (p: number) => checkRiskExit(s, pos, { open: p, high: p, low: p });
        const away = side === 'long' ? 1.0001 : 0.9999;
        assert.equal(at(lv.stop!)?.reason, lv.stopReason);
        assert.equal(at(lv.stop! * away), null);
        if (lv.take !== undefined) {
          assert.equal(at(lv.take)?.reason, 'takeProfit');
          assert.equal(at(lv.take / away), null);
        }
      }
});

test('AI 로 전략 만들기: 보낼 글에 모든 지표가 있고, 글 속 예시와 모든 템플릿을 그대로 읽어 들인다', () => {
  const prompt = aiStrategyPrompt('EMA 골든크로스에 산다');
  for (const k of Object.keys(INDICATORS)) assert.ok(prompt.includes(`- ${k}:`), k);
  assert.ok(prompt.trimEnd().endsWith('EMA 골든크로스에 산다'));
  const example = prompt.slice(prompt.indexOf('# 예시'));
  const p = parseStrategyJson(example);
  assert.deepEqual(p.errors, []);
  const candles = syntheticCandles(1500, '1h', 3);
  for (const t of strategyTemplates()) {
    const r = parseStrategyJson(`설명입니다.\n\`\`\`json\n${JSON.stringify(t, null, 2)}\n\`\`\`\n끝`);
    assert.deepEqual(r.errors, [], t.name);
    assert.deepEqual(JSON.parse(JSON.stringify(r.strategy)), JSON.parse(JSON.stringify(t)), t.name);
    const one = { ...r.strategy!, universe: undefined };
    assert.deepEqual(runBacktest(one, candles).trades, runBacktest({ ...t, universe: undefined }, candles).trades);
  }
});

test('AI 답변이 엉성해도: 빠진 칸은 채우고, 틀린 곳은 어디인지 알려 준다', () => {
  const ok = parseStrategyJson('{"name":"x","symbol":"btc/usdt","entry":{"rule":{"type":"condition","left":{"kind":"indicator","indicator":{"type":"RSI"}},"comparator":"<","right":30}},"exit":{"stopLossPct":"3"}}');
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.strategy!.symbol, 'BTCUSDT');
  assert.equal(ok.strategy!.exit.stopLossPct, 3);
  assert.equal(ok.strategy!.entry.rule.children.length, 1);
  const rule = (c: unknown) => JSON.stringify({ entry: { rule: { type: 'group', op: 'AND', children: [c] } }, exit: { stopLossPct: 3 } });
  const cond = (left: unknown, comparator = '<') => rule({ type: 'condition', left, comparator, right: 30 });
  for (const [input, want] of [
    ['안녕하세요', /JSON 이 없습니다/],
    ['```json\n{"name": "잘린', /읽을 수 없습니다/],
    ['[]', /없습니다|객체여야/],
    ['{}', /진입 조건이 최소 1개/],
    [cond({ kind: 'indicator', indicator: { type: 'SUPERTREND' } }), /모르는 지표 "SUPERTREND"/],
    [cond({ kind: 'indicator', indicator: { type: 'constructor' } }), /모르는 지표/],
    [cond({ kind: 'indicator', indicator: { type: 'RSI', params: { length: 9 } } }), /없는 설정 "length"/],
    [cond({ kind: 'price', field: 'close', offset: -1 }), /0 이상의 정수/],
    [cond({ kind: 'price', field: 'close' }, '=='), /쓸 수 없습니다/],
    [cond(undefined), /entry\.rule\.children\[0\]\.left/],
    [cond({ kind: 'var', varId: 'none' }), /지워진 변수/],
    [rule({ type: 'loop' }), /모르는 블록 종류 "loop"/],
    [rule(null), /블록이 아닙니다/],
  ] as const) {
    const r = parseStrategyJson(input);
    assert.equal(r.strategy, undefined, input);
    assert.match(r.errors.join('\n'), want);
  }
});

test('봇 성적: 거래를 종목별로 합치고, 지표는 백테스트와 같은 식', () => {
  const s = newStrategy({
    universe: { mode: 'list', symbols: ['AAAUSDT', 'BBBUSDT'] },
    entry: { rule: newGroup('AND', [newCondition(ind('RSI', { period: 14 }), 'crossesAbove', val(30))]), sizing: { type: 'percentOfEquity', value: 10 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 3, takeProfitPct: 3 },
  });
  const r = runPortfolioBacktest(s, { AAAUSDT: syntheticCandles(3000, '1h', 1), BBBUSDT: syntheticCandles(3000, '1h', 2) });
  assert.ok(r.trades.length > 0);
  const rows = summarizeBySymbol(r.trades);
  for (const row of rows) {
    const want = r.perSymbol.find((p) => p.symbol === row.symbol)!;
    assert.deepEqual([row.trades, row.wins], [want.trades, want.wins]);
    assert.ok(Math.abs(row.pnl - want.pnl) < 1e-6);
  }
  assert.equal(rows.reduce((a, x) => a + x.trades, 0), r.trades.length);

  const m = computeMetrics(r.trades, r.equity, r.config.initialCapital, [], s.timeframe);
  assert.deepEqual({ ...m, buyAndHoldPct: 0 }, { ...r.metrics, buyAndHoldPct: 0 });
  // 막 시작한 봇: 거래도 자산 기록도 없음 → NaN 없이 0
  assert.ok(Object.values(computeMetrics([], [], 10_000, [], '1h')).every(Number.isFinite));
  assert.deepEqual(summarizeBySymbol([]), []);
});

test('VWAP: 하루마다 새로 시작하고, 하루 중간부터 받은 날은 비운다', () => {
  const H = 3_600_000;
  const bar = (h: number, p: number, volume: number): Candle => ({ openTime: h * H, open: p, high: p + 1, low: p - 1, close: p, volume, closeTime: (h + 1) * H - 1 });
  const r = vwap([bar(22, 5, 1), bar(23, 6, 1), bar(24, 10, 1), bar(25, 20, 3), ...Array.from({ length: 22 }, (_, i) => bar(26 + i, 20, 0)), bar(48, 7, 2)]);
  assert.ok(Number.isNaN(r[0]) && Number.isNaN(r[1]));
  close(r[2], 10);
  close(r[3], (10 + 60) / 4);
  close(r[25], 17.5);
  close(r[26], 7);
  assert.ok(warmupBars(newStrategy({ timeframe: '5m', entry: { rule: newGroup('AND', [newCondition(price('close'), '>', ind('VWAP'))]), sizing: { type: 'percentOfEquity', value: 10 } } })) >= 288);
});

test('공격적 매수 비율: n봉 합계 기준, 자료가 없는 봉이 끼면 비운다. 거래소 캔들에서 읽는다', async () => {
  const cs = mk([1, 1, 1, 1, 1]).map((c, i) => ({ ...c, volume: i === 3 ? 0 : 10, takerBuy: [2, 8, 6, 0, undefined][i] }));
  const one = takerBuyRatio(cs, 1);
  close(one[0], 20);
  close(one[1], 80);
  assert.ok(Number.isNaN(one[3]) && Number.isNaN(one[4]));
  const two = takerBuyRatio(cs, 2);
  assert.ok(Number.isNaN(two[0]) && Number.isNaN(two[4]));
  close(two[1], 50);
  close(two[3], 60);
  const market = createMarketData(async <T,>() => [[0, '1', '2', '0.5', '1.5', '100', 59_999, '150', 7, '61', '90', '0']] as T);
  assert.equal((await market.fetchKlines('AAAUSDT', '1m', { limit: 1 }))[0].takerBuy, 61);
});

/** 첫 봉에서 신호 → 둘째 봉 시가 100 에 진입 (수수료·체결 오차 없음, 손절 5%) */
const partialRun = (bars: [number, number, number, number][], exit: Partial<Strategy['exit']>, side: 'long' | 'short' = 'long', cfg = { feeRate: 0, slippagePct: 0 }) => {
  const cs: Candle[] = [[100, 100, 100, 100], ...bars].map(([open, high, low, c], i) => ({ openTime: i * 60_000, open, high, low, close: c, volume: 1, closeTime: i * 60_000 + 59_999 }));
  const s = newStrategy({
    side,
    timeframe: '1m',
    entry: { rule: newGroup('AND', [newCondition(price('volume'), '>', val(0))]), sizing: { type: 'percentOfEquity', value: 50 } },
    exit: { rule: newGroup('OR', []), stopLossPct: 5, ...exit },
  });
  assert.deepEqual(validateStrategy(s).filter((i) => !i.message.startsWith('[경고]')), []);
  const r = runBacktest(s, cs, { initialCapital: 1000, ...cfg });
  return { r, t: r.trades[0] };
};
const HALF = { partial: { rr: 1, sellPct: 50, breakeven: true }, takeProfitRR: 3 };

test('분할 익절: 절반 팔고 본전 손절 / 목표까지 / 본전 이동 없음 / 숏', () => {
  // 1R(105)에서 절반, 되돌아와 본전(100)에 나머지 → +2.5%
  const a = partialRun([[100, 106, 99, 104], [104, 104, 99, 99]], HALF);
  assert.equal(a.t.exitReason, 'stopLoss');
  close(a.t.partial!.price, 105);
  close(a.t.exitPrice, 102.5);
  close(a.t.pnlPct, 2.5);
  close(a.t.pnl, 12.5);
  close(a.t.qty, 5);
  // 3R(115)까지 → (5 + 15) / 2
  close(partialRun([[100, 106, 99, 104], [104, 116, 104, 115]], HALF).t.pnlPct, 10);
  // 본전으로 옮기지 않으면 원래 손절(95) → (5 - 5) / 2
  close(partialRun([[100, 106, 99, 104], [104, 104, 94, 95]], { ...HALF, partial: { rr: 1, sellPct: 50 } }).t.pnlPct, 0);
  // 숏: 95 에서 절반, 100 에 나머지
  const s = partialRun([[100, 101, 94, 96], [96, 101, 96, 101]], HALF, 'short');
  close(s.t.partial!.price, 95);
  close(s.t.pnlPct, 2.5);
  // % 방식 + 비율
  close(partialRun([[100, 104, 99, 104], [104, 104, 99, 99]], { partial: { pct: 4, sellPct: 25, breakeven: true }, takeProfitPct: 10 }).t.pnlPct, 1);
});

test('분할 익절: 한 봉 안에서 겹칠 때', () => {
  // 손절과 겹치면 손절 우선 (나눠 팔지 않음)
  const a = partialRun([[100, 106, 94, 100]], HALF);
  assert.equal(a.t.partial, undefined);
  close(a.t.pnlPct, -5);
  // 분할가를 찍고 본전 아래로 마감 → 같은 봉에서 본전 정리
  const b = partialRun([[100, 106, 96, 98], [200, 200, 200, 200]], HALF);
  close(b.t.pnlPct, 2.5);
  assert.equal(b.t.exitTime, 60_000);
  // 한 봉에 최종 목표까지 → 두 번 나눠 체결
  close(partialRun([[100, 116, 99, 116]], HALF).t.pnlPct, 10);
  // 시가가 이미 최종 목표 위 → 나누지 않고 전부 시가에
  const g = partialRun([[100, 101, 99, 100], [120, 121, 119, 120]], HALF);
  assert.equal(g.t.partial, undefined);
  close(g.t.pnlPct, 20);
});

test('분할 익절: 수수료를 넣어도 거래 손익 합계 = 자산 변화, 거래는 1건', () => {
  const cfg = { feeRate: 0.001, slippagePct: 0.05 };
  const { r, t } = partialRun([[100, 106, 99, 104], [104, 104, 99, 99], [99, 107, 98, 106], [106, 106, 106, 106]], HALF, 'long', cfg);
  close(r.trades.reduce((x, y) => x + y.pnl, 0), r.metrics.finalEquity - 1000, 1e-8);
  assert.equal(r.perSymbol[0].trades, r.trades.length);
  close(t.pnl, (t.exitPrice - t.entryPrice) * t.qty - t.fees, 1e-8);
  // 합성 캔들 여러 전략에서도 성립
  for (const side of ['long', 'short'] as const) {
    const s = newStrategy({ side, entry: { rule: newGroup('AND', [newCondition(ind('TAKER_BUY'), '>', val(52)), newCondition(price('close'), '>', ind('VWAP'))]), sizing: { type: 'percentOfEquity', value: 30 } }, exit: { rule: newGroup('OR', []), stopLossPct: 2, trailingStopPct: 4, ...HALF } });
    const x = runBacktest(s, syntheticCandles(1500));
    assert.ok(x.trades.some((y) => y.partial) && x.trades.some((y) => !y.partial));
    close(x.trades.reduce((p, y) => p + y.pnl, 0), x.metrics.finalEquity - 10_000, 1e-5);
  }
});

test('분할 익절: 검사·설명·AI 글', () => {
  const base = strategyTemplates().find((t) => t.exit.takeProfitRR)!;
  const errs = (partial: Strategy['exit']['partial'], exit: Partial<Strategy['exit']> = {}) =>
    validateStrategy({ ...base, exit: { rule: newGroup('OR', []), stopLossPct: 2, takeProfitRR: 3, partial, ...exit } }).filter((i) => i.path === 'exit.partial');
  assert.equal(errs({ rr: 2, sellPct: 50 }).length, 0);
  for (const bad of [{ rr: 3, sellPct: 50 }, { sellPct: 50 }, { rr: 1, sellPct: 100 }, { rr: 1, sellPct: 0 }, { pct: 6, sellPct: 50 }]) assert.ok(errs(bad).length, JSON.stringify(bad));
  assert.ok(errs({ rr: 1, sellPct: 50 }, { stopLossPct: undefined, trailingStopPct: 3, takeProfitRR: undefined }).length);
  const s = { ...base, exit: { ...base.exit, partial: { rr: 1, sellPct: 40, breakeven: true } } };
  assert.match(JSON.stringify(explainStrategy(s)), /분할 익절: 손절 폭의 1배만큼 오르면 40%만 먼저 팔기/);
  assert.deepEqual(parseStrategyJson(JSON.stringify(s)).strategy!.exit.partial, s.exit.partial);
  assert.match(aiStrategyPrompt(''), /"sellPct"/);
});

for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    failed++;
    console.error(`✗ ${name}\n  ${(e as Error).message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
