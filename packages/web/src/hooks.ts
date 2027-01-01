import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { connection, type Meta } from './api';

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    return fn()
      .then((d) => {
        setData(d);
        setError(undefined);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/** 서버 실시간 이벤트 구독 (자동 재연결) */
export function useServerEvents(onEvent: (e: any) => void) {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  useEffect(() => {
    let ws: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    if (connection.browserMode) return; // 브라우저 모드엔 서버 이벤트가 없음
    const connect = async () => {
      let url: string;
      try {
        url = await connection.wsUrl();
      } catch {
        if (!closed) timer = setTimeout(connect, 5000);
        return;
      }
      if (closed) return;
      ws = new WebSocket(url);
      ws.onmessage = (m) => {
        try {
          ref.current(JSON.parse(m.data));
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (!closed) timer = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, []);
}

export const MetaContext = createContext<Meta | undefined>(undefined);
export const useMeta = () => useContext(MetaContext);

export const fmt = {
  num: (n: number | undefined, d = 2) => (n === undefined || Number.isNaN(n) ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d })),
  pct: (n: number | undefined, d = 2) => (n === undefined || !Number.isFinite(n) ? (n === Infinity ? '∞' : '—') : `${n > 0 ? '+' : ''}${n.toFixed(d)}%`),
  time: (t: number) => new Date(t).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
  date: (t: number) => new Date(t).toISOString().slice(0, 10),
};

export const EXIT_REASON_LABEL: Record<string, string> = {
  rule: '규칙',
  takeProfit: '익절',
  stopLoss: '손절',
  trailingStop: '트레일링',
  endOfData: '기간 종료',
  manual: '수동',
};
