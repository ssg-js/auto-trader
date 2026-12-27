import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { aiFixPrompt, aiStrategyPrompt, parseStrategyJson, uid } from '@auto-trader/core';
import { api } from '../api';
import { Help, StrategyGuide } from '../components/Help';
import { toast } from '../components/Toast';

/** 다른 앱(ChatGPT 등)에 다녀오는 사이 화면이 새로 열려도 쓰던 내용이 남게 */
const SS_KEY = 'at.ai.draft';
const readDraft = (): { idea: string; answer: string } => {
  try {
    return { idea: '', answer: '', ...JSON.parse(sessionStorage.getItem(SS_KEY) ?? '{}') };
  } catch {
    return { idea: '', answer: '' };
  }
};

/** 클립보드 복사. 막혀 있으면(권한·http) 예전 방식으로 */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.cssText = 'position:fixed;opacity:0';
    document.body.append(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  }
}

/** AI 로 전략 만들기: 매매법을 글로 씀 → AI 에게 보낼 글 복사 → 받은 답변 붙여넣기 → 확인하고 저장 */
export function AiStrategyPage() {
  const nav = useNavigate();
  const [draft, setDraft] = useState(readDraft);
  const [showPrompt, setShowPrompt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string>();

  const set = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    try {
      sessionStorage.setItem(SS_KEY, JSON.stringify(next));
    } catch {
      /* 저장 공간이 없어도 화면은 그대로 동작 */
    }
  };
  const prompt = useMemo(() => aiStrategyPrompt(draft.idea), [draft.idea]);
  const parsed = useMemo(() => (draft.answer.trim() ? parseStrategyJson(draft.answer) : undefined), [draft.answer]);

  const copy = async (text: string, done: string) => {
    if (await copyText(text)) toast(done);
    else setShowPrompt(true);
  };

  const save = async () => {
    if (!parsed?.strategy) return;
    setSaving(true);
    setErr(undefined);
    try {
      const { strategy } = await api.saveStrategy({ ...parsed.strategy, id: uid('s') }, true);
      sessionStorage.removeItem(SS_KEY);
      toast('전략을 만들었습니다');
      nav(`/strategies/${strategy.id}`, { replace: true });
    } catch (e) {
      setErr((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <div className="page ai-page">
      <header className="page-head">
        <div>
          <h1>
            AI로 전략 만들기 <Help topic="aiStrategy" />
          </h1>
          <p className="muted">매매법을 말로 적으면, 쓰시는 AI(ChatGPT, Claude, Gemini 등)가 전략으로 옮겨 줍니다.</p>
        </div>
        <Link to="/strategies" className="btn">
          전략 목록
        </Link>
      </header>

      <section className="card">
        <h3>1. 매매법 적기</h3>
        <textarea
          className="ai-text"
          rows={7}
          value={draft.idea}
          onChange={(e) => set({ idea: e.target.value })}
          placeholder={'예) 5분봉에서 거래량이 평소보다 많은 종목만 본다.\nEMA 9가 EMA 21을 위로 뚫고, 그 뒤 10봉 안에 상승 장악형이 나오면 산다.\n손절은 최근 5봉 최저가, 목표는 손절 폭의 2배.'}
        />
        <p className="muted small">봉 주기, 살 조건, 손절, 목표를 적으면 더 정확합니다. 빠진 값은 AI가 정하고 해설에 적어 줍니다.</p>
      </section>

      <section className="card">
        <h3>2. AI에게 보내기</h3>
        <p className="muted small">아래 버튼으로 복사해서 AI 대화창에 그대로 붙여넣으세요. 전략 형식 설명과 위에 적은 매매법이 함께 들어 있습니다.</p>
        <div className="ai-actions">
          <button className="btn primary" disabled={!draft.idea.trim()} onClick={() => copy(prompt, '복사했습니다. AI에게 붙여넣으세요')}>
            AI에게 보낼 글 복사
          </button>
          <button className="btn ghost" onClick={() => setShowPrompt(!showPrompt)}>
            {showPrompt ? '내용 접기' : '내용 보기'}
          </button>
        </div>
        {showPrompt && <textarea className="ai-text mono" readOnly rows={12} value={prompt} onFocus={(e) => e.target.select()} />}
      </section>

      <section className="card">
        <h3>3. AI 답변 붙여넣기</h3>
        <textarea
          className="ai-text mono"
          rows={7}
          spellCheck={false}
          value={draft.answer}
          onChange={(e) => set({ answer: e.target.value })}
          placeholder="답변 전체를 붙여넣어도 됩니다. 전략 부분만 알아서 찾습니다."
        />
        {parsed && parsed.errors.length > 0 && (
          <div className="alert error">
            <b>아직 전략으로 쓸 수 없습니다</b>
            {parsed.errors.slice(0, 8).map((e) => (
              <div key={e} className="small">
                • {e}
              </div>
            ))}
            {parsed.errors.length > 8 && <div className="small">외 {parsed.errors.length - 8}개</div>}
            <div className="ai-actions">
              <button className="btn sm" onClick={() => copy(aiFixPrompt(parsed.errors), '복사했습니다. 같은 AI 대화에 붙여넣으세요')}>
                고쳐 달라는 글 복사
              </button>
            </div>
          </div>
        )}
      </section>

      {parsed?.strategy && (
        <section className="card">
          <h3>4. 내 매매법과 같은지 확인</h3>
          <div className="alert info small">AI가 잘못 옮겼을 수 있습니다. 아래 설명이 생각한 매매법과 같은지 읽어 보고, 저장한 뒤 백테스트로 확인하세요.</div>
          {parsed.warnings.map((w) => (
            <div key={w} className="alert warn small">
              {w}
            </div>
          ))}
          <h2 className="ai-name">{parsed.strategy.name}</h2>
          <StrategyGuide strategy={parsed.strategy} />
          {err && <div className="alert error">{err}</div>}
          <div className="row-end">
            <button className="btn primary" disabled={saving} onClick={save}>
              {saving ? '저장 중…' : '이 전략 저장하기'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
