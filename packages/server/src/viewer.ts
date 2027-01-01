import { createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 보기 전용 접속.
 *
 * 주인이 APP_TOKEN 으로 자기 계정을 등록해 두면, 그 계정으로 로그인한 기기는 Vercel 이 서명한
 * 몇 분짜리 출입증(api/_ticket.ts)으로 봇을 볼 수 있다. 아래 목록에 있는 조회만 되고,
 * 봇 시작·중지·청산·삭제와 전략 변경은 항상 APP_TOKEN 이 있어야 한다. (약화 금지)
 */
export const VIEW_ROUTES = new Set(['/api/meta', '/api/candles', '/api/strategies', '/api/strategies/:id', '/api/bots', '/api/bots/:id', '/ws']);
export const canView = (method: string, route: string | undefined) => method === 'GET' && !!route && VIEW_ROUTES.has(route);

/** 이보다 오래 가는 출입증은 정상적으로 발급된 것이 아니므로 거절 (초) */
const MAX_LIFE = 10 * 60;
/** 두 서버의 시계 차이 허용 (초) */
const LEEWAY = 30;

export interface ViewerLink {
  account: string;
  publicKey: string;
  /** 이 봇 서버의 주소. 출입증에 적힌 주소와 같아야 함 */
  server: string;
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const keyOf = (publicKey: string) => createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });

export class Viewer {
  private file: string;
  link: ViewerLink | null = null;

  constructor(dir: string) {
    this.file = join(dir, 'viewer.json');
    if (!existsSync(this.file)) return;
    try {
      this.link = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      this.link = null; // 깨진 파일이면 아무도 못 보는 쪽으로
    }
  }

  set(input: Partial<ViewerLink> | undefined) {
    const { account, publicKey, server } = input ?? {};
    if (!text(account, 200) || !text(publicKey, 500) || !text(server, 300)) throw new Error('연결 정보가 올바르지 않습니다');
    let type: string | undefined;
    try {
      type = keyOf(publicKey).asymmetricKeyType;
    } catch {
      /* 아래에서 거절 */
    }
    if (type !== 'ed25519') throw new Error('공개키가 올바르지 않습니다');
    this.link = { account, publicKey, server };
    mkdirSync(join(this.file, '..'), { recursive: true });
    writeFileSync(this.file + '.tmp', JSON.stringify(this.link));
    renameSync(this.file + '.tmp', this.file);
  }

  clear() {
    this.link = null;
    rmSync(this.file, { force: true });
  }

  /** 맞는 출입증이면 만료 시각(ms), 아니면 null */
  check(ticket: string | undefined, now = Date.now()): number | null {
    if (!this.link || !ticket || ticket.length > 2000) return null;
    const [kind, body, sig, extra] = ticket.split('.');
    if (kind !== 'view' || !body || !sig || extra !== undefined) return null;
    try {
      if (!verify(null, Buffer.from(`view.${body}`), keyOf(this.link.publicKey), Buffer.from(sig, 'base64url'))) return null;
      const t = JSON.parse(Buffer.from(body, 'base64url').toString()) as { sub?: string; aud?: string; exp?: number };
      if (t.sub !== this.link.account || t.aud !== this.link.server || typeof t.exp !== 'number') return null;
      const sec = now / 1000;
      return t.exp + LEEWAY > sec && t.exp < sec + MAX_LIFE ? t.exp * 1000 : null;
    } catch {
      return null;
    }
  }
}
