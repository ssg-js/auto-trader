import { useState } from 'react';
import type { Metrics, SymbolSummary, Trade } from '@auto-trader/core';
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

export function TradesTable({ trades, showSymbol }: { trades: Trade[]; showSymbol?: boolean }) {
  if (!trades.length) return <div className="empty">거래 내역이 없습니다</div>;
  const shown = trades.slice(-500);
  return (
    <div className="table-wrap trades-scroll">
      {trades.length > shown.length && <div className="muted small">최근 {shown.length}건만 표시 (전체 {trades.length}건)</div>}
      <table className="table">
        <thead>
          <tr>
            {showSymbol && <th>종목</th>}
            <th>진입</th>
            <th>청산</th>
            <th className="r">진입가</th>
            <th className="r">청산가</th>
            <th className="r">손익</th>
            <th>사유</th>
          </tr>
        </thead>
        <tbody>
          {[...shown].reverse().map((t, i) => (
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
                <span className={`tag tag-${t.exitReason}`}>{EXIT_REASON_LABEL[t.exitReason] ?? t.exitReason}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SymbolTable({ rows, selected, onSelect }: { rows: SymbolSummary[]; selected?: string; onSelect: (s: string) => void }) {
  const [sort, setSort] = useState<'pnl' | 'trades' | 'watches'>('pnl');
  const sorted = [...rows].sort((a, b) => (sort === 'pnl' ? b.pnl - a.pnl : b[sort] - a[sort]));
  const th = (key: typeof sort, label: string) => (
    <th className="r sortable" onClick={() => setSort(key)}>
      {label}
      {sort === key ? ' ↓' : ''}
    </th>
  );
  return (
    <div className="table-wrap sym-scroll">
      <table className="table sym-table">
        <thead>
          <tr>
            <th>종목</th>
            {th('pnl', '손익')}
            {th('trades', '거래')}
            <th className="r">승률</th>
            {th('watches', '1단계 도달')}
            <th className="r">한도로 놓침</th>
            <th className="r">단순보유</th>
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
