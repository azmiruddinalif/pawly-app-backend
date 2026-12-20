import { UserRole } from '@prisma/client';
import { type AuthUser } from '../../../common/auth/auth-user';
import { SuperAdminPolicy } from '../../../common/auth/super-admin.policy';
import { type FieldCipher } from '../../../common/security/field-cipher';
import { mockPrisma, type PrismaMock } from '../../../testing';
import { type TokenService } from '../token.service';
import { hashBackupCode, totpCode, totpStep } from './totp';
import { MAX_TWO_FACTOR_FAILURES, TwoFactorService } from './two-factor.service';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const cipher = {
  encrypt: (value: string | null | undefined) => (value == null ? null : `enc:${value}`),
  decrypt: (value: string | null | undefined) => (value ? value.replace(/^enc:/, '') : null),
} as unknown as FieldCipher;

const actor = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  userId: 'admin-1',
  workspaceId: 'ws-1',
  sessionId: 'session-1',
  roles: [UserRole.OPS],
  ...overrides,
});

const user = (overrides: Record<string, unknown> = {}) => ({
  id: 'admin-1',
  email: 'ops@pawly.test',
  username: 'demo_ops',
  roles: [UserRole.OPS],
  deletedAt: null,
  totpSecret: null,
  totpPendingSecret: null,
  totpEnabledAt: null,
  totpLastStep: null,
  twoFactorFailures: 0,
  twoFactorLockedUntil: null,
  ...overrides,
});

describe('TwoFactorService', () => {
  let prisma: PrismaMock;
  let tokens: { markMfaVerified: jest.Mock };
  let audit: { record: jest.Mock };
  let otp: { issue: jest.Mock; verify: jest.Mock };
  let messaging: { sendEmail: jest.Mock };
  let service: TwoFactorService;

  beforeEach(() => {
    prisma = mockPrisma();
    tokens = {
      markMfaVerified: jest
        .fn()
        .mockResolvedValue({ accessToken: 'mfa-token', tokenType: 'Bearer', expiresIn: 900 }),
    };
    audit = { record: jest.fn() };
    otp = {
      issue: jest
        .fn()
        .mockResolvedValue({ code: '381920', expiresInSeconds: 600, resendAvailableInSeconds: 60 }),
      verify: jest.fn().mockResolvedValue(undefined),
    };
    messaging = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    service = new TwoFactorService(
      prisma as never,
      tokens as unknown as TokenService,
      cipher,
      audit as never,
      new SuperAdminPolicy({ get: () => 'root@pawly.test' } as never),
      otp as never,
      messaging as never,
    );
    prisma.twoFactorBackupCode.count.mockResolvedValue(10);
    prisma.user.update.mockResolvedValue({});
  });

  describe('status', () => {
    it('reports what the panel needs after password sign-in', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ totpEnabledAt: new Date() }));
      await expect(service.status(actor({ mfa: false }))).resolves.toEqual({
        enabled: true,
        required: true,
        verified: false,
        backupCodesLeft: 10,
        lockedUntil: null,
        emailCodeAvailable: true,
      });
    });
  });

  describe('sign-in code by email', () => {
    it('emails a code to the staff member, with nothing set up', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await expect(service.sendEmailCode(actor())).resolves.toEqual({
        email: 'ops@pawly.test',
        expiresInSeconds: 600,
        resendAvailableInSeconds: 60,
      });
      expect(otp.issue).toHaveBeenCalledWith('admin-2fa', 'ops@pawly.test');
      expect(messaging.sendEmail).toHaveBeenCalledWith(
        'ops@pawly.test',
        'adminSignInCode',
        expect.anything(),
        { code: '381920', minutes: 10 },
        'otp:admin-2fa',
      );
    });

    it('refuses accounts that are not staff', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ roles: [UserRole.PET_PARENT] }));
      await expect(service.sendEmailCode(actor())).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_STAFF_ONLY',
      });
      expect(otp.issue).not.toHaveBeenCalled();
    });

    it('verifies the emailed code and marks the session', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      await expect(service.verify(actor(), { emailCode: '381920' })).resolves.toMatchObject({
        accessToken: 'mfa-token',
      });
      expect(otp.verify).toHaveBeenCalledWith('admin-2fa', 'ops@pawly.test', '381920');
      expect(tokens.markMfaVerified).toHaveBeenCalledWith('session-1');
    });

    it('counts a wrong emailed code towards the lock', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      otp.verify.mockRejectedValue(new Error('The code is incorrect'));
      await expect(service.verify(actor(), { emailCode: '000000' })).rejects.toThrow(
        'The code is incorrect',
      );
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ twoFactorFailures: 1 }) }),
      );
      expect(tokens.markMfaVerified).not.toHaveBeenCalled();
    });
  });

  describe('setup', () => {
    it('stores an encrypted pending secret and returns the QR link', async () => {
      prisma.user.findUnique.mockResolvedValue(user());
      const result = await service.setup(actor());
      expect(result.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(result.otpauthUrl).toContain(`secret=${result.secret}`);
      expect(result.otpauthUrl).toContain('ops%40pawly.test');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'admin-1' },
        data: { totpPendingSecret: `enc:${result.secret}` },
      });
    });

    it('is for staff only and cannot replace an active app', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(user({ roles: [UserRole.PET_PARENT] }));
      await expect(service.setup(actor())).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_STAFF_ONLY',
      });
      prisma.user.findUnique.mockResolvedValueOnce(user({ totpEnabledAt: new Date() }));
      await expect(service.setup(actor())).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_ALREADY_ENABLED',
      });
    });
  });

  describe('enable', () => {
    it('turns 2FA on with the first code, stores hashed backup codes and verifies the session', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ totpPendingSecret: `enc:${SECRET}` }));
      const code = totpCode(SECRET, totpStep());
      const result = await service.enable(actor(), code, '10.0.0.1');

      expect(result.accessToken).toBe('mfa-token');
      expect(result.backupCodes).toHaveLength(10);
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            totpSecret: `enc:${SECRET}`,
            totpPendingSecret: null,
            totpEnabledAt: expect.any(Date),
          }),
        }),
      );
      const stored = prisma.twoFactorBackupCode.createMany.mock.calls[0][0] as {
        data: { codeHash: string }[];
      };
      expect(stored.data.map((row) => row.codeHash)).toEqual(
        result.backupCodes.map(hashBackupCode),
      );
      expect(tokens.markMfaVerified).toHaveBeenCalledWith('session-1');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.2fa.enabled', ipAddress: '10.0.0.1' }),
      );
    });

    it('needs a started setup and a correct code', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(user());
      await expect(service.enable(actor(), '123456')).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_SETUP_NOT_STARTED',
      });
      prisma.user.findUnique.mockResolvedValueOnce(user({ totpPendingSecret: `enc:${SECRET}` }));
      await expect(service.enable(actor(), '000000')).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_CODE_INCORRECT',
      });
      expect(tokens.markMfaVerified).not.toHaveBeenCalled();
    });
  });

  describe('verify', () => {
    const enabled = (overrides: Record<string, unknown> = {}) =>
      user({ totpSecret: `enc:${SECRET}`, totpEnabledAt: new Date(), ...overrides });

    it('accepts an app code, remembers its step and resets failures', async () => {
      prisma.user.findUnique.mockResolvedValue(enabled({ twoFactorFailures: 2 }));
      const step = totpStep();
      const result = await service.verify(actor(), { code: totpCode(SECRET, step) });
      expect(result).toMatchObject({ accessToken: 'mfa-token', backupCodesLeft: 10 });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'admin-1' },
        data: { totpLastStep: step, twoFactorFailures: 0, twoFactorLockedUntil: null },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.2fa.verified', data: { method: 'app' } }),
      );
    });

    it('refuses a code that was already used', async () => {
      const step = totpStep();
      prisma.user.findUnique.mockResolvedValue(enabled({ totpLastStep: step + 1 }));
      await expect(service.verify(actor(), { code: totpCode(SECRET, step) })).rejects.toMatchObject(
        { errorCode: 'TWO_FACTOR_CODE_INCORRECT' },
      );
    });

    it('accepts an unused backup code once', async () => {
      prisma.user.findUnique.mockResolvedValue(enabled());
      prisma.twoFactorBackupCode.updateMany.mockResolvedValueOnce({ count: 1 });
      await expect(service.verify(actor(), { backupCode: 'abcd-2345' })).resolves.toMatchObject({
        accessToken: 'mfa-token',
      });
      expect(prisma.twoFactorBackupCode.updateMany).toHaveBeenCalledWith({
        where: { userId: 'admin-1', codeHash: hashBackupCode('ABCD2345'), usedAt: null },
        data: { usedAt: expect.any(Date) },
      });

      prisma.twoFactorBackupCode.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.verify(actor(), { backupCode: 'ABCD-2345' })).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_CODE_INCORRECT',
      });
    });

    it('counts wrong codes and locks for 30 minutes at the fifth', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(enabled({ twoFactorFailures: 1 }));
      await expect(service.verify(actor(), { code: '000000' })).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_CODE_INCORRECT',
        details: { triesLeft: MAX_TWO_FACTOR_FAILURES - 2 },
      });

      prisma.user.findUnique.mockResolvedValueOnce(
        enabled({ twoFactorFailures: MAX_TWO_FACTOR_FAILURES - 1 }),
      );
      await expect(service.verify(actor(), { code: '000000' })).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_LOCKED',
      });
      const lock = prisma.user.update.mock.calls.at(-1)![0] as {
        data: { twoFactorLockedUntil: Date };
      };
      const minutes = (lock.data.twoFactorLockedUntil.getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(29);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.2fa.locked' }),
      );
    });

    it('refuses every code while locked', async () => {
      prisma.user.findUnique.mockResolvedValue(
        enabled({ twoFactorLockedUntil: new Date(Date.now() + 60_000) }),
      );
      await expect(
        service.verify(actor(), { code: totpCode(SECRET, totpStep()) }),
      ).rejects.toMatchObject({ errorCode: 'TWO_FACTOR_LOCKED' });
    });
  });

  describe('reset', () => {
    it('is super admin only, never for yourself, and signs the person out', async () => {
      await expect(service.reset(actor(), 'other')).rejects.toMatchObject({
        errorCode: 'SUPER_ADMIN_ONLY',
      });
      const superAdmin = actor({ roles: [UserRole.SUPER_ADMIN] });
      await expect(service.reset(superAdmin, 'admin-1')).rejects.toMatchObject({
        errorCode: 'CANNOT_RESET_OWN_TWO_FACTOR',
      });

      prisma.user.findUnique.mockResolvedValue(user({ id: 'other' }));
      await service.reset(superAdmin, 'other');
      expect(prisma.session.updateMany).toHaveBeenCalledWith({
        where: { userId: 'other', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(prisma.twoFactorBackupCode.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'other' },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'user.2fa.reset', entityId: 'other' }),
      );
    });

    it('refuses to reset the default super admin for anyone else', async () => {
      const superAdmin = actor({ roles: [UserRole.SUPER_ADMIN] });
      prisma.user.findUnique.mockResolvedValue(user({ id: 'root', email: 'root@pawly.test' }));
      await expect(service.reset(superAdmin, 'root')).rejects.toMatchObject({
        errorCode: 'PROTECTED_SUPER_ADMIN',
      });
      expect(prisma.twoFactorBackupCode.deleteMany).not.toHaveBeenCalled();
    });
  });

  it('only issues new backup codes to a verified session', async () => {
    await expect(service.regenerateBackupCodes(actor({ mfa: false }))).rejects.toMatchObject({
      errorCode: 'TWO_FACTOR_REQUIRED',
    });
    prisma.user.findUnique.mockResolvedValue(user({ totpEnabledAt: new Date() }));
    const { backupCodes } = await service.regenerateBackupCodes(actor({ mfa: true }));
    expect(backupCodes).toHaveLength(10);
  });
});
