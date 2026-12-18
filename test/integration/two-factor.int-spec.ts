import request from 'supertest';
import { totpCode, totpStep } from '../../src/modules/auth/two-factor/totp';
import { closeTestContext, createTestContext, data, type TestContext } from './support/app';
import { TEST_PASSWORD } from './support/constants';

/** Admin two-step verification end to end (KAN-173). */
describe('Two-step verification (integration)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => closeTestContext(ctx));

  const login = async (identifier: string) => {
    const response = await request(ctx.server)
      .post('/api/v1/auth/login')
      .send({ identifier, password: TEST_PASSWORD })
      .expect(200);
    return data<{ accessToken: string; refreshToken: string }>(response);
  };
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  it('makes staff set up an app before admin routes work, then keeps them in for the session', async () => {
    const first = await login('demo_finance');

    const blocked = await request(ctx.server)
      .get('/api/v1/admin/analytics/overview')
      .set(bearer(first.accessToken))
      .expect(403);
    expect(blocked.body).toMatchObject({ error: 'TWO_FACTOR_REQUIRED' });

    const status = await request(ctx.server)
      .get('/api/v1/auth/2fa')
      .set(bearer(first.accessToken))
      .expect(200);
    expect(data(status)).toMatchObject({ enabled: false, required: true, verified: false });

    const setup = await request(ctx.server)
      .post('/api/v1/auth/2fa/setup')
      .set(bearer(first.accessToken))
      .expect(200);
    const { secret } = data<{ secret: string }>(setup);

    const wrong = await request(ctx.server)
      .post('/api/v1/auth/2fa/enable')
      .set(bearer(first.accessToken))
      .send({ code: '000000' })
      .expect(400);
    expect(wrong.body).toMatchObject({ error: 'TWO_FACTOR_CODE_INCORRECT' });

    const enabled = await request(ctx.server)
      .post('/api/v1/auth/2fa/enable')
      .set(bearer(first.accessToken))
      .send({ code: totpCode(secret, totpStep()) })
      .expect(200);
    const { accessToken, backupCodes } = data<{ accessToken: string; backupCodes: string[] }>(
      enabled,
    );
    expect(backupCodes).toHaveLength(10);

    await request(ctx.server)
      .get('/api/v1/admin/analytics/overview')
      .set(bearer(accessToken))
      .expect(200);

    // Refreshing keeps the verification (same device, within 12 hours).
    const refreshed = await request(ctx.server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(200);
    await request(ctx.server)
      .get('/api/v1/admin/analytics/overview')
      .set(bearer(data<{ accessToken: string }>(refreshed).accessToken))
      .expect(200);

    // A new sign-in asks again; a backup code works once.
    const second = await login('demo_finance');
    await request(ctx.server)
      .get('/api/v1/admin/analytics/overview')
      .set(bearer(second.accessToken))
      .expect(403);
    const viaBackup = await request(ctx.server)
      .post('/api/v1/auth/2fa/verify')
      .set(bearer(second.accessToken))
      .send({ backupCode: backupCodes[0] })
      .expect(200);
    expect(data(viaBackup)).toMatchObject({ backupCodesLeft: 9 });
    await request(ctx.server)
      .post('/api/v1/auth/2fa/verify')
      .set(bearer(second.accessToken))
      .send({ backupCode: backupCodes[0] })
      .expect(400);

    // Lost phone: a super admin resets it, which also ends every session.
    const finance = await ctx.prisma.user.findUniqueOrThrow({
      where: { username: 'demo_finance' },
    });
    await (
      await ctx.as('demo_superadmin')
    )
      .post(`/api/v1/admin/users/${finance.id}/two-factor/reset`)
      .expect(200);
    const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: finance.id } });
    expect(after.totpEnabledAt).toBeNull();
    await request(ctx.server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: data<{ refreshToken: string }>(refreshed).refreshToken })
      .expect(401);
  });

  it('does not offer 2FA setup to pet parents', async () => {
    const parent = await login('demo_parent2');
    const response = await request(ctx.server)
      .post('/api/v1/auth/2fa/setup')
      .set(bearer(parent.accessToken))
      .expect(403);
    expect(response.body).toMatchObject({ error: 'TWO_FACTOR_STAFF_ONLY' });
  });

  it('lists staff with their two-step verification state', async () => {
    const response = await (
      await ctx.as('demo_superadmin')
    )
      .get('/api/v1/admin/users?staff=true')
      .expect(200);
    const { items } = data<{ items: { username: string; twoFactorEnabled: boolean }[] }>(response);
    expect(items.map((user) => user.username)).toEqual(
      expect.arrayContaining(['demo_superadmin', 'demo_ops', 'demo_finance']),
    );
    expect(items.map((user) => user.username)).not.toContain('demo_parent2');
    expect(items[0]).toHaveProperty('twoFactorEnabled');
  });
});
