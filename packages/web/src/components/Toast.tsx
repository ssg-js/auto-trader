import { useEffect, useState } from 'react';

/** 화면 아래에 잠깐 떴다 사라지는 알림. 어디서든 toast('저장했습니다') 로 띄운다. */
type Item = { id: number; text: string; leaving?: boolean };
type Listener = (items: Item[]) => void;

const SHOW_MS = 1800; // 떠 있는 시간
const LEAVE_MS = 220; // 사라지는 동작 시간 (styles.css 의 .toast.leaving 과 맞춤)

let items: Item[] = [];
let seq = 0;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l(items));

export function toast(text: string) {
  const id = ++seq;
  // 같은 알림이 연달아 쌓이지 않게 한 번에 하나만 보여준다
  items = [{ id, text }];
  emit();
  setTimeout(() => {
    items = items.map((t) => (t.id === id ? { ...t, leaving: true } : t));
    emit();
    setTimeout(() => {
      items = items.filter((t) => t.id !== id);
      emit();
    }, LEAVE_MS);
  }, SHOW_MS);
}

export function Toaster() {
  const [list, setList] = useState<Item[]>(items);
  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);
  return (
    <div className="toaster" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast${t.leaving ? ' leaving' : ''}`}>
          <span className="toast-ok">✓</span> {t.text}
        </div>
      ))}
    </div>
  );
}
