import { redirectUri } from './_lib.js';

/** Google 로그인 (OpenID Connect, 인증 코드 방식 + PKCE). 본인 확인(openid)만 요청하고 이메일·이름은 받지 않는다 */

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

export function googleEnv() {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

export function authUrl(clientId: string, p: { state: string; nonce: string; challenge: string }) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: 'openid',
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `${AUTH_URL}?${q}`;
}

/** 코드를 확인증(ID 토큰)으로 바꾸고 검증해서 Google 사용자 고유 번호를 돌려줌 */
export async function exchangeCode(env: { id: string; secret: string }, code: string, verifier: string, nonce: string): Promise<string> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.id,
      client_secret: env.secret,
      redirect_uri: redirectUri(),
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  const body = (await res.json().catch(() => null)) as { id_token?: string; error?: string } | null;
  if (!res.ok || !body?.id_token) throw new Error(`토큰 교환 실패: ${body?.error ?? `HTTP ${res.status}`}`);
  return verifyIdToken(body.id_token, env.id, nonce);
}

interface Claims {
  iss?: string;
  aud?: string;
  sub?: string;
  exp?: number;
  nonce?: string;
}
const decode = <T>(part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T;

/** 서명(RS256)·발급자·우리 앱용인지(aud)·만료·nonce 를 모두 확인 */
export async function verifyIdToken(token: string, clientId: string, nonce: string, now = Date.now()): Promise<string> {
  const [h, p, s, extra] = token.split('.');
  if (!h || !p || !s || extra !== undefined) throw new Error('확인증 형식 오류');
  const header = decode<{ alg?: string; kid?: string }>(h);
  if (header.alg !== 'RS256') throw new Error('확인증 서명 방식 오류');
  const certs = (await (await fetch(CERTS_URL)).json()) as { keys: (JsonWebKey & { kid?: string })[] };
  const jwk = certs.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('확인증 서명 키를 찾을 수 없음');
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, alg, false, ['verify']);
  const ok = await crypto.subtle.verify(alg, key, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('확인증 서명이 맞지 않음');

  const c = decode<Claims>(p);
  if (c.iss !== 'https://accounts.google.com' && c.iss !== 'accounts.google.com') throw new Error('확인증 발급자 오류');
  if (c.aud !== clientId) throw new Error('다른 앱의 확인증');
  if (typeof c.exp !== 'number' || c.exp * 1000 < now - 60_000) throw new Error('확인증 만료');
  if (!nonce || c.nonce !== nonce) throw new Error('확인증 nonce 불일치');
  if (!c.sub) throw new Error('확인증에 사용자 번호가 없음');
  return c.sub;
}
