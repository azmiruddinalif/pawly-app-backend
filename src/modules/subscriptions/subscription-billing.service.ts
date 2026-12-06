import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  BillingInterval,
  CouponAppliesTo,
  type Payment,
  PaymentPurpose,
  type Plan,
  PlanAudience,
  type Subscription,
  type SubscriptionInvoice,
  SubscriptionStatus,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LedgerAccounts, LedgerService } from '../payments/ledger.service';
import { captureKey, PaymentHooks, type Tx } from '../payments/payment-hooks';
import { formatTaka, PaymentsService } from '../payments/payments.service';
import { CouponsService } from '../promotions/coupons.service';
import {
  type InvoiceDto,
  type SubscriberStatusDto,
  type SubscriptionCheckoutDto,
  type SubscriptionCheckoutResultDto,
} from './dto/billing.dto';
import { SubscriptionsService, toPlanDto } from './subscriptions.service';

export type Subscriber = { workspaceId: string } | { vetProfileId: string } | { clinicId: string };

const LIFECYCLE_JOB = 'subscriptions.lifecycle';
const DAY_MS = 86_400_000;
const RENEWAL_REMINDER_DAYS = 3;

const audienceOf = (subscriber: Subscriber): PlanAudience =>
  'workspaceId' in subscriber
    ? PlanAudience.PET_PARENT
    : 'vetProfileId' in subscriber
      ? PlanAudience.VET
      : PlanAudience.CLINIC;

export function addInterval(from: Date, interval: BillingInterval): Date {
  const next = new Date(from);
  if (interval === BillingInterval.YEAR) next.setUTCFullYear(next.getUTCFullYear() + 1);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

/**
 * Paid plans (KAN-130): checkout through the payments module, activation or extension on success,
 * cancel at period end / resume, invoices, renewal reminders and the lifecycle job
 * (ACTIVE → PAST_DUE with 3-day grace → EXPIRED; trials expire to Free).
 */
@Injectable()
export class SubscriptionBillingService implements OnModuleInit {
  private readonly logger = new Logger(SubscriptionBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
    private readonly payments: PaymentsService,
    private readonly hooks: PaymentHooks,
    private readonly ledger: LedgerService,
    private readonly coupons: CouponsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(PaymentPurpose.SUBSCRIPTION, {
      describe: async (payment) => {
        const invoice = await this.prisma.subscriptionInvoice.findUnique({
          where: { id: payment.referenceId },
        });
        const plan = invoice
          ? await this.prisma.plan.findUnique({ where: { id: invoice.planId } })
          : null;
        return plan ? `${plan.name} subscription` : 'Pawly subscription';
      },
      onSucceeded: (payment, tx) => this.activate(payment, tx),
      onFailed: () => Promise.resolve(),
    });
    this.queue.register(LIFECYCLE_JOB, () => this.runLifecycle(new Date()), { cron: '15 * * * *' });
  }

  async checkout(
    subscriber: Subscriber,
    userId: string,
    dto: SubscriptionCheckoutDto,
  ): Promise<SubscriptionCheckoutResultDto> {
    const plan = await this.subscriptions.planByCode(dto.planCode);
    if (!plan || plan.priceMinor <= 0) throw notFound('PLAN_NOT_FOUND', 'Plan not found');
    if (plan.audience !== audienceOf(subscriber))
      throw badRequest('PLAN_NOT_ALLOWED', 'This plan is not available for this account');

    let discountMinor = 0;
    let couponCode: string | null = null;
    if (dto.couponCode) {
      const quote = await this.coupons.quote(
        dto.couponCode,
        userId,
        CouponAppliesTo.SUBSCRIPTION,
        plan.priceMinor,
      );
      discountMinor = quote.discountMinor;
      couponCode = quote.code;
    }

    const subscription = await this.ensureSubscription(subscriber);
    const now = new Date();
    const periodStart =
      subscription.planId === plan.id &&
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd > now
        ? subscription.currentPeriodEnd
        : now;
    const invoice = await this.prisma.subscriptionInvoice.create({
      data: {
        subscriptionId: subscription.id,
        planId: plan.id,
        amountMinor: plan.priceMinor,
        discountMinor,
        currency: plan.currency,
        periodStart,
        periodEnd: addInterval(periodStart, plan.interval),
        couponCode,
      },
    });

    const payment = await this.payments.start({
      userId,
      purpose: PaymentPurpose.SUBSCRIPTION,
      referenceId: invoice.id,
      amountMinor: plan.priceMinor - discountMinor,
      provider: dto.provider,
      idempotencyKey: dto.idempotencyKey
        ? `sub:${userId}:${dto.idempotencyKey}`
        : `sub:${invoice.id}`,
      description: `Pawly ${plan.name}`,
    });
    const updatedInvoice = await this.prisma.subscriptionInvoice.update({
      where: { id: invoice.id },
      data: { paymentId: payment.id },
    });
    return {
      invoice: this.toInvoiceDto(updatedInvoice, plan),
      payment: this.payments.toDto(
        await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
      ),
    };
  }

  async cancel(subscriber: Subscriber, actorUserId: string): Promise<SubscriberStatusDto> {
    const subscription = await this.find(subscriber);
    if (!subscription || subscription.status !== SubscriptionStatus.ACTIVE) {
      throw badRequest('NOT_CANCELABLE', 'Only an active paid plan can be canceled');
    }
    await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        status: SubscriptionStatus.CANCELED,
        cancelAtPeriodEnd: true,
        canceledAt: new Date(),
        autoRenew: false,
      },
    });
    await this.audit.record({
      actorUserId,
      action: 'subscription.cancel',
      entityType: 'subscription',
      entityId: subscription.id,
    });
    return this.status(subscriber);
  }

  async resume(subscriber: Subscriber, actorUserId: string): Promise<SubscriberStatusDto> {
    const subscription = await this.find(subscriber);
    if (
      !subscription ||
      subscription.status !== SubscriptionStatus.CANCELED ||
      !subscription.currentPeriodEnd ||
      subscription.currentPeriodEnd <= new Date()
    ) {
      throw badRequest(
        'NOT_RESUMABLE',
        'Only a canceled plan that has not ended yet can be resumed',
      );
    }
    await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        status: SubscriptionStatus.ACTIVE,
        cancelAtPeriodEnd: false,
        canceledAt: null,
        autoRenew: true,
      },
    });
    await this.audit.record({
      actorUserId,
      action: 'subscription.resume',
      entityType: 'subscription',
      entityId: subscription.id,
    });
    return this.status(subscriber);
  }

  async invoices(subscriber: Subscriber): Promise<InvoiceDto[]> {
    const subscription = await this.find(subscriber);
    if (!subscription) return [];
    const invoices = await this.prisma.subscriptionInvoice.findMany({
      where: { subscriptionId: subscription.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const plans = await this.prisma.plan.findMany({
      where: { id: { in: [...new Set(invoices.map((invoice) => invoice.planId))] } },
    });
    const byId = new Map(plans.map((plan) => [plan.id, plan]));
    return invoices.map((invoice) => this.toInvoiceDto(invoice, byId.get(invoice.planId)!));
  }

  /** Status for vet and clinic subscribers (households use SubscriptionsService.getStatus). */
  async status(subscriber: Subscriber): Promise<SubscriberStatusDto> {
    const subscription = await this.find(subscriber);
    if (!subscription)
      return {
        status: null,
        hasAccess: false,
        plan: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
      };
    const now = new Date();
    const paidThrough = subscription.currentPeriodEnd && subscription.currentPeriodEnd > now;
    const inGrace =
      subscription.status === SubscriptionStatus.PAST_DUE &&
      subscription.graceEndsAt &&
      subscription.graceEndsAt > now;
    const hasAccess =
      subscription.status === SubscriptionStatus.TRIALING ||
      ((subscription.status === SubscriptionStatus.ACTIVE ||
        subscription.status === SubscriptionStatus.CANCELED) &&
        !!paidThrough) ||
      !!inGrace;
    return {
      status: subscription.status,
      hasAccess,
      plan: subscription.plan ? toPlanDto(subscription.plan) : null,
      currentPeriodEnd: subscription.currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    };
  }

  async runLifecycle(now: Date): Promise<{ pastDue: number; expired: number; reminders: number }> {
    const result = await this.subscriptions.applyLifecycle(now);
    const dueSoon = await this.prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: {
          gt: now,
          lte: new Date(now.getTime() + RENEWAL_REMINDER_DAYS * DAY_MS),
        },
      },
      include: { plan: true },
    });
    let reminders = 0;
    for (const subscription of dueSoon) {
      const userIds = await this.subscriberUserIds(subscription);
      const days = Math.max(
        1,
        Math.ceil((subscription.currentPeriodEnd!.getTime() - now.getTime()) / DAY_MS),
      );
      reminders += await this.notifications.notifyTemplate(
        userIds,
        'subscriptionUpdate',
        {
          title: `Renew ${subscription.plan?.name ?? 'your plan'} ⭐`,
          body: `Your plan ends in ${days} day(s). Renew now to keep every feature without a break.`,
        },
        {
          data: { subscriptionId: subscription.id },
          dedupeKey: `renewal-reminder:${subscription.id}:${subscription.currentPeriodEnd!.toISOString()}`,
        },
      );
    }
    return { ...result, reminders };
  }

  /** Payment settled: activate or extend, mark the invoice paid, redeem the coupon, post to the ledger. */
  private async activate(payment: Payment, tx: Tx): Promise<void> {
    const invoice = await tx.subscriptionInvoice.findUniqueOrThrow({
      where: { id: payment.referenceId },
    });
    if (invoice.paidAt) return;
    const [subscription, plan] = await Promise.all([
      tx.subscription.findUniqueOrThrow({ where: { id: invoice.subscriptionId } }),
      tx.plan.findUniqueOrThrow({ where: { id: invoice.planId } }),
    ]);
    const now = new Date();
    const extendsCurrent =
      subscription.planId === plan.id &&
      (subscription.status === SubscriptionStatus.ACTIVE ||
        subscription.status === SubscriptionStatus.CANCELED) &&
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd > now;
    const periodStart = extendsCurrent ? subscription.currentPeriodEnd! : now;
    const periodEnd = addInterval(periodStart, plan.interval);

    await tx.subscription.update({
      where: { id: subscription.id },
      data: {
        status: SubscriptionStatus.ACTIVE,
        planId: plan.id,
        currentPeriodStart: extendsCurrent ? subscription.currentPeriodStart : now,
        currentPeriodEnd: periodEnd,
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        canceledAt: null,
        autoRenew: true,
      },
    });
    await tx.subscriptionInvoice.update({
      where: { id: invoice.id },
      data: { paidAt: now, periodStart, periodEnd },
    });
    if (invoice.couponCode && invoice.discountMinor > 0) {
      await this.coupons.redeem(
        tx,
        invoice.couponCode,
        payment.userId,
        'subscription_invoice',
        invoice.id,
        invoice.discountMinor,
      );
    }
    await this.ledger.post(
      {
        kind: 'subscription',
        referenceType: 'payment',
        referenceId: payment.id,
        idempotencyKey: captureKey(payment.id),
        memo: plan.code,
        lines: [
          { account: LedgerAccounts.cash(payment.provider), debitMinor: payment.amountMinor },
          { account: LedgerAccounts.discounts, debitMinor: invoice.discountMinor },
          { account: LedgerAccounts.subscriptions, creditMinor: invoice.amountMinor },
        ],
      },
      tx,
    );

    // Notify after commit-ish (failures here must not roll back the activation).
    setImmediate(() => {
      void this.subscriberUserIds(subscription)
        .then((userIds) =>
          this.notifications.notifyTemplate(
            userIds,
            'subscriptionUpdate',
            {
              title: `${plan.name} is active ⭐`,
              body: `Thanks! Your plan is active until ${periodEnd.toISOString().slice(0, 10)} (${formatTaka(payment.amountMinor)} paid).`,
            },
            {
              data: { subscriptionId: subscription.id },
              dedupeKey: `subscription-active:${invoice.id}`,
            },
          ),
        )
        .catch((error: Error) => this.logger.warn(`Activation notice failed: ${error.message}`));
    });
  }

  private async subscriberUserIds(subscription: Subscription): Promise<string[]> {
    if (subscription.workspaceId) {
      const owner = await this.prisma.workspace.findUnique({
        where: { id: subscription.workspaceId },
        select: { ownerUserId: true },
      });
      return owner ? [owner.ownerUserId] : [];
    }
    if (subscription.vetProfileId) {
      const vet = await this.prisma.vetProfile.findUnique({
        where: { id: subscription.vetProfileId },
        select: { userId: true },
      });
      return vet ? [vet.userId] : [];
    }
    if (subscription.clinicId) {
      const clinic = await this.prisma.clinic.findUnique({
        where: { id: subscription.clinicId },
        select: { ownerUserId: true },
      });
      return clinic ? [clinic.ownerUserId] : [];
    }
    return [];
  }

  private find(subscriber: Subscriber) {
    return this.prisma.subscription.findFirst({
      where: subscriber,
      include: { plan: true },
    });
  }

  private async ensureSubscription(subscriber: Subscriber): Promise<Subscription> {
    const existing = await this.prisma.subscription.findFirst({
      where: subscriber,
    });
    if (existing) return existing;
    return this.prisma.subscription.create({
      data: { ...subscriber, status: SubscriptionStatus.EXPIRED },
    });
  }

  private toInvoiceDto(invoice: SubscriptionInvoice, plan: Plan): InvoiceDto {
    return {
      id: invoice.id,
      plan: toPlanDto(plan),
      amountMinor: invoice.amountMinor,
      discountMinor: invoice.discountMinor,
      totalMinor: invoice.amountMinor - invoice.discountMinor,
      currency: invoice.currency,
      couponCode: invoice.couponCode,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
      paidAt: invoice.paidAt,
      paymentId: invoice.paymentId,
      createdAt: invoice.createdAt,
    };
  }
}
