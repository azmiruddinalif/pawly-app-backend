import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { mockConfig, mockPrisma, type PrismaMock } from '../../testing';
import { OtpService } from './otp.service';
import { TokenService } from './token.service';

/** Just enough of ioredis for OtpService: strings with NX/EX, hashes and MULTI. */
class FakeRedis {
  strings = new Map<string, string>();
  hashes = new Map<string, Record<string, string>>();

  set(key: string, value: string, ...args: (string | number)[]): Promise<'OK' | null> {
    if (args.includes('NX') && this.strings.has(key)) return Promise.resolve(null);
    this.strings.set(key, value);
    return Promise.resolve('OK');
  }
  ttl(): Promise<number> {
    return Promise.resolve(42);
  }
  del(key: string): Promise<number> {
    const existed = this.hashes.delete(key) || this.strings.delete(key);
    return Promise.resolve(existed ? 1 : 0);
  }
  hset(key: string, values: Record<string, string | number>): Promise<number> {
    this.hashes.set(
      key,
      Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])),
    );
    return Promise.resolve(1);
  }
  hget(key: string, field: string): Promise<string | null> {
    return Promise.resolve(this.hashes.get(key)?.[field] ?? null);
  }
  hincrby(key: string, field: string, by: number): Promise<number> {
    const hash = this.hashes.get(key) ?? {};
    const next = Number(hash[field] ?? 0) + by;
    hash[field] = String(next);
    this.hashes.set(key, hash);
    return Promise.resolve(next);
  }
  multi() {
    const ops: (() => Promise<unknown>)[] = [];
    const chain = {
      del: (key: string) => (ops.push(() => this.del(key)), chain),
      hset: (key: string, values: Record<string, string | number>) => (
        ops.push(() => this.hset(key, values)),
        chain
      ),
      expire: () => chain,
      exec: () => Promise.all(ops.map((op) => op())),
    };
    return chain;
  }
}

describe('OtpService', () => {
  let redis: FakeRedis;
  let otp: OtpService;

  beforeEach(() => {
    redis = new FakeRedis();
    otp = new OtpService(
      redis as never,
      mockConfig({ OTP_TTL_SECONDS: 600, OTP_RESEND_COOLDOWN_SECONDS: 60, OTP_MAX_ATTEMPTS: 3 }),
    );
  });

  it('issues a 6-digit code that verifies once', async () => {
    const { code, expiresInSeconds } = await otp.issue('register', 'a@pawly.test');
    expect(code).toMatch(/^\d{6}$/);
    expect(expiresInSeconds).toBe(600);
    await expect(otp.verify('register', 'a@pawly.test', code)).resolves.toBeUndefined();
    await expect(otp.verify('register', 'a@pawly.test', code)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'OTP_INVALID_OR_EXPIRED' }),
    });
  });

  it('stores only a hash of the code', async () => {
    const { code } = await otp.issue('register', 'a@pawly.test');
    expect(JSON.stringify([...redis.hashes.values()])).not.toContain(code);
  });

  it('enforces the resend cooldown', async () => {
    await otp.issue('register', 'a@pawly.test');
    await expect(otp.issue('register', 'a@pawly.test')).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({ error: 'OTP_RESEND_TOO_SOON' }),
    });
    // Other purposes and emails are independent.
    await expect(otp.issue('password-reset', 'a@pawly.test')).resolves.toBeDefined();
  });

  it('does not accept a code issued for another purpose', async () => {
    const { code } = await otp.issue('register', 'a@pawly.test');
    await expect(otp.verify('password-reset', 'a@pawly.test', code)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('counts wrong attempts and locks after the limit', async () => {
    const { code } = await otp.issue('register', 'a@pawly.test');
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(otp.verify('register', 'a@pawly.test', wrong)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'OTP_INCORRECT', data: { attemptsRemaining: 2 } }),
    });
    await expect(otp.verify('register', 'a@pawly.test', wrong)).rejects.toMatchObject({
      status: 400,
    });
    await expect(otp.verify('register', 'a@pawly.test', wrong)).rejects.toMatchObject({
      status: 400,
    });
    await expect(otp.verify('register', 'a@pawly.test', code)).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({ error: 'OTP_TOO_MANY_ATTEMPTS' }),
    });
  });

  it('skips the cooldown when it is configured as 0', async () => {
    const noCooldown = new OtpService(
      redis as never,
      mockConfig({ OTP_TTL_SECONDS: 600, OTP_RESEND_COOLDOWN_SECONDS: 0, OTP_MAX_ATTEMPTS: 3 }),
    );
    await noCooldown.issue('register', 'b@pawly.test');
    await expect(noCooldown.issue('register', 'b@pawly.test')).resolves.toBeDefined();
  });
});

describe('TokenService', () => {
  let prisma: PrismaMock;
  let jwt: JwtService;
  let tokens: TokenService;
  const client = { ipAddress: '1.2.3.4', userAgent: 'jest', deviceName: 'Pixel' };

  beforeEach(() => {
    prisma = mockPrisma();
    jwt = new JwtService({ secret: 'unit-test-secret-that-is-long-enough-123' });
    tokens = new TokenService(
      prisma as never,
      jwt,
      mockConfig({ REFRESH_TOKEN_TTL_DAYS: 30, JWT_ACCESS_TTL_SECONDS: 900 }),
    );
    prisma.user.findUnique.mockResolvedValue({
      roles: [UserRole.PET_PARENT, UserRole.VET],
      isSuspended: false,
      deletedAt: null,
    });
    prisma.workspaceMember.findFirst.mockResolvedValue({ workspaceId: 'ws-1' });
    prisma.session.create.mockResolvedValue({ id: 'session-1' });
  });

  it('issues a signed access token with roles, household and session, plus a refresh token', async () => {
    const result = await tokens.issue('user-1', client);
    const payload = await jwt.verifyAsync<{
      sub: string;
      wid: string;
      sid: string;
      roles: string[];
    }>(result.accessToken);
    expect(payload).toMatchObject({
      sub: 'user-1',
      wid: 'ws-1',
      sid: 'session-1',
      roles: ['PET_PARENT', 'VET'],
    });
    expect(result).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    const session = (
      prisma.session.create.mock.calls[0][0] as { data: { tokenHash: string; expiresAt: Date } }
    ).data;
    expect(session.tokenHash).not.toBe(result.refreshToken); // only the hash is stored
    expect(session.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('refuses deleted and suspended accounts', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      roles: [],
      isSuspended: false,
      deletedAt: new Date(),
    });
    await expect(tokens.issue('user-1', client)).rejects.toMatchObject({ status: 401 });
    prisma.user.findUnique.mockResolvedValueOnce({ roles: [], isSuspended: true, deletedAt: null });
    await expect(tokens.issue('user-1', client)).rejects.toMatchObject({ status: 403 });
  });

  describe('rotate', () => {
    const live = {
      id: 'session-1',
      userId: 'user-1',
      workspaceId: 'ws-2',
      deviceName: 'Pixel',
      expiresAt: new Date(Date.now() + 60_000),
    };

    it('revokes the old session and keeps the household when still a member', async () => {
      prisma.session.findUnique.mockResolvedValue(live);
      prisma.session.updateMany.mockResolvedValue({ count: 1 });
      prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 'ws-2' });
      const result = await tokens.rotate('old-refresh', {});
      const payload = await jwt.verifyAsync<{ wid: string }>(result.accessToken);
      expect(payload.wid).toBe('ws-2');
    });

    it('treats reuse of a rotated token as theft and revokes every session', async () => {
      prisma.session.findUnique.mockResolvedValue(live);
      prisma.session.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 3 });
      await expect(tokens.rotate('old-refresh', {})).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'REFRESH_TOKEN_REUSED' }),
      });
      expect(prisma.session.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { userId: 'user-1', revokedAt: null } }),
      );
    });

    it('rejects unknown and expired tokens', async () => {
      prisma.session.findUnique.mockResolvedValueOnce(null);
      await expect(tokens.rotate('x', {})).rejects.toMatchObject({ status: 401 });
      prisma.session.findUnique.mockResolvedValueOnce({
        ...live,
        expiresAt: new Date(Date.now() - 1),
      });
      await expect(tokens.rotate('x', {})).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('two-step verification', () => {
    const HOUR = 60 * 60 * 1000;
    const decode = async (token: string) => jwt.verifyAsync<{ mfa?: boolean }>(token);

    beforeEach(() => {
      prisma.session.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'session-2', ...data }),
      );
    });

    it('adds the mfa claim only for a verification within 12 hours', async () => {
      const fresh = await tokens.issue('user-1', client, undefined, new Date(Date.now() - HOUR));
      expect((await decode(fresh.accessToken)).mfa).toBe(true);

      const stale = await tokens.issue(
        'user-1',
        client,
        undefined,
        new Date(Date.now() - 13 * HOUR),
      );
      expect((await decode(stale.accessToken)).mfa).toBeUndefined();
      expect(prisma.session.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ mfaVerifiedAt: null }) }),
      );

      const none = await tokens.issue('user-1', client);
      expect((await decode(none.accessToken)).mfa).toBeUndefined();
    });

    it('carries the verification over when the refresh token rotates', async () => {
      const verifiedAt = new Date(Date.now() - HOUR);
      prisma.session.findUnique.mockResolvedValue({
        id: 'session-1',
        userId: 'user-1',
        workspaceId: null,
        deviceName: 'Pixel',
        expiresAt: new Date(Date.now() + 60_000),
        mfaVerifiedAt: verifiedAt,
      });
      prisma.session.updateMany.mockResolvedValue({ count: 1 });
      const result = await tokens.rotate('old-refresh', {});
      expect((await decode(result.accessToken)).mfa).toBe(true);
      expect(prisma.session.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ mfaVerifiedAt: verifiedAt }) }),
      );
    });

    it('marks a live session verified and signs a token for it', async () => {
      prisma.session.findUnique.mockResolvedValue({
        id: 'session-1',
        userId: 'user-1',
        workspaceId: 'ws-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user: { roles: [UserRole.OPS], isSuspended: false, deletedAt: null },
      });
      const result = await tokens.markMfaVerified('session-1');
      const payload = await jwt.verifyAsync<{ sid: string; mfa: boolean; roles: string[] }>(
        result.accessToken,
      );
      expect(payload).toMatchObject({ sid: 'session-1', mfa: true, roles: [UserRole.OPS] });
      expect(prisma.session.update).toHaveBeenCalledWith({
        where: { id: 'session-1' },
        data: { mfaVerifiedAt: expect.any(Date) },
      });
    });

    it('refuses to verify an ended session', async () => {
      prisma.session.findUnique.mockResolvedValue({
        id: 'session-1',
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        user: { roles: [], isSuspended: false, deletedAt: null },
      });
      await expect(tokens.markMfaVerified('session-1')).rejects.toMatchObject({
        errorCode: 'SESSION_ENDED',
      });
    });
  });

  it('switches household only for members', async () => {
    prisma.workspaceMember.findUnique.mockResolvedValueOnce(null);
    await expect(tokens.switchWorkspace('user-1', 's1', 'ws-9', client)).rejects.toMatchObject({
      status: 404,
    });
    prisma.workspaceMember.findUnique.mockResolvedValueOnce({ workspaceId: 'ws-3' });
    prisma.session.findUnique.mockResolvedValue({ deviceName: 'Pixel' });
    const result = await tokens.switchWorkspace('user-1', 's1', 'ws-3', client);
    expect((await jwt.verifyAsync<{ wid: string }>(result.accessToken)).wid).toBe('ws-3');
  });

  it('lists live sessions marking the current one, and revokes own sessions only', async () => {
    prisma.session.findMany.mockResolvedValue([
      {
        id: 's1',
        deviceName: 'Pixel',
        userAgent: null,
        ipAddress: null,
        createdAt: new Date(),
        expiresAt: new Date(),
      },
      {
        id: 's2',
        deviceName: 'iPad',
        userAgent: null,
        ipAddress: null,
        createdAt: new Date(),
        expiresAt: new Date(),
      },
    ]);
    const sessions = await tokens.listSessions('user-1', 's2');
    expect(sessions.map((s) => s.isCurrent)).toEqual([false, true]);

    prisma.session.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(tokens.revokeOwnSession('user-1', 'someone-else')).rejects.toMatchObject({
      status: 404,
    });
  });
});
