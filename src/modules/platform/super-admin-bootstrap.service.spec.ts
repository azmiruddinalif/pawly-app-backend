import { UserRole } from '@prisma/client';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { verifyPassword } from '../../common/security/password-hasher';
import { mockPrisma, type PrismaMock } from '../../testing';
import { SuperAdminBootstrapService } from './super-admin-bootstrap.service';

const EMAIL = 'root@pawly.test';
// Test-only value, never a real password.
const PASSWORD = 'bootstrap-test-1';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as never;

describe('SuperAdminBootstrapService', () => {
  let prisma: PrismaMock;
  let provisioning: { createInTransaction: jest.Mock; usernameFromEmail: jest.Mock };
  let audit: { record: jest.Mock };

  const build = (values: Record<string, string | undefined>) =>
    new SuperAdminBootstrapService(
      prisma as never,
      provisioning as never,
      new SuperAdminPolicy(config(values)),
      audit as never,
      config(values),
    );

  beforeEach(() => {
    prisma = mockPrisma();
    provisioning = {
      createInTransaction: jest.fn().mockResolvedValue({ id: 'root' }),
      usernameFromEmail: jest.fn().mockResolvedValue('root_12345'),
    };
    audit = { record: jest.fn() };
    prisma.user.count.mockResolvedValue(0);
  });

  it('skips with a warning when SUPER_ADMIN_EMAIL is missing', async () => {
    await expect(build({}).ensureDefaultSuperAdmin()).resolves.toBe('skipped');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('skips creating the account when SUPER_ADMIN_PASSWORD is missing', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(build({ SUPER_ADMIN_EMAIL: EMAIL }).ensureDefaultSuperAdmin()).resolves.toBe(
      'skipped',
    );
    expect(provisioning.createInTransaction).not.toHaveBeenCalled();
  });

  it('creates a verified Super admin under the advisory lock and audits it', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    const service = build({ SUPER_ADMIN_EMAIL: EMAIL, SUPER_ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureDefaultSuperAdmin()).resolves.toBe('created');
    expect(prisma.$executeRaw).toHaveBeenCalled();
    const account = provisioning.createInTransaction.mock.calls[0][1] as { passwordHash: string };
    expect(account).toMatchObject({
      email: EMAIL,
      emailVerified: true,
      roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
    });
    await expect(verifyPassword(PASSWORD, account.passwordHash)).resolves.toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'super_admin.bootstrap.create', entityId: 'root' }),
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(PASSWORD);
  });

  it('is idempotent: an intact account is left alone', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'root',
      email: EMAIL,
      roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
      isSuspended: false,
      deletedAt: null,
    });
    const service = build({ SUPER_ADMIN_EMAIL: EMAIL, SUPER_ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureDefaultSuperAdmin()).resolves.toBe('unchanged');
    await expect(service.ensureDefaultSuperAdmin()).resolves.toBe('unchanged');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('repairs a lost role or suspension but never touches the password', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'root',
      email: EMAIL,
      roles: [UserRole.PET_PARENT],
      isSuspended: true,
      deletedAt: null,
      passwordHash: 'changed-by-the-owner',
    });
    const service = build({ SUPER_ADMIN_EMAIL: EMAIL, SUPER_ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureDefaultSuperAdmin()).resolves.toBe('repaired');
    const update = prisma.user.update.mock.calls[0][0];
    expect(update.data).toMatchObject({
      roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
      isSuspended: false,
    });
    expect(update.data).not.toHaveProperty('passwordHash');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'super_admin.bootstrap.repair',
        data: { email: EMAIL, fixed: ['role', 'suspension'] },
      }),
    );
  });

  it('does not exceed the limit and never crashes startup', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'root',
      email: EMAIL,
      roles: [UserRole.PET_PARENT],
      isSuspended: false,
      deletedAt: null,
    });
    prisma.user.count.mockResolvedValue(3);
    const service = build({ SUPER_ADMIN_EMAIL: EMAIL, SUPER_ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureDefaultSuperAdmin()).resolves.toBe('failed');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
