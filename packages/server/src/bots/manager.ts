import { EventEmitter } from 'node:events';
import { blockingIssues, uid, validateStrategy, type Strategy } from '@auto-trader/core';
import { MarketStream } from '../binance/stream';
import { BinanceBroker } from '../brokers/binance';
import { PaperBroker } from '../brokers/paper';
import { config } from '../config';
import type { Bot, BotMode, Store } from '../store';
import { BotRunner, BotStoppedError, type RunnerEvent } from './runner';

export const LIVE_CONFIRM_PHRASE = '실제 자금으로 매매합니다';

export interface CreateBotInput {
  name?: string;
  strategyId: string;
  mode: BotMode;
  paper?: { initialCapital?: number; feeRate?: number; slippagePct?: number };
  /** 실전 모드는 확인 문구를 정확히 입력해야 생성 가능 */
  confirm?: string;
}

export class BotManager extends EventEmitter {
  private runners = new Map<string, BotRunner>();
  /** 모의투자는 항상 메인넷 실시세, 실전은 설정에 따라 testnet/mainnet */
  private streams = {
    mainnet: new MarketStream('mainnet'),
    testnet: new MarketStream('testnet'),
  };

  constructor(private store: Store) {
    super();
  }

  private netFor(mode: BotMode) {
    return mode === 'live' && config.binance.testnet ? 'testnet' : 'mainnet';
  }

  create(input: CreateBotInput): Bot {
    const strategy = this.store.getStrategy(input.strategyId);
    if (!strategy) throw new Error('전략을 찾을 수 없습니다');
    const errors = blockingIssues(validateStrategy(strategy));
    if (errors.length) throw new Error(`전략 검증 실패: ${errors.map((e) => e.message).join(', ')}`);

    if (input.mode === 'live') {
      if (!config.live.enabled) throw new Error('서버에서 실전 매매가 비활성화되어 있습니다 (LIVE_TRADING_ENABLED)');
      if (input.confirm !== LIVE_CONFIRM_PHRASE) throw new Error(`실전 모드 확인 문구가 일치하지 않습니다: "${LIVE_CONFIRM_PHRASE}"`);
      if (!strategy.exit.stopLossPct && !strategy.exit.trailingStopPct && !strategy.exit.stopLossAt)
        throw new Error('실전 모드는 손절 또는 트레일링 스탑이 필수입니다');
      if (strategy.side === 'short') throw new Error('실전 숏은 아직 지원하지 않습니다 (현물 계정). 모의투자로 검증하세요');
    }

    const initial = input.paper?.initialCapital ?? 10_000;
    const bot: Bot = {
      id: uid('bot'),
      name: input.name?.trim() || `${strategy.name} · ${input.mode === 'live' ? '실전' : '모의'}`,
      mode: input.mode,
      strategy: structuredClone(strategy) as Strategy,
      status: 'stopped',
      positions: {},
      createdAt: Date.now(),
      ...(input.mode === 'paper'
        ? {
            paper: {
              initialCapital: initial,
              cash: initial,
              feeRate: input.paper?.feeRate ?? 0.001,
              slippagePct: input.paper?.slippagePct ?? 0.05,
            },
          }
        : {}),
    };
    return this.store.putBot(bot);
  }

  async start(id: string) {
    const bot = this.store.getBot(id);
    if (!bot) throw new Error('봇을 찾을 수 없습니다');
    if (this.runners.has(id)) return bot;
    if (bot.mode === 'live' && !config.live.enabled) throw new Error('서버에서 실전 매매가 비활성화되어 있습니다');
    const broker = bot.mode === 'paper' ? new PaperBroker(bot.paper!) : new BinanceBroker();
    const net = this.netFor(bot.mode);
    const runner = new BotRunner(bot, this.store, this.streams[net], broker, net, (e) => this.forward(e), () => {
      const held = [...this.runners.values()].reduce((a, r) => a + r.heldCandles, 0);
      return config.maxTotalCandles - held;
    });
    this.runners.set(id, runner);
    try {
      await runner.start();
    } catch (err) {
      // 도중에 중지·삭제됨: 상태는 stop() 이 이미 정리했고, 그 사이 새로 시작한 실행기를 건드리면 안 됨
      if (err instanceof BotStoppedError) throw err;
      this.runners.delete(id);
      bot.status = 'error';
      bot.lastError = (err as Error).message;
      this.store.putBot(bot);
      throw err;
    }
    return bot;
  }

  stop(id: string) {
    const r = this.runners.get(id);
    r?.stop();
    this.runners.delete(id);
    const bot = this.store.getBot(id);
    if (bot && bot.status !== 'error') {
      bot.status = 'stopped';
      this.store.putBot(bot);
    }
    return bot;
  }

  stopAll() {
    for (const id of [...this.runners.keys()]) this.stop(id);
  }

  remove(id: string) {
    this.stop(id);
    this.store.deleteBot(id);
  }

  /** 수동 청산 (긴급 탈출). symbol 없으면 전부 */
  async closePosition(id: string, symbol?: string) {
    const r = this.runners.get(id);
    const bot = this.store.getBot(id);
    if (!r || !bot || !Object.keys(bot.positions).length) throw new Error('실행 중인 봇에 열린 포지션이 없습니다');
    await r.closeAll(symbol);
    return this.store.getBot(id);
  }

  isRunning(id: string) {
    return this.runners.has(id);
  }

  /** 서버 재시작 시 실행 중이던 봇 복구 */
  async resume() {
    for (const bot of this.store.listBots()) {
      if (bot.status !== 'running') continue;
      // 상태는 running 그대로 둠: 복구 도중 서버가 다시 꺼져도 다음에 또 이어서 시작
      await this.start(bot.id).catch((err) => console.error(`[resume] ${bot.id}: ${err.message}`));
    }
  }

  private forward(e: RunnerEvent) {
    this.emit('event', e);
  }

  shutdown() {
    for (const r of this.runners.values()) r.stop('서버 종료', true);
    this.runners.clear();
    this.streams.mainnet.close();
    this.streams.testnet.close();
  }
}
