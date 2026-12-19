import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { SUPER_ADMIN_LOCK_KEY, SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { AppException } from '../../common/exceptions/app.exception';
import { hashPassword } from '../../common/security/password-hasher';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { AccountProvisioningService } from '../auth/account-provisioning.service';

export type BootstrapOutcome = 'skipped' | 'created' | 'repaired' | 'unchanged' | 'failed';

/**
 * Makes sure the default Super admin (SUPER_ADMIN_EMAIL) exists at every startup.
 *
 * - No such user: creates it like a sign-up (household, trial) with SUPER_ADMIN_PASSWORD, the
 *   email verified and roles [PET_PARENT, SUPER_ADMIN].
 * - The user exists: gives back SUPER_ADMIN and lifts a suspension or soft delete. The password
 *   is never overwritten, so a changed password survives deploys.
 *
 * Runs under the Super admin advisory lock, so several instances starting at once are safe.
 * Missing settings or a database error are logged; the app still starts.
 */
@Injectable()
export class SuperAdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SuperAdminBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioning: AccountProvisioningService,
    private readonly policy: SuperAdminPolicy,
    private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ensureDefaultSuperAdmin();
  }

  async ensureDefaultSuperAdmin(): Promise<BootstrapOutcome> {
    const email = this.policy.defaultEmail;
    const password = this.config.get('SUPER_ADMIN_PASSWORD', { infer: true });
    if (!email) {
      this.logger.warn('SUPER_ADMIN_EMAIL is not set: no default Super admin is created');
      return 'skipped';
    }
    try {
      const passwordHash = password ? await hashPassword(password) : undefined;
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SUPER_ADMIN_LOCK_KEY})`;
        const existing = await tx.user.findUnique({ where: { email } });
        if (!existing) {
          if (!passwordHash) return { outcome: 'skipped' as const };
          await this.policy.assertSlotAvailable(tx);
          const user = await this.provisioning.createInTransaction(tx, {
            email,
            username: await this.provisioning.usernameFromEmail(tx, email),
            displayName: 'Super Admin',
            passwordHash,
            emailVerified: true,
            roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
          });
          return { outcome: 'created' as const, userId: user.id, fixed: [] as string[] };
        }

        const fixed: string[] = [];
        const roles = [...existing.roles];
        if (!roles.includes(UserRole.SUPER_ADMIN)) {
          await this.policy.assertSlotAvailable(tx, existing.id);
          roles.push(UserRole.SUPER_ADMIN);
          fixed.push('role');
        }
        if (!roles.includes(UserRole.PET_PARENT)) roles.unshift(UserRole.PET_PARENT);
        if (existing.isSuspended) fixed.push('suspension');
        if (existing.deletedAt) fixed.push('deletion');
        if (fixed.length === 0) return { outcome: 'unchanged' as const, userId: existing.id };
        await tx.user.update({
          where: { id: existing.id },
          data: { roles, isSuspended: false, deletedAt: null, deletionRequestedAt: null },
        });
        return { outcome: 'repaired' as const, userId: existing.id, fixed };
      });

      if (result.outcome === 'skipped') {
        this.logger.warn(
          'SUPER_ADMIN_PASSWORD is not set: the default Super admin account cannot be created',
        );
      } else if (result.outcome !== 'unchanged') {
        this.logger.log(`Default Super admin ${result.outcome}`);
        await this.audit.record({
          action: `super_admin.bootstrap.${result.outcome === 'created' ? 'create' : 'repair'}`,
          entityType: 'user',
          entityId: result.userId,
          data: { email, fixed: result.fixed },
        });
      }
      return result.outcome;
    } catch (error) {
      const message =
        error instanceof AppException && error.errorCode === 'SUPER_ADMIN_LIMIT'
          ? 'there are already 3 other Super admins; remove one so it can get the role'
          : (error as Error).message;
      this.logger.error(`Default Super admin not ensured: ${message}`);
      return 'failed';
    }
  }
}
