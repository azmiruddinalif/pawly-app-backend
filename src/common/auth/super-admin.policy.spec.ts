import { UserRole } from '@prisma/client';
import { mockPrisma, type PrismaMock } from '../../testing';
import {
  customPermissionsOf,
  defaultPermissionsOf,
  effectivePermissions,
  PERMISSIONS,
} from './permissions';
import { MAX_SUPER_ADMINS, SUPER_ADMIN_LOCK_KEY, SuperAdminPolicy } from './super-admin.policy';

const policy = (email?: string) => new SuperAdminPolicy({ get: () => email } as never);
const actor = (userId: string) => ({
  userId,
  workspaceId: 'ws',
  sessionId: 's',
  roles: [UserRole.SUPER_ADMIN],
});

describe('SuperAdminPolicy', () => {
  let prisma: PrismaMock;

  beforeEach(() => {
    prisma = mockPrisma();
  });

  it('recognises the default Super admin by email, case-insensitively', () => {
    const rules = policy('Root@Pawly.test');
    expect(rules.isDefault({ email: 'root@pawly.test' })).toBe(true);
    expect(rules.isDefault({ email: 'other@pawly.test' })).toBe(false);
    expect(policy(undefined).isDefault({ email: 'root@pawly.test' })).toBe(false);
  });

  it('lets only the default Super admin act on itself', () => {
    const rules = policy('root@pawly.test');
    const target = { id: 'root', email: 'root@pawly.test' };
    let error: unknown;
    try {
      rules.assertNotProtected(actor('other'), target);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ errorCode: 'PROTECTED_SUPER_ADMIN', status: 403 });
    expect(() => rules.assertNotProtected(actor('root'), target)).not.toThrow();
    expect(() =>
      rules.assertNotProtected(actor('other'), { id: 'x', email: 'x@pawly.test' }),
    ).not.toThrow();
  });

  it('takes the lock before counting and allows a grant below the limit', async () => {
    prisma.user.count.mockResolvedValue(MAX_SUPER_ADMINS - 1);
    await policy().assertSlotAvailable(prisma as never);
    expect(prisma.$executeRaw).toHaveBeenCalled();
    expect((prisma.$executeRaw.mock.calls[0] as unknown[]).slice(1)).toEqual([
      SUPER_ADMIN_LOCK_KEY,
    ]);
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.user.count.mock.invocationCallOrder[0],
    );
    // Suspended accounts count; soft-deleted ones do not.
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { roles: { has: UserRole.SUPER_ADMIN }, deletedAt: null },
    });
  });

  it('refuses a fourth Super admin with SUPER_ADMIN_LIMIT', async () => {
    prisma.user.count.mockResolvedValue(MAX_SUPER_ADMINS);
    await expect(policy().assertSlotAvailable(prisma as never)).rejects.toMatchObject({
      errorCode: 'SUPER_ADMIN_LIMIT',
      status: 409,
      message: 'Pawly allows at most 3 Super admins. Remove one first.',
    });
  });

  it('does not count the person being granted', async () => {
    prisma.user.count.mockResolvedValue(0);
    await policy().assertSlotAvailable(prisma as never, 'u1');
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { roles: { has: UserRole.SUPER_ADMIN }, deletedAt: null, id: { not: 'u1' } },
    });
  });

  it('serialises concurrent grants so only the free slots are used', async () => {
    // A tiny in-memory stand-in for Postgres: the advisory lock queues transactions and the
    // count sees what earlier ones wrote.
    let holders = MAX_SUPER_ADMINS - 1;
    let queue = Promise.resolve();
    const grant = () => {
      let release!: () => void;
      const previous = queue;
      queue = new Promise<void>((resolve) => (release = resolve));
      const tx = {
        $executeRaw: jest.fn(() => previous),
        user: { count: jest.fn(() => Promise.resolve(holders)) },
      };
      return policy()
        .assertSlotAvailable(tx as never)
        .then(() => {
          holders += 1;
          return 'granted';
        })
        .catch((error: { errorCode: string }) => error.errorCode)
        .finally(() => release());
    };
    const results = await Promise.all([grant(), grant(), grant()]);
    expect(results.filter((r) => r === 'granted')).toHaveLength(1);
    expect(results.filter((r) => r === 'SUPER_ADMIN_LIMIT')).toHaveLength(2);
    expect(holders).toBe(MAX_SUPER_ADMINS);
  });
});

describe('effective permissions', () => {
  it('gives a Super admin everything, ignoring ticks', () => {
    expect(effectivePermissions([UserRole.SUPER_ADMIN], ['users:read'])).toEqual(
      new Set(PERMISSIONS),
    );
  });

  it('uses ticks for staff, else the role defaults', () => {
    expect(effectivePermissions([UserRole.SUPPORT], ['payments:refund'])).toEqual(
      new Set(['payments:refund']),
    );
    expect(effectivePermissions([UserRole.SUPPORT], [])).toEqual(
      new Set(defaultPermissionsOf([UserRole.SUPPORT])),
    );
    expect(effectivePermissions([UserRole.SUPPORT], null)).toEqual(
      new Set(defaultPermissionsOf([UserRole.SUPPORT])),
    );
  });

  it('drops unknown stored values and shows none as null', () => {
    expect(effectivePermissions([UserRole.OPS], ['nope', 'users:read'])).toEqual(
      new Set(['users:read']),
    );
    expect(customPermissionsOf([])).toBeNull();
    expect(customPermissionsOf(['support:handle', 'users:read'])).toEqual([
      'users:read',
      'support:handle',
    ]);
  });
});
