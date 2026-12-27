import { useState } from 'react';
import type { Metrics, SymbolSummary, SymbolTrades, Trade } from '@auto-trader/core';
import { EXIT_REASON_LABEL, fmt } from '../hooks';

const tone = (n: number) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

export function MetricsGrid({ m }: { m: Metrics }) {
  const beat = m.totalReturnPct - m.buyAndHoldPct;
  const items: [string, string, string?, string?][] = [
    ['총 수익률', fmt.pct(m.totalReturnPct), tone(m.totalReturnPct)],
    ['단순 보유 대비', fmt.pct(beat), tone(beat), `B&H ${fmt.pct(m.buyAndHoldPct)}`],
    ['최대 낙폭 (MDD)', fmt.pct(-m.maxDrawdownPct), m.maxDrawdownPct > 20 ? 'down' : ''],
    ['최종 자산', `${fmt.num(m.finalEquity)}`, '', `원금 ${fmt.num(m.initialCapital, 0)}`],
    ['거래 수', String(m.tradeCount)],
    ['승률', `${m.winRatePct.toFixed(1)}%`],
    ['손익비 (PF)', Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : '∞', m.profitFactor >= 1 ? 'up' : 'down'],
    ['평균 거래', fmt.pct(m.avgTradePct), tone(m.avgTradePct)],
    ['샤프', m.sharpe.toFixed(2)],
    ['수수료 합계', fmt.num(m.totalFees)],
  ];
  return (
    <div className="metrics">
      {items.map(([label, value, cls, sub]) => (
        <div className="metric" key={label}>
          <div className="metric-label">{label}</div>
          <div className={`metric-value ${cls ?? ''}`}>{value}</div>
          {sub && <div className="metric-sub">{sub}</div>}
        </div>
      ))}
    </div>
  );
}

/** 거래가 이보다 적으면 승률·손익비가 우연일 수 있다고 안내 */
const ENOUGH_TRADES = 10;

/** 봇 성적 — 백테스트와 같은 계산식(computeMetrics)에서 실제 운용에 맞는 것만 */
export function BotMetrics({ m, hasEquity }: { m: Metrics; hasEquity: boolean }) {
  const none = m.tradeCount === 0;
  const items: [string, string, string?, string?][] = [
    ['승률', none ? '—' : `${m.winRatePct.toFixed(1)}%`, '', `${m.tradeCount}회 거래`],
    ['손익비 (PF)', none ? '—' : Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : '∞', none ? '' : m.profitFactor >= 1 ? 'up' : 'down'],
    ['최대 낙폭 (MDD)', hasEquity ? fmt.pct(-m.maxDrawdownPct) : '—', m.maxDrawdownPct > 20 ? 'down' : ''],
    ['평균 거래', none ? '—' : fmt.pct(m.avgTradePct), none ? '' : tone(m.avgTradePct)],
    ['평균 보유', none ? '—' : `${m.avgBarsHeld.toFixed(1)}봉`],
    ['수수료 합계', none ? '—' : fmt.num(m.totalFees)],
  ];
  return (
    <>
      <div className="metrics">
        {items.map(([label, value, cls, sub]) => (
          <div className="metric" key={label}>
            <div className="metric-label">{label}</div>
            <div className={`metric-value ${cls ?? ''}`}>{value}</div>
            {sub && <div className="metric-sub">{sub}</div>}
          </div>
        ))}
      </div>
      {m.tradeCount < ENOUGH_TRADES && (
        <div className="alert info">
          {none
            ? '아직 끝난 거래가 없습니다. 첫 거래가 청산되면 성적이 나옵니다.'
            : `거래가 ${m.tradeCount}번뿐이라 아직 우연일 수 있습니다. ${ENOUGH_TRADES}번 이상 쌓일 때까지는 참고만 하세요.`}
        </div>
      )}
    </>
  );
}

/** 머리글을 누르면 정렬: 처음 누르면 기본 방향, 다시 누르면 반대 방향 */
type Dir = 'asc' | 'desc';
function useSort<K extends string>(initial: K, initialDir: Dir, defaultDir: (k: K) => Dir) {
  const [sort, setSort] = useState<{ key: K; dir: Dir }>({ key: initial, dir: initialDir });
  const toggle = (key: K) => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir(key) }));
  return { sort, toggle };
}

/** 정렬 비교 — 값이 없는 행(NaN·undefined)은 방향과 상관없이 맨 아래 */
function compare(a: number | string | undefined, b: number | string | undefined, dir: Dir) {
  const missA = a === undefined || (typeof a === 'number' && !Number.isFinite(a));
  const missB = b === undefined || (typeof b === 'number' && !Number.isFinite(b));
  if (missA || missB) return missA === missB ? 0 : missA ? 1 : -1;
  const c = typeof a === 'string' ? a.localeCompare(b as string) : (a as number) - (b as number);
  return dir === 'asc' ? c : -c;
}

function SortTh<K extends string>({
  k,
  label,
  sort,
  toggle,
  right = true,
}: {
  k: K;
  label: string;
  sort: { key: K; dir: Dir };
  toggle: (k: K) => void;
  right?: boolean;
}) {
  const on = sort.key === k;
  return (
    <th
      className={`sortable ${right ? 'r' : ''} ${on ? 'on' : ''}`}
      onClick={() => toggle(k)}
      aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      title="눌러서 정렬 (다시 누르면 반대 순서)"
    >
      {label}
      <span className="sort-mark">{on ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
    </th>
  );
}

type TradeKey = 'symbol' | 'entryTime' | 'exitTime' | 'entryPrice' | 'exitPrice' | 'pnl' | 'exitReason';
const tradeValue = (t: Trade, k: TradeKey) => (k === 'exitReason' ? (EXIT_REASON_LABEL[t.exitReason] ?? t.exitReason) : k === 'symbol' ? (t.symbol ?? '') : t[k]);

export function TradesTable({ trades, showSymbol }: { trades: Trade[]; showSymbol?: boolean }) {
  const { sort, toggle } = useSort<TradeKey>('entryTime', 'desc', (k) => (k === 'symbol' || k === 'exitReason' ? 'asc' : 'desc'));
  if (!trades.length) return <div className="empty">거래 내역이 없습니다</div>;
  const LIMIT = 500;
  const sorted = [...trades].sort((a, b) => compare(tradeValue(a, sort.key), tradeValue(b, sort.key), sort.dir));
  const shown = sorted.slice(0, LIMIT);
  const th = (k: TradeKey, label: string, right = true) => <SortTh k={k} label={label} sort={sort} toggle={toggle} right={right} />;
  return (
    <div className="table-wrap trades-scroll">
      {trades.length > shown.length && <div className="muted small">정렬 순서로 {shown.length}건만 표시 (전체 {trades.length}건)</div>}
      <table className="table">
        <thead>
          <tr>
            {showSymbol && th('symbol', '종목', false)}
            {th('entryTime', '진입', false)}
            {th('exitTime', '청산', false)}
            {th('entryPrice', '진입가')}
            {th('exitPrice', '청산가')}
            {th('pnl', '손익')}
            {th('exitReason', '사유', false)}
          </tr>
        </thead>
        <tbody>
          {shown.map((t, i) => (
            <tr key={i}>
              {showSymbol && (
                <td>
                  <b>{t.symbol}</b>
                </td>
              )}
              <td>{fmt.time(t.entryTime)}</td>
              <td>{fmt.time(t.exitTime)}</td>
              <td className="r mono">{fmt.num(t.entryPrice, t.entryPrice < 10 ? 4 : 2)}</td>
              <td className="r mono">{fmt.num(t.exitPrice, t.exitPrice < 10 ? 4 : 2)}</td>
              <td className={`r mono ${tone(t.pnl)}`}>
                {fmt.num(t.pnl)} <span className="small">({fmt.pct(t.pnlPct)})</span>
              </td>
              <td>
                {t.partial && <span className="tag tag-takeProfit">분할 익절</span>}
                <span className={`tag tag-${t.exitReason}`}>{EXIT_REASON_LABEL[t.exitReason] ?? t.exitReason}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type SymKey = 'symbol' | 'pnl' | 'trades' | 'winRate' | 'watches' | 'missedBySlots' | 'buyAndHoldPct';
const symValue = (r: SymbolSummary, k: SymKey): number | string | undefined =>
  k === 'symbol' ? r.symbol : k === 'winRate' ? (r.trades ? r.wins / r.trades : undefined) : k === 'pnl' ? (r.trades ? r.pnl : undefined) : r[k];

export function SymbolTable({ rows, selected, onSelect }: { rows: SymbolSummary[]; selected?: string; onSelect: (s: string) => void }) {
  const { sort, toggle } = useSort<SymKey>('pnl', 'desc', (k) => (k === 'symbol' ? 'asc' : 'desc'));
  const sorted = [...rows].sort((a, b) => compare(symValue(a, sort.key), symValue(b, sort.key), sort.dir) || b.trades - a.trades);
  const th = (k: SymKey, label: string, right = true) => <SortTh k={k} label={label} sort={sort} toggle={toggle} right={right} />;
  return (
    <div className="table-wrap sym-scroll">
      <table className="table sym-table">
        <thead>
          <tr>
            {th('symbol', '종목', false)}
            {th('pnl', '손익')}
            {th('trades', '거래')}
            {th('winRate', '승률')}
            {th('watches', '1단계 도달')}
            {th('missedBySlots', '한도로 놓침')}
            {th('buyAndHoldPct', '단순보유')}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.symbol} className={r.symbol === selected ? 'sel' : ''} onClick={() => onSelect(r.symbol)}>
              <td>
                <b>{r.symbol}</b>
              </td>
              <td className={`r mono ${tone(r.pnl)}`}>{r.trades ? fmt.num(r.pnl) : '—'}</td>
              <td className="r mono">{r.trades}</td>
              <td className="r mono">{r.trades ? `${((r.wins / r.trades) * 100).toFixed(0)}%` : '—'}</td>
              <td className="r mono">{r.watches || '—'}</td>
              <td className="r mono">{r.missedBySlots || '—'}</td>
              <td className={`r mono ${tone(r.buyAndHoldPct)}`}>{fmt.pct(r.buyAndHoldPct, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type BotSymKey = 'symbol' | 'pnl' | 'trades' | 'winRate';
const botSymValue = (r: SymbolTrades, k: BotSymKey): number | string => (k === 'winRate' ? r.wins / r.trades : r[k]);

/** 봇의 종목별 성적 (거래한 종목만) */
export function BotSymbolTable({ rows, selected, onSelect }: { rows: SymbolTrades[]; selected?: string; onSelect: (s: string) => void }) {
  const { sort, toggle } = useSort<BotSymKey>('pnl', 'desc', (k) => (k === 'symbol' ? 'asc' : 'desc'));
  const sorted = [...rows].sort((a, b) => compare(botSymValue(a, sort.key), botSymValue(b, sort.key), sort.dir) || b.trades - a.trades);
  const th = (k: BotSymKey, label: string, right = true) => <SortTh k={k} label={label} sort={sort} toggle={toggle} right={right} />;
  return (
    <div className="table-wrap sym-scroll">
      <table className="table sym-table">
        <thead>
          <tr>
            {th('symbol', '종목', false)}
            {th('pnl', '손익')}
            {th('trades', '거래')}
            {th('winRate', '승률')}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.symbol} className={r.symbol === selected ? 'sel' : ''} onClick={() => onSelect(r.symbol)}>
              <td>
                <b>{r.symbol}</b>
              </td>
              <td className={`r mono ${tone(r.pnl)}`}>{fmt.num(r.pnl)}</td>
              <td className="r mono">{r.trades}</td>
              <td className="r mono">{((r.wins / r.trades) * 100).toFixed(0)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
