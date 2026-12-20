import { isValidSyncCode, mergeSync, normalizeSyncCode, type SyncData } from '../packages/core/src/sync.js';

/**
 * POST /api/sync — 기기 간 전략 동기화 (Vercel 함수, 브라우저 모드 전용)
 *
 * 요청: { code, strategies, deleted }  (이 기기가 가진 것)
 * 응답: { strategies, deleted, at }    (저장소 내용과 합친 결과 — 기기는 이걸로 덮어씀)
 *
 * 저장소: Upstash Redis (Vercel 마켓플레이스). 열쇠 = "sync:" + sha256(동기화 코드), 값 = JSON.
 *  - 코드 원문은 저장하지 않는다 (저장소를 봐도 코드를 알 수 없음)
 *  - 마지막 동기화 후 180일 지나면 자동으로 사라짐
 * API 키·주문과는 무관 — 전략(블록 JSON)만 다룬다.
 *
 * 두 기기가 동시에 동기화해 한쪽 쓰기가 덮여도, 각 기기는 자기 내용을 그대로 갖고 있다가
 * 다음 동기화 때 다시 합치므로 결국 같아진다.
 */

const MAX_BODY = 2_000_000; // 2MB
const TTL_SECONDS = 180 * 24 * 60 * 60;

function redisEnv() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function redis<T>(env: { url: string; token: string }, command: (string | number)[]): Promise<T> {
  const res = await fetch(env.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(command),
  });
  const body = (await res.json().catch(() => null)) as { result?: T; error?: string } | null;
  if (!res.ok || body?.error) throw new Error(body?.error ?? `저장소 오류 HTTP ${res.status}`);
  return body!.result as T;
}

async function keyOf(code: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeSyncCode(code)));
  return 'sync:' + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function POST(request: Request): Promise<Response> {
  const env = redisEnv();
  if (!env) return json(503, { error: '동기화 저장소가 아직 연결되지 않았습니다 (Vercel 에 Upstash Redis 추가 필요)' });

  const text = await request.text();
  if (text.length > MAX_BODY) return json(413, { error: '전략이 너무 많아 한 번에 동기화할 수 없습니다 (2MB 초과)' });
  let input: Partial<SyncData> & { code?: string };
  try {
    input = JSON.parse(text);
  } catch {
    return json(400, { error: '잘못된 요청' });
  }
  if (!input.code || !isValidSyncCode(input.code)) return json(400, { error: '동기화 코드 형식이 맞지 않습니다' });

  try {
    const key = await keyOf(input.code);
    const stored = await redis<string | null>(env, ['GET', key]);
    let remote: Partial<SyncData> | null = null;
    try {
      remote = stored ? JSON.parse(stored) : null;
    } catch {
      remote = null;
    }
    const merged = mergeSync(remote, input);
    const out = JSON.stringify(merged);
    if (out.length > MAX_BODY) return json(413, { error: '저장된 전략이 너무 많습니다 (2MB 초과)' });
    await redis(env, ['SET', key, out, 'EX', TTL_SECONDS]);
    return json(200, { ...merged, at: Date.now() });
  } catch (e) {
    return json(502, { error: `동기화 저장소 연결 실패: ${(e as Error).message}` });
  }
}
