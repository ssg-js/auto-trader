import {
  checkRiskExit,
  decideOnClose,
  entryLevels,
  IndicatorCache,
  isMultiSymbol,
  maxPositionsOf,
  positionValue,
  quoteToSpend,
  realizedPnl,
  TIMEFRAME_MS,
  updatePeak,
  warmupBars,
  type Candle,
  type EvalTrace,
  type ExitReason,
  type Trade,
} from '@auto-trader/core';
import { fetchKlineRange, fetchKlines } from '../binance/rest';
import type { KlineEvent, MarketStream } from '../binance/stream';
import { mapLimit, resolveUniverse } from '../binance/universe';
import type { Broker } from '../brokers/types';
import type { Bot, BotLog, Store } from '../store';

const WARMUP = 500; // 지표 계산용 과거 봉 수 (전략이 더 필요하면 그만큼: 예) 상대 거래량 = 지난 n일)
const MAX_CANDLES = 1000;
const PRIME_BARS = 300; // 시작 시 단계 블록 상태를 미리 진행시킬 과거 봉 수
/** 같은 시각에 마감한 봉들을 모으는 시간. 다 모은 뒤 신호를 우선순위대로 처리 */
const FLUSH_MS = 1500;
const BACKFILL_CONCURRENCY = 8;
const MAX_TRACES = 60;

export type RunnerEvent =
  | { type: 'bot'; bot: Bot }
  | { type: 'log'; botId: string; log: BotLog }
  | { type: 'trade'; botId: string; trade: Trade }
  | { type: 'tick'; botId: string; symbol: string; price: number; time: number };

/** 시작하는 도중에 중지됨 (오류 아님) */
export class BotStoppedError extends Error {
  constructor() {
    super('시작하는 중에 중지했습니다');
  }
}

/**
 * 봇 1개의 실시간 실행기 — 종목 1개든 수백 개든 같은 구조. 모의/실전 차이는 주입되는 Broker 뿐.
 *  - 진행 중 봉(틱): 보유 종목이면 손절/익절/트레일링 즉시 체크
 *  - 마감 봉: 같은 시각 마감분을 잠깐 모아서(FLUSH_MS) 종목별로 core.decideOnClose →
 *             청산은 바로, 진입은 우선순위(목록 순서 = 거래대금 순)대로 남은 자리만큼
 */
export class BotRunner {
  private candles = new Map<string, Candle[]>();
  private unsubscribe?: () => void;
  private acting = new Set<string>();
  private closed = new Set<string>();
  private flushTimer?: NodeJS.Timeout;
  private lastTickEmit = new Map<string, number>();
  private rank = new Map<string, number>();
  private stopped = false;
  /** 메모리에 들고 있게 될 봉 수 (종목 수 × 종목당 최대 보관 봉) */
  heldCandles = 0;

  constructor(
    private bot: Bot,
    private store: Store,
    private stream: MarketStream,
    private broker: Broker,
    private net: 'mainnet' | 'testnet',
    private emit: (e: RunnerEvent) => void,
    /** 다른 봇들이 쓰고 남은 봉 수 */
    private candleRoom: () => number,
  ) {
    bot.positions ??= {};
    bot.prices ??= {};
    bot.watch ??= {};
    bot.traces ??= {};
    bot.seqState ??= {};
  }

  get id() {
    return this.bot.id;
  }

  private get multi() {
    return isMultiSymbol(this.bot.strategy);
  }

  async start() {
    const s = this.bot.strategy;
    const universe = await resolveUniverse(s, this.net);
    this.throwIfStopped();
    // 대상 목록에서 빠졌더라도 보유 중인 종목은 계속 관리
    const symbols = [...new Set([...universe.map((u) => u.symbol), ...Object.keys(this.bot.positions)])];
    if (!symbols.length) throw new Error('조건에 맞는 종목이 없습니다');
    symbols.forEach((sym, i) => this.rank.set(sym, i));

    // 보유 중인 봇은 손절을 계속 지켜봐야 하므로 막지 않음
    const need = symbols.length * this.keep;
    const room = this.candleRoom();
    if (need > room && !Object.keys(this.bot.positions).length) {
      const fit = Math.max(0, Math.floor(room / this.keep));
      throw new Error(
        `서버 메모리가 부족해 시작하지 않았습니다. 이 전략은 ${symbols.length}개 종목 × ${this.keep.toLocaleString()}봉이 필요한데, 지금은 ${fit}개 종목까지 됩니다. 종목 수를 줄이거나, 더 긴 봉 주기를 쓰거나, 다른 봇을 중지하세요.`,
      );
    }
    this.heldCandles = need;

    this.log('info', `시작: ${symbols.length}개 종목 · ${s.timeframe} · ${this.bot.mode === 'live' ? `실전/${this.net}` : '모의투자'} · 동시 보유 최대 ${maxPositionsOf(s)}`);
    const results = await mapLimit(symbols, BACKFILL_CONCURRENCY, async (sym) => {
      if (!this.stopped) await this.backfill(sym);
    });
    this.throwIfStopped();
    const ok = symbols.filter((sym, i) => results[i].status === 'fulfilled' || this.bot.positions[sym]);
    const failed = symbols.filter((sym) => !ok.includes(sym));
    if (failed.length) this.log('warn', `과거 시세를 못 받아 제외: ${failed.slice(0, 10).join(', ')}${failed.length > 10 ? ` 외 ${failed.length - 10}개` : ''}`);
    if (!ok.length) throw new Error((results[0] as PromiseRejectedResult).reason?.message ?? '시세 조회 실패');

    this.bot.symbols = ok;
    // 이전 실행의 단계 상태는 버리고 최근 과거 봉으로 다시 맞춘다 (끊긴 동안의 봉까지 반영)
    this.bot.seqState = {};
    this.bot.watch = {};
    for (const sym of ok) {
      this.primeSequences(sym);
      await new Promise((r) => setImmediate(r)); // 종목이 많아도 준비하는 동안 다른 봇·화면 요청이 멈추지 않게
      this.throwIfStopped();
    }
    const watching = Object.keys(this.bot.watch);
    if (watching.length) this.log('info', `단계 진행 중인 종목 ${watching.length}개: ${watching.slice(0, 8).join(', ')}${watching.length > 8 ? ' …' : ''}`);

    this.unsubscribe = this.stream.subscribeMany(ok, s.timeframe, (e) => {
      this.onKline(e).catch((err) => this.log('error', `${e.symbol}: ${(err as Error).message}`));
    });
    this.bot.status = 'running';
    this.bot.startedAt = Date.now();
    this.bot.lastError = undefined;
    this.persist();
  }

  /** keepRunning=true: 서버 종료 시 — 상태를 running 으로 남겨 재시작 때 자동 복구 */
  stop(reason = '사용자 중지', keepRunning = false) {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearTimeout(this.flushTimer);
    if (this.bot.status === 'running' && !keepRunning) this.bot.status = 'stopped';
    this.bot.stoppedAt = Date.now();
    this.log('info', `중지: ${reason}`);
    this.persist();
  }

  /** 준비(시세 받기)하는 동안 중지·삭제됐으면 여기서 끝냄 — 안 그러면 지운 봇이 되살아나 매매한다 */
  private throwIfStopped() {
    if (this.stopped) throw new BotStoppedError();
  }

  /** 이 전략에 필요한 과거 봉 수 */
  private get warmup() {
    return Math.max(WARMUP, warmupBars(this.bot.strategy));
  }

  /** 종목당 메모리에 보관하는 최대 봉 수 */
  private get keep() {
    return Math.max(MAX_CANDLES, this.warmup + 100);
  }

  private async backfill(symbol: string) {
    const tf = this.bot.strategy.timeframe;
    const need = this.warmup + 1;
    const raw =
      need <= 1000
        ? await fetchKlines(symbol, tf, { limit: need, net: this.net })
        : await fetchKlineRange(symbol, tf, Date.now() - need * TIMEFRAME_MS[tf], Date.now(), this.net);
    this.candles.set(
      symbol,
      raw.filter((c) => c.closeTime < Date.now()),
    );
  }

  /**
   * 단계 블록(예: 첫 바닥 → 장악형 → 두 번째 바닥)은 여러 봉에 걸친 상태가 필요하다.
   * 봇을 막 켰을 때 이미 1단계가 지나간 상황을 놓치지 않도록, 최근 과거 봉으로 상태만 미리 진행시킨다 (주문 없음).
   */
  private primeSequences(symbol: string) {
    const candles = this.candles.get(symbol);
    if (!candles?.length || this.bot.positions[symbol]) return;
    const seq = (this.bot.seqState![symbol] = {});
    const cache = new IndicatorCache(candles);
    const start = Math.max(0, candles.length - PRIME_BARS);
    let trace: EvalTrace | undefined;
    // 마지막 봉은 제외: 이미 지나간 진입 신호로 늦게 들어가지 않기 위함
    for (let i = start; i < candles.length - 1; i++) {
      trace = decideOnClose(this.bot.strategy, { candles, cache, index: i, position: null, seq }, i === candles.length - 2).trace;
    }
    this.bot.prices![symbol] = candles[candles.length - 1]?.close;
    this.updateWatch(symbol, trace);
  }

  private async onKline(e: KlineEvent) {
    const sym = e.symbol;
    const price = e.candle.close;
    this.bot.prices![sym] = price;

    const pos = this.bot.positions[sym];
    if (pos) {
      const now = Date.now();
      if (now - (this.lastTickEmit.get(sym) ?? 0) > 1000) {
        this.lastTickEmit.set(sym, now);
        this.emit({ type: 'tick', botId: this.bot.id, symbol: sym, price, time: now });
      }
      if (!this.acting.has(sym)) {
        const hit = checkRiskExit(this.bot.strategy, pos, { open: price, high: price, low: price });
        if (hit) return this.exit(sym, price, hit.reason);
        updatePeak(pos, { high: price, low: price });
      }
    }

    if (!e.closed) return;

    const list = this.candles.get(sym) ?? [];
    const last = list[list.length - 1];
    const step = TIMEFRAME_MS[this.bot.strategy.timeframe];
    if (last && e.candle.openTime > last.openTime + step) {
      this.log('warn', `${sym}: 누락된 봉 감지 → 재동기화`);
      await this.backfill(sym);
    } else if (!last || e.candle.openTime > last.openTime) {
      list.push(e.candle);
      if (list.length > this.keep) list.splice(0, list.length - this.keep);
      this.candles.set(sym, list);
    }
    this.bot.lastCandleTime = Math.max(this.bot.lastCandleTime ?? 0, e.candle.closeTime);

    this.closed.add(sym);
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      this.flush().catch((err) => this.log('error', `평가 오류: ${(err as Error).message}`));
    }, FLUSH_MS);
  }

  /** 마감된 봉들을 한꺼번에 평가 */
  private async flush() {
    if (this.stopped) return;
    const syms = [...this.closed].sort((a, b) => (this.rank.get(a) ?? 1e9) - (this.rank.get(b) ?? 1e9));
    this.closed.clear();
    const s = this.bot.strategy;
    const candidates: { sym: string; price: number; stop?: number; take?: number }[] = [];

    for (const sym of syms) {
      const candles = this.candles.get(sym);
      if (!candles?.length) continue;
      const pos = this.bot.positions[sym] ?? null;
      if (pos) pos.barsHeld++;
      const price = candles[candles.length - 1].close;
      const d = decideOnClose(
        s,
        {
          candles,
          cache: new IndicatorCache(candles),
          index: candles.length - 1,
          position: pos,
          price,
          seq: (this.bot.seqState![sym] ??= {}),
          onStage: (st) => {
            if (st.stage < st.total) this.log('info', `${sym}: ${st.stage}/${st.total} 단계 충족`);
          },
        },
        true,
      );
      this.updateWatch(sym, d.trace);
      if (d.action === 'exit' && !this.acting.has(sym)) await this.exit(sym, price, d.reason);
      else if (d.action === 'enter') candidates.push({ sym, price, stop: d.stopPrice, take: d.takePrice });
    }

    let free = maxPositionsOf(s) - Object.keys(this.bot.positions).length;
    for (const c of candidates) {
      if (this.stopped) break;
      if (free <= 0) {
        this.log('info', `${c.sym}: 진입 신호, 그러나 동시 보유 한도(${maxPositionsOf(s)}) 가득 참`);
        continue;
      }
      if (await this.enter(c.sym, c.price, c.stop, c.take)) free--;
    }

    if (syms.length) this.store.addEquity(this.bot.id, { time: this.bot.lastCandleTime ?? Date.now(), equity: await this.equity() });
    this.persist();
  }

  /** 단계 진행 중인 종목(감시 목록)과 화면 표시용 트레이스 갱신 */
  private updateWatch(sym: string, trace?: EvalTrace) {
    if (!trace) return;
    let stage = 0;
    let total = 0;
    for (const t of Object.values(trace)) {
      if (t.stage !== undefined && t.total) {
        stage = Math.max(stage, t.result ? 0 : t.stage);
        total = Math.max(total, t.total);
      }
    }
    const w = this.bot.watch!;
    if (stage > 0) w[sym] = { stage, total, since: w[sym]?.stage === stage ? w[sym].since : Date.now() };
    else delete w[sym];

    const traces = this.bot.traces!;
    if (!this.multi || stage > 0 || this.bot.positions[sym]) traces[sym] = trace;
    else delete traces[sym];
    const keys = Object.keys(traces);
    if (keys.length > MAX_TRACES) for (const k of keys.slice(0, keys.length - MAX_TRACES)) delete traces[k];
  }

  private async equity() {
    let pos = 0;
    for (const [sym, p] of Object.entries(this.bot.positions)) pos += positionValue(p, this.bot.prices![sym] ?? p.entryPrice);
    const cash = this.bot.paper ? this.bot.paper.cash : await this.broker.freeQuote().catch(() => 0);
    return cash + pos;
  }

  private async enter(sym: string, price: number, signalStop?: number, signalTake?: number): Promise<boolean> {
    const s = this.bot.strategy;
    const side = s.side ?? 'long';
    if (this.bot.positions[sym] || this.acting.has(sym)) return false;
    // 주문 전에 손절가가 유효한지 확인 (구조적 손절가가 이미 뚫렸으면 진입 안 함)
    if (!entryLevels(s, side, price, signalStop, signalTake)) {
      this.log(
        'warn',
        `${sym}: 진입 신호 무시 — 손절가(${signalStop?.toPrecision(6) ?? '-'}) 또는 목표가(${signalTake?.toPrecision(6) ?? '-'})를 계산할 수 없거나 이미 지나침`,
      );
      return false;
    }
    this.acting.add(sym);
    try {
      const free = await this.broker.freeQuote();
      const spend = quoteToSpend(s.entry.sizing, free, await this.equity());
      if (spend <= 0) {
        this.log('warn', `${sym}: 진입 신호, 그러나 가용 잔고 부족 (${free.toFixed(2)} USDT)`);
        return false;
      }
      const fill = await this.broker.open(side, sym, spend, price);
      const lv = entryLevels(s, side, fill.price, signalStop, signalTake) ?? {};
      this.bot.positions[sym] = {
        symbol: sym,
        side,
        qty: fill.qty,
        entryPrice: fill.price,
        entryTime: fill.time,
        barsHeld: 0,
        peakPrice: fill.price,
        entryFee: fill.fee,
        ...lv,
      };
      delete this.bot.watch![sym];
      const lvText = [lv.stopPrice && `손절 ${lv.stopPrice.toPrecision(6)}`, lv.takePrice && `목표 ${lv.takePrice.toPrecision(6)}`].filter(Boolean).join(', ');
      this.log(
        'trade',
        `${sym} ${side === 'long' ? '롱 매수' : '숏 진입'} ${fill.qty.toPrecision(6)} @ ${fill.price.toPrecision(6)} (${fill.quote.toFixed(2)} USDT)${lvText ? ` · ${lvText}` : ''}`,
      );
      return true;
    } catch (err) {
      this.log('error', `${sym} 진입 실패: ${(err as Error).message}`);
      return false;
    } finally {
      this.acting.delete(sym);
      this.persist();
    }
  }

  async exit(sym: string, price: number, reason: ExitReason) {
    const pos = this.bot.positions[sym];
    if (!pos || this.acting.has(sym)) return;
    this.acting.add(sym);
    try {
      const side = pos.side ?? 'long';
      const fill = await this.broker.close(side, sym, pos.qty, price, pos.entryPrice);
      const { pnl, pnlPct } = realizedPnl({ ...pos, side, qty: fill.qty }, fill.price, fill.fee);
      const trade: Trade = {
        symbol: sym,
        side,
        entryTime: pos.entryTime,
        entryPrice: pos.entryPrice,
        exitTime: fill.time,
        exitPrice: fill.price,
        qty: fill.qty,
        fees: pos.entryFee + fill.fee,
        pnl,
        pnlPct,
        barsHeld: pos.barsHeld,
        exitReason: reason,
      };
      delete this.bot.positions[sym];
      this.store.addTrade(this.bot.id, trade);
      this.emit({ type: 'trade', botId: this.bot.id, trade });
      this.log(
        'trade',
        `${sym} ${side === 'long' ? '매도' : '숏 청산'}(${reason}) @ ${fill.price.toPrecision(6)} → ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USDT (${trade.pnlPct.toFixed(2)}%)`,
      );
    } catch (err) {
      this.log('error', `${sym} 청산 실패: ${(err as Error).message}`);
    } finally {
      this.acting.delete(sym);
      this.persist();
    }
  }

  async closeAll(symbol?: string) {
    for (const sym of Object.keys(this.bot.positions)) {
      if (symbol && sym !== symbol) continue;
      const p = this.bot.positions[sym];
      await this.exit(sym, this.bot.prices![sym] ?? p.entryPrice, 'manual');
    }
  }

  private log(level: BotLog['level'], message: string) {
    const log = { time: Date.now(), level, message };
    this.store.addLog(this.bot.id, log);
    this.emit({ type: 'log', botId: this.bot.id, log });
  }

  private persist() {
    this.store.putBot(this.bot);
    this.emit({ type: 'bot', bot: this.bot });
  }
}
