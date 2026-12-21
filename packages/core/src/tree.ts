import type { GroupNode, Operand, RuleNode, SequenceNode, SequenceStep } from './types';

/**
 * 규칙 트리 편집 유틸 (블록 드래그 앤 드롭용).
 *
 * "목록"은 두 종류:
 *   - group:<그룹 id>   → 그룹의 children (조건·패턴·그룹·단계 블록)
 *   - seq:<단계블록 id> → 단계 블록의 steps
 * 블록은 어느 그룹 목록으로든 옮길 수 있고, 단계(step)는 자기 단계 블록 안에서만 순서를 바꿀 수 있다.
 * 모든 함수는 원본을 바꾸지 않고 새 트리를 돌려준다.
 */
export type ListKey = `group:${string}` | `seq:${string}`;
export type Movable = RuleNode | SequenceStep;

export interface Location {
  list: ListKey;
  index: number;
}

const isStep = (x: Movable): x is SequenceStep => !('type' in x);

/** id 로 항목이 들어있는 목록과 위치 찾기 */
export function findLocation(root: GroupNode, id: string): Location | null {
  const walk = (g: GroupNode): Location | null => {
    for (let i = 0; i < g.children.length; i++) {
      const c = g.children[i];
      if (c.id === id) return { list: `group:${g.id}`, index: i };
      if (c.type === 'group') {
        const r = walk(c);
        if (r) return r;
      }
      if (c.type === 'sequence') {
        for (let j = 0; j < c.steps.length; j++) {
          const st = c.steps[j];
          if (st.id === id) return { list: `seq:${c.id}`, index: j };
          const r = walk(st.rule);
          if (r) return r;
        }
      }
    }
    return null;
  };
  return walk(root);
}

export function findItem(root: GroupNode, id: string): Movable | null {
  let found: Movable | null = null;
  const walk = (g: GroupNode) => {
    for (const c of g.children) {
      if (found) return;
      if (c.id === id) found = c;
      else if (c.type === 'group') walk(c);
      else if (c.type === 'sequence')
        for (const st of c.steps) {
          if (st.id === id) found = st;
          else walk(st.rule);
        }
    }
  };
  walk(root);
  return found;
}

/** 블록(또는 그 안)에 단계 블록이 있는지 — 단계 블록 안에 단계 블록은 넣지 않는다 */
export function containsSequence(n: Movable): boolean {
  if (isStep(n)) return false;
  if (n.type === 'sequence') return true;
  if (n.type === 'group') return n.children.some(containsSequence);
  return false;
}

/** 목록 key 가 단계 블록 안쪽(단계의 조건 그룹 또는 그 하위)인지 */
export function isInsideSequence(root: GroupNode, list: ListKey): boolean {
  if (list.startsWith('seq:')) return true;
  const gid = list.slice('group:'.length);
  const walk = (g: GroupNode, inside: boolean): boolean | null => {
    if (g.id === gid) return inside;
    for (const c of g.children) {
      if (c.type === 'group') {
        const r = walk(c, inside);
        if (r !== null) return r;
      }
      if (c.type === 'sequence')
        for (const st of c.steps) {
          const r = walk(st.rule, true);
          if (r !== null) return r;
        }
    }
    return null;
  };
  return walk(root, false) ?? false;
}

/** 목록 하나를 바꾼 새 트리 */
function mapList(root: GroupNode, list: ListKey, fn: (items: Movable[]) => Movable[]): GroupNode {
  const [kind, id] = [list.slice(0, list.indexOf(':')), list.slice(list.indexOf(':') + 1)];
  const walk = (g: GroupNode): GroupNode => {
    let children = g.children;
    if (kind === 'group' && g.id === id) children = fn(children) as RuleNode[];
    children = children.map((c) => {
      if (c.type === 'group') return walk(c);
      if (c.type === 'sequence') {
        const steps = kind === 'seq' && c.id === id ? (fn(c.steps) as SequenceStep[]) : c.steps;
        return { ...c, steps: steps.map((st) => ({ ...st, rule: walk(st.rule) })) } as SequenceNode;
      }
      return c;
    });
    return { ...g, children };
  };
  return walk(root);
}

/**
 * 항목을 다른 위치로 옮긴다. toIndex 는 "원래 자리에서 뺀 뒤" 목록 기준의 위치.
 * 옮길 수 없으면(자기 자신 안으로, 단계↔블록 목록 섞기, 단계 블록 안에 단계 블록 등) null.
 */
export function moveItem(root: GroupNode, id: string, to: ListKey, toIndex: number): GroupNode | null {
  const from = findLocation(root, id);
  const item = findItem(root, id);
  if (!from || !item) return null;
  // 단계는 자기 단계 블록 안에서만, 블록은 그룹 목록으로만
  if (isStep(item) ? to !== from.list : !to.startsWith('group:')) return null;
  // 자기 자신(또는 자기 하위) 목록으로는 못 넣음
  if (!isStep(item) && (item.type === 'group' || item.type === 'sequence')) {
    const self = item.type === 'group' ? item : null;
    const inner = new Set<string>();
    const collect = (g: GroupNode) => {
      inner.add(`group:${g.id}`);
      g.children.forEach((c) => {
        if (c.type === 'group') collect(c);
        if (c.type === 'sequence') {
          inner.add(`seq:${c.id}`);
          c.steps.forEach((st) => collect(st.rule));
        }
      });
    };
    if (self) collect(self);
    else (item as SequenceNode).steps.forEach((st) => collect(st.rule));
    if (inner.has(to)) return null;
  }
  if (containsSequence(item) && isInsideSequence(root, to)) return null;

  const removed = mapList(root, from.list, (items) => items.filter((x) => x.id !== id));
  // 목록이 없어지는 경우는 없음(자기 하위 금지) — 범위만 보정
  let out: GroupNode | null = null;
  let len = -1;
  const inserted = mapList(removed, to, (items) => {
    len = items.length;
    const i = Math.max(0, Math.min(toIndex, items.length));
    return [...items.slice(0, i), item, ...items.slice(i)];
  });
  if (len >= 0) out = inserted;
  // 루트 그룹 자체가 대상일 때 mapList 가 루트도 처리하므로 len 이 채워짐
  return out;
}

/** 결과가 같은 자리면 true (불필요한 갱신 방지) */
export function isSameLocation(root: GroupNode, id: string, to: ListKey, toIndex: number): boolean {
  const from = findLocation(root, id);
  return !!from && from.list === to && from.index === toIndex;
}

/** 전략 안의 단계 블록 목록 (단계 캔들 값을 고를 때 사용) */
export interface SequenceInfo {
  id: string;
  where: 'entry' | 'exit';
  steps: { id: string; label?: string }[];
}

export function sequencesOf(s: { entry: { rule: GroupNode }; exit: { rule: GroupNode } }): SequenceInfo[] {
  const out: SequenceInfo[] = [];
  const walk = (g: GroupNode, where: 'entry' | 'exit') => {
    for (const c of g.children) {
      if (c.type === 'group') walk(c, where);
      if (c.type === 'sequence') {
        out.push({ id: c.id, where, steps: c.steps.map((st) => ({ id: st.id, label: st.label })) });
        c.steps.forEach((st) => walk(st.rule, where));
      }
    }
  };
  walk(s.entry.rule, 'entry');
  walk(s.exit.rule, 'exit');
  return out;
}

/** 값(Operand) 안의 모든 값을 차례로 방문 (계산식 안쪽까지) */
export function walkOperand(op: Operand, fn: (o: Operand) => void) {
  fn(op);
  if (op.kind === 'calc') {
    walkOperand(op.a, fn);
    walkOperand(op.b, fn);
  }
  if (op.kind === 'stepRange' && op.of) walkOperand(op.of, fn);
}

/** 규칙 트리의 모든 조건 값 방문 */
export function walkRuleOperands(n: RuleNode, fn: (o: Operand) => void) {
  if (n.type === 'group') n.children.forEach((c) => walkRuleOperands(c, fn));
  else if (n.type === 'sequence') n.steps.forEach((st) => walkRuleOperands(st.rule, fn));
  else if (n.type === 'condition') {
    walkOperand(n.left, fn);
    walkOperand(n.right, fn);
  }
}
