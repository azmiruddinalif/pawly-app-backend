import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ReferralStatus, SubscriptionStatus, WorkspaceRole } from '@prisma/client';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { type ReferralSummaryDto } from './dto/promotion.dto';

const DAY_MS = 86_400_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Invite-a-friend: each user has a referral code; a referral qualifies when the new user adds
 * their first pet, and both people then get free Pet Plus days (configurable in settings).
 * Fraud checks: no self-referral, same-IP sign-ups rejected, rewards capped per referrer.
 */
@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  async getOrCreateCode(userId: string): Promise<string> {
    const existing = await this.prisma.referralCode.findUnique({ where: { userId } });
    if (existing) return existing.code;
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { username: true },
    });
    const prefix =
      user.username
        .replace(/[^a-z]/gi, '')
        .slice(0, 5)
        .toUpperCase() || 'PAWLY';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const suffix = Array.from(
        { length: 3 },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
      ).join('');
      try {
        const created = await this.prisma.referralCode.create({
          data: { userId, code: `${prefix}${suffix}` },
        });
        return created.code;
      } catch {
        // collision: retry
      }
    }
    throw new Error('Could not generate a referral code');
  }

  async summary(userId: string): Promise<ReferralSummaryDto> {
    const code = await this.getOrCreateCode(userId);
    const settings = await this.settings.get('referral');
    const referrals = await this.prisma.referral.groupBy({
      by: ['status'],
      where: { referrerUserId: userId },
      _count: true,
    });
    const count = (status: ReferralStatus) =>
      referrals.find((row) => row.status === status)?._count ?? 0;
    return {
      code,
      shareUrl: `https://pawly.app/r/${code}`,
      rewardDays: settings.rewardDays,
      pending: count(ReferralStatus.PENDING),
      rewarded: count(ReferralStatus.REWARDED) + count(ReferralStatus.QUALIFIED),
      rejected: count(ReferralStatus.REJECTED),
    };
  }

  /** Called when a referred user reaches the qualifying action (first pet). Idempotent. */
  async qualify(referredUserId: string): Promise<void> {
    const referral = await this.prisma.referral.findUnique({ where: { referredUserId } });
    if (!referral || referral.status !== ReferralStatus.PENDING) return;

    const settings = await this.settings.get('referral');
    const claimed = await this.prisma.referral.updateMany({
      where: { id: referral.id, status: ReferralStatus.PENDING },
      data: { status: ReferralStatus.QUALIFIED, qualifiedAt: new Date() },
    });
    if (claimed.count === 0) return;

    const alreadyRewarded = await this.prisma.referral.count({
      where: { referrerUserId: referral.referrerUserId, status: ReferralStatus.REWARDED },
    });
    if (alreadyRewarded >= settings.maxRewardsPerUser) {
      await this.prisma.referral.update({
        where: { id: referral.id },
        data: { status: ReferralStatus.REJECTED, rejectReason: 'reward_cap_reached' },
      });
      return;
    }

    for (const userId of [referral.referrerUserId, referral.referredUserId]) {
      await this.grantPetPlusDays(userId, settings.rewardDays, settings.rewardPlanCode);
    }
    await this.prisma.referral.update({
      where: { id: referral.id },
      data: { status: ReferralStatus.REWARDED, rewardedAt: new Date() },
    });
    await this.notifications.notifyTemplate(
      [referral.referrerUserId, referral.referredUserId],
      'general',
      {
        title: 'You earned free Pet Plus 🎁',
        body: `${settings.rewardDays} days of Pet Plus were added to your household. Thanks for sharing Pawly!`,
      },
      { data: { referralId: referral.id }, dedupeKey: `referral-reward:${referral.id}` },
    );
  }

  /** Extends the trial or paid period, or starts a complimentary period on Free. */
  private async grantPetPlusDays(userId: string, days: number, planCode: string): Promise<void> {
    const membership = await this.prisma.workspaceMember.findFirst({
      where: { userId, role: WorkspaceRole.OWNER },
      include: { workspace: { include: { subscription: true } } },
    });
    const subscription = membership?.workspace.subscription;
    if (!subscription) return;
    const plan = await this.prisma.plan.findUnique({ where: { code: planCode } });
    const now = new Date();
    const extend = (from: Date | null) =>
      new Date(Math.max(from?.getTime() ?? 0, now.getTime()) + days * DAY_MS);

    if (subscription.status === SubscriptionStatus.TRIALING) {
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: { trialEndsAt: extend(subscription.trialEndsAt) },
      });
    } else if (subscription.status === SubscriptionStatus.ACTIVE) {
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: { currentPeriodEnd: extend(subscription.currentPeriodEnd) },
      });
    } else {
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          status: SubscriptionStatus.ACTIVE,
          planId: plan?.id,
          currentPeriodStart: now,
          currentPeriodEnd: extend(null),
          graceEndsAt: null,
          autoRenew: false,
          cancelAtPeriodEnd: true,
        },
      });
    }
    this.logger.log(`Granted ${days} Pet Plus days to user ${userId}`);
  }
}
