import { Reflector } from '@nestjs/core';
import { type JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { httpContext } from '../../testing';
import { MaintenanceGuard } from '../guards/maintenance.guard';
import { type SettingsService } from '../settings/settings.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { Public } from './public.decorator';
import { PERMISSIONS_KEY, ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';

describe('JwtAuthGuard', () => {
  const jwt = { verifyAsync: jest.fn() };
  const guard = new JwtAuthGuard(new Reflector(), jwt as unknown as JwtService);

  beforeEach(() => jwt.verifyAsync.mockReset());

  it('lets public routes through without a token', async () => {
    const context = httpContext();
    Reflect.defineMetadata(Public.KEY, true, context.getHandler());
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwt.verifyAsync).not.toHaveBeenCalled();
  });

  it('skips non-HTTP contexts (sockets authenticate their handshake)', async () => {
    await expect(guard.canActivate(httpContext({ type: 'ws' }))).resolves.toBe(true);
  });

  it('rejects a missing or non-bearer Authorization header', async () => {
    await expect(guard.canActivate(httpContext())).rejects.toMatchObject({ status: 401 });
    await expect(
      guard.canActivate(httpContext({ headers: { authorization: 'Basic abc' } })),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('attaches the user from a valid token', async () => {
    jwt.verifyAsync.mockResolvedValue({ sub: 'u1', wid: 'w1', sid: 's1', roles: [UserRole.VET] });
    const context = httpContext({ headers: { authorization: 'Bearer good' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(context.request.user).toEqual({
      userId: 'u1',
      workspaceId: 'w1',
      sessionId: 's1',
      roles: [UserRole.VET],
      mfa: false,
    });
  });

  it('marks the user as two-step verified only when the token says so', async () => {
    jwt.verifyAsync.mockResolvedValue({
      sub: 'u1',
      wid: 'w1',
      sid: 's1',
      roles: [UserRole.OPS],
      mfa: true,
    });
    const context = httpContext({ headers: { authorization: 'Bearer good' } });
    await guard.canActivate(context);
    expect(context.request.user).toMatchObject({ roles: [UserRole.OPS], mfa: true });
  });

  it('carries custom admin permissions from the token', async () => {
    jwt.verifyAsync.mockResolvedValue({
      sub: 'u1',
      wid: 'w1',
      sid: 's1',
      roles: [UserRole.SUPPORT],
      perms: ['support:handle'],
    });
    const context = httpContext({ headers: { authorization: 'Bearer good' } });
    await guard.canActivate(context);
    expect(context.request.user).toMatchObject({ permissions: ['support:handle'] });
  });

  it('defaults roles to empty and rejects invalid tokens with ACCESS_TOKEN_INVALID', async () => {
    jwt.verifyAsync.mockResolvedValueOnce({ sub: 'u1', wid: 'w1', sid: 's1' });
    const context = httpContext({ headers: { authorization: 'bearer ok' } });
    await guard.canActivate(context);
    expect((context.request.user as { roles: unknown[] }).roles).toEqual([]);

    jwt.verifyAsync.mockRejectedValueOnce(new Error('jwt expired'));
    await expect(
      guard.canActivate(httpContext({ headers: { authorization: 'Bearer expired' } })),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'ACCESS_TOKEN_INVALID' }),
    });
  });
});

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  it('allows routes without role or permission metadata', () => {
    expect(guard.canActivate(httpContext({ user: { roles: [] } }))).toBe(true);
  });

  it('allows public routes that carry metadata but no user', () => {
    expect(guard.canActivate(httpContext({ metadata: { [ROLES_KEY]: [UserRole.VET] } }))).toBe(
      true,
    );
  });

  it('requires one of the listed roles', () => {
    const metadata = { [ROLES_KEY]: [UserRole.VET, UserRole.CLINIC_STAFF] };
    expect(guard.canActivate(httpContext({ metadata, user: { roles: [UserRole.VET] } }))).toBe(
      true,
    );
    expect(() =>
      guard.canActivate(httpContext({ metadata, user: { roles: [UserRole.PET_PARENT] } })),
    ).toThrow(expect.objectContaining({ status: 403 }) as Error);
  });

  it('requires every listed permission; SUPER_ADMIN has all of them', () => {
    const metadata = { [PERMISSIONS_KEY]: ['users:read', 'payments:refund'] };
    expect(
      guard.canActivate(
        httpContext({ metadata, user: { roles: [UserRole.SUPER_ADMIN], mfa: true } }),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(httpContext({ metadata, user: { roles: [UserRole.SUPPORT], mfa: true } })),
    ).toThrow('Missing permission: payments:refund');
    expect(
      guard.canActivate(
        httpContext({
          metadata,
          user: { roles: [UserRole.SUPPORT, UserRole.FINANCE], mfa: true },
        }),
      ),
    ).toBe(true);
  });

  it('requires two-step verification on permission (admin) routes only', () => {
    const admin = { [PERMISSIONS_KEY]: ['users:read'] };
    let error: unknown;
    try {
      guard.canActivate(httpContext({ metadata: admin, user: { roles: [UserRole.SUPER_ADMIN] } }));
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ errorCode: 'TWO_FACTOR_REQUIRED', status: 403 });
    // Missing permissions are reported first: a pet parent never sees the 2FA prompt.
    expect(() =>
      guard.canActivate(httpContext({ metadata: admin, user: { roles: [UserRole.PET_PARENT] } })),
    ).toThrow('Missing permission: users:read');
    // Role-only routes (vets, clinics) do not need it.
    expect(
      guard.canActivate(
        httpContext({ metadata: { [ROLES_KEY]: [UserRole.VET] }, user: { roles: [UserRole.VET] } }),
      ),
    ).toBe(true);
  });

  it('uses the permissions a Super admin ticked instead of the role defaults', () => {
    const refunds = { [PERMISSIONS_KEY]: ['payments:refund'] };
    const users = { [PERMISSIONS_KEY]: ['users:read'] };
    // SUPPORT cannot refund by default, but can when ticked …
    const ticked = { roles: [UserRole.SUPPORT], mfa: true, permissions: ['payments:refund'] };
    expect(guard.canActivate(httpContext({ metadata: refunds, user: ticked }))).toBe(true);
    // … and loses a default (users:read) that was not ticked.
    expect(() => guard.canActivate(httpContext({ metadata: users, user: ticked }))).toThrow(
      'Missing permission: users:read',
    );
  });

  it('gives a Super admin every permission whatever was ticked', () => {
    const refunds = { [PERMISSIONS_KEY]: ['payments:refund', 'audit:read'] };
    const user = { roles: [UserRole.SUPER_ADMIN], mfa: true, permissions: ['users:read'] };
    expect(guard.canActivate(httpContext({ metadata: refunds, user }))).toBe(true);
  });

  it('ignores ticks for someone without a staff role', () => {
    const users = { [PERMISSIONS_KEY]: ['users:read'] };
    const user = { roles: [UserRole.PET_PARENT], mfa: true, permissions: ['users:read'] };
    expect(() => guard.canActivate(httpContext({ metadata: users, user }))).toThrow(
      'Missing permission: users:read',
    );
  });

  it('ignores non-HTTP contexts', () => {
    expect(guard.canActivate(httpContext({ type: 'ws' }))).toBe(true);
  });
});

describe('MaintenanceGuard', () => {
  const settings = { get: jest.fn() };
  const guard = new MaintenanceGuard(settings as unknown as SettingsService);

  beforeEach(() => settings.get.mockReset());

  it('never reads settings for health checks', async () => {
    await expect(guard.canActivate(httpContext({ path: '/api/health/live' }))).resolves.toBe(true);
    expect(settings.get).not.toHaveBeenCalled();
  });

  it('allows everything while maintenance is off', async () => {
    settings.get.mockResolvedValue({ enabled: false });
    await expect(guard.canActivate(httpContext({ path: '/api/v1/pets' }))).resolves.toBe(true);
  });

  it('returns 503 MAINTENANCE for regular users while on, with the configured message', async () => {
    settings.get.mockResolvedValue({ enabled: true, message: 'Back at 2am' });
    await expect(
      guard.canActivate(
        httpContext({ path: '/api/v1/pets', user: { roles: [UserRole.PET_PARENT] } }),
      ),
    ).rejects.toMatchObject({
      status: 503,
      response: expect.objectContaining({ message: 'Back at 2am' }),
    });
  });

  it('keeps sign-in, payment callbacks and admins working during maintenance', async () => {
    settings.get.mockResolvedValue({ enabled: true });
    for (const path of [
      '/api/v1/auth/login',
      '/api/v1/payments/callback/mock/1',
      '/api/v1/admin/users',
    ]) {
      await expect(guard.canActivate(httpContext({ path }))).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(httpContext({ path: '/api/v1/pets', user: { roles: [UserRole.OPS] } })),
    ).resolves.toBe(true);
  });

  it('ignores socket contexts', async () => {
    await expect(guard.canActivate(httpContext({ type: 'ws' }))).resolves.toBe(true);
  });
});
