import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type Plan,
  PlanAudience,
  type Prisma,
  type Subscription,
  SubscriptionStatus,
} from '@prisma/client';
import { AppException } from '../../common/exceptions/app.exception';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { type PlanDto } from './dto/plan.dto';
import { type SubscriptionStatusDto } from './dto/subscription-status.dto';
import {
  type EntitlementFeature,
  type Entitlements,
  FREE_ENTITLEMENTS,
  FREE_PLAN_CODE,
  parseEntitlements,
  TRIAL_PLAN_CODE,
} from './entitlements';

const DAY_MS = 24 * 60 * 60 * 1000;
export const GRACE_DAYS = 3;

export const SUBSCRIPTION_REQUIRED = 'SUBSCRIPTION_REQUIRED';
export const PLAN_LIMIT_REACHED = 'PLAN_LIMIT_REACHED';

export function toPlanDto(plan: Plan): PlanDto {
  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    description: plan.description,
    audience: plan.audience,
    price: plan.priceMinor / 100,
    priceMinor: plan.priceMinor,
    currency: plan.currency,
    interval: plan.interval,
    features: plan.features,
    entitlements: (plan.entitlements ?? {}) as Record<string, unknown>,
    trialDays: plan.trialDays,
  };
}

interface Resolved {
  subscription: (Subscription & { plan: Plan | null }) | null;
  status: SubscriptionStatus;
  hasAccess: boolean;
  effectivePlan: Plan | null;
}

/**
 * Pet-parent subscriptions per household. A new household gets a 15-day trial with Pet Plus
 * features; afterwards it falls back to the Free plan (1 pet) unless a paid plan is active.
 * Status transitions are applied lazily on read and by the daily renewal job.
 */
@Injectable()
export class SubscriptionsService {
  private planCache?: { at: number; plans: Plan[] };

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly config: AppConfigService,
  ) {}

  /** Starts the free trial for a new household (inside the sign-up transaction). */
  startTrial(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    now = new Date(),
  ): Promise<Subscription> {
    const trialDays = this.config.get('TRIAL_DAYS', { infer: true });
    return tx.subscription.create({
      data: {
        workspaceId,
        status: SubscriptionStatus.TRIALING,
        trialStartedAt: now,
        trialEndsAt: new Date(now.getTime() + trialDays * DAY_MS),
      },
    });
  }

  async listPlans(audience?: PlanAudience): Promise<PlanDto[]> {
    const plans = await this.plans();
    return plans.filter((plan) => !audience || plan.audience === audience).map(toPlanDto);
  }

  async planByCode(code: string): Promise<Plan | undefined> {
    return (await this.plans()).find((plan) => plan.code === code);
  }

  async getStatus(workspaceId: string): Promise<SubscriptionStatusDto> {
    const resolved = await this.resolve(workspaceId);
    const entitlements = this.entitlementsOf(resolved);
    const { subscription } = resolved;
    const now = Date.now();
    const isTrial = resolved.status === SubscriptionStatus.TRIALING;
    const [pets, members] = await Promise.all([
      this.prisma.pet.count({ where: { workspaceId, deletedAt: null } }),
      this.prisma.workspaceMember.count({ where: { workspaceId } }),
    ]);
    return {
      status: resolved.status,
      hasAccess: resolved.hasAccess,
      isTrial,
      effectivePlanCode: resolved.effectivePlan?.code ?? FREE_PLAN_CODE,
      plan: subscription?.plan ? toPlanDto(subscription.plan) : null,
      entitlements,
      trialStartedAt: subscription?.trialStartedAt ?? null,
      trialEndsAt: subscription?.trialEndsAt ?? null,
      trialDaysLeft:
        isTrial && subscription?.trialEndsAt
          ? Math.max(0, Math.ceil((subscription.trialEndsAt.getTime() - now) / DAY_MS))
          : 0,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      graceEndsAt: subscription?.graceEndsAt ?? null,
      cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      usage: { pets, householdMembers: members },
    };
  }

  async getEntitlements(workspaceId: string): Promise<Entitlements> {
    return this.entitlementsOf(await this.resolve(workspaceId));
  }

  /** Throws 402 PLAN_LIMIT_REACHED when another pet would exceed the plan. */
  async assertCanAddPet(workspaceId: string): Promise<void> {
    const [entitlements, pets] = await Promise.all([
      this.getEntitlements(workspaceId),
      this.prisma.pet.count({ where: { workspaceId, deletedAt: null } }),
    ]);
    if (pets >= entitlements.maxPets) {
      throw new AppException(
        HttpStatus.PAYMENT_REQUIRED,
        PLAN_LIMIT_REACHED,
        entitlements.maxPets === 1
          ? 'The Free plan includes 1 pet. Upgrade to Pet Plus to add more.'
          : `Your plan includes up to ${entitlements.maxPets} pets.`,
        {
          limit: 'maxPets',
          max: entitlements.maxPets,
          current: pets,
          upgradePlanCode: TRIAL_PLAN_CODE,
        },
      );
    }
  }

  async assertCanAddMember(workspaceId: string): Promise<void> {
    const [entitlements, members, invites] = await Promise.all([
      this.getEntitlements(workspaceId),
      this.prisma.workspaceMember.count({ where: { workspaceId } }),
      this.prisma.householdInvite.count({
        where: { workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      }),
    ]);
    if (members + invites >= entitlements.householdMembers) {
      throw new AppException(
        HttpStatus.PAYMENT_REQUIRED,
        PLAN_LIMIT_REACHED,
        'Family sharing is part of Pet Plus. Upgrade to invite family members.',
        {
          limit: 'householdMembers',
          max: entitlements.householdMembers,
          current: members + invites,
          upgradePlanCode: TRIAL_PLAN_CODE,
        },
      );
    }
  }

  async assertFeature(workspaceId: string, feature: EntitlementFeature): Promise<void> {
    const entitlements = await this.getEntitlements(workspaceId);
    if (!entitlements[feature]) {
      throw new AppException(
        HttpStatus.PAYMENT_REQUIRED,
        SUBSCRIPTION_REQUIRED,
        'This feature is part of Pet Plus. Start a plan to unlock it.',
        { feature, upgradePlanCode: TRIAL_PLAN_CODE },
      );
    }
  }

  /** Daily job: moves lapsed subscriptions to PAST_DUE (grace) and then EXPIRED. */
  async applyLifecycle(now = new Date()): Promise<{ pastDue: number; expired: number }> {
    const pastDue = await this.prisma.subscription.updateMany({
      where: { status: SubscriptionStatus.ACTIVE, currentPeriodEnd: { lte: now } },
      data: {
        status: SubscriptionStatus.PAST_DUE,
        graceEndsAt: new Date(now.getTime() + GRACE_DAYS * DAY_MS),
      },
    });
    const expired = await this.prisma.subscription.updateMany({
      where: {
        OR: [
          { status: SubscriptionStatus.TRIALING, trialEndsAt: { lte: now } },
          { status: SubscriptionStatus.PAST_DUE, graceEndsAt: { lte: now } },
          { status: SubscriptionStatus.CANCELED, currentPeriodEnd: { lte: now } },
        ],
      },
      data: { status: SubscriptionStatus.EXPIRED },
    });
    return { pastDue: pastDue.count, expired: expired.count };
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  private async resolve(workspaceId: string, now = new Date()): Promise<Resolved> {
    let subscription = await this.prisma.subscription.findUnique({
      where: { workspaceId },
      include: { plan: true },
    });
    if (!subscription) {
      return {
        subscription: null,
        status: SubscriptionStatus.EXPIRED,
        hasAccess: false,
        effectivePlan: (await this.planByCode(FREE_PLAN_CODE)) ?? null,
      };
    }

    const lapsedTo = this.lapse(subscription, now);
    if (lapsedTo) {
      subscription = await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          status: lapsedTo,
          graceEndsAt:
            lapsedTo === SubscriptionStatus.PAST_DUE
              ? new Date(now.getTime() + GRACE_DAYS * DAY_MS)
              : undefined,
        },
        include: { plan: true },
      });
    }

    const status = subscription.status;
    const inGrace =
      status === SubscriptionStatus.PAST_DUE &&
      subscription.graceEndsAt !== null &&
      subscription.graceEndsAt > now;
    const canceledButPaid =
      status === SubscriptionStatus.CANCELED &&
      subscription.currentPeriodEnd !== null &&
      subscription.currentPeriodEnd > now;
    const hasAccess =
      status === SubscriptionStatus.TRIALING ||
      status === SubscriptionStatus.ACTIVE ||
      inGrace ||
      canceledButPaid;

    let effectivePlan: Plan | null;
    if (status === SubscriptionStatus.TRIALING)
      effectivePlan = (await this.planByCode(TRIAL_PLAN_CODE)) ?? null;
    else if (hasAccess && subscription.plan) effectivePlan = subscription.plan;
    else effectivePlan = (await this.planByCode(FREE_PLAN_CODE)) ?? null;

    return { subscription, status, hasAccess, effectivePlan };
  }

  private lapse(subscription: Subscription, now: Date): SubscriptionStatus | null {
    if (
      subscription.status === SubscriptionStatus.TRIALING &&
      subscription.trialEndsAt &&
      subscription.trialEndsAt <= now
    ) {
      return SubscriptionStatus.EXPIRED;
    }
    if (
      subscription.status === SubscriptionStatus.ACTIVE &&
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd <= now
    ) {
      return SubscriptionStatus.PAST_DUE;
    }
    if (
      subscription.status === SubscriptionStatus.PAST_DUE &&
      subscription.graceEndsAt &&
      subscription.graceEndsAt <= now
    ) {
      return SubscriptionStatus.EXPIRED;
    }
    return null;
  }

  private entitlementsOf(resolved: Resolved): Entitlements {
    return resolved.effectivePlan
      ? parseEntitlements(resolved.effectivePlan.entitlements)
      : FREE_ENTITLEMENTS;
  }

  private async plans(): Promise<Plan[]> {
    if (!this.planCache || Date.now() - this.planCache.at > 60_000) {
      const plans = await this.prisma.plan.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
      });
      this.planCache = { at: Date.now(), plans };
    }
    return this.planCache.plans;
  }
}
