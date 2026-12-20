import { Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import {
  type Language,
  type Prisma,
  type User,
  type UserRole,
  WorkspaceRole,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';

export interface NewAccount {
  email?: string;
  username: string;
  phone?: string;
  passwordHash?: string;
  googleId?: string;
  appleId?: string;
  displayName?: string;
  country?: string;
  state?: string;
  timezone?: string;
  language?: Language;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  /** Defaults to [PET_PARENT]. */
  roles?: UserRole[];
}

export interface SignupContext {
  referralCode?: string;
  ipAddress?: string;
}

/** Creates a user together with their household and free trial, atomically. */
@Injectable()
export class AccountProvisioningService {
  private readonly logger = new Logger(AccountProvisioningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  async createAccount(account: NewAccount, context: SignupContext = {}): Promise<User> {
    const user = await this.prisma.$transaction((tx) => this.createInTransaction(tx, account));

    if (context.referralCode) {
      await this.recordReferral(user.id, context.referralCode, context.ipAddress);
    }
    return user;
  }

  /**
   * Same as `createAccount` (user, household and free trial) inside the caller's transaction, for
   * the admin account created at startup under its advisory lock.
   */
  async createInTransaction(tx: Prisma.TransactionClient, account: NewAccount): Promise<User> {
    const { emailVerified, phoneVerified, ...fields } = account;
    const now = new Date();
    const created = await tx.user.create({
      data: {
        ...fields,
        emailVerifiedAt: account.email && emailVerified !== false ? now : null,
        phoneVerifiedAt: account.phone && phoneVerified ? now : null,
      },
    });
    const workspace = await tx.workspace.create({
      data: {
        name: `${account.displayName ?? account.username}'s pets`.slice(0, 100),
        ownerUserId: created.id,
        members: { create: { userId: created.id, role: WorkspaceRole.OWNER } },
      },
    });
    await this.subscriptions.startTrial(tx, workspace.id);
    return created;
  }

  /** A free username built from the email's local part, e.g. "info.pawlycare_48213". */
  async usernameFromEmail(tx: Prisma.TransactionClient, email: string): Promise<string> {
    const base = usernameBase(email);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = `${base}_${randomInt(1000, 100000)}`;
      if (!(await tx.user.findUnique({ where: { username: candidate }, select: { id: true } }))) {
        return candidate;
      }
    }
    throw new Error('Could not generate a unique username');
  }

  /** Links the new account to the referrer. Rewards are granted later, when the referral qualifies. */
  private async recordReferral(userId: string, code: string, ipAddress?: string): Promise<void> {
    const referral = await this.prisma.referralCode.findUnique({
      where: { code: code.trim().toUpperCase() },
    });
    if (!referral || referral.userId === userId) return;

    // Basic fraud signal: the referrer signed in from the same IP recently.
    const sameIp =
      ipAddress &&
      (await this.prisma.session.count({
        where: {
          userId: referral.userId,
          ipAddress,
          createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
        },
      })) > 0;
    try {
      await this.prisma.referral.create({
        data: {
          referrerUserId: referral.userId,
          referredUserId: userId,
          code: referral.code,
          signupIp: ipAddress,
          status: sameIp ? 'REJECTED' : 'PENDING',
          rejectReason: sameIp ? 'same_ip_as_referrer' : null,
        },
      });
    } catch (error) {
      this.logger.warn(`Referral not recorded: ${(error as Error).message}`);
    }
  }
}

/** Lowercase letters, digits, dots and underscores from the email's local part (2-20 chars). */
export function usernameBase(email: string): string {
  const cleaned = email
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 20)
    .replace(/[._]+$/g, '');
  return cleaned.length >= 2 ? cleaned : 'pawly';
}
