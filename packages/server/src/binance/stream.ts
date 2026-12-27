import { EventEmitter } from 'node:events';
import type { Candle, Timeframe } from '@auto-trader/core';
import { BINANCE_URLS } from '../config';

export interface KlineEvent {
  symbol: string;
  timeframe: Timeframe;
  candle: Candle;
  closed: boolean;
}

/**
 * Binance kline 웹소켓 — 여러 종목을 '묶음 스트림(combined stream)'으로 받는다.
 *
 * 제한 (Binance 문서):
 *  - 연결 1개당 스트림 최대 1024개 → 여유 있게 200개씩 끊어 연결을 나눔
 *  - 클라이언트→서버 제어 메시지(SUBSCRIBE 등) 초당 5개 → 300ms 간격으로 묶어서 전송
 *  - IP당 5분에 연결 300회 → 재연결은 지수 백오프
 *  - 연결은 24시간마다 끊김 → 자동 재연결 시 모든 스트림 다시 구독
 * 같은 (종목, 주기)를 봇 여러 개가 구독해도 스트림은 1번만 연다 (참조 카운트).
 */
const MAX_STREAMS_PER_CONN = 200;
const CONTROL_INTERVAL_MS = 300;
const PARAMS_PER_MESSAGE = 100;

interface Conn {
  id: number;
  ws?: WebSocket;
  streams: Set<string>;
  queue: { method: 'SUBSCRIBE' | 'UNSUBSCRIBE'; params: string[] }[];
  sending?: NodeJS.Timeout;
  connectTimer?: NodeJS.Timeout;
  retry: number;
  closed: boolean;
}

export class MarketStream extends EventEmitter {
  private conns: Conn[] = [];
  private refs = new Map<string, number>();
  private home = new Map<string, Conn>();
  private seq = 0;
  private msgId = 1;

  constructor(private net: 'mainnet' | 'testnet' = 'mainnet') {
    super();
    this.setMaxListeners(0);
  }

  static key(symbol: string, tf: Timeframe) {
    return `${symbol.toLowerCase()}@kline_${tf}`;
  }

  get stats() {
    return { connections: this.conns.length, streams: this.refs.size };
  }

  subscribe(symbol: string, tf: Timeframe, onEvent: (e: KlineEvent) => void): () => void {
    return this.subscribeMany([symbol], tf, onEvent);
  }

  /** 여러 종목을 한 번에 구독. 반환된 함수로 전부 해제 */
  subscribeMany(symbols: string[], tf: Timeframe, onEvent: (e: KlineEvent) => void): () => void {
    const keys = [...new Set(symbols.map((s) => MarketStream.key(s, tf)))];
    for (const key of keys) {
      this.on(key, onEvent);
      const n = (this.refs.get(key) ?? 0) + 1;
      this.refs.set(key, n);
      if (n === 1) this.place(key);
    }
    return () => {
      for (const key of keys) {
        this.off(key, onEvent);
        const n = (this.refs.get(key) ?? 1) - 1;
        if (n > 0) {
          this.refs.set(key, n);
          continue;
        }
        this.refs.delete(key);
        const conn = this.home.get(key);
        this.home.delete(key);
        if (!conn) continue;
        conn.streams.delete(key);
        if (conn.streams.size === 0) this.drop(conn);
        else this.enqueue(conn, 'UNSUBSCRIBE', [key]);
      }
    };
  }

  private place(key: string) {
    let conn = this.conns.find((c) => c.streams.size < MAX_STREAMS_PER_CONN);
    if (!conn) {
      conn = { id: ++this.seq, streams: new Set(), queue: [], retry: 0, closed: false };
      this.conns.push(conn);
    }
    conn.streams.add(key);
    this.home.set(key, conn);
    if (conn.ws) this.enqueue(conn, 'SUBSCRIBE', [key]); // 연결 중이면 열린 직후 전송
    else this.scheduleConnect(conn, 50); // 잠깐 모았다가 URL 하나로 연결
  }

  private scheduleConnect(conn: Conn, delay: number) {
    clearTimeout(conn.connectTimer);
    conn.connectTimer = setTimeout(() => this.connect(conn), delay);
  }

  private connect(conn: Conn) {
    if (conn.closed || conn.streams.size === 0) return;
    conn.queue = []; // URL 에 현재 스트림이 전부 들어가므로 대기 중 구독 메시지는 불필요
    const ws = new WebSocket(`${BINANCE_URLS[this.net].ws}/stream?streams=${[...conn.streams].join('/')}`);
    conn.ws = ws;
    ws.onopen = () => {
      conn.retry = 0;
      if (conn.queue.length && !conn.sending) this.pump(conn);
      this.emit('status', { conn: conn.id, status: 'open', streams: conn.streams.size });
    };
    ws.onmessage = (msg) => {
      try {
        const body = JSON.parse(String(msg.data));
        const data = body.data ?? body;
        const k = data?.k;
        if (!k) return;
        const evt: KlineEvent = {
          symbol: String(k.s).toUpperCase(),
          timeframe: k.i,
          closed: k.x,
          candle: { openTime: k.t, closeTime: k.T, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v, takerBuy: +k.V },
        };
        this.emit(body.stream ?? MarketStream.key(evt.symbol, evt.timeframe), evt);
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      if (conn.closed || conn.ws !== ws) return;
      conn.ws = undefined;
      const delay = Math.min(60_000, 1000 * 2 ** conn.retry++);
      this.emit('status', { conn: conn.id, status: 'reconnecting', delay });
      this.scheduleConnect(conn, delay);
    };
    ws.onerror = () => ws.close();
  }

  private enqueue(conn: Conn, method: 'SUBSCRIBE' | 'UNSUBSCRIBE', params: string[]) {
    const last = conn.queue[conn.queue.length - 1];
    if (last && last.method === method && last.params.length + params.length <= PARAMS_PER_MESSAGE) last.params.push(...params);
    else conn.queue.push({ method, params: [...params] });
    if (!conn.sending) this.pump(conn);
  }

  private pump(conn: Conn) {
    const next = conn.queue.shift();
    if (!next || conn.ws?.readyState !== WebSocket.OPEN) {
      conn.sending = undefined;
      return;
    }
    conn.ws.send(JSON.stringify({ method: next.method, params: next.params, id: this.msgId++ }));
    conn.sending = setTimeout(() => this.pump(conn), CONTROL_INTERVAL_MS);
  }

  private drop(conn: Conn) {
    conn.closed = true;
    clearTimeout(conn.connectTimer);
    clearTimeout(conn.sending);
    conn.ws?.close();
    this.conns = this.conns.filter((c) => c !== conn);
  }

  close() {
    for (const c of [...this.conns]) this.drop(c);
    this.refs.clear();
    this.home.clear();
  }
}
