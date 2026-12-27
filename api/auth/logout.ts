import { cookie, crossSite, deleteSession, json, SESSION_COOKIE } from '../_lib.js';

/** POST /api/auth/logout — 이 브라우저의 세션만 지움 */
export async function POST(request: Request): Promise<Response> {
  if (crossSite(request)) return json(403, { error: '허용하지 않은 사이트' });
  try {
    await deleteSession(request);
    return json(200, { ok: true }, { 'set-cookie': cookie(SESSION_COOKIE, '', 0) });
  } catch (e) {
    return json(502, { error: `로그아웃 실패: ${(e as Error).message}` });
  }
}
