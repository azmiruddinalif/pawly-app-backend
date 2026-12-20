import { UserRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { mockPrisma, type PrismaMock } from '../../testing';
import { AdminUsersService } from './admin-users.service';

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
    service = new AdminUsersService(prisma as never, audit as never, {} as never);
    jest.spyOn(service, 'get').mockResolvedValue({ id: 'user-1' } as never);
    prisma.user.update.mockResolvedValue({});
    prisma.session.updateMany.mockResolvedValue({ count: 2 });
  });

  describe('setRoles', () => {
    it('changes roles, keeps PET_PARENT, ends sessions and audits', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await service.setRoles(actor(), 'user-1', [UserRole.OPS]);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { roles: [UserRole.OPS, UserRole.PET_PARENT] },
      });
      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'user.roles', entityId: 'user-1' }),
      );
    });

    it('lets only the admin change staff roles', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await expect(
        service.setRoles(actor({ roles: [UserRole.OPS] }), 'user-1', [UserRole.OPS]),
      ).rejects.toMatchObject({ errorCode: 'ADMIN_ONLY', status: 403 });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('refuses to remove your own admin role', async () => {
      prisma.user.findUnique.mockResolvedValue(
        user({ id: 'admin-1', roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN] }),
      );
      await expect(
        service.setRoles(actor(), 'admin-1', [UserRole.PET_PARENT]),
      ).rejects.toMatchObject({ errorCode: 'CANNOT_DEMOTE_SELF' });
    });
  });

  describe('suspend', () => {
    it('refuses to suspend yourself', async () => {
      await expect(service.suspend(actor(), 'admin-1', 'testing')).rejects.toMatchObject({
        errorCode: 'CANNOT_SUSPEND_SELF',
      });
    });

    it('lets only the admin suspend the admin', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ roles: [UserRole.SUPER_ADMIN] }));
      await expect(
        service.suspend(actor({ roles: [UserRole.OPS] }), 'user-1', 'testing'),
      ).rejects.toMatchObject({ errorCode: 'ADMIN_ONLY' });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
});
