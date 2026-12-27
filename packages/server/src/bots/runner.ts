import {
  applyPartial,
  checkRiskExit,
  closedTrade,
  decideOnClose,
  entryLevels,
  IndicatorCache,
  isMultiSymbol,
  maxPositionsOf,
  positionValue,
  quoteToSpend,
  riskLevels,
  TIMEFRAME_MS,
  updatePeak,
  warmupBars,
  type Candle,
  type EvalTrace,
  type ExitReason,
  type Position,
  type Trade,
} from '@auto-trader/core';
import { fetchKlineRange, fetchKlines } from '../binance/rest';
import type { KlineEvent, MarketStream } from '../binance/stream';
import { mapLimit, resolveUniverse } from '../binance/universe';
import { OrderUnknownError, type Broker, type Fill, type Guard } from '../brokers/types';
import type { Bot, BotLog, PendingOrder, Store } from '../store';

const WARMUP = 500; // 지표 계산용 과거 봉 수 (전략이 더 필요하면 그만큼: 예) 상대 거래량 = 지난 n일)
const MAX_CANDLES = 1000;
const PRIME_BARS = 300; // 시작 시 단계 블록 상태를 미리 진행시킬 과거 봉 수
/** 같은 시각에 마감한 봉들을 모으는 시간. 다 모은 뒤 신호를 우선순위대로 처리 */
const FLUSH_MS = 1500;
const BACKFILL_CONCURRENCY = 8;
const MAX_TRACES = 60;
/** 실전: 거래소에 걸어 둔 손절 주문이 체결됐는지·빠졌는지 확인하는 간격 */
const TEND_MS = 20_000;
/** 청산에 실패하면 이만큼 쉬고 다시 시도 (틱마다 주문을 쏟아내지 않게) */
const RETRY_MS = 5_000;
/** 트레일링: 손절가가 이만큼(%) 유리해졌을 때만 거래소 주문을 다시 건다 */
const TRAIL_STEP_PCT = 0.2;

export type RunnerEvent =
  | { type: 'bot'; bot: Bot }
  | { type: 'log'; botId: string; log: BotLog }
  | { type: 'trade'; botId: string; trade: Trade }
  | { type: 'tick'; botId: string; symbol: string; price: number; time: number };

const GUARD_ERROR = '거래소에 손절 주문을 걸지 못함';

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
  /** 중지하는 중 — 새 진입 금지 */
  private halting = false;
  private tendTimer?: NodeJS.Timeout;
  private tending = false;
  private retryAt = new Map<string, number>();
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
    /** 정리 중(draining)인 봇이 보유 종목을 모두 정리했을 때 */
    private onDrained: () => void,
  ) {
    bot.positions ??= {};
    bot.prices ??= {};
    bot.watch ??= {};
    bot.traces ??= {};
    bot.seqState ??= {};
    bot.guards ??= {};
    bot.pending ??= {};
  }

  get id() {
    return this.bot.id;
  }

  private get multi() {
    return isMultiSymbol(this.bot.strategy);
  }

  async start() {
    const s = this.bot.strategy;
    await this.reconcile();
    this.throwIfStopped();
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
    if (this.broker.live) {
      this.tendTimer = setInterval(() => void this.tend(), TEND_MS);
      await this.tend(); // 손절 주문이 빠진 보유 종목이 있으면 바로 건다
    }
    this.checkDrained();
  }

  /** keepRunning=true: 서버 종료 시 — 상태를 running 으로 남겨 재시작 때 자동 복구 */
  stop(reason = '사용자 중지', keepRunning = false) {
    this.stopped = true;
    clearInterval(this.tendTimer);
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
      if (!this.acting.has(sym) && (this.retryAt.get(sym) ?? 0) <= now) {
        const hit = checkRiskExit(this.bot.strategy, pos, { open: price, high: price, low: price });
        if (hit) return this.exit(sym, price, hit.reason, hit.portion);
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
      if (this.stopped || this.halting || this.bot.draining) break;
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
    if (this.bot.pending![sym]) return false; // 앞 주문의 결과를 아직 모름
    this.acting.add(sym);
    try {
      const free = await this.broker.freeQuote();
      const spend = quoteToSpend(s.entry.sizing, free, await this.equity());
      if (spend <= 0) {
        this.log('warn', `${sym}: 진입 신호, 그러나 가용 잔고 부족 (${free.toFixed(2)} USDT)`);
        return false;
      }
      if (this.broker.live) {
        // 손절을 거래소에 걸 수 없는 종목·금액이면 사지 않음
        const lv = riskLevels(s, this.makePosition(sym, { price, qty: 0, quote: 0, fee: 0, time: 0 }, signalStop, signalTake));
        // 분할 익절이 있으면 작은 쪽 조각도 거래소 최소 금액을 넘어야 팔고 손절을 걸 수 있음
        const sell = (s.exit.partial?.sellPct ?? 0) / 100;
        const share = sell > 0 && sell < 1 ? Math.min(sell, 1 - sell) : 1;
        const problem = await this.broker.live.guardProblem(sym, spend, price, lv.stop, lv.take, share);
        if (problem) {
          this.log('warn', `${sym}: 진입 안 함 — ${problem}`);
          return false;
        }
      }
      if (this.stopped || this.halting) return false;
      const id = this.track(sym, { kind: 'open', signalStop, signalTake });
      const fill = await this.broker.open(side, sym, spend, price, id);
      this.recordEntry(sym, fill, signalStop, signalTake);
      await this.placeGuard(sym);
      return true;
    } catch (err) {
      this.orderFailed(sym, '진입', err as Error);
      return false;
    } finally {
      this.acting.delete(sym);
      this.persist();
    }
  }

  /** portion 이 있으면 그 비율만 팔고(분할 익절) 나머지는 새 손절을 걸어 계속 보유 */
  async exit(sym: string, price: number, reason: ExitReason, portion?: number) {
    if (!this.bot.positions[sym] || this.acting.has(sym) || this.bot.pending![sym]) return;
    this.acting.add(sym);
    try {
      if (portion && !(await this.canSplit(sym, price, portion))) return;
      // 거래소에 걸어 둔 손절부터 취소. 그 사이 체결됐으면 그 결과를 기록하고 또 팔지 않음
      const g = this.bot.guards![sym];
      if (g) {
        const r = await this.broker.live!.releaseGuard(sym, g);
        delete this.bot.guards![sym];
        if (r.state === 'filled') {
          await this.recordGuardFill(sym, r.fill, r.reason);
          if (portion) return void (await this.placeGuard(sym)); // 거래소가 먼저 팔았으면 분할 익절은 다음 시세에서 다시 판단
        } else this.save();
      }
      const pos = this.bot.positions[sym];
      if (!pos) return;
      const id = this.track(sym, { kind: 'close', reason, ...(portion ? { part: true } : {}) });
      const fill = await this.broker.close(pos.side ?? 'long', sym, pos.qty * (portion ?? 1), price, pos.entryPrice, id);
      if (portion) {
        this.recordPart(sym, fill);
        await this.placeGuard(sym);
      } else this.recordExit(sym, fill, reason);
    } catch (err) {
      this.retryAt.set(sym, Date.now() + RETRY_MS);
      this.orderFailed(sym, '청산', err as Error);
      // 취소는 됐는데 매도에 실패 → 손절 없는 상태로 두지 않음
      await this.placeGuard(sym);
    } finally {
      this.acting.delete(sym);
      this.persist();
      this.checkDrained();
    }
  }

  /** 실전: 나눈 두 조각이 모두 거래소 최소 금액을 넘는지. 안 되면 나누지 않고 최종 목표·손절까지 그대로 들고 간다 */
  private async canSplit(sym: string, price: number, portion: number): Promise<boolean> {
    if (!this.broker.live) return true;
    const pos = this.bot.positions[sym];
    const { minNotional } = await this.broker.live.holding(sym);
    const rest = applyPartial(this.bot.strategy, pos, { price, qty: pos.qty * portion, fee: 0, time: 0 });
    const stop = riskLevels(this.bot.strategy, rest).stop ?? price;
    if (pos.qty * portion * price >= minNotional * 1.02 && rest.qty * Math.min(stop, price) >= minNotional * 1.02) return true;
    delete pos.partialPrice;
    this.log('warn', `${sym}: 나눠 팔기에는 금액이 작아(최소 ${minNotional} USDT) 분할 익절을 건너뜁니다`);
    this.save();
    return false;
  }

  // ───────── 주문 기록 (서버가 도중에 죽어도 잃지 않게) ─────────

  private orderId(kind: 'o' | 'c' | 's' | 't') {
    return `${this.bot.id}-${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  }

  /** 실전: 주문 번호를 보내기 전에 디스크에 남긴다 */
  private track(sym: string, p: Omit<PendingOrder, 'id' | 'at'>) {
    const id = this.orderId(p.kind === 'open' ? 'o' : 'c');
    if (this.broker.live) {
      this.bot.pending![sym] = { ...p, id, at: Date.now() };
      this.save();
    }
    return id;
  }

  /** 결과를 모르는 주문만 남겨 두고(나중에 조회) 실패가 확실하면 지운다 */
  private orderFailed(sym: string, what: string, err: Error) {
    if (!(err instanceof OrderUnknownError)) delete this.bot.pending![sym];
    this.log('error', `${sym} ${what} 실패: ${err.message}`);
  }

  private makePosition(sym: string, fill: Fill, signalStop?: number, signalTake?: number): Position {
    const s = this.bot.strategy;
    const side = s.side ?? 'long';
    return {
      symbol: sym,
      side,
      qty: fill.qty,
      entryPrice: fill.price,
      entryTime: fill.time,
      barsHeld: 0,
      peakPrice: fill.price,
      entryFee: fill.fee,
      // 체결가가 손절가를 이미 지나친 경우에도 손절 기준은 남겨서 바로 정리되게 함
      ...(entryLevels(s, side, fill.price, signalStop, signalTake) ?? { stopPrice: signalStop }),
    };
  }

  private recordEntry(sym: string, fill: Fill, signalStop?: number, signalTake?: number) {
    const pos = this.makePosition(sym, fill, signalStop, signalTake);
    this.bot.positions[sym] = pos;
    delete this.bot.pending![sym];
    delete this.bot.watch![sym];
    this.save();
    const lvText = [pos.stopPrice && `손절 ${pos.stopPrice.toPrecision(6)}`, pos.takePrice && `목표 ${pos.takePrice.toPrecision(6)}`].filter(Boolean).join(', ');
    this.log(
      'trade',
      `${sym} ${pos.side === 'long' ? '롱 매수' : '숏 진입'} ${fill.qty.toPrecision(6)} @ ${fill.price.toPrecision(6)} (${fill.quote.toFixed(2)} USDT)${lvText ? ` · ${lvText}` : ''}`,
    );
  }

  /** 분할 익절 체결: 나머지는 계속 보유. 거래 기록은 다 정리했을 때 합쳐서 1건으로 남긴다 */
  private recordPart(sym: string, fill: Fill) {
    const next = applyPartial(this.bot.strategy, this.bot.positions[sym], fill);
    this.bot.positions[sym] = next;
    delete this.bot.pending![sym];
    this.save();
    const pnl = next.partial!.pnl;
    this.log(
      'trade',
      `${sym} 분할 익절 ${fill.qty.toPrecision(6)} @ ${fill.price.toPrecision(6)} → ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USDT · 남은 수량 ${next.qty.toPrecision(6)}${next.stopPrice ? `, 손절 ${next.stopPrice.toPrecision(6)}` : ''}`,
    );
  }

  /** partial: 일부만 팔렸으면 나머지를 포지션에 남김 */
  private recordExit(sym: string, fill: Fill, reason: ExitReason, partial = false) {
    const pos = this.bot.positions[sym];
    const side = pos.side ?? 'long';
    const share = partial ? fill.qty / pos.qty : 1;
    const entryFee = pos.entryFee * share;
    const trade = closedTrade({ ...pos, side, qty: fill.qty, entryFee }, fill, reason);
    const { pnl } = trade;
    // 앞서 나눠 판 부분은 이번 기록에 합쳤으므로 나머지에는 남기지 않음
    if (partial) this.bot.positions[sym] = { ...pos, qty: pos.qty - fill.qty, entryFee: pos.entryFee - entryFee, partial: undefined };
    else delete this.bot.positions[sym];
    delete this.bot.pending![sym];
    this.store.addTrade(this.bot.id, trade);
    this.save();
    this.emit({ type: 'trade', botId: this.bot.id, trade });
    this.log(
      'trade',
      `${sym} ${side === 'long' ? '매도' : '숏 청산'}(${reason}${partial ? ', 일부' : ''}) @ ${fill.price.toPrecision(6)} → ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USDT (${trade.pnlPct.toFixed(2)}%)`,
    );
  }

  /** 거래소에 걸어 둔 주문이 체결됨. 팔 수 있을 만큼 남았으면 나머지는 포지션에 남긴다 */
  private async recordGuardFill(sym: string, fill: Fill, reason: ExitReason) {
    const { minNotional } = await this.broker.live!.holding(sym);
    const left = this.bot.positions[sym].qty - fill.qty;
    delete this.bot.guards![sym];
    this.recordExit(sym, fill, reason, left * fill.price >= minNotional);
  }

  // ───────── 실전: 거래소에 걸어 둔 손절 돌보기 ─────────

  /** 보유 종목의 손절(·익절)을 거래소에 건다. 실패해도 서버가 계속 지켜보고, 다음 확인 때 다시 건다 */
  private async placeGuard(sym: string) {
    const live = this.broker.live;
    const pos = this.bot.positions[sym];
    if (!live || !pos || this.bot.guards![sym] || this.bot.pending![sym]) return;
    const lv = riskLevels(this.bot.strategy, pos);
    if (lv.stop === undefined) return;
    const g: Guard = {
      stopId: this.orderId('s'),
      ...(lv.take !== undefined ? { takeId: this.orderId('t'), take: lv.take } : {}),
      stop: lv.stop,
      stopReason: lv.stopReason === 'trailingStop' ? 'trailingStop' : 'stopLoss',
      at: Date.now(),
      placed: false,
    };
    this.bot.guards![sym] = g;
    this.save();
    try {
      await live.placeGuard(sym, pos.qty, g);
      g.placed = true;
      this.log('info', `${sym}: 거래소에 손절 ${g.stop.toPrecision(6)}${g.take ? ` · 익절 ${g.take.toPrecision(6)}` : ''} 주문을 걸었습니다`);
      if (this.bot.lastError?.startsWith(GUARD_ERROR)) this.bot.lastError = undefined;
    } catch (err) {
      // 거절이 확실하면 지우고 다음에 다시 건다. 결과를 모르면 남겨 두고 조회
      if (!(err as { uncertain?: boolean }).uncertain) delete this.bot.guards![sym];
      this.bot.lastError = `${GUARD_ERROR}: ${sym} — ${(err as Error).message}`;
      this.log('error', `${sym}: 거래소에 손절 주문을 걸지 못했습니다. 서버가 직접 지켜보면서 다시 시도합니다 — ${(err as Error).message}`);
    }
    this.save();
  }

  /** 주기적으로: 결과를 모르는 주문 확인, 체결된 손절 기록, 빠진 손절 다시 걸기, 트레일링 손절 올리기 */
  private async tend() {
    if (this.tending || this.stopped) return;
    this.tending = true;
    try {
      for (const sym of new Set([...Object.keys(this.bot.pending!), ...Object.keys(this.bot.positions)])) {
        if (this.stopped) break;
        if (this.acting.has(sym)) continue;
        this.acting.add(sym);
        try {
          await this.tendSymbol(sym);
        } catch (err) {
          this.log('warn', `${sym}: 거래소 확인 실패, 잠시 뒤 다시 확인합니다 — ${(err as Error).message}`);
        } finally {
          this.acting.delete(sym);
        }
      }
      this.persist();
      this.checkDrained();
    } finally {
      this.tending = false;
    }
  }

  private async tendSymbol(sym: string) {
    const live = this.broker.live!;
    await this.resolvePending(sym);
    const pos = this.bot.positions[sym];
    if (!pos || this.bot.pending![sym]) return;
    const g = this.bot.guards![sym];
    if (g) {
      const r = await live.guardState(sym, g);
      if (r.state === 'filled') await this.recordGuardFill(sym, r.fill, r.reason);
      else if (r.state === 'none') {
        if (!g.placed && Date.now() - g.at < live.settleMs) return; // 아직 도착하지 않았을 수 있음
        delete this.bot.guards![sym];
        if (g.placed) this.log('warn', `${sym}: 거래소의 손절 주문이 취소돼 있어 다시 겁니다`);
      } else {
        g.placed = true;
        const lv = riskLevels(this.bot.strategy, pos);
        if (lv.stop !== undefined && lv.stop > g.stop * (1 + TRAIL_STEP_PCT / 100)) {
          const released = await live.releaseGuard(sym, g);
          delete this.bot.guards![sym];
          if (released.state === 'filled') await this.recordGuardFill(sym, released.fill, released.reason);
        }
      }
    }
    await this.placeGuard(sym);
  }

  /** 결과를 모르던 주문을 같은 번호로 조회해 확정 */
  private async resolvePending(sym: string) {
    const p = this.bot.pending![sym];
    if (!p) return;
    const live = this.broker.live!;
    const fill = await live.lookup(sym, p.id);
    if (!fill && Date.now() - p.at < live.settleMs) return; // 아직 도착하지 않았을 수 있음
    if (!fill) {
      delete this.bot.pending![sym];
      this.log('info', `${sym}: 확인 결과 ${p.kind === 'open' ? '매수' : '매도'} 주문은 체결되지 않았습니다`);
    } else if (p.kind === 'open') {
      this.log('info', `${sym}: 확인 결과 매수가 체결돼 있어 포지션으로 기록합니다`);
      this.recordEntry(sym, fill, p.signalStop, p.signalTake);
    } else {
      this.log('info', `${sym}: 확인 결과 매도가 체결돼 있어 기록합니다`);
      if (p.part) this.recordPart(sym, fill);
      else this.recordExit(sym, fill, p.reason ?? 'manual');
    }
    this.save();
  }

  /** 시작할 때: 서버가 꺼져 있던 동안의 주문 결과와 거래소의 실제 잔고를 봇 기록과 맞춘다 */
  private async reconcile() {
    const live = this.broker.live;
    if (!live) return;
    for (const [sym, p] of Object.entries(this.bot.pending!)) {
      const wait = p.at + live.settleMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      await this.resolvePending(sym);
    }
    for (const [sym, pos] of Object.entries(this.bot.positions)) {
      const g = this.bot.guards![sym];
      if (g) {
        const r = await live.guardState(sym, g);
        if (r.state === 'filled') {
          this.log('info', `${sym}: 봇이 꺼져 있던 동안 거래소의 손절·익절 주문이 체결됐습니다`);
          await this.recordGuardFill(sym, r.fill, r.reason);
        }
      }
      const now = this.bot.positions[sym];
      if (!now) continue;
      const { qty, minNotional } = await live.holding(sym);
      if (qty >= now.qty * 0.995) continue;
      const others = this.store.listBots().some((b) => b.id !== this.bot.id && b.mode === 'live' && b.positions?.[sym]);
      if (others) {
        this.log('warn', `${sym}: 거래소 잔고(${qty})가 기록보다 적습니다. 다른 실전 봇도 이 코인을 들고 있어 자동으로 맞추지 않았습니다. 직접 확인하세요`);
      } else if (qty * now.entryPrice < minNotional) {
        delete this.bot.positions[sym];
        this.log('warn', `${sym}: 거래소에 이 코인이 없어 보유 목록에서 뺐습니다 (밖에서 직접 판 것으로 보임, 손익은 기록하지 않음)`);
      } else {
        this.bot.positions[sym] = { ...now, qty, entryFee: (now.entryFee * qty) / now.qty };
        this.log('warn', `${sym}: 거래소 잔고에 맞춰 보유 수량을 ${now.qty} → ${qty} 로 고쳤습니다`);
      }
      this.save();
    }
  }

  // ───────── 중지 ─────────

  /** 보유 중이거나 결과를 모르는 주문이 있음 */
  get holding() {
    return Object.keys(this.bot.positions).length + Object.keys(this.bot.pending!).length > 0;
  }

  /** 새 진입만 멈추고 보유 종목은 손절·목표가까지 지켜본다. false 면 다시 진입 */
  setDraining(on: boolean) {
    this.bot.draining = on || undefined;
    this.log('info', on ? '새 진입을 멈췄습니다. 보유 종목을 모두 정리하면 자동으로 중지합니다' : '새 진입을 다시 시작합니다');
    this.save(); // 직후에 서버가 꺼져도 다시 매수하지 않게
    this.persist();
    this.checkDrained();
  }

  private checkDrained() {
    if (this.bot.draining && !this.stopped && !this.holding) setTimeout(() => !this.stopped && !this.holding && this.bot.draining && this.onDrained(), 0);
  }

  /** 중지 직전: 새 진입을 막고 진행 중인 주문이 끝나길 기다린다 */
  async halt() {
    this.halting = true;
    for (let i = 0; i < 200 && this.acting.size; i++) await new Promise((r) => setTimeout(r, 100));
  }

  /** 중지를 취소 (청산 실패 등) */
  unhalt() {
    this.halting = false;
  }

  async closeAll(symbol?: string) {
    for (const sym of Object.keys(this.bot.positions)) {
      if (symbol && sym !== symbol) continue;
      const p = this.bot.positions[sym];
      await this.exit(sym, this.bot.prices![sym] ?? p.entryPrice, 'manual');
    }
  }

  /** 주문 기록은 미루지 않고 바로 디스크에 쓴다 */
  private save() {
    this.store.putBot(this.bot);
    if (this.broker.live) this.store.flush();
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
