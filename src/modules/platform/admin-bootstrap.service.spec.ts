import { UserRole } from '@prisma/client';
import { verifyPassword } from '../../common/security/password-hasher';
import { mockPrisma, type PrismaMock } from '../../testing';
import { AdminBootstrapService } from './admin-bootstrap.service';

const EMAIL = 'root@pawly.test';
// Test-only value, never a real password.
const PASSWORD = 'bootstrap-test-1';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as never;

describe('AdminBootstrapService', () => {
  let prisma: PrismaMock;
  let provisioning: { createInTransaction: jest.Mock; usernameFromEmail: jest.Mock };
  let audit: { record: jest.Mock };

  const build = (values: Record<string, string | undefined>) =>
    new AdminBootstrapService(
      prisma as never,
      provisioning as never,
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
  });

  it('skips with a warning when ADMIN_EMAIL is missing', async () => {
    await expect(build({}).ensureAdmin()).resolves.toBe('skipped');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('skips creating the account when ADMIN_PASSWORD is missing', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(build({ ADMIN_EMAIL: EMAIL }).ensureAdmin()).resolves.toBe('skipped');
    expect(provisioning.createInTransaction).not.toHaveBeenCalled();
  });

  it('creates a verified admin under the advisory lock and audits it', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    const service = build({ ADMIN_EMAIL: ` ${EMAIL.toUpperCase()} `, ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureAdmin()).resolves.toBe('created');
    expect(prisma.$executeRaw).toHaveBeenCalled();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { email: EMAIL } });
    const account = provisioning.createInTransaction.mock.calls[0][1] as { passwordHash: string };
    expect(account).toMatchObject({
      email: EMAIL,
      emailVerified: true,
      roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
    });
    await expect(verifyPassword(PASSWORD, account.passwordHash)).resolves.toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.bootstrap.create', entityId: 'root' }),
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
    const service = build({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureAdmin()).resolves.toBe('unchanged');
    await expect(service.ensureAdmin()).resolves.toBe('unchanged');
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
    const service = build({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureAdmin()).resolves.toBe('repaired');
    const update = prisma.user.update.mock.calls[0][0];
    expect(update.data).toMatchObject({
      roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
      isSuspended: false,
    });
    expect(update.data).not.toHaveProperty('passwordHash');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.bootstrap.repair',
        data: { email: EMAIL, fixed: ['role', 'suspension'] },
      }),
    );
  });

  it('never crashes startup on a database error', async () => {
    prisma.$transaction.mockRejectedValue(new Error('database is down'));
    const service = build({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD });
    await expect(service.ensureAdmin()).resolves.toBe('failed');
  });
});
