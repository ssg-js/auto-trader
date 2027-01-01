/**
 * 로그인·동기화 함수가 같이 쓰는 것 (밑줄로 시작하는 파일은 Vercel 이 주소로 열지 않음).
 *
 * 저장소(Upstash Redis)에 두는 것
 *  - session:<sha256(세션 토큰)> → 계정 id   (토큰 원문은 브라우저 쿠키에만)
 *  - user:<계정 id>              → { strategies, deleted }
 *  - botview:<계정 id>           → 봇 서버 주소 (봇 보기용. APP_TOKEN 은 두지 않음)
 * 계정 id = sha256(Google 사용자 고유 번호). 이메일·이름·Google 토큰은 받지도 저장하지도 않는다.
 */

export const SESSION_COOKIE = '__Host-at_session';
export const OAUTH_COOKIE = '__Host-at_oauth';
/** 마지막으로 쓴 뒤 90일 동안 로그인 유지 */
const SESSION_TTL = 90 * 24 * 60 * 60;

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

// ───────── 저장소 ─────────

export function storeReady() {
  return !!redisEnv();
}
function redisEnv() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

export async function redis<T>(command: (string | number)[]): Promise<T> {
  const env = redisEnv();
  if (!env) throw new Error('저장소가 연결되지 않았습니다');
  const res = await fetch(env.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(command),
  });
  const body = (await res.json().catch(() => null)) as { result?: T; error?: string } | null;
  if (!res.ok || body?.error) throw new Error(body?.error ?? `저장소 오류 HTTP ${res.status}`);
  return body!.result as T;
}

// ───────── 무작위 값·해시 ─────────

export const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
export const sha256Hex = async (text: string) => Buffer.from(await digest(text)).toString('hex');
export const sha256Url = async (text: string) => base64url(await digest(text));

// ───────── 쿠키 (HttpOnly: 화면의 스크립트가 읽을 수 없음 · Lax: 다른 사이트가 보낸 POST 에는 안 붙음) ─────────

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
export const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

// ───────── 세션 ─────────

const sessionKey = async (token: string) => 'session:' + (await sha256Hex(token));

/** 새 세션을 만들고 쿠키 값을 돌려줌 */
export async function createSession(userId: string): Promise<string> {
  const token = randomToken();
  await redis(['SET', await sessionKey(token), userId, 'EX', SESSION_TTL]);
  return cookie(SESSION_COOKIE, token, SESSION_TTL);
}

/** 쿠키로 로그인한 계정 찾기. 쓸 때마다 만료를 90일 뒤로 미룸 (setCookie 를 응답에 실어야 함) */
export async function readSession(request: Request): Promise<{ userId: string; setCookie: string } | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const userId = await redis<string | null>(['GETEX', await sessionKey(token), 'EX', SESSION_TTL]);
  return userId ? { userId, setCookie: cookie(SESSION_COOKIE, token, SESSION_TTL) } : null;
}

export async function deleteSession(request: Request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await redis(['DEL', await sessionKey(token)]);
}

// ───────── 주소 ─────────

/**
 * 로그인에 쓰는 우리 주소. Google 에 등록한 리디렉션 URI 와 같아야 해서 요청 주소를 믿지 않고 고정한다.
 * (배포마다 생기는 임시 주소에서 눌러도 이 주소로 옮겨서 로그인)
 */
export const publicOrigin = () => (process.env.PUBLIC_ORIGIN || 'https://auto-trader-rust.vercel.app').replace(/\/$/, '');
export const redirectUri = () => `${publicOrigin()}/api/auth/callback`;

/** 브라우저가 다른 사이트에서 보낸 요청이면 true */
export const crossSite = (request: Request) => {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== (request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host);
  } catch {
    return true;
  }
};
