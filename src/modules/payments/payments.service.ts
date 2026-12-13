import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type Payment,
  PaymentProvider,
  type PaymentPurpose,
  PaymentStatus,
  Prisma,
  type Refund,
  RefundStatus,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { AppException } from '../../common/exceptions/app.exception';
import { badRequest, conflict, notFound, unavailable } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  type PaymentDto,
  type PaymentListQueryDto,
  type PaymentMethodDto,
  type RefundDto,
} from './dto/payment.dto';
import {
  GatewayError,
  PAYMENT_GATEWAYS,
  type PaymentGateway,
  type VerifyResult,
} from './gateways/payment-gateway';
import { LedgerService } from './ledger.service';
import { captureKey, PaymentHooks } from './payment-hooks';

const PROVIDER_LABELS: Record<PaymentProvider, string> = {
  [PaymentProvider.BKASH]: 'bKash',
  [PaymentProvider.NAGAD]: 'Nagad',
  [PaymentProvider.SSLCOMMERZ]: 'Card / other (SSLCommerz)',
  [PaymentProvider.CASH_ON_DELIVERY]: 'Cash on delivery',
  [PaymentProvider.MOCK]: 'Test payment (sandbox)',
};

const EXPIRE_JOB = 'payments.expire-pending';
const PENDING_TTL_MS = 45 * 60_000;

export interface StartPaymentInput {
  userId: string;
  purpose: PaymentPurpose;
  referenceId: string;
  amountMinor: number;
  provider: PaymentProvider;
  /** Same key → same payment (double taps, retries). */
  idempotencyKey: string;
  description: string;
}

export const formatTaka = (minor: number): string =>
  `৳${(minor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/**
 * Payments (KAN-129): hosted checkout with bKash, Nagad, SSLCommerz (and a sandbox), server-side
 * verification of every callback, idempotent settlement, refunds and ledger postings.
 */
@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly gateways: Map<PaymentProvider, PaymentGateway>;
  private readonly publicBaseUrl: string;
  private readonly returnUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly hooks: PaymentHooks,
    private readonly notifications: NotificationsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly queue: QueueService,
    @Inject(PAYMENT_GATEWAYS) gateways: PaymentGateway[],
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.gateways = new Map(gateways.map((gateway) => [gateway.provider, gateway]));
    this.publicBaseUrl = config.get('PUBLIC_BASE_URL', { infer: true }).replace(/\/$/, '');
    this.returnUrl = config.get('PAYMENT_RETURN_URL', { infer: true });
  }

  onModuleInit(): void {
    this.queue.register(EXPIRE_JOB, () => this.expirePending(new Date()), { everyMs: 5 * 60_000 });
  }

  methods(purpose: PaymentPurpose): PaymentMethodDto[] {
    const methods: PaymentMethodDto[] = [];
    for (const gateway of this.gateways.values()) {
      if (!gateway.isConfigured()) continue;
      methods.push({
        provider: gateway.provider,
        label: PROVIDER_LABELS[gateway.provider],
        offline: false,
        sandbox: gateway.provider === PaymentProvider.MOCK,
      });
    }
    if (purpose === 'ORDER') {
      methods.push({
        provider: PaymentProvider.CASH_ON_DELIVERY,
        label: PROVIDER_LABELS.CASH_ON_DELIVERY,
        offline: true,
        sandbox: false,
      });
    }
    return methods;
  }

  /** Creates (or returns the existing) payment and its hosted checkout URL. */
  async start(input: StartPaymentInput): Promise<Payment> {
    const existing = await this.prisma.payment.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      if (
        existing.referenceId !== input.referenceId ||
        existing.amountMinor !== input.amountMinor
      ) {
        throw conflict(
          'IDEMPOTENCY_KEY_REUSED',
          'This idempotency key was used for a different payment',
        );
      }
      return existing;
    }
    if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0)
      throw badRequest('INVALID_AMOUNT', 'Invalid amount');

    const gateway = this.gateways.get(input.provider);
    if (input.provider !== PaymentProvider.CASH_ON_DELIVERY && !gateway?.isConfigured()) {
      throw unavailable(
        'PAYMENT_METHOD_UNAVAILABLE',
        `${PROVIDER_LABELS[input.provider]} is not available right now`,
      );
    }

    let payment: Payment;
    try {
      payment = await this.prisma.payment.create({
        data: {
          userId: input.userId,
          purpose: input.purpose,
          referenceId: input.referenceId,
          provider: input.provider,
          amountMinor: input.amountMinor,
          idempotencyKey: input.idempotencyKey,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.prisma.payment.findUniqueOrThrow({
          where: { idempotencyKey: input.idempotencyKey },
        });
      }
      throw error;
    }

    // Fully discounted: nothing to collect.
    if (input.amountMinor === 0) {
      await this.settle(payment, {
        status: 'SUCCEEDED',
        providerTrxId: 'FREE',
        paidMinor: 0,
        raw: { free: true },
      });
      return this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    }
    if (input.provider === PaymentProvider.CASH_ON_DELIVERY) return payment;

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: input.userId },
      select: { displayName: true, username: true, phone: true, email: true },
    });
    try {
      const checkout = await gateway!.createCheckout({
        payment,
        description: input.description,
        customer: { name: user.displayName ?? user.username, phone: user.phone, email: user.email },
        callbackUrl: `${this.publicBaseUrl}/api/v1/payments/callback/${input.provider.toLowerCase()}/${payment.id}`,
      });
      return await this.prisma.payment.update({
        where: { id: payment.id },
        data: { providerRef: checkout.providerRef, checkoutUrl: checkout.checkoutUrl },
      });
    } catch (error) {
      const reason =
        error instanceof GatewayError ? error.message : 'Could not reach the payment provider';
      this.logger.error(
        `Checkout creation failed for payment ${payment.id}: ${(error as Error).message}`,
      );
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.FAILED, failureReason: reason.slice(0, 500) },
      });
      await this.hooks.get(payment.purpose)?.onFailed(payment);
      throw new AppException(
        HttpStatus.BAD_GATEWAY,
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider is not responding. Please try again or choose another method.',
      );
    }
  }

  /** Provider redirect/IPN: records the event, verifies server-to-server and settles. */
  async handleCallback(
    provider: PaymentProvider,
    paymentId: string,
    params: Record<string, string>,
  ): Promise<Payment> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.provider !== provider)
      throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');

    const eventKey =
      `${provider}:${paymentId}:${params.status ?? params.outcome ?? 'callback'}:${params.val_id ?? params.trxID ?? params.payment_ref_id ?? ''}`.slice(
        0,
        200,
      );
    await this.prisma.paymentEvent
      .create({
        data: {
          paymentId,
          provider,
          eventKey,
          verified: false,
          payload: params,
        },
      })
      .catch(() => undefined); // duplicate delivery: still re-verify below (idempotent)

    if (payment.status !== PaymentStatus.PENDING) return payment;
    const result = await this.gateways.get(provider)!.verify(payment, params);
    await this.prisma.paymentEvent.updateMany({
      where: { eventKey },
      data: { verified: result.status !== 'PENDING' },
    });
    await this.settle(payment, result);
    return this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  }

  /** Client "I'm back from the checkout" poll: re-verifies a pending payment with the provider. */
  async refresh(userId: string, paymentId: string): Promise<PaymentDto> {
    const payment = await this.ownPayment(userId, paymentId);
    if (
      payment.status === PaymentStatus.PENDING &&
      payment.provider !== PaymentProvider.CASH_ON_DELIVERY &&
      payment.providerRef
    ) {
      const gateway = this.gateways.get(payment.provider);
      if (gateway?.isConfigured() && payment.provider !== PaymentProvider.MOCK) {
        try {
          await this.settle(payment, await gateway.verify(payment, {}));
        } catch (error) {
          this.logger.warn(`Verify failed for ${payment.id}: ${(error as Error).message}`);
        }
      }
    }
    return this.toDto(await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }));
  }

  /** Cash on delivery collected (called by the shop when the courier confirms delivery). */
  async markCashCollected(paymentId: string): Promise<void> {
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    if (payment.provider !== PaymentProvider.CASH_ON_DELIVERY) return;
    await this.settle(payment, {
      status: 'SUCCEEDED',
      providerTrxId: 'COD',
      paidMinor: payment.amountMinor,
      raw: { cod: true },
    });
  }

  async cancelPending(paymentId: string, reason: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.status !== PaymentStatus.PENDING) return;
    await this.settle(payment, { status: 'CANCELED', reason, raw: { reason } }, false);
  }

  returnRedirect(payment: Payment): string {
    const query = new URLSearchParams({
      paymentId: payment.id,
      status: payment.status,
      purpose: payment.purpose,
      referenceId: payment.referenceId,
    });
    return `${this.returnUrl}${this.returnUrl.includes('?') ? '&' : '?'}${query.toString()}`;
  }

  async list(userId: string, query: PaymentListQueryDto): Promise<PaymentDto[]> {
    const payments = await this.prisma.payment.findMany({
      where: { userId, purpose: query.purpose, status: query.status },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 30,
      skip: query.offset ?? 0,
    });
    return payments.map((payment) => this.toDto(payment));
  }

  async get(userId: string, paymentId: string): Promise<PaymentDto> {
    return this.toDto(await this.ownPayment(userId, paymentId));
  }

  async getForMock(paymentId: string): Promise<Payment> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.provider !== PaymentProvider.MOCK)
      throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
    return payment;
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  async adminList(
    query: PaymentListQueryDto & { userId?: string; provider?: PaymentProvider },
  ): Promise<PaymentDto[]> {
    const payments = await this.prisma.payment.findMany({
      where: {
        userId: query.userId,
        purpose: query.purpose,
        status: query.status,
        provider: query.provider,
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 50,
      skip: query.offset ?? 0,
    });
    return payments.map((payment) => this.toDto(payment));
  }

  async adminGet(paymentId: string): Promise<PaymentDto & { refunds: RefundDto[] }> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { refunds: { orderBy: { createdAt: 'desc' } } },
    });
    if (!payment) throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
    return {
      ...this.toDto(payment),
      refunds: payment.refunds.map((refund) => this.toRefundDto(refund)),
    };
  }

  /** Refunds (full or partial) through the provider; the ledger reverses the capture proportionally. */
  async refund(
    paymentId: string,
    amountMinor: number | undefined,
    reason: string,
    actorUserId: string | null,
  ): Promise<RefundDto> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
    if (
      payment.status !== PaymentStatus.SUCCEEDED &&
      payment.status !== PaymentStatus.PARTIALLY_REFUNDED
    ) {
      throw badRequest('PAYMENT_NOT_REFUNDABLE', 'Only successful payments can be refunded');
    }
    const pending = await this.prisma.refund.aggregate({
      where: { paymentId, status: RefundStatus.PENDING },
      _sum: { amountMinor: true },
    });
    const refundable =
      payment.amountMinor - payment.refundedMinor - (pending._sum.amountMinor ?? 0);
    const amount = amountMinor ?? refundable;
    if (amount <= 0 || amount > refundable) {
      throw badRequest(
        'INVALID_REFUND_AMOUNT',
        `At most ${formatTaka(refundable)} can be refunded`,
      );
    }

    const refund = await this.prisma.refund.create({
      data: { paymentId, amountMinor: amount, reason, requestedByUserId: actorUserId },
    });
    await this.audit.record({
      actorUserId,
      action: 'payment.refund.request',
      entityType: 'payment',
      entityId: paymentId,
      data: { refundId: refund.id, amount },
    });

    if (payment.provider === PaymentProvider.CASH_ON_DELIVERY) {
      // Cash refunds are paid out by ops; tracked as pending until marked done.
      return this.toRefundDto(refund);
    }
    try {
      const result = await this.gateways
        .get(payment.provider)!
        .refund(payment, amount, refund.id, reason);
      if (result.status === 'SUCCEEDED')
        return this.toRefundDto(
          await this.completeRefund(refund.id, result.providerRef ?? undefined, actorUserId),
        );
      if (result.status === 'PENDING') {
        return this.toRefundDto(
          await this.prisma.refund.update({
            where: { id: refund.id },
            data: { providerRef: result.providerRef },
          }),
        );
      }
      await this.prisma.refund.update({
        where: { id: refund.id },
        data: { status: RefundStatus.FAILED },
      });
      throw badRequest('REFUND_FAILED', result.reason ?? 'The provider rejected the refund');
    } catch (error) {
      if (error instanceof AppException) throw error;
      await this.prisma.refund.update({
        where: { id: refund.id },
        data: { status: RefundStatus.FAILED },
      });
      throw new AppException(
        HttpStatus.BAD_GATEWAY,
        'PAYMENT_PROVIDER_ERROR',
        `Refund failed: ${(error as Error).message}`,
      );
    }
  }

  /** Marks a pending refund done (provider confirmed, or processed manually by finance). */
  async completeRefund(
    refundId: string,
    providerRef: string | undefined,
    actorUserId: string | null,
  ): Promise<Refund> {
    const done = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refund.updateMany({
        where: { id: refundId, status: RefundStatus.PENDING },
        data: { status: RefundStatus.SUCCEEDED, providerRef },
      });
      const refund = await tx.refund.findUnique({ where: { id: refundId } });
      if (!refund) throw notFound('REFUND_NOT_FOUND', 'Refund not found');
      if (claimed.count === 0) return { refund, payment: null };
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });
      const refundedMinor = payment.refundedMinor + refund.amountMinor;
      const updated = await tx.payment.update({
        where: { id: payment.id },
        data: {
          refundedMinor,
          status:
            refundedMinor >= payment.amountMinor
              ? PaymentStatus.REFUNDED
              : PaymentStatus.PARTIALLY_REFUNDED,
        },
      });
      if (payment.amountMinor > 0) {
        await this.ledger.reverse(
          captureKey(payment.id),
          refund.amountMinor / payment.amountMinor,
          {
            kind: 'refund',
            referenceType: 'refund',
            referenceId: refund.id,
            idempotencyKey: `refund:${refund.id}`,
            memo: refund.reason ?? undefined,
          },
          tx,
        );
      }
      await this.hooks.get(payment.purpose)?.onRefunded?.(updated, refund, tx);
      return { refund, payment: updated };
    });
    if (done.payment) {
      await this.audit.record({
        actorUserId,
        action: 'payment.refund.complete',
        entityType: 'payment',
        entityId: done.payment.id,
        data: { refundId },
      });
      await this.notifyUser(done.payment, `refunded (${formatTaka(done.refund.amountMinor)})`);
    }
    return done.refund;
  }

  async expirePending(now: Date): Promise<number> {
    const stale = await this.prisma.payment.findMany({
      where: {
        status: PaymentStatus.PENDING,
        provider: { not: PaymentProvider.CASH_ON_DELIVERY },
        createdAt: { lt: new Date(now.getTime() - PENDING_TTL_MS) },
      },
      take: 200,
    });
    for (const payment of stale) {
      let result: VerifyResult = { status: 'CANCELED', reason: 'Payment window expired', raw: {} };
      const gateway = this.gateways.get(payment.provider);
      if (
        gateway?.isConfigured() &&
        payment.providerRef &&
        payment.provider !== PaymentProvider.MOCK
      ) {
        try {
          const verified = await gateway.verify(payment, {});
          if (verified.status !== 'PENDING') result = verified;
        } catch {
          // keep the expiry result
        }
      }
      await this.settle(payment, result);
    }
    return stale.length;
  }

  private async settle(payment: Payment, result: VerifyResult, notify = true): Promise<void> {
    if (result.status === 'PENDING') return;
    const handler = this.hooks.get(payment.purpose);

    if (result.status === 'SUCCEEDED') {
      if (
        result.paidMinor !== null &&
        result.paidMinor !== undefined &&
        result.paidMinor !== payment.amountMinor
      ) {
        this.logger.error(
          `Amount mismatch on payment ${payment.id}: expected ${payment.amountMinor}, provider says ${result.paidMinor}`,
        );
        result = { status: 'FAILED', reason: 'Paid amount does not match', raw: result.raw };
      } else {
        const settled = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.payment.updateMany({
            where: { id: payment.id, status: PaymentStatus.PENDING },
            data: {
              status: PaymentStatus.SUCCEEDED,
              providerTrxId: result.providerTrxId ?? null,
              succeededAt: new Date(),
              checkoutUrl: null,
            },
          });
          if (claimed.count === 0) return null;
          const fresh = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
          if (handler) {
            await handler.onSucceeded(fresh, tx);
          } else {
            this.logger.error(`No payment handler registered for ${payment.purpose}`);
          }
          return fresh;
        });
        if (settled && notify) {
          await this.notifyUser(settled, 'successful');
          await this.sendReceipt(settled);
        }
        return;
      }
    }

    const claimed = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: PaymentStatus.PENDING },
      data: {
        status: result.status === 'CANCELED' ? PaymentStatus.CANCELED : PaymentStatus.FAILED,
        failureReason: result.reason?.slice(0, 500) ?? null,
        checkoutUrl: null,
      },
    });
    if (claimed.count === 0) return;
    await handler?.onFailed(payment);
    if (notify && result.status === 'FAILED') await this.notifyUser(payment, 'failed');
  }

  private async notifyUser(payment: Payment, status: string): Promise<void> {
    try {
      const item =
        (await this.hooks.get(payment.purpose)?.describe(payment)) ?? payment.purpose.toLowerCase();
      await this.notifications.notifyTemplate(
        [payment.userId],
        'paymentUpdate',
        { status, amount: formatTaka(payment.amountMinor), item },
        {
          data: {
            paymentId: payment.id,
            purpose: payment.purpose,
            referenceId: payment.referenceId,
          },
          dedupeKey: `payment:${payment.id}:${status}`,
        },
      );
    } catch (error) {
      this.logger.warn(
        `Payment notification failed for ${payment.id}: ${(error as Error).message}`,
      );
    }
  }

  private async sendReceipt(payment: Payment): Promise<void> {
    if (payment.amountMinor === 0) return;
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: payment.userId },
        select: { email: true, language: true },
      });
      if (!user?.email) return;
      const item =
        (await this.hooks.get(payment.purpose)?.describe(payment)) ?? payment.purpose.toLowerCase();
      await this.messaging.sendEmail(user.email, 'receipt', user.language, {
        amount: formatTaka(payment.amountMinor),
        item,
        reference: payment.providerTrxId ?? payment.id.slice(0, 8).toUpperCase(),
        method: PROVIDER_LABELS[payment.provider],
        date: (payment.succeededAt ?? new Date()).toISOString().slice(0, 10),
      });
    } catch (error) {
      this.logger.warn(`Receipt email failed for ${payment.id}: ${(error as Error).message}`);
    }
  }

  private async ownPayment(userId: string, paymentId: string): Promise<Payment> {
    const payment = await this.prisma.payment.findFirst({ where: { id: paymentId, userId } });
    if (!payment) throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
    return payment;
  }

  toDto(payment: Payment): PaymentDto {
    return {
      id: payment.id,
      purpose: payment.purpose,
      referenceId: payment.referenceId,
      provider: payment.provider,
      status: payment.status,
      amountMinor: payment.amountMinor,
      refundedMinor: payment.refundedMinor,
      currency: payment.currency,
      checkoutUrl: payment.status === PaymentStatus.PENDING ? payment.checkoutUrl : null,
      providerTrxId: payment.providerTrxId,
      failureReason: payment.failureReason,
      succeededAt: payment.succeededAt,
      createdAt: payment.createdAt,
    };
  }

  private toRefundDto(refund: Refund): RefundDto {
    return {
      id: refund.id,
      paymentId: refund.paymentId,
      amountMinor: refund.amountMinor,
      reason: refund.reason,
      status: refund.status,
      providerRef: refund.providerRef,
      createdAt: refund.createdAt,
    };
  }
}
