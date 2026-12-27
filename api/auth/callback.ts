import { exchangeCode, googleEnv } from '../_google.js';
import { cookie, createSession, deleteSession, OAUTH_COOKIE, publicOrigin, readCookie, sha256Hex } from '../_lib.js';

/** GET /api/auth/callback — Google 이 돌려보내는 곳. 확인증을 검증하고 세션을 만든 뒤 설정 화면으로 */
export async function GET(request: Request): Promise<Response> {
  const finish = (result: 'ok' | 'cancel' | 'expired' | 'fail' | 'unready', session?: string) => {
    const headers = new Headers({ location: `${publicOrigin()}/#/settings?login=${result}`, 'cache-control': 'no-store' });
    headers.append('set-cookie', cookie(OAUTH_COOKIE, '', 0));
    if (session) headers.append('set-cookie', session);
    return new Response(null, { status: 302, headers });
  };

  const env = googleEnv();
  if (!env) return finish('unready');
  const q = new URL(request.url, publicOrigin()).searchParams;
  const [state, nonce, verifier] = (readCookie(request, OAUTH_COOKIE) ?? '').split('.');
  if (!state || !nonce || !verifier || q.get('state') !== state) return finish('expired');
  if (q.get('error')) return finish(q.get('error') === 'access_denied' ? 'cancel' : 'fail');
  const code = q.get('code');
  if (!code) return finish('fail');

  try {
    const sub = await exchangeCode(env, code, verifier, nonce);
    await deleteSession(request); // 이 브라우저의 예전 세션은 정리
    return finish('ok', await createSession(await sha256Hex(`google:${sub}`)));
  } catch (e) {
    console.error('login failed:', (e as Error).message); // 코드·토큰은 남기지 않음
    return finish('fail');
  }
}
