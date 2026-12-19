import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, UserRole } from '@prisma/client';
import { type AppConfigService } from '../../config/environment';
import { conflict, forbidden } from '../exceptions/errors';
import { type AuthUser } from './auth-user';

/** At most this many accounts may hold SUPER_ADMIN at once, the default one included. */
export const MAX_SUPER_ADMINS = 3;

/** Serialises every change that can add a Super admin (pg_advisory_xact_lock key). */
export const SUPER_ADMIN_LOCK_KEY = 7_310_001;

/**
 * Rules for Super admins: the limit of {@link MAX_SUPER_ADMINS} and the protected default account
 * (`SUPER_ADMIN_EMAIL`), which only the account itself may demote, suspend or reset.
 */
@Injectable()
export class SuperAdminPolicy {
  readonly defaultEmail: string | undefined;

  constructor(@Inject(ConfigService) config: AppConfigService) {
    this.defaultEmail = config.get('SUPER_ADMIN_EMAIL', { infer: true })?.toLowerCase();
  }

  isDefault(user: { email: string | null }): boolean {
    return !!this.defaultEmail && user.email?.toLowerCase() === this.defaultEmail;
  }

  /** Throws `PROTECTED_SUPER_ADMIN` when someone else acts on the default Super admin. */
  assertNotProtected(actor: AuthUser, target: { id: string; email: string | null }): void {
    if (this.isDefault(target) && actor.userId !== target.id) {
      throw forbidden(
        'PROTECTED_SUPER_ADMIN',
        'The default Super admin cannot be demoted, suspended or reset by another account',
      );
    }
  }

  /**
   * Inside a transaction: takes the Super admin lock, then throws `SUPER_ADMIN_LIMIT` when the
   * limit is already reached. Suspended accounts count; soft-deleted ones and `userId` (who may
   * already hold the role) do not. Two concurrent grants queue on the lock, so the second sees the
   * first one's row.
   */
  async assertSlotAvailable(tx: Prisma.TransactionClient, userId?: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SUPER_ADMIN_LOCK_KEY})`;
    const count = await tx.user.count({
      where: {
        roles: { has: UserRole.SUPER_ADMIN },
        deletedAt: null,
        ...(userId ? { id: { not: userId } } : {}),
      },
    });
    if (count >= MAX_SUPER_ADMINS) {
      throw conflict(
        'SUPER_ADMIN_LIMIT',
        `Pawly allows at most ${MAX_SUPER_ADMINS} Super admins. Remove one first.`,
        { limit: MAX_SUPER_ADMINS },
      );
    }
  }
}
