import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { explainStrategy, type ExplainLine, type Strategy } from '@auto-trader/core';
import { HELP, type HelpTopic } from '../help';
import { useMeta } from '../hooks';

/** 화면 어디서든 쓰는 도움말 창 (데스크톱: 가운데, 모바일: 아래에서 올라옴) */
export function Modal({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon" aria-label="닫기" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

function QButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      className="qbtn"
      aria-label={`${label} 도움말`}
      title={`${label} 도움말`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
    >
      ?
    </button>
  );
}

function HelpBody({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((l, i) =>
        l.startsWith('• ') ? (
          <div key={i} className="help-li">
            {l.slice(2)}
          </div>
        ) : l.startsWith('예) ') ? (
          <div key={i} className="help-example">
            {l}
          </div>
        ) : (
          <p key={i}>{l}</p>
        ),
      )}
    </>
  );
}

/** 기능 설명 ? 버튼 */
export function Help({ topic }: { topic: HelpTopic }) {
  const [open, setOpen] = useState(false);
  const h = HELP[topic];
  return (
    <>
      <QButton label={h.title} onClick={() => setOpen(true)} />
      {open && (
        <Modal title={h.title} onClose={() => setOpen(false)}>
          <HelpBody lines={h.body} />
        </Modal>
      )}
    </>
  );
}

/** 선택된 전략 설명 ? 버튼 */
export function StrategyHelp({ strategy, label = '전략 설명' }: { strategy?: Strategy; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!strategy) return null;
  return (
    <>
      <QButton label={label} onClick={() => setOpen(true)} />
      {open && (
        <Modal title={strategy.name} wide onClose={() => setOpen(false)}>
          <StrategyGuide strategy={strategy} />
        </Modal>
      )}
    </>
  );
}

function Lines({ lines }: { lines: ExplainLine[] }) {
  return (
    <div className="ex-lines">
      {lines.map((l, i) => (
        <div key={i} className={`ex-line k-${l.kind}`} style={{ paddingLeft: l.depth * 18 }}>
          <div className="ex-text">{l.text}</div>
          {l.hint && <div className="ex-hint">{l.hint}</div>}
        </div>
      ))}
    </div>
  );
}

export function StrategyGuide({ strategy }: { strategy: Strategy }) {
  const meta = useMeta();
  const e = explainStrategy(strategy);
  // 템플릿으로 만든 전략은 해설을 템플릿에서 가져옴 (해설 필드가 생기기 전에 만든 전략 포함)
  const guide = strategy.guide ?? meta?.templates.find((t) => t.name === strategy.name)?.guide;
  const long = strategy.side !== 'short';
  const [topic, setTopic] = useState<HelpTopic>();

  return (
    <div className="guide">
      <p className="guide-headline">{e.headline}</p>
      {strategy.description && <p className="muted">{strategy.description}</p>}

      <table className="table kv">
        <tbody>
          {e.facts.map((f) => (
            <tr key={f.label}>
              <td>{f.label}</td>
              <td>{f.value}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {guide && (
        <section>
          <h3>이 전략의 아이디어</h3>
          <p className="muted small">처음 만들 때(템플릿)의 설명입니다. 블록을 고쳤다면 실제 동작은 아래 "진입 조건"·"청산"의 자동 설명이 기준입니다.</p>
          {guide.split(/\n\s*\n/).map((p, i) => (
            <p key={i} className={/^[①②③④⑤]/.test(p) ? 'guide-step' : ''}>
              {p}
            </p>
          ))}
        </section>
      )}

      {e.variables.length > 0 && (
        <section>
          <h3>변수</h3>
          {e.variables.map((v) => (
            <div key={v.name} className="help-li">
              <b>「{v.name}」</b> = {v.text}
            </div>
          ))}
        </section>
      )}

      <section>
        <h3>한 번의 거래는 이렇게 진행됩니다</h3>
        <ol className="flow">
          {e.flow.map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ol>
      </section>

      {e.screen.length > 0 && (
        <section>
          <h3>
            종목 조건 <span className="muted small">— 지금 이 조건을 통과한 종목만 진입</span>
          </h3>
          <Lines lines={e.screen} />
        </section>
      )}

      <section>
        <h3>
          <span className={long ? 'up' : 'down'}>{long ? '매수(롱)' : '숏'} 진입 조건</span>{' '}
          <span className="muted small">— 블록 그대로 풀어쓴 것</span>
        </h3>
        <Lines lines={e.entry} />
      </section>

      <section>
        <h3>청산 — 아래 중 먼저 일어나는 것</h3>
        {e.exit.length ? <Lines lines={e.exit} /> : <div className="muted">청산 조건이 없습니다</div>}
        {e.example && <div className="help-example">{e.example}</div>}
      </section>

      {e.indicatorNotes.length > 0 && (
        <section>
          <h3>쓰인 지표</h3>
          {e.indicatorNotes.map((n, i) => (
            <div key={i} className="help-li">
              {n}
            </div>
          ))}
        </section>
      )}

      <section>
        <h3>주의</h3>
        {e.cautions.map((c, i) => (
          <div key={i} className="help-li warn">
            {c}
          </div>
        ))}
      </section>

      <section className="guide-more">
        <span className="muted small">용어가 낯설다면:</span>
        {(['sequenceBlock', 'patternBlock', 'conditionBlock', 'variables', 'stopLoss', 'takeProfit', 'backtest'] as HelpTopic[]).map((t) => (
          <button key={t} className="chip" onClick={() => setTopic(t)}>
            {HELP[t].title}
          </button>
        ))}
        {topic && (
          <div className="guide-topic">
            <h3>{HELP[topic].title}</h3>
            <HelpBody lines={HELP[topic].body} />
          </div>
        )}
      </section>
    </div>
  );
}
