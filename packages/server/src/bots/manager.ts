import { EventEmitter } from 'node:events';
import { blockingIssues, uid, validateStrategy, type Strategy } from '@auto-trader/core';
import { MarketStream } from '../binance/stream';
import { BinanceBroker } from '../brokers/binance';
import { PaperBroker } from '../brokers/paper';
import { config } from '../config';
import type { Bot, BotMode, Store } from '../store';
import { BotRunner, BotStoppedError, type RunnerEvent } from './runner';

export const LIVE_CONFIRM_PHRASE = '실제 자금으로 매매합니다';

const RESUME_RETRY_MS = 30_000;

export interface CreateBotInput {
  name?: string;
  strategyId: string;
  mode: BotMode;
  paper?: { initialCapital?: number; feeRate?: number; slippagePct?: number };
  /** 실전 모드는 확인 문구를 정확히 입력해야 생성 가능 */
  confirm?: string;
}

/**
 * 보유 종목이 있는 봇을 중지하는 방법
 *  - finish: 새 진입만 멈추고 손절·목표가까지 지켜본 뒤 스스로 중지
 *  - close: 모두 시장가로 청산하고 중지 (하나라도 못 팔면 중지하지 않음)
 *  - keep: 그대로 두고 중지
 */
export type StopMode = 'finish' | 'close' | 'keep';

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
    const active = this.runners.get(id);
    if (active) {
      if (bot.draining) active.setDraining(false); // 정리 중에 다시 시작 = 새 진입 재개
      return bot;
    }
    if (bot.mode === 'live' && !config.live.enabled) throw new Error('서버에서 실전 매매가 비활성화되어 있습니다');
    const broker = bot.mode === 'paper' ? new PaperBroker(bot.paper!) : new BinanceBroker();
    const net = this.netFor(bot.mode);
    const runner = new BotRunner(bot, this.store, this.streams[net], broker, net, (e) => this.forward(e), () => {
      const held = [...this.runners.values()].reduce((a, r) => a + r.heldCandles, 0);
      return config.maxTotalCandles - held;
    }, () => {
      if (this.runners.get(id) === runner) this.finalize(id, '보유 종목을 모두 정리함');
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

  async stop(id: string, mode: StopMode = 'keep') {
    const r = this.runners.get(id);
    if (r && mode === 'finish' && r.holding) {
      r.setDraining(true);
      return this.store.getBot(id);
    }
    if (r) {
      await r.halt();
      if (mode === 'close') {
        await r.closeAll();
        if (r.holding) {
          r.unhalt();
          r.setDraining(true);
          const left = Object.keys(this.store.getBot(id)?.positions ?? {}).join(', ');
          throw new Error(`청산하지 못한 종목이 있어 봇을 멈추지 않았습니다 (${left || '주문 결과 확인 중'}). 새 진입은 멈췄고, 손절·목표가는 계속 지켜봅니다. 로그를 확인하세요`);
        }
      }
    }
    if (this.runners.get(id) === r) this.finalize(id);
    return this.store.getBot(id);
  }

  private finalize(id: string, reason?: string) {
    this.runners.get(id)?.stop(reason);
    this.runners.delete(id);
    const bot = this.store.getBot(id);
    if (!bot) return;
    bot.draining = undefined;
    if (bot.status !== 'error') bot.status = 'stopped';
    this.store.putBot(bot);
    this.forward({ type: 'bot', bot });
  }

  async stopAll(mode: StopMode = 'keep') {
    const results = await Promise.allSettled([...this.runners.keys()].map((id) => this.stop(id, mode)));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) throw new Error((failed[0] as PromiseRejectedResult).reason.message);
  }

  async remove(id: string) {
    const holds = () => {
      const bot = this.store.getBot(id);
      return bot?.mode === 'live' && Object.keys({ ...bot.positions, ...bot.pending }).length > 0;
    };
    const refuse = () => new Error('실제 코인을 들고 있는 봇은 삭제할 수 없습니다. 봇을 시작한 뒤 전체 청산을 먼저 하세요 (기록이 사라지면 봇이 산 코인을 알 수 없습니다)');
    if (holds()) throw refuse();
    await this.stop(id);
    if (holds()) throw refuse(); // 멈추는 동안 매수가 끝났을 수 있음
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

  /** 서버 재시작 시 실행 중이던 봇 복구. 실패하면(거래소 연결 등) 30초마다 다시 — 보유 종목을 방치하지 않게 */
  async resume() {
    for (const bot of this.store.listBots()) {
      // 상태는 running 그대로 둠: 복구 도중 서버가 다시 꺼져도 다음에 또 이어서 시작
      if (bot.status === 'running') await this.resumeOne(bot.id);
    }
  }

  private async resumeOne(id: string, attempt = 1): Promise<void> {
    try {
      await this.start(id);
    } catch (err) {
      console.error(`[resume] ${id} (${attempt}번째): ${(err as Error).message}`);
      if (err instanceof BotStoppedError || attempt >= 20) return;
      setTimeout(() => {
        if (this.store.getBot(id)?.status === 'error' && !this.runners.has(id)) void this.resumeOne(id, attempt + 1);
      }, RESUME_RETRY_MS).unref();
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
