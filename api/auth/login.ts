import { authUrl, googleEnv } from '../_google.js';
import { cookie, OAUTH_COOKIE, publicOrigin, randomToken, sha256Url, storeReady } from '../_lib.js';

/** GET /api/auth/login?to=strategies|settings — Google 로그인 화면으로 보냄. to = 끝나고 돌아올 화면 */
export async function GET(request: Request): Promise<Response> {
  const origin = publicOrigin();
  // 정해 둔 두 화면만 허용 (주소를 그대로 받으면 다른 사이트로 보내는 데 악용될 수 있음)
  const to = new URL(request.url, origin).searchParams.get('to') === 'strategies' ? 'strategies' : 'settings';
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  // 쿠키는 주소마다 따로라, 등록된 주소가 아니면 먼저 그 주소로 옮긴다
  if (host && host !== new URL(origin).host) return new Response(null, { status: 302, headers: { location: `${origin}/api/auth/login?to=${to}` } });

  const env = googleEnv();
  if (!env || !storeReady()) return new Response(null, { status: 302, headers: { location: `${origin}/#/settings?login=unready` } });

  const [state, nonce, verifier] = [randomToken(), randomToken(), randomToken()];
  return new Response(null, {
    status: 302,
    headers: {
      location: authUrl(env.id, { state, nonce, challenge: await sha256Url(verifier) }),
      // 시작한 브라우저만 끝낼 수 있게 10분짜리 쿠키로 짝을 맞춤
      'set-cookie': cookie(OAUTH_COOKIE, `${state}.${nonce}.${verifier}.${to}`, 600),
      'cache-control': 'no-store',
    },
  });
}
