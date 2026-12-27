import type { Strategy } from './types';

/**
 * 기기 간 전략 동기화 (브라우저 모드).
 * 저장소에는 "동기화 코드 → { 전략 목록, 지운 기록 }" 하나만 둔다.
 * 기기와 저장소의 내용을 합칠 때 이 함수 하나를 서버(Vercel 함수)와 브라우저가 같이 쓴다.
 *
 * 합치는 규칙 (전략 하나 단위)
 *  - 같은 전략이 양쪽에 있으면 나중에 저장한 쪽(updatedAt 큰 쪽, 같으면 version 큰 쪽)이 이김
 *  - 지운 기록(삭제 시각)이 그 전략의 마지막 저장보다 늦으면 지운 쪽이 이김
 *  - 지운 기록은 180일 뒤 정리
 */
export interface SyncData {
  strategies: Strategy[];
  /** 전략 id → 지운 시각 */
  deleted: Record<string, number>;
}

export const SYNC_TOMBSTONE_TTL_MS = 180 * 24 * 60 * 60 * 1000;

const isStrategy = (s: unknown): s is Strategy =>
  !!s && typeof s === 'object' && typeof (s as Strategy).id === 'string' && typeof (s as Strategy).updatedAt === 'number';

const newer = (a: Strategy, b: Strategy) =>
  a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : (a.version ?? 0) >= (b.version ?? 0);

export function mergeSync(a: Partial<SyncData> | null | undefined, b: Partial<SyncData> | null | undefined, now = Date.now()): SyncData {
  const deleted: Record<string, number> = {};
  for (const src of [a?.deleted, b?.deleted]) {
    if (!src || typeof src !== 'object') continue;
    for (const [id, t] of Object.entries(src)) {
      if (typeof t !== 'number' || now - t > SYNC_TOMBSTONE_TTL_MS) continue;
      deleted[id] = Math.max(deleted[id] ?? 0, t);
    }
  }

  const byId = new Map<string, Strategy>();
  for (const list of [a?.strategies, b?.strategies]) {
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      if (!isStrategy(s)) continue;
      const prev = byId.get(s.id);
      if (!prev || newer(s, prev)) byId.set(s.id, s);
    }
  }

  const strategies = [...byId.values()]
    .filter((s) => !(deleted[s.id] !== undefined && deleted[s.id] >= s.updatedAt))
    .sort((x, y) => y.updatedAt - x.updatedAt);
  return { strategies, deleted };
}

/** 저장 정보(version·시각)를 빼고 전략 내용이 같은지 — 기기의 전략과 서버에 올려 둔 전략 비교용. 키 순서는 무시 */
export function sameStrategyContent(a: Strategy, b: Strategy): boolean {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, canon(x)]))
        : v;
  const text = (s: Strategy) => JSON.stringify(canon({ ...s, version: 0, createdAt: 0, updatedAt: 0 }));
  return text(a) === text(b);
}

// ───────── 동기화 코드 ─────────

/** 헷갈리는 글자(0/O, 1/I) 뺀 32글자 — 256 의 약수라 치우침 없음 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SYNC_CODE_LENGTH = 16;

/** 대문자로, 글자·숫자만 남김 (사용자가 하이픈·공백 섞어 입력해도 같은 코드) */
export const normalizeSyncCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const isValidSyncCode = (code: string) => {
  const c = normalizeSyncCode(code);
  return c.length === SYNC_CODE_LENGTH && [...c].every((ch) => ALPHABET.includes(ch));
};

/** 새 동기화 코드 (80비트 무작위) — 보여줄 땐 4글자씩 끊음 */
export function generateSyncCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(SYNC_CODE_LENGTH);
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

export const formatSyncCode = (code: string) => normalizeSyncCode(code).replace(/(.{4})(?=.)/g, '$1-');
