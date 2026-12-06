import { Injectable, Logger } from '@nestjs/common';
import { type Language, type User, WorkspaceRole } from '@prisma/client';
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
    const { emailVerified, phoneVerified, ...fields } = account;
    const now = new Date();
    const user = await this.prisma.$transaction(async (tx) => {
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
    });

    if (context.referralCode) {
      await this.recordReferral(user.id, context.referralCode, context.ipAddress);
    }
    return user;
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
