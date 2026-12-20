import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { hashPassword } from '../../common/security/password-hasher';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { AccountProvisioningService } from '../auth/account-provisioning.service';

export type BootstrapOutcome = 'skipped' | 'created' | 'repaired' | 'unchanged' | 'failed';

/** Serialises the startup check across instances (pg_advisory_xact_lock key). */
const ADMIN_BOOTSTRAP_LOCK_KEY = 7_310_001;

/**
 * Makes sure the admin account (ADMIN_EMAIL) exists at every startup.
 *
 * - No such user: creates it like a sign-up (household, trial) with ADMIN_PASSWORD, the email
 *   verified and roles [PET_PARENT, SUPER_ADMIN] (SUPER_ADMIN is the role with every permission).
 * - The user exists: gives back the admin role and lifts a suspension or soft delete. The
 *   password is never overwritten, so a changed password survives deploys.
 *
 * Runs under an advisory lock, so several instances starting at once are safe. Missing settings
 * or a database error are logged; the app still starts.
 */
@Injectable()
export class AdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioning: AccountProvisioningService,
    private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ensureAdmin();
  }

  async ensureAdmin(): Promise<BootstrapOutcome> {
    const email = this.config.get('ADMIN_EMAIL', { infer: true })?.trim().toLowerCase();
    const password = this.config.get('ADMIN_PASSWORD', { infer: true });
    if (!email) {
      this.logger.warn('ADMIN_EMAIL is not set: no admin account is created');
      return 'skipped';
    }
    try {
      const passwordHash = password ? await hashPassword(password) : undefined;
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_BOOTSTRAP_LOCK_KEY})`;
        const existing = await tx.user.findUnique({ where: { email } });
        if (!existing) {
          if (!passwordHash) return { outcome: 'skipped' as const };
          const user = await this.provisioning.createInTransaction(tx, {
            email,
            username: await this.provisioning.usernameFromEmail(tx, email),
            displayName: 'Pawly Admin',
            passwordHash,
            emailVerified: true,
            roles: [UserRole.PET_PARENT, UserRole.SUPER_ADMIN],
          });
          return { outcome: 'created' as const, userId: user.id, fixed: [] as string[] };
        }

        const fixed: string[] = [];
        const roles = [...existing.roles];
        if (!roles.includes(UserRole.SUPER_ADMIN)) {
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
        this.logger.warn('ADMIN_PASSWORD is not set: the admin account cannot be created');
      } else if (result.outcome !== 'unchanged') {
        this.logger.log(`Admin account ${result.outcome}`);
        await this.audit.record({
          action: `admin.bootstrap.${result.outcome === 'created' ? 'create' : 'repair'}`,
          entityType: 'user',
          entityId: result.userId,
          data: { email, fixed: result.fixed },
        });
      }
      return result.outcome;
    } catch (error) {
      this.logger.error(`Admin account not ensured: ${(error as Error).message}`);
      return 'failed';
    }
  }
}
