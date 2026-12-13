import request from 'supertest';
import { closeTestContext, createTestContext, data, type TestContext } from './support/app';
import { TEST_PASSWORD } from './support/constants';

describe('Auth and roles (integration)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => closeTestContext(ctx));

  it('signs in with username, email or phone and returns tokens', async () => {
    for (const identifier of ['demo_parent2', 'parent2@pawly.test', '+8801700000002']) {
      const response = await request(ctx.server)
        .post('/api/v1/auth/login')
        .send({ identifier, password: TEST_PASSWORD })
        .expect(200);
      const body = data<{ accessToken: string; refreshToken: string; user: { username: string } }>(
        response,
      );
      expect(body.accessToken).toEqual(expect.any(String));
      expect(body.refreshToken).toEqual(expect.any(String));
      expect(body.user.username).toBe('demo_parent2');
    }
  });

  it('rejects a wrong password with INVALID_CREDENTIALS', async () => {
    const response = await request(ctx.server)
      .post('/api/v1/auth/login')
      .send({ identifier: 'demo_parent', password: 'not-the-password' })
      .expect(401);
    expect(response.body).toMatchObject({ success: false, error: 'INVALID_CREDENTIALS' });
  });

  it('requires a bearer token on private routes', async () => {
    await request(ctx.server).get('/api/v1/users/me').expect(401);
    const me = await (await ctx.as('demo_parent')).get('/api/v1/users/me').expect(200);
    expect(data(me)).toMatchObject({ username: 'demo_parent' });
  });

  it('rotates the refresh token and rejects reuse of the old one', async () => {
    const login = await request(ctx.server)
      .post('/api/v1/auth/login')
      .send({ identifier: 'demo_vet2', password: TEST_PASSWORD })
      .expect(200);
    const { refreshToken } = data<{ refreshToken: string }>(login);
    const refreshed = await request(ctx.server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(200);
    expect(data<{ refreshToken: string }>(refreshed).refreshToken).not.toBe(refreshToken);
    await request(ctx.server).post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);
  });

  describe('admin permissions', () => {
    it.each([
      ['demo_superadmin', 200],
      ['demo_ops', 200],
      ['demo_support', 200],
      ['demo_finance', 403],
      ['demo_content', 403],
      ['demo_parent', 403],
    ])('%s listing users gets %i', async (username, status) => {
      await (await ctx.as(username)).get('/api/v1/admin/users').expect(status);
    });

    it('lets support read a user detail', async () => {
      const target = await ctx.prisma.user.findUniqueOrThrow({
        where: { username: 'demo_parent2' },
      });
      const route = `/api/v1/admin/users/${target.id}`;
      const support = await ctx.as('demo_support');
      const detail = await support.get(route).expect(200);
      expect(data(detail)).toMatchObject({ id: target.id });
    });
  });
});
