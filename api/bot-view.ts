import { crossSite, json, readSession, redis, storeReady } from './_lib.js';
import { signTicket, TICKET_SECONDS, ticketPublicKey, ticketReady } from './_ticket.js';

/**
 * /api/bot-view — 로그인한 계정이 자기 봇을 어느 기기에서나 "보기만" 할 수 있게 하는 함수
 *
 *  GET    연결해 둔 봇 서버 주소 + 몇 분짜리 보기 전용 출입증
 *  PUT    { account, server } 봇 서버 주소를 계정에 기억하고 공개키를 돌려줌 (화면이 APP_TOKEN 으로 봇 서버에 등록)
 *  DELETE 연결 해제
 *
 * 저장하는 것은 봇 서버 주소뿐. APP_TOKEN 은 받지도 저장하지도 않는다.
 */

const TTL_SECONDS = 365 * 24 * 60 * 60;
const key = (userId: string) => `botview:${userId}`;

/** https 주소만 (내 컴퓨터에서 시험할 때는 http://localhost 허용). 경로·아이디가 붙은 주소는 거절 */
function serverOrigin(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 300) return null;
  try {
    const u = new URL(v);
    const local = u.protocol === 'http:' && u.hostname === 'localhost';
    return (u.protocol === 'https:' || local) && u.origin === v.replace(/\/$/, '') ? u.origin : null;
  } catch {
    return null;
  }
}

async function handle(request: Request, fn: (userId: string) => Promise<[number, unknown]>): Promise<Response> {
  if (!storeReady() || !ticketReady()) return json(503, { error: '봇 보기 설정이 아직 끝나지 않았습니다 (서버 환경변수 확인 필요)' });
  if (crossSite(request)) return json(403, { error: '허용하지 않은 사이트' });
  try {
    const session = await readSession(request);
    if (!session) return json(401, { error: '로그인이 필요합니다' });
    const [status, body] = await fn(session.userId);
    return json(status, body, { 'set-cookie': session.setCookie });
  } catch (e) {
    return json(502, { error: `봇 연결 정보를 처리하지 못했습니다: ${(e as Error).message}` });
  }
}

export const GET = (request: Request) =>
  handle(request, async (account) => {
    const server = await redis<string | null>(['GETEX', key(account), 'EX', TTL_SECONDS]);
    return [200, server ? { account, server, ticket: signTicket(account, server), expiresIn: TICKET_SECONDS } : { account, server: null }];
  });

export const PUT = (request: Request) =>
  handle(request, async (account) => {
    const body = (await request.json().catch(() => null)) as { account?: string; server?: string } | null;
    // 다른 탭에서 계정을 바꿨을 때 엉뚱한 계정에 봇이 보이지 않게
    if (body?.account !== account) return [409, { error: '로그인한 계정이 바뀌었습니다. 새로고침하세요' }];
    const server = serverOrigin(body.server);
    if (!server) return [400, { error: '봇 서버 주소는 https:// 로 시작하고 뒤에 경로가 없어야 합니다' }];
    await redis(['SET', key(account), server, 'EX', TTL_SECONDS]);
    return [200, { account, server, publicKey: ticketPublicKey() }];
  });

export const DELETE = (request: Request) =>
  handle(request, async (account) => {
    await redis(['DEL', key(account)]);
    return [200, { ok: true }];
  });
