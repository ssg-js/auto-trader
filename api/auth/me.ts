import { json, readSession } from '../_lib.js';

/** GET /api/auth/me — 로그인한 계정 id (없으면 null) */
export async function GET(request: Request): Promise<Response> {
  try {
    const s = await readSession(request);
    return s ? json(200, { account: s.userId }, { 'set-cookie': s.setCookie }) : json(200, { account: null });
  } catch (e) {
    return json(502, { error: `로그인 확인 실패: ${(e as Error).message}` });
  }
}
