import { randomInt } from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  type Address,
  CouponAppliesTo,
  CouponScope,
  type Order,
  OrderStatus,
  type Payment,
  PaymentProvider,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  type Refund,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { badRequest, conflict } from '../../common/exceptions/errors';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { type PaymentDto } from '../payments/dto/payment.dto';
import {
  commissionOf,
  LedgerAccounts,
  type LedgerLine,
  LedgerService,
} from '../payments/ledger.service';
import { captureKey, PaymentHooks, type Tx } from '../payments/payment-hooks';
import { formatTaka, PaymentsService } from '../payments/payments.service';
import { CouponsService } from '../promotions/coupons.service';
import { CartService, type ResolvedLine } from './cart.service';
import { CatalogService } from './catalog.service';
import {
  type CheckoutDto,
  type CheckoutQuoteDto,
  type CheckoutQuoteQueryDto,
  type CheckoutResultDto,
} from './dto/order.dto';
import { OrdersService } from './orders.service';
import { SellersService } from './sellers.service';

const RESERVATION_MINUTES = 30;
const RESERVATION_JOB = 'shop.expire-reservations';
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** COD is offered up to this order total. */
const COD_MAX_MINOR = 1_000_000;
// A double-tapped checkout waits up to 5 s for the first request to start its payment.
const REPLAY_ATTEMPTS = 25;
const REPLAY_WAIT_MS = 200;

interface SellerPlan {
  sellerId: string;
  sellerName: string;
  lines: ResolvedLine[];
  subtotalMinor: number;
  deliveryFeeMinor: number;
  discountMinor: number;
  commissionMinor: number;
  sellerFunded: boolean;
}

interface Plan {
  sellers: SellerPlan[];
  couponCode: string | null;
  couponError: string | null;
  totalMinor: number;
}

/** Ledger lines a single order contributes to its payment's capture. */
export function orderCaptureLines(
  order: Pick<
    Order,
    | 'sellerId'
    | 'subtotalMinor'
    | 'deliveryFeeMinor'
    | 'discountMinor'
    | 'commissionMinor'
    | 'totalMinor'
  >,
  provider: PaymentProvider,
  sellerFunded: boolean,
): LedgerLine[] {
  const sellerDiscount = sellerFunded ? order.discountMinor : 0;
  return [
    { account: LedgerAccounts.cash(provider), debitMinor: order.totalMinor },
    { account: LedgerAccounts.discounts, debitMinor: sellerFunded ? 0 : order.discountMinor },
    {
      account: LedgerAccounts.sellerPayable(order.sellerId),
      creditMinor: order.subtotalMinor - sellerDiscount - order.commissionMinor,
    },
    { account: LedgerAccounts.commission, creditMinor: order.commissionMinor },
    { account: LedgerAccounts.delivery, creditMinor: order.deliveryFeeMinor },
  ];
}

/** Splits `total` across weights (largest remainder), so parts always add up exactly. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const parts = raw.map(Math.floor);
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);
  for (const { index } of order) {
    if (rest <= 0) break;
    parts[index] += 1;
    rest -= 1;
  }
  return parts;
}

/**
 * Checkout (KAN-128): the cart is split into one order per seller, paid with one payment.
 * Online payments reserve stock for 30 minutes; cash on delivery takes stock immediately and is
 * collected per order when the courier delivers.
 */
@Injectable()
export class CheckoutService implements OnModuleInit {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cart: CartService,
    private readonly sellers: SellersService,
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
    private readonly coupons: CouponsService,
    private readonly payments: PaymentsService,
    private readonly hooks: PaymentHooks,
    private readonly ledger: LedgerService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(PaymentPurpose.ORDER, {
      describe: async (payment) => {
        const group = await this.prisma.checkoutGroup.findUnique({
          where: { id: payment.referenceId },
          include: { orders: { select: { number: true } } },
        });
        if (group)
          return `Pawly Shop order ${group.orders.map((order) => order.number).join(', ')}`;
        const order = await this.prisma.order.findUnique({
          where: { id: payment.referenceId },
          select: { number: true },
        });
        return order ? `Pawly Shop order ${order.number}` : 'Pawly Shop order';
      },
      onSucceeded: (payment, tx) => this.onPaid(payment, tx),
      onFailed: (payment) => this.onPaymentFailed(payment),
      onRefunded: (payment, refund, tx) => this.onRefunded(payment, refund, tx),
    });
    this.queue.register(RESERVATION_JOB, () => this.expireReservations(new Date()), {
      everyMs: 5 * 60_000,
    });
  }

  // ─── Quote & place ───────────────────────────────────────────────────────

  async quote(userId: string, query: CheckoutQuoteQueryDto): Promise<CheckoutQuoteDto> {
    const address = query.addressId ? await this.cart.address(userId, query.addressId) : null;
    const plan = await this.plan(
      userId,
      await this.cart.lines(userId),
      address,
      query.couponCode,
      false,
    );
    return this.quoteDto(plan);
  }

  async checkout(userId: string, dto: CheckoutDto): Promise<CheckoutResultDto> {
    const replay = await this.prisma.checkoutGroup.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
    });
    if (replay) {
      if (replay.userId !== userId)
        throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used');
      return this.replay(replay.id);
    }
    const isCod = dto.provider === PaymentProvider.CASH_ON_DELIVERY;
    const address = await this.cart.address(userId, dto.addressId);
    const lines = await this.cart.lines(userId);
    if (lines.length === 0 || lines.some((line) => line.problem)) {
      // A parallel request with the same key (double tap) may have just emptied the cart or
      // reserved its stock: answer with that order rather than a misleading cart error.
      const late = await this.prisma.checkoutGroup.findUnique({
        where: { idempotencyKey: dto.idempotencyKey },
      });
      if (late?.userId === userId) return this.replay(late.id);
    }
    if (lines.length === 0) throw badRequest('CART_EMPTY', 'Your cart is empty');
    const problem = lines.find((line) => line.problem);
    if (problem)
      throw badRequest(
        'CART_HAS_PROBLEMS',
        `${problem.productName} (${problem.variantName}): ${problem.problem}`,
      );
    const plan = await this.plan(userId, lines, address, dto.couponCode, true);
    if (isCod && plan.totalMinor > COD_MAX_MINOR)
      throw badRequest(
        'COD_UNAVAILABLE',
        `Cash on delivery is available for orders up to ${formatTaka(COD_MAX_MINOR)}`,
      );

    const shippingAddress = this.cart.addressDto(address) as unknown as Prisma.InputJsonValue;
    const reservationExpiresAt = isCod ? null : new Date(Date.now() + RESERVATION_MINUTES * 60_000);

    let groupId: string;
    let orderIds: string[] = [];
    try {
      ({ groupId, orderIds } = await this.prisma.$transaction(async (tx) => {
        // Reserve (online) or take (COD) stock; the conditional update fails if someone got there first.
        // Rows are locked in variant-id order so concurrent checkouts and releases can't deadlock.
        for (const line of [...lines].sort((a, b) => byId(a.variantId, b.variantId))) {
          const updated = isCod
            ? await tx.$executeRaw`UPDATE product_variants SET stock = stock - ${line.quantity}, updated_at = now() WHERE id = ${line.variantId}::uuid AND stock - reserved >= ${line.quantity}`
            : await tx.$executeRaw`UPDATE product_variants SET reserved = reserved + ${line.quantity}, updated_at = now() WHERE id = ${line.variantId}::uuid AND stock - reserved >= ${line.quantity}`;
          if (updated === 0)
            throw badRequest(
              'INSUFFICIENT_STOCK',
              `${line.productName} (${line.variantName}) just sold out`,
            );
        }
        const group = await tx.checkoutGroup.create({
          data: {
            userId,
            totalMinor: plan.totalMinor,
            paymentMethod: dto.provider,
            couponCode: plan.couponCode,
            idempotencyKey: dto.idempotencyKey,
            reservationExpiresAt,
          },
        });
        const ids: string[] = [];
        for (const seller of plan.sellers) {
          const order = await tx.order.create({
            data: {
              number: await this.newNumber(tx),
              checkoutGroupId: group.id,
              userId,
              sellerId: seller.sellerId,
              status: OrderStatus.PLACED,
              isCashOnDelivery: isCod,
              subtotalMinor: seller.subtotalMinor,
              deliveryFeeMinor: seller.deliveryFeeMinor,
              discountMinor: seller.discountMinor,
              totalMinor: seller.subtotalMinor + seller.deliveryFeeMinor - seller.discountMinor,
              commissionMinor: seller.commissionMinor,
              shippingAddress,
              note: dto.note,
              items: {
                create: seller.lines.map((line) => ({
                  productId: line.productId,
                  variantId: line.variantId,
                  productName: line.productName,
                  variantName: line.variantName,
                  imageUrl: line.imageUrl,
                  unitPriceMinor: line.unitPriceMinor,
                  quantity: line.quantity,
                  lineTotalMinor: line.lineTotalMinor,
                })),
              },
              events: {
                create: {
                  status: OrderStatus.PLACED,
                  actorUserId: userId,
                  note: isCod ? 'Cash on delivery' : 'Awaiting payment',
                },
              },
            },
          });
          ids.push(order.id);
        }
        if (isCod) {
          if (plan.couponCode) {
            const discount = plan.sellers.reduce((sum, seller) => sum + seller.discountMinor, 0);
            if (discount > 0)
              await this.coupons.redeem(
                tx,
                plan.couponCode,
                userId,
                'checkout',
                group.id,
                discount,
              );
          }
          await tx.cartItem.deleteMany({
            where: { cart: { userId }, variantId: { in: lines.map((line) => line.variantId) } },
          });
          for (const line of lines) {
            await tx.product.update({
              where: { id: line.productId },
              data: { soldCount: { increment: line.quantity } },
            });
          }
        }
        return { groupId: group.id, orderIds: ids };
      }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.checkoutGroup.findUnique({
          where: { idempotencyKey: dto.idempotencyKey },
        });
        if (existing) return this.replay(existing.id);
      }
      throw error;
    }

    if (isCod) {
      // One pending COD payment per order: each is collected when that parcel is delivered.
      const orders = await this.prisma.order.findMany({ where: { id: { in: orderIds } } });
      for (const order of orders) {
        await this.payments.start({
          userId,
          purpose: PaymentPurpose.ORDER,
          referenceId: order.id,
          amountMinor: order.totalMinor,
          provider: PaymentProvider.CASH_ON_DELIVERY,
          idempotencyKey: `cod:${order.id}`,
          description: `Pawly Shop order ${order.number}`,
        });
      }
      void this.catalog.checkLowStock(lines.map((line) => line.variantId));
      setImmediate(() => void this.notifyPlaced(orderIds));
    } else {
      try {
        const payment = await this.payments.start({
          userId,
          purpose: PaymentPurpose.ORDER,
          referenceId: groupId,
          amountMinor: plan.totalMinor,
          provider: dto.provider,
          idempotencyKey: `checkout:${groupId}`,
          description: `Pawly Shop order (${orderIds.length} shop${orderIds.length > 1 ? 's' : ''})`,
        });
        await this.prisma.checkoutGroup.update({
          where: { id: groupId },
          data: { paymentId: payment.id },
        });
      } catch (error) {
        await this.releaseGroup(groupId, 'Payment could not be started');
        throw error;
      }
    }
    return this.result(groupId);
  }

  /**
   * Answers a repeated checkout with the original result. A parallel duplicate (double tap) can
   * arrive after the orders commit but before the first request has started the payment, so wait
   * briefly for it; if it is still missing, ask the client to retry instead of returning no payment.
   */
  private async replay(groupId: string): Promise<CheckoutResultDto> {
    for (let attempt = 0; attempt < REPLAY_ATTEMPTS; attempt++) {
      const result = await this.result(groupId);
      if (result.payment) return result;
      if (result.orders.length && result.orders.every((o) => o.status === OrderStatus.CANCELLED))
        throw conflict('CHECKOUT_FAILED', 'This order could not be placed. Please try again.');
      await new Promise((resolve) => setTimeout(resolve, REPLAY_WAIT_MS));
    }
    throw conflict(
      'CHECKOUT_IN_PROGRESS',
      'Your order is still being placed. Check your orders in a moment.',
    );
  }

  private async result(groupId: string): Promise<CheckoutResultDto> {
    const group = await this.prisma.checkoutGroup.findUniqueOrThrow({ where: { id: groupId } });
    const orders = await this.orders.forGroup(groupId, group.userId);
    let payment: Payment | null = group.paymentId
      ? await this.prisma.payment.findUnique({ where: { id: group.paymentId } })
      : null;
    if (!payment && orders[0])
      payment = await this.prisma.payment.findFirst({
        where: { purpose: PaymentPurpose.ORDER, referenceId: { in: [groupId, orders[0].id] } },
      });
    return {
      checkoutGroupId: group.id,
      orders,
      totalMinor: group.totalMinor,
      payment: (payment ? this.payments.toDto(payment) : null) as PaymentDto,
      reservationExpiresAt: group.reservationExpiresAt,
    };
  }

  // ─── Pricing ─────────────────────────────────────────────────────────────

  private async plan(
    userId: string,
    lines: ResolvedLine[],
    address: Address | null,
    couponCode: string | undefined,
    strict: boolean,
  ): Promise<Plan> {
    const delivery = await this.settings.get('delivery');
    const insideDhaka = !address || /dhaka/i.test(`${address.city} ${address.district ?? ''}`);
    const groups = this.cart.groupBySeller(lines);
    const sellerRows = await this.prisma.seller.findMany({
      where: { id: { in: groups.map((g) => g.sellerId) } },
    });
    const sellerById = new Map(sellerRows.map((seller) => [seller.id, seller]));

    const sellers: SellerPlan[] = groups.map((group) => ({
      sellerId: group.sellerId,
      sellerName: group.sellerName,
      lines: lines.filter((line) => line.sellerId === group.sellerId),
      subtotalMinor: group.subtotalMinor,
      deliveryFeeMinor:
        group.subtotalMinor >= delivery.freeOverMinor
          ? 0
          : insideDhaka
            ? delivery.insideDhakaMinor
            : delivery.outsideDhakaMinor,
      discountMinor: 0,
      commissionMinor: 0,
      sellerFunded: false,
    }));

    let appliedCode: string | null = null;
    let couponError: string | null = null;
    if (couponCode && sellers.length > 0) {
      try {
        const coupon = await this.prisma.coupon.findUnique({
          where: { code: couponCode.trim().toUpperCase() },
        });
        if (coupon?.scope === CouponScope.SELLER) {
          const target = sellers.find((seller) => seller.sellerId === coupon.sellerId);
          if (!target)
            throw badRequest(
              'COUPON_INVALID',
              'This coupon is for a shop that is not in your cart',
            );
          const quote = await this.coupons.quote(
            couponCode,
            userId,
            CouponAppliesTo.ORDER,
            target.subtotalMinor,
            target.sellerId,
          );
          target.discountMinor = quote.discountMinor;
          target.sellerFunded = true;
          appliedCode = quote.code;
        } else {
          const subtotal = sellers.reduce((sum, seller) => sum + seller.subtotalMinor, 0);
          const quote = await this.coupons.quote(
            couponCode,
            userId,
            CouponAppliesTo.ORDER,
            subtotal,
          );
          allocate(
            quote.discountMinor,
            sellers.map((seller) => seller.subtotalMinor),
          ).forEach((share, index) => (sellers[index].discountMinor = share));
          appliedCode = quote.code;
        }
      } catch (error) {
        if (strict) throw error;
        couponError = (error as Error).message;
      }
    }

    for (const seller of sellers) {
      const percent = await this.sellers.commissionPercent(
        sellerById.get(seller.sellerId) ?? { commissionPercent: null },
      );
      seller.commissionMinor = commissionOf(
        seller.subtotalMinor - (seller.sellerFunded ? seller.discountMinor : 0),
        percent,
      );
    }
    const totalMinor = sellers.reduce(
      (sum, seller) => sum + seller.subtotalMinor + seller.deliveryFeeMinor - seller.discountMinor,
      0,
    );
    return { sellers, couponCode: appliedCode, couponError, totalMinor };
  }

  private quoteDto(plan: Plan): CheckoutQuoteDto {
    const sum = (pick: (seller: SellerPlan) => number) =>
      plan.sellers.reduce((total, seller) => total + pick(seller), 0);
    return {
      sellers: plan.sellers.map((seller) => ({
        sellerId: seller.sellerId,
        sellerName: seller.sellerName,
        subtotalMinor: seller.subtotalMinor,
        deliveryFeeMinor: seller.deliveryFeeMinor,
        discountMinor: seller.discountMinor,
        totalMinor: seller.subtotalMinor + seller.deliveryFeeMinor - seller.discountMinor,
      })),
      subtotalMinor: sum((s) => s.subtotalMinor),
      deliveryFeeMinor: sum((s) => s.deliveryFeeMinor),
      discountMinor: sum((s) => s.discountMinor),
      totalMinor: plan.totalMinor,
      currency: 'BDT',
      couponCode: plan.couponCode,
      couponError: plan.couponError,
      cashOnDeliveryAvailable: plan.totalMinor > 0 && plan.totalMinor <= COD_MAX_MINOR,
    };
  }

  // ─── Payment hook ────────────────────────────────────────────────────────

  private async onPaid(payment: Payment, tx: Tx): Promise<void> {
    const group = await tx.checkoutGroup.findUnique({
      where: { id: payment.referenceId },
      include: { orders: { include: { items: true } } },
    });
    if (group) return this.onGroupPaid(payment, group, tx);

    // Cash collected for a single COD order.
    const order = await tx.order.findUnique({
      where: { id: payment.referenceId },
      include: { checkoutGroup: true },
    });
    if (!order) return;
    await tx.order.update({ where: { id: order.id }, data: { paidAt: new Date() } });
    await this.ledger.post(
      {
        kind: 'order',
        referenceType: 'payment',
        referenceId: payment.id,
        idempotencyKey: captureKey(payment.id),
        memo: order.number,
        lines: orderCaptureLines(
          order,
          payment.provider,
          await this.sellerFunded(tx, order.checkoutGroup.couponCode),
        ),
      },
      tx,
    );
  }

  private async onGroupPaid(
    payment: Payment,
    group: Prisma.CheckoutGroupGetPayload<{ include: { orders: { include: { items: true } } } }>,
    tx: Tx,
  ): Promise<void> {
    const now = new Date();
    const pending = group.orders.filter((order) => order.status === OrderStatus.PLACED);
    if (pending.length !== group.orders.length) {
      // Paid after the reservation expired (the whole checkout was canceled together): record the
      // money and refund it in full; the customer can order again.
      await this.postGroupCapture(payment, group.orders, group.couponCode, tx);
      setImmediate(() => void this.refundLatePayment(payment.id));
      return;
    }
    for (const order of group.orders) {
      await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.PAID, paidAt: now },
      });
      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          status: OrderStatus.PAID,
          note: `Paid with ${payment.provider}`,
        },
      });
    }
    // Lock variant rows, then product rows, each in id order, so concurrent payments can't deadlock.
    const items = group.orders.flatMap((order) => order.items);
    for (const [variantId, quantity] of sumBy(items, 'variantId')) {
      await tx.productVariant.update({
        where: { id: variantId },
        data: { stock: { decrement: quantity }, reserved: { decrement: quantity } },
      });
    }
    for (const [productId, quantity] of sumBy(items, 'productId')) {
      await tx.product.update({
        where: { id: productId },
        data: { soldCount: { increment: quantity } },
      });
    }
    await tx.checkoutGroup.update({
      where: { id: group.id },
      data: { reservationExpiresAt: null },
    });
    if (group.couponCode) {
      const discount = group.orders.reduce((sum, order) => sum + order.discountMinor, 0);
      if (discount > 0)
        await this.coupons.redeem(
          tx,
          group.couponCode,
          group.userId,
          'checkout',
          group.id,
          discount,
        );
    }
    const variantIds = group.orders.flatMap((order) => order.items.map((item) => item.variantId));
    await tx.cartItem.deleteMany({
      where: { cart: { userId: group.userId }, variantId: { in: variantIds } },
    });
    await this.postGroupCapture(payment, group.orders, group.couponCode, tx);

    const orderIds = group.orders.map((order) => order.id);
    setImmediate(() => {
      void this.notifyPlaced(orderIds);
      void this.catalog.checkLowStock(variantIds);
    });
  }

  private async postGroupCapture(
    payment: Payment,
    orders: Order[],
    couponCode: string | null,
    tx: Tx,
  ): Promise<void> {
    const sellerFunded = await this.sellerFunded(tx, couponCode);
    const lines = orders.flatMap((order) =>
      orderCaptureLines(order, payment.provider, sellerFunded && order.discountMinor > 0),
    );
    // A late payment may differ from the planned total only if amounts were tampered with; settle() already rejects that.
    await this.ledger.post(
      {
        kind: 'order',
        referenceType: 'payment',
        referenceId: payment.id,
        idempotencyKey: captureKey(payment.id),
        memo: orders.map((o) => o.number).join(','),
        lines,
      },
      tx,
    );
  }

  private async sellerFunded(tx: Tx, couponCode: string | null): Promise<boolean> {
    if (!couponCode) return false;
    const coupon = await tx.coupon.findUnique({
      where: { code: couponCode },
      select: { scope: true },
    });
    return coupon?.scope === CouponScope.SELLER;
  }

  private async refundLatePayment(paymentId: string): Promise<void> {
    await this.payments
      .refund(
        paymentId,
        undefined,
        'Paid after the checkout reservation expired; order was not placed',
        null,
      )
      .catch((error: Error) =>
        this.logger.error(`Late-payment refund for ${paymentId} failed: ${error.message}`),
      );
  }

  private async onPaymentFailed(payment: Payment): Promise<void> {
    const group = await this.prisma.checkoutGroup.findUnique({
      where: { id: payment.referenceId },
    });
    if (group) {
      await this.releaseGroup(
        group.id,
        payment.status === PaymentStatus.CANCELED
          ? 'Payment canceled or expired'
          : 'Payment failed',
      );
      return;
    }
    // A COD payment is canceled when its order is canceled; stock is handled by the cancel flow.
  }

  /** Refund allocation: the generic proportional reversal is corrected so only the refunded order's seller is debited. */
  private async onRefunded(payment: Payment, refund: Refund, tx: Tx): Promise<void> {
    const match = /\[order:([0-9a-f-]{36})\]/i.exec(refund.reason ?? '');
    if (!match) return;
    const order = await tx.order.findUnique({
      where: { id: match[1] },
      include: { checkoutGroup: true },
    });
    if (!order || order.totalMinor === 0) return;
    await tx.order.update({
      where: { id: order.id },
      data: { refundedMinor: { increment: refund.amountMinor } },
    });

    const reversal = await tx.ledgerTransaction.findUnique({
      where: { idempotencyKey: `refund:${refund.id}` },
      include: { entries: { include: { account: true } } },
    });
    if (!reversal) return;
    const fraction = refund.amountMinor / order.totalMinor;
    const ideal = new Map<string, number>(); // net debit per account
    for (const line of orderCaptureLines(
      order,
      payment.provider,
      (await this.sellerFunded(tx, order.checkoutGroup.couponCode)) && order.discountMinor > 0,
    )) {
      // A reversal swaps sides.
      const net =
        Math.round((line.creditMinor ?? 0) * fraction) -
        Math.round((line.debitMinor ?? 0) * fraction);
      ideal.set(line.account, (ideal.get(line.account) ?? 0) + net);
    }
    const actual = new Map<string, number>();
    for (const entry of reversal.entries)
      actual.set(
        entry.account.code,
        (actual.get(entry.account.code) ?? 0) + entry.debitMinor - entry.creditMinor,
      );

    const accounts = new Set([...ideal.keys(), ...actual.keys()]);
    const lines: LedgerLine[] = [];
    let balance = 0;
    for (const account of accounts) {
      const diff = (ideal.get(account) ?? 0) - (actual.get(account) ?? 0);
      if (diff === 0) continue;
      balance += diff;
      lines.push(diff > 0 ? { account, debitMinor: diff } : { account, creditMinor: -diff });
    }
    if (lines.length === 0) return;
    if (balance !== 0)
      lines.push(
        balance > 0
          ? { account: LedgerAccounts.commission, creditMinor: balance }
          : { account: LedgerAccounts.commission, debitMinor: -balance },
      );
    await this.ledger.post(
      {
        kind: 'refund-allocation',
        referenceType: 'refund',
        referenceId: refund.id,
        idempotencyKey: `refund:${refund.id}:alloc`,
        memo: order.number,
        lines,
      },
      tx,
    );
  }

  /** Cancels unpaid online orders of a checkout and releases their reserved stock. */
  async releaseGroup(groupId: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: { checkoutGroupId: groupId, status: OrderStatus.PLACED, isCashOnDelivery: false },
        include: { items: true },
      });
      const released: { variantId: string; quantity: number }[] = [];
      for (const order of orders) {
        const claimed = await tx.order.updateMany({
          where: { id: order.id, status: OrderStatus.PLACED },
          data: { status: OrderStatus.CANCELLED, cancelReason: reason },
        });
        if (claimed.count === 0) continue;
        await tx.orderEvent.create({
          data: { orderId: order.id, status: OrderStatus.CANCELLED, note: reason },
        });
        released.push(...order.items);
      }
      // One update per variant, in id order, so this can't deadlock with a checkout or another release.
      for (const [variantId, quantity] of sumBy(released, 'variantId')) {
        await tx.$executeRaw`UPDATE product_variants SET reserved = GREATEST(0, reserved - ${quantity}) WHERE id = ${variantId}::uuid`;
      }
      await tx.checkoutGroup.update({
        where: { id: groupId },
        data: { reservationExpiresAt: null },
      });
    });
  }

  async expireReservations(now: Date): Promise<number> {
    const stale = await this.prisma.checkoutGroup.findMany({
      where: { reservationExpiresAt: { lt: now } },
      take: 200,
    });
    for (const group of stale) {
      if (group.paymentId) {
        await this.payments.cancelPending(group.paymentId, 'Reservation expired');
        // cancelPending triggers onFailed → releaseGroup; make sure it ran even if the payment was already settled.
        const payment = await this.prisma.payment.findUnique({ where: { id: group.paymentId } });
        if (payment?.status === PaymentStatus.PENDING) continue;
      }
      await this.releaseGroup(group.id, 'Reservation expired');
    }
    return stale.length;
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async notifyPlaced(orderIds: string[]): Promise<void> {
    try {
      const orders = await this.prisma.order.findMany({
        where: { id: { in: orderIds } },
        include: { items: true },
      });
      for (const order of orders) {
        const members = await this.prisma.sellerMember.findMany({
          where: { sellerId: order.sellerId },
          select: { userId: true },
        });
        await this.notifications.notifyTemplate(
          members.map((m) => m.userId),
          'sellerNewOrder',
          {
            number: order.number,
            items: String(order.items.reduce((sum, item) => sum + item.quantity, 0)),
            total: formatTaka(order.totalMinor),
          },
          { data: { orderId: order.id }, dedupeKey: `seller-order:${order.id}` },
        );
        await this.notifications.notifyTemplate(
          [order.userId],
          'orderUpdate',
          {
            number: order.number,
            status: order.isCashOnDelivery ? 'placed (cash on delivery)' : 'confirmed',
          },
          { data: { orderId: order.id }, dedupeKey: `order:${order.id}:placed` },
        );
      }
    } catch (error) {
      this.logger.warn(`Order notifications failed: ${(error as Error).message}`);
    }
  }

  private async newNumber(tx: Tx): Promise<string> {
    const day = DateTime.now().setZone('Asia/Dhaka').toFormat('yyMMdd');
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const number = `PO-${day}-${Array.from({ length: 5 }, () => REF_ALPHABET[randomInt(REF_ALPHABET.length)]).join('')}`;
      if (!(await tx.order.findUnique({ where: { number }, select: { id: true } }))) return number;
    }
    throw new Error('Could not allocate an order number');
  }
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Totals quantity per key, sorted by key: a fixed row-lock order for stock updates. */
function sumBy<K extends 'variantId' | 'productId'>(
  items: ({ quantity: number } & Record<K, string>)[],
  key: K,
): [string, number][] {
  const totals = new Map<string, number>();
  for (const item of items) totals.set(item[key], (totals.get(item[key]) ?? 0) + item.quantity);
  return [...totals].sort(([a], [b]) => byId(a, b));
}
