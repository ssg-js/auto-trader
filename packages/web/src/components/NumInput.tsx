import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';

/**
 * 숫자 입력칸.
 * 기존 <input type="number" value={n} onChange={Number(...)}> 의 문제:
 *   - 0 에서 백스페이스를 눌러도 빈칸이 곧바로 0 으로 되돌아가 지워지지 않음
 *   - 0 뒤에 숫자를 치면 "01" 처럼 앞자리 0 이 남음
 * 이 컴포넌트는
 *   - 입력하는 동안에는 글자를 그대로 두고(빈칸 허용), 앞자리 0 은 자동으로 지움 ("01" → "1", "0.5" 는 그대로)
 *   - 칸을 벗어날 때 비어 있으면 0 (최소값이 0 보다 크면 최소값)으로 채우고, 최소/최대 범위로 맞춤
 *   - allowEmpty 면 빈칸 = "사용 안 함"(undefined) 으로 남김 (예: 익절 %, 단계 기한)
 *   - ↑/↓ 키로 step 만큼 증감, 모바일에서는 숫자 키패드
 */
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'min' | 'max' | 'step'> & {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
  /** 빈칸을 허용 (undefined 로 전달) */
  allowEmpty?: boolean;
  /** 정수만 */
  integer?: boolean;
};

const fmt = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? '' : String(v));

/** 앞자리 0 제거: "01"→"1", "-007"→"-7", "00.5"→"0.5", "0"→"0" */
export function stripLeadingZeros(s: string): string {
  return s.replace(/^(-?)0+(?=\d)/, '$1');
}

export function NumInput({ value, onChange, min, max, step = 1, allowEmpty, integer, onBlur, onKeyDown, className, ...rest }: Props) {
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);

  // 밖에서 값이 바뀌면(다른 입력, 불러오기 등) 따라감. 입력 중에는 사용자가 친 글자를 유지
  useEffect(() => {
    if (!focused.current) setText(fmt(value));
    else if (text !== '' && text !== '-' && Number(text) !== value && !text.endsWith('.')) setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const allowed = integer ? /^-?\d*$/ : /^-?\d*\.?\d*$/;

  const clamp = (n: number) => {
    let v = n;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return integer ? Math.round(v) : v;
  };

  const commit = () => {
    if (text === '' || text === '-' || text === '.') {
      if (allowEmpty) {
        setText('');
        onChange(undefined);
        return;
      }
      const fill = clamp(Math.max(0, min ?? 0));
      setText(fmt(fill));
      onChange(fill);
      return;
    }
    const n = clamp(Number(text));
    setText(fmt(n));
    if (n !== value) onChange(n);
  };

  return (
    <input
      {...rest}
      className={className}
      type="text"
      inputMode={integer && (min ?? 0) >= 0 ? 'numeric' : 'decimal'}
      value={text}
      onFocus={(e) => {
        focused.current = true;
        rest.onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = e.target.value.replace(/,/g, '').trim();
        if (!allowed.test(raw)) return; // 숫자가 아닌 글자는 무시
        const next = stripLeadingZeros(raw);
        setText(next);
        if (next === '' || next === '-' || next === '.') {
          if (allowEmpty) onChange(undefined);
          return; // 빈칸은 칸을 벗어날 때 0 으로 채움
        }
        if (!next.endsWith('.')) onChange(Number(next));
      }}
      onBlur={(e) => {
        focused.current = false;
        commit();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const cur = text === '' ? 0 : Number(text);
          const n = clamp(+(cur + (e.key === 'ArrowUp' ? step : -step)).toFixed(10));
          setText(fmt(n));
          onChange(n);
        }
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        onKeyDown?.(e);
      }}
    />
  );
}
