import { SubscriptionStatus } from '@prisma/client';
import { PlanDto } from './plan.dto';

export class EntitlementsDto {
  /** @example 10 */
  maxPets!: number;
  /** @example 6 */
  householdMembers!: number;
  sense!: boolean;
  senseChat!: boolean;
  weeklyPatterns!: boolean;
}

export class SubscriptionStatusDto {
  status!: SubscriptionStatus;
  /** Paid features are active (trial or paid plan, including the grace period) */
  hasAccess!: boolean;
  isTrial!: boolean;
  /** Plan whose features apply right now (FREE after the trial or a lapsed plan) @example "PET_PLUS_MONTHLY" */
  effectivePlanCode!: string;
  /** Plan paid for (null during the trial and on Free) */
  plan!: PlanDto | null;
  entitlements!: EntitlementsDto;
  trialStartedAt!: Date | null;
  trialEndsAt!: Date | null;
  /** Whole days left in the free trial (0 when not trialing) @example 15 */
  trialDaysLeft!: number;
  currentPeriodEnd!: Date | null;
  /** After a missed renewal, paid features continue until this time */
  graceEndsAt!: Date | null;
  cancelAtPeriodEnd!: boolean;
  /** Pets in the household vs. the plan limit */
  usage!: { pets: number; householdMembers: number };
}
