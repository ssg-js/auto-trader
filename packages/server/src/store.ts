import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EquityPoint, EvalTrace, ExitReason, Position, SequenceStates, Strategy, Trade } from '@auto-trader/core';
import type { Guard } from './brokers/types';
import { config } from './config';

/**
 * 간단한 JSON 파일 저장소. 인터페이스(Store)만 맞추면 SQLite/Postgres 로 교체 가능.
 * 쓰기는 디바운스 + 임시파일 rename 으로 원자적으로 처리.
 */

export type BotMode = 'paper' | 'live';
export type BotStatus = 'stopped' | 'running' | 'error';

/** 거래소에 보냈지만 아직 결과를 기록하지 못한 주문. 보내기 전에 저장해 두고, 서버가 죽었다 켜지면 이 번호로 조회한다 */
export interface PendingOrder {
  kind: 'open' | 'close';
  id: string;
  at: number;
  signalStop?: number;
  signalTake?: number;
  reason?: ExitReason;
  /** 분할 익절로 일부만 파는 주문 */
  part?: boolean;
}

export interface Bot {
  id: string;
  name: string;
  mode: BotMode;
  /** 생성 시점의 전략 스냅샷 — 전략을 수정해도 실행 중인 봇은 바뀌지 않음 */
  strategy: Strategy;
  status: BotStatus;
  paper?: { initialCapital: number; cash: number; feeRate: number; slippagePct: number };
  /** 종목별 보유 포지션 */
  positions: Record<string, Position>;
  /** @deprecated 단일 종목 시절 필드 — 읽을 때 positions 로 옮김 */
  position?: Position | null;
  /** 시작 시 확정된 감시 종목 (우선순위 순) */
  symbols?: string[];
  /** 종목별 최근 가격 */
  prices?: Record<string, number>;
  /** 단계 진행 중인 종목 (감시 목록) */
  watch?: Record<string, { stage: number; total: number; since: number }>;
  /** 종목별 마지막 평가 트레이스 (감시·보유 종목 위주) */
  traces?: Record<string, EvalTrace>;
  createdAt: number;
  startedAt?: number;
  stoppedAt?: number;
  lastError?: string;
  lastCandleTime?: number;
  /** 새 진입은 멈추고 보유 종목만 정리하는 중 (다 정리되면 스스로 중지) */
  draining?: boolean;
  /** 실전: 종목별로 거래소에 걸어 둔 손절·익절 */
  guards?: Record<string, Guard>;
  /** 실전: 결과 확인을 기다리는 주문 */
  pending?: Record<string, PendingOrder>;
  /** 종목별 단계 블록 진행 상태 */
  seqState?: Record<string, SequenceStates>;
}

/** 예전 형식(단일 포지션) 봇 데이터를 현재 형식으로 */
function normalizeBot(b: Bot): Bot {
  if (!b.positions) {
    b.positions = b.position ? { [b.position.symbol]: { ...b.position, side: b.position.side ?? 'long' } } : {};
  }
  delete b.position;
  const legacy = b as Bot & { lastPrice?: number; lastTrace?: EvalTrace };
  delete legacy.lastPrice;
  delete legacy.lastTrace;
  // 예전 seqState 는 종목 구분이 없었음 → 버림 (시작 시 과거 봉으로 다시 맞춰짐)
  if (b.seqState && Object.values(b.seqState).some((v) => typeof (v as { stage?: unknown }).stage === 'number')) b.seqState = {};
  return b;
}

export interface BotLog {
  time: number;
  level: 'info' | 'warn' | 'error' | 'trade';
  message: string;
}

interface DB {
  strategies: Record<string, Strategy>;
  bots: Record<string, Bot>;
  trades: Record<string, Trade[]>;
  equity: Record<string, EquityPoint[]>;
  logs: Record<string, BotLog[]>;
}

const MAX_LOGS = 500;
const MAX_EQUITY = 5000;

export class Store {
  private db: DB;
  private file: string;
  private timer?: NodeJS.Timeout;

  constructor(dir = config.dataDir) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'db.json');
    this.db = existsSync(this.file)
      ? JSON.parse(readFileSync(this.file, 'utf8'))
      : { strategies: {}, bots: {}, trades: {}, equity: {}, logs: {} };
    for (const b of Object.values(this.db.bots)) normalizeBot(b);
  }

  private save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    clearTimeout(this.timer);
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.db));
    renameSync(tmp, this.file);
  }

  // strategies
  listStrategies() {
    return Object.values(this.db.strategies).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  getStrategy(id: string) {
    return this.db.strategies[id];
  }
  putStrategy(s: Strategy) {
    this.db.strategies[s.id] = s;
    this.save();
    return s;
  }
  deleteStrategy(id: string) {
    delete this.db.strategies[id];
    this.save();
  }

  // bots
  listBots() {
    return Object.values(this.db.bots).sort((a, b) => b.createdAt - a.createdAt);
  }
  getBot(id: string) {
    return this.db.bots[id];
  }
  putBot(b: Bot) {
    this.db.bots[b.id] = b;
    this.save();
    return b;
  }
  deleteBot(id: string) {
    delete this.db.bots[id];
    delete this.db.trades[id];
    delete this.db.equity[id];
    delete this.db.logs[id];
    this.save();
  }

  trades(botId: string) {
    return this.db.trades[botId] ?? [];
  }
  addTrade(botId: string, t: Trade) {
    (this.db.trades[botId] ??= []).push(t);
    this.save();
  }

  equity(botId: string) {
    return this.db.equity[botId] ?? [];
  }
  addEquity(botId: string, p: EquityPoint) {
    const arr = (this.db.equity[botId] ??= []);
    arr.push(p);
    if (arr.length > MAX_EQUITY) arr.splice(0, arr.length - MAX_EQUITY);
    this.save();
  }

  logs(botId: string) {
    return this.db.logs[botId] ?? [];
  }
  addLog(botId: string, log: BotLog) {
    const arr = (this.db.logs[botId] ??= []);
    arr.push(log);
    if (arr.length > MAX_LOGS) arr.splice(0, arr.length - MAX_LOGS);
    this.save();
  }
}
