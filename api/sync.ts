import { mergeSync, type SyncData } from '../packages/core/src/sync.js';
import { crossSite, json, readSession, redis, storeReady } from './_lib.js';

/**
 * POST /api/sync — 로그인한 계정의 전략을 기기끼리 맞춤 (Vercel 함수)
 *
 * 요청: { account, strategies, deleted }  (이 기기가 가진 것. 계정은 쿠키로 정하고 account 는 맞는지 확인만)
 * 응답: { strategies, deleted, at }       (저장소 내용과 합친 결과 — 기기는 이걸로 덮어씀)
 *
 * API 키·주문·매매 서버 비밀번호와는 무관 — 전략(블록 JSON)만 다룬다.
 * 두 기기가 동시에 동기화해 한쪽 쓰기가 덮여도, 각 기기는 자기 내용을 그대로 갖고 있다가
 * 다음 동기화 때 다시 합치므로 결국 같아진다.
 */

const MAX_BODY = 2_000_000; // 2MB
/** 1년 동안 아무 기기도 동기화하지 않으면 자동으로 사라짐 */
const TTL_SECONDS = 365 * 24 * 60 * 60;

export async function POST(request: Request): Promise<Response> {
  if (!storeReady()) return json(503, { error: '동기화 저장소가 아직 연결되지 않았습니다 (Vercel 에 Upstash Redis 추가 필요)' });
  if (crossSite(request)) return json(403, { error: '허용하지 않은 사이트' });

  try {
    const session = await readSession(request);
    if (!session) return json(401, { error: '로그인이 필요합니다. 새로고침한 뒤 설정에서 로그인하세요' });

    const text = await request.text();
    if (text.length > MAX_BODY) return json(413, { error: '전략이 너무 많아 한 번에 동기화할 수 없습니다 (2MB 초과)' });
    let input: Partial<SyncData> & { account?: string };
    try {
      input = JSON.parse(text);
    } catch {
      return json(400, { error: '잘못된 요청' });
    }
    // 다른 탭에서 계정을 바꿨을 때 이 기기 전략이 엉뚱한 계정에 섞이지 않게
    if (input?.account !== session.userId) return json(409, { error: '로그인한 계정이 바뀌었습니다. 새로고침하세요' });

    const key = `user:${session.userId}`;
    const stored = await redis<string | null>(['GET', key]);
    let remote: Partial<SyncData> | null = null;
    try {
      remote = stored ? JSON.parse(stored) : null;
    } catch {
      remote = null;
    }
    const merged = mergeSync(remote, input);
    const out = JSON.stringify(merged);
    if (out.length > MAX_BODY) return json(413, { error: '저장된 전략이 너무 많습니다 (2MB 초과)' });
    await redis(['SET', key, out, 'EX', TTL_SECONDS]);
    return json(200, { ...merged, at: Date.now() }, { 'set-cookie': session.setCookie });
  } catch (e) {
    return json(502, { error: `동기화 저장소 연결 실패: ${(e as Error).message}` });
  }
}
