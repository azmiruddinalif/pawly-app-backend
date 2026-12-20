import { Injectable } from '@nestjs/common';
import { HttpStatus } from '@nestjs/common';
import { Language, type User } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { type AuthUser } from '../../../common/auth/auth-user';
import { isAdmin } from '../../../common/auth/permissions';
import { SuperAdminPolicy } from '../../../common/auth/super-admin.policy';
import { AppException } from '../../../common/exceptions/app.exception';
import { badRequest, conflict, forbidden, notFound } from '../../../common/exceptions/errors';
import { FieldCipher } from '../../../common/security/field-cipher';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { MessagingService } from '../../../infrastructure/messaging/messaging.service';
import { OtpService } from '../otp.service';
import { TokenService } from '../token.service';
import {
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  otpauthUrl,
  verifyTotp,
} from './totp';
import {
  type TwoFactorBackupCodesDto,
  type TwoFactorEmailSentDto,
  type TwoFactorEnabledDto,
  type TwoFactorSetupDto,
  type TwoFactorStatusDto,
  type TwoFactorVerifiedDto,
} from './two-factor.dto';

/** Wrong codes (app or backup) in a row before verification locks. */
export const MAX_TWO_FACTOR_FAILURES = 5;
export const TWO_FACTOR_LOCK_MS = 30 * 60 * 1000;

/**
 * Two-step verification with an authenticator app (KAN-173). Required for staff: admin routes
 * accept only sessions that passed it within 12 hours (see RolesGuard and TokenService).
 *
 * Setup: `setup` stores a pending secret → `enable` with the first code turns it on and returns
 * ten backup codes. Sign-in: password first, then `verify` with a code or a backup code. Five
 * wrong codes lock verification for 30 minutes; a super admin can reset someone's 2FA.
 *
 * Or by email, with nothing to set up: `sendEmailCode` emails a 6-digit code (Redis, 10 minutes,
 * single use) and `verify` takes it as `emailCode`. The admin panel uses this.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly superAdmins: SuperAdminPolicy,
    private readonly otp: OtpService,
    private readonly messaging: MessagingService,
  ) {}

  async status(actor: AuthUser): Promise<TwoFactorStatusDto> {
    const user = await this.user(actor.userId);
    return {
      enabled: !!user.totpEnabledAt,
      required: isAdmin(user.roles),
      verified: actor.mfa === true,
      backupCodesLeft: await this.backupCodesLeft(user.id),
      lockedUntil: this.lockedUntil(user),
      emailCodeAvailable: !!user.email,
    };
  }

  /** Emails a 6-digit sign-in code to the staff member's own address. */
  async sendEmailCode(actor: AuthUser, ipAddress?: string): Promise<TwoFactorEmailSentDto> {
    const user = await this.user(actor.userId);
    if (!isAdmin(user.roles)) {
      throw forbidden('TWO_FACTOR_STAFF_ONLY', 'Two-step verification is for Pawly staff accounts');
    }
    if (!user.email) {
      throw badRequest('TWO_FACTOR_NO_EMAIL', 'This account has no email to send a code to');
    }
    this.assertNotLocked(user);
    const issued = await this.otp.issue('admin-2fa', user.email);
    await this.messaging.sendEmail(
      user.email,
      'adminSignInCode',
      user.language ?? Language.EN,
      { code: issued.code, minutes: Math.round(issued.expiresInSeconds / 60) },
      'otp:admin-2fa',
    );
    await this.record(actor, 'auth.2fa.email_sent', ipAddress);
    return {
      email: user.email,
      expiresInSeconds: issued.expiresInSeconds,
      resendAvailableInSeconds: issued.resendAvailableInSeconds,
    };
  }

  async setup(actor: AuthUser): Promise<TwoFactorSetupDto> {
    const user = await this.user(actor.userId);
    if (!isAdmin(user.roles)) {
      throw forbidden('TWO_FACTOR_STAFF_ONLY', 'Two-step verification is for Pawly staff accounts');
    }
    if (user.totpEnabledAt) {
      throw conflict(
        'TWO_FACTOR_ALREADY_ENABLED',
        'Two-step verification is already on. Ask a super admin to reset it to set up a new phone.',
      );
    }
    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { totpPendingSecret: this.cipher.encrypt(secret) },
    });
    return { secret, otpauthUrl: otpauthUrl(secret, user.email ?? user.username) };
  }

  async enable(actor: AuthUser, code: string, ipAddress?: string): Promise<TwoFactorEnabledDto> {
    const user = await this.user(actor.userId);
    if (user.totpEnabledAt) {
      throw conflict('TWO_FACTOR_ALREADY_ENABLED', 'Two-step verification is already on');
    }
    const secret = this.cipher.decrypt(user.totpPendingSecret);
    if (!secret) {
      throw badRequest(
        'TWO_FACTOR_SETUP_NOT_STARTED',
        'Start the setup again to get a new QR code',
      );
    }
    this.assertNotLocked(user);
    const step = verifyTotp(secret, code);
    if (step === null) {
      await this.fail(actor, user, ipAddress);
      throw this.wrongCode(user);
    }

    const backupCodes = generateBackupCodes();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          totpSecret: this.cipher.encrypt(secret),
          totpPendingSecret: null,
          totpEnabledAt: new Date(),
          totpLastStep: step,
          twoFactorFailures: 0,
          twoFactorLockedUntil: null,
        },
      }),
      this.prisma.twoFactorBackupCode.deleteMany({ where: { userId: user.id } }),
      this.prisma.twoFactorBackupCode.createMany({
        data: backupCodes.map((backup) => ({ userId: user.id, codeHash: hashBackupCode(backup) })),
      }),
    ]);
    await this.record(actor, 'auth.2fa.enabled', ipAddress);
    const token = await this.tokens.markMfaVerified(actor.sessionId);
    return { ...token, backupCodes, backupCodesLeft: backupCodes.length };
  }

  async verify(
    actor: AuthUser,
    input: { code?: string; backupCode?: string; emailCode?: string },
    ipAddress?: string,
  ): Promise<TwoFactorVerifiedDto> {
    const user = await this.user(actor.userId);
    if (input.emailCode !== undefined)
      return this.verifyEmailCode(actor, user, input.emailCode, ipAddress);
    const secret = this.cipher.decrypt(user.totpSecret);
    if (!user.totpEnabledAt || !secret) {
      throw badRequest('TWO_FACTOR_NOT_ENABLED', 'Set up two-step verification first');
    }
    this.assertNotLocked(user);

    let method: 'app' | 'backup-code';
    if (input.backupCode) {
      method = 'backup-code';
      const used = await this.prisma.twoFactorBackupCode.updateMany({
        where: { userId: user.id, codeHash: hashBackupCode(input.backupCode), usedAt: null },
        data: { usedAt: new Date() },
      });
      if (used.count === 0) {
        await this.fail(actor, user, ipAddress);
        throw this.wrongCode(user);
      }
      await this.prisma.user.update({
        where: { id: user.id },
        data: { twoFactorFailures: 0, twoFactorLockedUntil: null },
      });
    } else {
      method = 'app';
      const step = verifyTotp(secret, input.code ?? '', { lastUsedStep: user.totpLastStep });
      if (step === null) {
        await this.fail(actor, user, ipAddress);
        throw this.wrongCode(user);
      }
      await this.prisma.user.update({
        where: { id: user.id },
        data: { totpLastStep: step, twoFactorFailures: 0, twoFactorLockedUntil: null },
      });
    }

    await this.record(actor, 'auth.2fa.verified', ipAddress, { method });
    const token = await this.tokens.markMfaVerified(actor.sessionId);
    return { ...token, backupCodesLeft: await this.backupCodesLeft(user.id) };
  }

  private async verifyEmailCode(
    actor: AuthUser,
    user: User,
    code: string,
    ipAddress?: string,
  ): Promise<TwoFactorVerifiedDto> {
    if (!user.email) {
      throw badRequest('TWO_FACTOR_NO_EMAIL', 'This account has no email to send a code to');
    }
    this.assertNotLocked(user);
    try {
      await this.otp.verify('admin-2fa', user.email, code);
    } catch (error) {
      // A wrong or expired code also counts towards the 30-minute lock.
      await this.fail(actor, user, ipAddress);
      if (user.twoFactorFailures === 0) throw this.wrongCode(user);
      throw error;
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { twoFactorFailures: 0, twoFactorLockedUntil: null },
    });
    await this.record(actor, 'auth.2fa.verified', ipAddress, { method: 'email' });
    const token = await this.tokens.markMfaVerified(actor.sessionId);
    return { ...token, backupCodesLeft: await this.backupCodesLeft(user.id) };
  }

  /** Replaces the backup codes. The session must have passed two-step verification. */
  async regenerateBackupCodes(
    actor: AuthUser,
    ipAddress?: string,
  ): Promise<TwoFactorBackupCodesDto> {
    if (!actor.mfa) {
      throw forbidden('TWO_FACTOR_REQUIRED', 'Enter a code from your authenticator app first');
    }
    const user = await this.user(actor.userId);
    if (!user.totpEnabledAt) {
      throw badRequest('TWO_FACTOR_NOT_ENABLED', 'Set up two-step verification first');
    }
    const backupCodes = generateBackupCodes();
    await this.prisma.$transaction([
      this.prisma.twoFactorBackupCode.deleteMany({ where: { userId: user.id } }),
      this.prisma.twoFactorBackupCode.createMany({
        data: backupCodes.map((backup) => ({ userId: user.id, codeHash: hashBackupCode(backup) })),
      }),
    ]);
    await this.record(actor, 'auth.2fa.backup_codes.regenerated', ipAddress);
    return { backupCodes };
  }

  /**
   * Super admin turns someone's two-step verification off (lost phone). They set it up again at
   * their next sign-in; every session ends now.
   */
  async reset(actor: AuthUser, userId: string): Promise<void> {
    if (!actor.roles.includes('SUPER_ADMIN')) {
      throw forbidden('SUPER_ADMIN_ONLY', 'Only a super admin can reset two-step verification');
    }
    if (userId === actor.userId) {
      throw badRequest('CANNOT_RESET_OWN_TWO_FACTOR', 'Ask another super admin to reset yours');
    }
    const target = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!target) throw notFound('USER_NOT_FOUND', 'User not found');
    this.superAdmins.assertNotProtected(actor, target);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          totpSecret: null,
          totpPendingSecret: null,
          totpEnabledAt: null,
          totpLastStep: null,
          twoFactorFailures: 0,
          twoFactorLockedUntil: null,
        },
      }),
      this.prisma.twoFactorBackupCode.deleteMany({ where: { userId } }),
      this.prisma.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'user.2fa.reset',
      entityType: 'user',
      entityId: userId,
    });
  }

  /** Unused backup codes per user, for the staff list. */
  async backupCodesLeftFor(userIds: string[]): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.twoFactorBackupCode.groupBy({
      by: ['userId'],
      where: { userId: { in: userIds }, usedAt: null },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.userId, row._count._all]));
  }

  private async user(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw notFound('USER_NOT_FOUND', 'User not found');
    return user;
  }

  private backupCodesLeft(userId: string): Promise<number> {
    return this.prisma.twoFactorBackupCode.count({ where: { userId, usedAt: null } });
  }

  private lockedUntil(user: User): Date | null {
    return user.twoFactorLockedUntil && user.twoFactorLockedUntil > new Date()
      ? user.twoFactorLockedUntil
      : null;
  }

  private assertNotLocked(user: User): void {
    const until = this.lockedUntil(user);
    if (until) {
      throw new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        'TWO_FACTOR_LOCKED',
        'Too many wrong codes. Try again in 30 minutes, or ask a super admin to unlock you.',
        { lockedUntil: until.toISOString() },
      );
    }
  }

  private async fail(actor: AuthUser, user: User, ipAddress?: string): Promise<void> {
    const failures = user.twoFactorFailures + 1;
    const locked = failures >= MAX_TWO_FACTOR_FAILURES;
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorFailures: locked ? 0 : failures,
        twoFactorLockedUntil: locked ? new Date(Date.now() + TWO_FACTOR_LOCK_MS) : undefined,
      },
    });
    user.twoFactorFailures = locked ? 0 : failures;
    await this.record(actor, locked ? 'auth.2fa.locked' : 'auth.2fa.failed', ipAddress, {
      failures,
    });
  }

  private wrongCode(user: User): AppException {
    if (user.twoFactorFailures === 0) {
      return new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        'TWO_FACTOR_LOCKED',
        'Too many wrong codes. Try again in 30 minutes, or ask a super admin to unlock you.',
      );
    }
    const left = MAX_TWO_FACTOR_FAILURES - user.twoFactorFailures;
    return badRequest(
      'TWO_FACTOR_CODE_INCORRECT',
      `That code didn't work. ${left} ${left === 1 ? 'try' : 'tries'} left before a 30-minute lock.`,
      { triesLeft: left },
    );
  }

  private record(
    actor: AuthUser,
    action: string,
    ipAddress?: string,
    data?: Record<string, string | number>,
  ): Promise<void> {
    return this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action,
      entityType: 'user',
      entityId: actor.userId,
      data,
      ipAddress,
    });
  }
}
