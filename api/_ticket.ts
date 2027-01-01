import { createPrivateKey, createPublicKey, sign } from 'node:crypto';

/**
 * 봇 보기 전용 출입증.
 *
 * Vercel 은 개인키(BOT_VIEW_PRIVATE_KEY)로 서명만 하고, 봇 서버는 연결할 때 받아 둔 공개키로 확인만 한다
 * (확인하는 쪽: packages/server/src/viewer.ts). 봇 서버는 이 출입증으로 조회만 허용하므로
 * 계정이나 이 키가 새도 봇을 조작할 수는 없다 — 조작은 계정에 없는 APP_TOKEN 으로만.
 */
export const TICKET_SECONDS = 5 * 60;

const privateKey = () => {
  const raw = process.env.BOT_VIEW_PRIVATE_KEY;
  return raw ? createPrivateKey({ key: Buffer.from(raw, 'base64url'), format: 'der', type: 'pkcs8' }) : null;
};
export const ticketReady = () => !!process.env.BOT_VIEW_PRIVATE_KEY;

/** 봇 서버에 등록할 공개키 (비밀 아님) */
export const ticketPublicKey = () => createPublicKey(privateKey()!).export({ format: 'der', type: 'spki' }).toString('base64url');

/** aud = 이 출입증을 쓸 수 있는 봇 서버 주소. 다른 서버가 받아도 쓸모없게 */
export function signTicket(account: string, server: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ sub: account, aud: server, exp: Math.floor(now / 1000) + TICKET_SECONDS })).toString('base64url');
  return `view.${body}.${sign(null, Buffer.from(`view.${body}`), privateKey()!).toString('base64url')}`;
}
