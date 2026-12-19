import { UserRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { defaultPermissionsOf } from '../../common/auth/permissions';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { mockPrisma, type PrismaMock } from '../../testing';
import { AdminUsersService } from './admin-users.service';

const DEFAULT_EMAIL = 'root@pawly.test';

const actor = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  userId: 'admin-1',
  workspaceId: 'ws-1',
  sessionId: 'session-1',
  roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
  mfa: true,
  ...overrides,
});

const user = (overrides: Record<string, unknown> = {}) => ({
  id: 'user-1',
  email: 'staff@pawly.test',
  roles: [UserRole.PET_PARENT, UserRole.SUPPORT],
  permissions: [] as string[],
  isSuspended: false,
  deletedAt: null,
  ...overrides,
});

describe('AdminUsersService', () => {
  let prisma: PrismaMock;
  let audit: { record: jest.Mock };
  let service: AdminUsersService;

  beforeEach(() => {
    prisma = mockPrisma();
    audit = { record: jest.fn() };
    service = new AdminUsersService(
      prisma as never,
      audit as never,
      {} as never,
      new SuperAdminPolicy({ get: () => DEFAULT_EMAIL } as never),
    );
    jest.spyOn(service, 'get').mockResolvedValue({ id: 'user-1' } as never);
    prisma.user.update.mockResolvedValue({});
    prisma.session.updateMany.mockResolvedValue({ count: 2 });
  });

  describe('setRoles', () => {
    it('refuses a fourth Super admin with SUPER_ADMIN_LIMIT', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      prisma.user.count.mockResolvedValue(3);
      await expect(
        service.setRoles(actor(), 'user-1', [UserRole.PET_PARENT, UserRole.SUPER_ADMIN]),
      ).rejects.toMatchObject({ errorCode: 'SUPER_ADMIN_LIMIT', status: 409 });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('grants Super admin while a slot is free, ends sessions and resets permissions', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ permissions: ['users:read'] }));
      prisma.user.count.mockResolvedValue(2);
      await service.setRoles(actor(), 'user-1', [UserRole.SUPER_ADMIN]);
      expect(prisma.$executeRaw).toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { roles: [UserRole.SUPER_ADMIN, UserRole.PET_PARENT], permissions: [] },
      });
      expect(prisma.session.updateMany).toHaveBeenCalled();
    });

    it('resets custom permissions on any role change', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ permissions: ['support:handle'] }));
      await service.setRoles(actor(), 'user-1', [UserRole.PET_PARENT, UserRole.OPS]);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { roles: [UserRole.PET_PARENT, UserRole.OPS], permissions: [] },
      });
      // Not a Super admin grant: no slot check.
      expect(prisma.user.count).not.toHaveBeenCalled();
    });

    it('protects the default Super admin from being demoted by someone else', async () => {
      prisma.user.findUnique.mockResolvedValue(
        user({
          id: 'root',
          email: DEFAULT_EMAIL,
          roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
        }),
      );
      await expect(service.setRoles(actor(), 'root', [UserRole.PET_PARENT])).rejects.toMatchObject({
        errorCode: 'PROTECTED_SUPER_ADMIN',
        status: 403,
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('lets another Super admin be demoted', async () => {
      prisma.user.findUnique.mockResolvedValue(
        user({ id: 'other', roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN] }),
      );
      await service.setRoles(actor(), 'other', [UserRole.PET_PARENT]);
      expect(prisma.user.update).toHaveBeenCalled();
    });

    it('lets only a Super admin change staff roles', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await expect(
        service.setRoles(actor({ roles: [UserRole.OPS] }), 'user-1', [UserRole.OPS]),
      ).rejects.toMatchObject({ errorCode: 'SUPER_ADMIN_ONLY' });
    });
  });

  describe('suspend', () => {
    it('protects the default Super admin', async () => {
      prisma.user.findUnique.mockResolvedValue(
        user({ id: 'root', email: DEFAULT_EMAIL, roles: [UserRole.SUPER_ADMIN] }),
      );
      await expect(service.suspend(actor(), 'root', 'testing')).rejects.toMatchObject({
        errorCode: 'PROTECTED_SUPER_ADMIN',
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('setPermissions', () => {
    it('stores the ticks in a stable order, ends sessions and audits before/after', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ permissions: ['users:read'] }));
      await service.setPermissions(actor(), 'user-1', ['support:handle', 'payments:refund']);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { permissions: ['payments:refund', 'support:handle'] },
      });
      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.permissions',
          data: { from: ['users:read'], to: ['payments:refund', 'support:handle'] },
        }),
      );
    });

    it('stores none when the ticks equal the role defaults', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ permissions: ['users:read'] }));
      const defaults = defaultPermissionsOf([UserRole.SUPPORT]);
      await service.setPermissions(actor(), 'user-1', [...defaults].reverse());
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { permissions: [] },
      });
      expect(audit.record.mock.calls[0][0].data).toEqual({ from: ['users:read'], to: null });
    });

    it('refuses a Super admin target with SUPER_ADMIN_HAS_ALL', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ roles: [UserRole.SUPER_ADMIN] }));
      await expect(service.setPermissions(actor(), 'user-1', ['users:read'])).rejects.toMatchObject(
        { errorCode: 'SUPER_ADMIN_HAS_ALL', status: 400 },
      );
    });

    it('refuses the default Super admin with PROTECTED_SUPER_ADMIN', async () => {
      prisma.user.findUnique.mockResolvedValue(
        user({ id: 'root', email: DEFAULT_EMAIL, roles: [UserRole.SUPER_ADMIN] }),
      );
      await expect(service.setPermissions(actor(), 'root', ['users:read'])).rejects.toMatchObject({
        errorCode: 'PROTECTED_SUPER_ADMIN',
      });
    });

    it('needs a staff target, a non-empty list and a Super admin caller', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ roles: [UserRole.PET_PARENT] }));
      await expect(service.setPermissions(actor(), 'user-1', ['users:read'])).rejects.toMatchObject(
        { errorCode: 'NOT_STAFF' },
      );
      await expect(service.setPermissions(actor(), 'user-1', [])).rejects.toMatchObject({
        errorCode: 'PERMISSIONS_REQUIRED',
      });
      await expect(
        service.setPermissions(actor({ roles: [UserRole.OPS] }), 'user-1', ['users:read']),
      ).rejects.toMatchObject({ errorCode: 'SUPER_ADMIN_ONLY' });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('answers USER_NOT_FOUND for a missing user', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.setPermissions(actor(), 'nope', ['users:read'])).rejects.toMatchObject({
        errorCode: 'USER_NOT_FOUND',
        status: 404,
      });
    });
  });
});
