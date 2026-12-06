import { createHmac, timingSafeEqual } from 'node:crypto';

/** HMAC-signed, expiring tokens for the local storage driver's upload/download URLs. */
export class UrlSigner {
  constructor(private readonly secret: string) {}

  sign(payload: Record<string, unknown>, expiresSeconds: number): string {
    const body = Buffer.from(
      JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + expiresSeconds }),
    ).toString('base64url');
    return `${body}.${this.mac(body)}`;
  }

  verify<T extends Record<string, unknown>>(token: string): T | null {
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const expected = Buffer.from(this.mac(body));
    const actual = Buffer.from(mac);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & {
      exp: number;
    };
    return payload.exp >= Math.floor(Date.now() / 1000) ? payload : null;
  }

  private mac(body: string): string {
    return createHmac('sha256', this.secret).update(`storage:${body}`).digest('base64url');
  }
}
