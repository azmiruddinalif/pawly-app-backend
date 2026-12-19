import { UserRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { mockPrisma, type PrismaMock } from '../../testing';
import { StaffAccountsService } from './staff-accounts.service';

const DEFAULT_EMAIL = 'root@pawly.test';
// Test-only value.
const PASSWORD = 'staff-test-1';

const actor = (roles: UserRole[] = [UserRole.SUPER_ADMIN]): AuthUser => ({
  userId: 'root',
  workspaceId: 'ws',
  sessionId: 's',
  roles,
  mfa: true,
});

describe('StaffAccountsService', () => {
  let prisma: PrismaMock;
  let provisioning: { createInTransaction: jest.Mock; usernameFromEmail: jest.Mock };
  let audit: { record: jest.Mock };
  let users: { get: jest.Mock };
  let service: StaffAccountsService;

  beforeEach(() => {
    prisma = mockPrisma();
    provisioning = {
      createInTransaction: jest.fn().mockResolvedValue({ id: 'new-user' }),
      usernameFromEmail: jest.fn().mockResolvedValue('rafi_12345'),
    };
    audit = { record: jest.fn() };
    users = { get: jest.fn().mockResolvedValue({ id: 'new-user' }) };
    service = new StaffAccountsService(
      prisma as never,
      provisioning as never,
      new SuperAdminPolicy({ get: () => DEFAULT_EMAIL } as never),
      audit as never,
      users as never,
    );
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.count.mockResolvedValue(1);
  });

  const dto = (role: UserRole = UserRole.OPS) => ({
    email: 'rafi@pawly.test',
    displayName: 'Rafi',
    password: PASSWORD,
    role: role as never,
  });

  it('creates a verified account with [PET_PARENT, role] and never logs the password', async () => {
    await expect(service.create(actor(), dto())).resolves.toEqual({ id: 'new-user' });
    expect(provisioning.createInTransaction.mock.calls[0][1]).toMatchObject({
      email: 'rafi@pawly.test',
      emailVerified: true,
      roles: [UserRole.PET_PARENT, UserRole.OPS],
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'staff.create',
        data: { email: 'rafi@pawly.test', role: UserRole.OPS },
      }),
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(PASSWORD);
    expect(users.get).toHaveBeenCalledWith('new-user');
  });

  it('refuses a taken email with EMAIL_TAKEN', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'existing' });
    await expect(service.create(actor(), dto())).rejects.toMatchObject({
      errorCode: 'EMAIL_TAKEN',
      status: 409,
    });
    expect(provisioning.createInTransaction).not.toHaveBeenCalled();
  });

  it('obeys the Super admin limit', async () => {
    prisma.user.count.mockResolvedValue(3);
    await expect(service.create(actor(), dto(UserRole.SUPER_ADMIN))).rejects.toMatchObject({
      errorCode: 'SUPER_ADMIN_LIMIT',
    });
    expect(provisioning.createInTransaction).not.toHaveBeenCalled();
  });

  it('is for Super admins only', async () => {
    await expect(service.create(actor([UserRole.OPS]), dto())).rejects.toMatchObject({
      errorCode: 'SUPER_ADMIN_ONLY',
      status: 403,
    });
    await expect(service.listSuperAdmins(actor([UserRole.OPS]))).rejects.toMatchObject({
      errorCode: 'SUPER_ADMIN_ONLY',
    });
  });

  it('lists Super admins with the default first and the free slots', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 'a', email: 'a@pawly.test', isSuspended: true, totpEnabledAt: null },
      { id: 'root', email: DEFAULT_EMAIL, isSuspended: false, totpEnabledAt: new Date() },
    ]);
    const list = await service.listSuperAdmins(actor());
    expect(list.items.map((item) => [item.id, item.isDefault, item.twoFactorEnabled])).toEqual([
      ['root', true, true],
      ['a', false, false],
    ]);
    expect(list).toMatchObject({ limit: 3, remaining: 1 });
  });
});
