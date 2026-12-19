import { AccessRequestStatus, UserRole } from '@prisma/client';
import request from 'supertest';
import { OtpService } from '../../src/modules/auth/otp.service';
import { SuperAdminBootstrapService } from '../../src/modules/platform/super-admin-bootstrap.service';
import { closeTestContext, createTestContext, data, type TestContext } from './support/app';

const STAFF_PASSWORD = 'Staff#Pass-2026';
const ACCEPTED = 'If this can be approved, a Super admin will get back to you by email.';

/** Super admin accounts, the limit of 3, per-person permissions and access requests. */
describe('Super admins, staff accounts and access requests (integration)', () => {
  let ctx: TestContext;
  const created: string[] = [];

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    // Soft-delete what this suite made so the Super admin count is back to the seed's.
    if (ctx && created.length) {
      await ctx.prisma.user.updateMany({
        where: { id: { in: created } },
        data: { deletedAt: new Date() },
      });
    }
    await closeTestContext(ctx);
  });

  const createStaff = async (email: string, role: UserRole) => {
    const admin = await ctx.as('demo_superadmin');
    return admin
      .post('/api/v1/admin/users')
      .send({ email, displayName: 'Test Staff', password: STAFF_PASSWORD, role });
  };

  it('keeps the default Super admin intact at startup (idempotent)', async () => {
    const bootstrap = ctx.app.get(SuperAdminBootstrapService);
    const before = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'superadmin@pawly.test' },
    });
    await expect(bootstrap.ensureDefaultSuperAdmin()).resolves.toBe('unchanged');
    const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.passwordHash).toBe(before.passwordHash);
  });

  it('lists Super admins with the default one first', async () => {
    const admin = await ctx.as('demo_superadmin');
    const response = await admin.get('/api/v1/admin/super-admins').expect(200);
    const list = data<{ items: { email: string; isDefault: boolean }[]; limit: number }>(response);
    expect(list.limit).toBe(3);
    expect(list.items[0]).toMatchObject({ email: 'superadmin@pawly.test', isDefault: true });
    expect(response.body.data.remaining).toBe(3 - list.items.length);

    const ops = await ctx.as('demo_ops');
    const denied = await ops.get('/api/v1/admin/super-admins').expect(403);
    expect(denied.body).toMatchObject({ error: 'SUPER_ADMIN_ONLY' });
  });

  it('creates staff accounts (super admin only) and refuses a taken email', async () => {
    const response = await createStaff('int-ops@pawly.test', UserRole.OPS);
    expect(response.status).toBe(201);
    const user = data<{ id: string; roles: string[]; emailVerifiedAt: string | null }>(response);
    created.push(user.id);
    expect(user.roles.sort()).toEqual([UserRole.OPS, UserRole.PET_PARENT].sort());
    expect(user.emailVerifiedAt).not.toBeNull();

    // They can sign in with the password the Super admin chose.
    await request(ctx.server)
      .post('/api/v1/auth/login')
      .send({ identifier: 'int-ops@pawly.test', password: STAFF_PASSWORD })
      .expect(200);

    const taken = await createStaff('int-ops@pawly.test', UserRole.SUPPORT);
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ error: 'EMAIL_TAKEN' });

    const ops = await ctx.as('demo_ops');
    const denied = await ops
      .post('/api/v1/admin/users')
      .send({ email: 'x@pawly.test', displayName: 'X', password: STAFF_PASSWORD, role: 'OPS' });
    expect(denied.status).toBe(403);

    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'staff.create', entityId: user.id },
    });
    expect(JSON.stringify(audit?.data)).not.toContain(STAFF_PASSWORD);
  });

  it('allows at most 3 Super admins, even under concurrent requests', async () => {
    const count = await ctx.prisma.user.count({
      where: { roles: { has: UserRole.SUPER_ADMIN }, deletedAt: null },
    });
    const free = 3 - count;
    const attempts = await Promise.all(
      Array.from({ length: free + 2 }, (_, i) =>
        createStaff(`int-root-${i}@pawly.test`, UserRole.SUPER_ADMIN),
      ),
    );
    const ok = attempts.filter((r) => r.status === 201);
    const refused = attempts.filter((r) => r.status === 409);
    for (const r of ok) created.push(data<{ id: string }>(r).id);
    expect(ok).toHaveLength(free);
    expect(refused).toHaveLength(2);
    for (const r of refused) {
      expect(r.body).toMatchObject({
        error: 'SUPER_ADMIN_LIMIT',
        message: 'Pawly allows at most 3 Super admins. Remove one first.',
      });
    }

    // Promoting someone else is refused too.
    const opsUser = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'int-ops@pawly.test' },
    });
    const admin = await ctx.as('demo_superadmin');
    const promote = await admin
      .put(`/api/v1/admin/users/${opsUser.id}/roles`)
      .send({ roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN] });
    expect(promote.status).toBe(409);
    expect(promote.body).toMatchObject({ error: 'SUPER_ADMIN_LIMIT' });

    const list = data<{ remaining: number }>(
      await admin.get('/api/v1/admin/super-admins').expect(200),
    );
    expect(list.remaining).toBe(0);
  });

  it('protects the default Super admin from other Super admins', async () => {
    const other = await ctx.prisma.user.findFirstOrThrow({
      where: { email: { startsWith: 'int-root-' }, deletedAt: null },
    });
    const root = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'superadmin@pawly.test' },
    });
    const otherAdmin = await ctx.as(other.username);

    const demote = await otherAdmin
      .put(`/api/v1/admin/users/${root.id}/roles`)
      .send({ roles: [UserRole.PET_PARENT] });
    expect(demote.status).toBe(403);
    expect(demote.body).toMatchObject({ error: 'PROTECTED_SUPER_ADMIN' });

    const suspend = await otherAdmin
      .post(`/api/v1/admin/users/${root.id}/suspend`)
      .send({ reason: 'testing protection' });
    expect(suspend.body).toMatchObject({ error: 'PROTECTED_SUPER_ADMIN' });

    const reset = await otherAdmin.post(`/api/v1/admin/users/${root.id}/two-factor/reset`);
    expect(reset.body).toMatchObject({ error: 'PROTECTED_SUPER_ADMIN' });

    const permissions = await otherAdmin
      .put(`/api/v1/admin/users/${root.id}/permissions`)
      .send({ permissions: ['users:read'] });
    expect(permissions.body).toMatchObject({ error: 'PROTECTED_SUPER_ADMIN' });

    const unchanged = await ctx.prisma.user.findUniqueOrThrow({ where: { id: root.id } });
    expect(unchanged.roles).toContain(UserRole.SUPER_ADMIN);
    expect(unchanged.isSuspended).toBe(false);

    // Another (non-default) Super admin has every permission and cannot get ticks.
    const tick = await otherAdmin
      .put(`/api/v1/admin/users/${other.id}/permissions`)
      .send({ permissions: ['users:read'] });
    expect(tick.status).toBe(400);
    expect(tick.body).toMatchObject({ error: 'SUPER_ADMIN_HAS_ALL' });
  });

  it('enforces per-person permissions and resets them on a role change', async () => {
    const opsUser = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'int-ops@pawly.test' },
    });
    const admin = await ctx.as('demo_superadmin');

    const empty = await admin
      .put(`/api/v1/admin/users/${opsUser.id}/permissions`)
      .send({ permissions: [] });
    expect(empty.status).toBe(400);
    const unknown = await admin
      .put(`/api/v1/admin/users/${opsUser.id}/permissions`)
      .send({ permissions: ['users:read', 'rockets:launch'] });
    expect(unknown.status).toBe(400);

    const ticked = await admin
      .put(`/api/v1/admin/users/${opsUser.id}/permissions`)
      .send({ permissions: ['support:handle'] })
      .expect(200);
    expect(data<{ permissions: string[] }>(ticked).permissions).toEqual(['support:handle']);
    expect(await ctx.prisma.session.count({ where: { userId: opsUser.id, revokedAt: null } })).toBe(
      0,
    );

    // A new session carries the ticks: support yes, user search (an OPS default) no.
    const ops = await ctx.as(opsUser.username);
    await ops.get('/api/v1/admin/support/tickets').expect(200);
    const denied = await ops.get('/api/v1/admin/users').expect(403);
    expect(denied.body.message).toContain('users:read');

    const me = await ops.get('/api/v1/users/me').expect(200);
    expect(data<{ permissions: string[] }>(me).permissions).toEqual(['support:handle']);

    const audit = await ctx.prisma.auditLog.findFirst({
      where: { action: 'user.permissions', entityId: opsUser.id },
    });
    expect(audit?.data).toEqual({ from: null, to: ['support:handle'] });

    // Changing roles starts from the new role's defaults.
    const roles = await admin
      .put(`/api/v1/admin/users/${opsUser.id}/roles`)
      .send({ roles: [UserRole.PET_PARENT, UserRole.SUPPORT] })
      .expect(200);
    expect(data<{ permissions: unknown }>(roles).permissions).toBeNull();
  });

  describe('access requests', () => {
    const otp = () => ctx.app.get(OtpService);

    it('always answers 202, stores once and emails the Super admins once', async () => {
      const body = {
        email: 'int-request@pawly.test',
        fullName: 'Rafi <Requester>',
        requestedRole: 'SUPPORT',
        reason: 'I will answer support tickets.',
      };
      const first = await request(ctx.server).post('/api/v1/access-requests').send(body);
      expect(first.status).toBe(202);
      expect(first.body).toMatchObject({ success: true, message: ACCEPTED });

      const again = await request(ctx.server)
        .post('/api/v1/access-requests')
        .send({ ...body, reason: 'Updated reason.' })
        .expect(202);
      expect(again.body.message).toBe(ACCEPTED);

      const rows = await ctx.prisma.accessRequest.findMany({
        where: { email: 'int-request@pawly.test' },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'PENDING', reason: 'Updated reason.' });

      const emails = await ctx.prisma.outboundMessage.findMany({
        where: { purpose: 'adminAccessRequest', createdAt: { gte: rows[0].createdAt } },
      });
      const recipients = emails.map((e) => e.recipient);
      expect(recipients).toContain('superadmin@pawly.test');
      // Deduped: the second submission did not email again.
      expect(recipients.filter((r) => r === 'superadmin@pawly.test')).toHaveLength(1);
    });

    it('stores nothing for someone who is already staff, but answers the same', async () => {
      const opsEmail = (
        await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'demo_ops' } })
      ).email!;
      const response = await request(ctx.server)
        .post('/api/v1/access-requests')
        .send({
          email: opsEmail,
          fullName: 'Ops Person',
          requestedRole: 'FINANCE',
          reason: 'More access please.',
        })
        .expect(202);
      expect(response.body.message).toBe(ACCEPTED);
      expect(await ctx.prisma.accessRequest.count({ where: { email: opsEmail } })).toBe(0);
    });

    it('refuses SUPER_ADMIN as a requested role', async () => {
      const response = await request(ctx.server).post('/api/v1/access-requests').send({
        email: 'greedy@pawly.test',
        fullName: 'Greedy',
        requestedRole: 'SUPER_ADMIN',
        reason: 'Everything.',
      });
      expect(response.status).toBe(400);
    });

    it('lists pending requests for Super admins only', async () => {
      const admin = await ctx.as('demo_superadmin');
      const response = await admin.get('/api/v1/admin/access-requests').expect(200);
      const list = data<{ items: { email: string; accountExists: boolean }[]; total: number }>(
        response,
      );
      expect(list.items.find((i) => i.email === 'int-request@pawly.test')).toMatchObject({
        accountExists: false,
      });
      const ops = await ctx.as('demo_ops');
      await ops.get('/api/v1/admin/access-requests').expect(403);
    });

    it('approves a new person: passwordless account, set-password link that works', async () => {
      const issue = jest.spyOn(otp(), 'issue');
      const row = await ctx.prisma.accessRequest.findFirstOrThrow({
        where: { email: 'int-request@pawly.test' },
      });
      const admin = await ctx.as('demo_superadmin');
      const response = await admin
        .post(`/api/v1/admin/access-requests/${row.id}/approve`)
        .send({})
        .expect(200);
      expect(data(response)).toMatchObject({ status: 'APPROVED', accountExists: true });

      const user = await ctx.prisma.user.findUniqueOrThrow({
        where: { email: 'int-request@pawly.test' },
      });
      created.push(user.id);
      expect(user.passwordHash).toBeNull();
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(user.roles.sort()).toEqual([UserRole.PET_PARENT, UserRole.SUPPORT].sort());
      const approved = await ctx.prisma.accessRequest.findUniqueOrThrow({ where: { id: row.id } });
      expect(approved).toMatchObject({ userId: user.id, status: AccessRequestStatus.APPROVED });
      expect(approved.reviewedAt).not.toBeNull();

      const sent = await ctx.prisma.outboundMessage.findMany({
        where: { recipient: 'int-request@pawly.test' },
      });
      expect(sent.map((m) => m.purpose).sort()).toEqual(
        ['admin-set-password', 'adminAccessApproved'].sort(),
      );

      // The link's code sets the password through the normal reset endpoint.
      const code = ((await issue.mock.results[0].value) as { code: string }).code;
      issue.mockRestore();
      await request(ctx.server)
        .post('/api/v1/auth/password/reset')
        .send({
          email: 'int-request@pawly.test',
          otp: code,
          newPassword: STAFF_PASSWORD,
          confirmPassword: STAFF_PASSWORD,
        })
        .expect(200);
      await request(ctx.server)
        .post('/api/v1/auth/login')
        .send({ identifier: 'int-request@pawly.test', password: STAFF_PASSWORD })
        .expect(200);

      const twice = await admin.post(`/api/v1/admin/access-requests/${row.id}/approve`).send({});
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({ error: 'REQUEST_NOT_PENDING' });
    });

    it('rejects with a reason and refuses to review twice', async () => {
      const row = await ctx.prisma.accessRequest.create({
        data: {
          email: 'int-reject@pawly.test',
          fullName: 'Not Now',
          requestedRole: UserRole.FINANCE,
          reason: 'Finance work',
        },
      });
      const admin = await ctx.as('demo_superadmin');
      const response = await admin
        .post(`/api/v1/admin/access-requests/${row.id}/reject`)
        .send({ reason: 'We are not adding finance staff right now.' })
        .expect(200);
      expect(data(response)).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'We are not adding finance staff right now.',
      });
      const email = await ctx.prisma.outboundMessage.findFirst({
        where: { recipient: 'int-reject@pawly.test', purpose: 'adminAccessRejected' },
      });
      expect(email).not.toBeNull();

      const again = await admin.post(`/api/v1/admin/access-requests/${row.id}/reject`).send({});
      expect(again.body).toMatchObject({ error: 'REQUEST_NOT_PENDING' });

      const missing = await admin
        .post('/api/v1/admin/access-requests/00000000-0000-4000-8000-000000000000/approve')
        .send({});
      expect(missing.status).toBe(404);
      expect(missing.body).toMatchObject({ error: 'ACCESS_REQUEST_NOT_FOUND' });
    });
  });
});
