import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isSameLocation, moveItem, type GroupNode, type ListKey } from '@auto-trader/core';

/**
 * 규칙 블록 드래그 앤 드롭.
 *
 *  1) 블록 우측 상단 ⠿ 핸들을 누르면 그 블록을 집는다 (마우스·터치 모두 — Pointer Events)
 *  2) 움직이는 동안 포인터 위치에 맞춰 "미리보기 트리"를 계속 다시 만든다:
 *     집은 블록이 그 자리에 들어가고, 원래 있던 블록들은 아래로 밀려난다 (부드럽게 이동하는 애니메이션)
 *  3) 손을 떼면 미리보기 그대로 확정. Esc 또는 터치 취소면 원래대로.
 *
 * DOM 표시 규칙:
 *   [data-dnd-list="group:<id>" | "seq:<id>"]  — 항목을 담는 목록
 *   [data-dnd-item][data-dnd-id][data-dnd-kind="node"|"step"] — 목록의 항목
 */
export type DragKind = 'node' | 'step';

interface DragState {
  id: string;
  kind: DragKind;
  origin: GroupNode;
  preview: GroupNode;
  label: string;
  width: number;
  offX: number;
  offY: number;
}

interface Ctx {
  dragId?: string;
  start: (e: React.PointerEvent, id: string, kind: DragKind, label: string) => void;
}

const DndCtx = createContext<Ctx | null>(null);

const EDGE = 70; // 화면 위아래 이 거리 안이면 자동 스크롤
const SPEED = 14;

export function useRuleDnd(node: GroupNode, onChange?: (n: GroupNode) => void) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const raf = useRef(0);
  const prevRects = useRef<Map<string, number> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const set = (s: DragState | null) => {
    dragRef.current = s;
    setDrag(s);
  };

  const placeGhost = () => {
    const d = dragRef.current;
    const g = ghostRef.current;
    if (!d || !g) return;
    // 핸들이 오른쪽 끝에 있으므로 이름표가 화면 밖으로 나가지 않게 가둔다
    const x = Math.max(8, Math.min(pointer.current.x - d.offX, window.innerWidth - d.width - 8));
    g.style.transform = `translate(${x}px, ${pointer.current.y - d.offY}px)`;
  };

  /** 포인터 아래의 목록과, 그 목록에서 들어갈 위치 */
  const computeTarget = (): { list: ListKey; index: number } | null => {
    const d = dragRef.current;
    const root = rootRef.current;
    if (!d || !root) return null;
    const { x, y } = pointer.current;
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el || !root.contains(el)) return null;
    const list = el.closest<HTMLElement>(d.kind === 'step' ? '[data-dnd-list^="seq:"]' : '[data-dnd-list^="group:"]');
    if (!list || !root.contains(list)) return null;
    // 집은 블록 자신의 안쪽 목록 위에서는 아무것도 바꾸지 않음
    const draggedEl = root.querySelector(`[data-dnd-id="${CSS.escape(d.id)}"]`);
    if (draggedEl && draggedEl.contains(list)) return null;
    const items = [...list.querySelectorAll<HTMLElement>(':scope > [data-dnd-item]')].filter((it) => it.dataset.dndId !== d.id);
    let index = 0;
    for (const it of items) {
      const r = it.getBoundingClientRect();
      if (y > r.top + r.height / 2) index++;
    }
    return { list: list.dataset.dndList as ListKey, index };
  };

  const captureRects = () => {
    const root = rootRef.current;
    if (!root) return;
    const m = new Map<string, number>();
    root.querySelectorAll<HTMLElement>('[data-dnd-item]').forEach((el) => m.set(el.dataset.dndId!, el.getBoundingClientRect().top));
    prevRects.current = m;
  };

  const tick = useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    // 가장자리 자동 스크롤
    const { y } = pointer.current;
    if (y < EDGE) window.scrollBy(0, -SPEED * (1 - y / EDGE));
    else if (y > window.innerHeight - EDGE) window.scrollBy(0, SPEED * (1 - (window.innerHeight - y) / EDGE));

    const t = computeTarget();
    if (t && !isSameLocation(d.preview, d.id, t.list, t.index)) {
      const next = moveItem(d.preview, d.id, t.list, t.index);
      if (next) {
        captureRects();
        set({ ...d, preview: next });
      }
    }
    raf.current = requestAnimationFrame(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 창 이벤트 핸들러는 한 번만 만들어 두고(ref) 붙이고 뗄 때 같은 함수를 쓴다
  const handlers = useRef<{ move: (e: PointerEvent) => void; up: () => void; cancel: () => void; key: (e: KeyboardEvent) => void } | null>(null);
  const end = useCallback((commit: boolean) => {
    const d = dragRef.current;
    cancelAnimationFrame(raf.current);
    document.body.classList.remove('dnd-active');
    const h = handlers.current;
    if (h) {
      window.removeEventListener('pointermove', h.move);
      window.removeEventListener('pointerup', h.up);
      window.removeEventListener('pointercancel', h.cancel);
      window.removeEventListener('keydown', h.key);
    }
    if (!d) return;
    set(null);
    if (commit && d.preview !== d.origin) onChangeRef.current?.(d.preview);
  }, []);
  handlers.current ??= {
    move: (e) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      placeGhost();
    },
    up: () => end(true),
    cancel: () => end(false),
    key: (e) => {
      if (e.key === 'Escape') end(false);
    },
  };

  const start = useCallback(
    (e: React.PointerEvent, id: string, kind: DragKind, label: string) => {
      if (!onChangeRef.current || dragRef.current || e.button > 0) return;
      e.preventDefault();
      e.stopPropagation();
      const item = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-dnd-item]');
      const r = item?.getBoundingClientRect();
      pointer.current = { x: e.clientX, y: e.clientY };
      set({
        id,
        kind,
        origin: node,
        preview: node,
        label,
        width: Math.min(r?.width ?? 320, 440, window.innerWidth - 16),
        offX: 24,
        offY: 16,
      });
      document.body.classList.add('dnd-active');
      const h = handlers.current!;
      window.addEventListener('pointermove', h.move);
      window.addEventListener('pointerup', h.up);
      window.addEventListener('pointercancel', h.cancel);
      window.addEventListener('keydown', h.key);
      raf.current = requestAnimationFrame(tick);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [node],
  );

  useEffect(() => () => end(false), [end]);

  // 고스트 첫 위치
  useLayoutEffect(placeGhost, [drag?.id]);

  // 밀려나는 블록들을 부드럽게 (FLIP: 이전 위치에서 새 위치로 미끄러지듯)
  useLayoutEffect(() => {
    const prev = prevRects.current;
    const root = rootRef.current;
    if (!prev || !root || !drag) return;
    prevRects.current = null;
    // 바깥 블록이 이미 움직인 만큼은 빼고, 자기 몫만 되돌렸다가 0 으로 미끄러지게
    const moved = new Map<Element, number>();
    root.querySelectorAll<HTMLElement>('[data-dnd-item]').forEach((el) => {
      const before = prev.get(el.dataset.dndId!);
      const parentItem = el.parentElement?.closest('[data-dnd-item]');
      const raw = before === undefined ? 0 : before - el.getBoundingClientRect().top;
      moved.set(el, raw);
      if (before === undefined || el.dataset.dndId === drag.id) return;
      const d = raw - (parentItem ? (moved.get(parentItem) ?? 0) : 0);
      if (Math.abs(d) < 1) return;
      el.style.transition = 'none';
      el.style.transform = `translateY(${d}px)`;
      requestAnimationFrame(() => {
        el.style.transition = 'transform 160ms ease';
        el.style.transform = '';
      });
    });
  }, [drag?.preview]);

  const ctx: Ctx | null = onChange ? { dragId: drag?.id, start } : null;
  const ghost = drag
    ? createPortal(
        <div ref={ghostRef} className={`dnd-ghost k-${drag.kind}`} style={{ width: drag.width }}>
          <span className="drag-handle static">⠿</span>
          <span className="dnd-ghost-label">{drag.label}</span>
        </div>,
        document.body,
      )
    : null;

  return { rootRef, preview: drag?.preview ?? node, ctx, ghost };
}

export function DndProvider({ value, children }: { value: Ctx | null; children: ReactNode }) {
  return <DndCtx.Provider value={value}>{children}</DndCtx.Provider>;
}

export const useDnd = () => useContext(DndCtx);

/** 블록 우측 상단의 이동 핸들. 누른 채로 끌어서 원하는 자리에 놓는다 */
export function DragHandle({ id, kind, label }: { id: string; kind: DragKind; label: string }) {
  const ctx = useDnd();
  if (!ctx) return null;
  return (
    <button
      type="button"
      className="drag-handle"
      title="누른 채로 끌어서 위치 이동"
      aria-label="블록 위치 이동"
      onPointerDown={(e) => ctx.start(e, id, kind, label)}
    >
      ⠿
    </button>
  );
}
