import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OrderStatus,
  PaymentPurpose,
  PaymentStatus,
  Prisma,
  SellerRole,
  ShipmentStatus,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, forbidden, notFound, unavailable } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentsService } from '../payments/payments.service';
import { CourierError, CourierRegistry } from './delivery/courier';
import {
  type AddressDto,
  type OrderDto,
  type OrderQueryDto,
  type SellerOrderActionDto,
  type SellerOrderDto,
  type ShipmentDto,
} from './dto/order.dto';
import { SellersService } from './sellers.service';

const orderInclude = {
  items: true,
  events: { orderBy: { createdAt: 'asc' } },
  shipment: true,
  seller: { select: { storeName: true } },
  checkoutGroup: { select: { paymentId: true } },
} satisfies Prisma.OrderInclude;

type OrderFull = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const STATUS_TEXT: Partial<Record<OrderStatus, string>> = {
  [OrderStatus.ACCEPTED]: 'accepted by the shop',
  [OrderStatus.PACKED]: 'packed',
  [OrderStatus.SHIPPED]: 'on the way',
  [OrderStatus.DELIVERED]: 'delivered',
  [OrderStatus.CANCELLED]: 'cancelled',
  [OrderStatus.RETURNED]: 'returned',
};

/** Orders (KAN-128/KAN-130): customer and seller order flows, cancellations with refunds, courier shipping. */
@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  private readonly webhookToken: string | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sellers: SellersService,
    private readonly payments: PaymentsService,
    private readonly couriers: CourierRegistry,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.webhookToken = config.get('DELIVERY_WEBHOOK_TOKEN', { infer: true }) || undefined;
  }

  // ─── Customer ────────────────────────────────────────────────────────────

  async forGroup(groupId: string, userId: string): Promise<OrderDto[]> {
    const orders = await this.prisma.order.findMany({
      where: { checkoutGroupId: groupId, userId },
      include: orderInclude,
      orderBy: { createdAt: 'asc' },
    });
    return this.toDtos(orders);
  }

  async list(userId: string, query: OrderQueryDto): Promise<OrderDto[]> {
    const orders = await this.prisma.order.findMany({
      where: { userId, status: query.status },
      include: orderInclude,
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 20,
      skip: query.offset ?? 0,
    });
    return this.toDtos(orders);
  }

  async get(userId: string, orderId: string): Promise<OrderDto> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    return (await this.toDtos([order]))[0];
  }

  async cancelByCustomer(userId: string, orderId: string, reason: string): Promise<OrderDto> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    if (order.status === OrderStatus.PLACED && !order.isCashOnDelivery) {
      throw badRequest(
        'NOT_PAID',
        'This order is not paid yet. It is canceled automatically if you do not complete the payment.',
      );
    }
    const allowed: OrderStatus[] = order.isCashOnDelivery
      ? [OrderStatus.PLACED]
      : [OrderStatus.PAID];
    if (!allowed.includes(order.status))
      throw badRequest(
        'NOT_CANCELABLE',
        'The shop has already accepted this order. Contact support to cancel.',
      );
    await this.cancel(order, reason, userId, 'customer');
    return this.get(userId, orderId);
  }

  // ─── Seller ──────────────────────────────────────────────────────────────

  async sellerList(userId: string, query: OrderQueryDto): Promise<SellerOrderDto[]> {
    const { seller } = await this.sellers.approvedMembership(userId);
    const orders = await this.prisma.order.findMany({
      where: {
        sellerId: seller.id,
        // Unpaid online orders are not actionable yet.
        ...(query.status
          ? { status: query.status }
          : { NOT: { status: OrderStatus.PLACED, isCashOnDelivery: false } }),
      },
      include: orderInclude,
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 50,
      skip: query.offset ?? 0,
    });
    return this.sellerDtos(orders);
  }

  async sellerGet(userId: string, orderId: string): Promise<SellerOrderDto> {
    const { seller } = await this.sellers.approvedMembership(userId);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, sellerId: seller.id },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    return (await this.sellerDtos([order]))[0];
  }

  async sellerAction(
    userId: string,
    orderId: string,
    dto: SellerOrderActionDto,
  ): Promise<SellerOrderDto> {
    const { seller } = await this.sellers.approvedMembership(userId);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, sellerId: seller.id },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');

    switch (dto.action) {
      case 'accept': {
        const ready =
          order.status === OrderStatus.PAID ||
          (order.status === OrderStatus.PLACED && order.isCashOnDelivery);
        if (!ready)
          throw badRequest(
            'INVALID_TRANSITION',
            'Only new paid (or cash on delivery) orders can be accepted',
          );
        await this.transition(order, OrderStatus.ACCEPTED, userId, dto.note);
        break;
      }
      case 'pack':
        if (order.status !== OrderStatus.ACCEPTED)
          throw badRequest('INVALID_TRANSITION', 'Accept the order before packing');
        await this.transition(order, OrderStatus.PACKED, userId, dto.note);
        break;
      case 'ship':
        if (order.status !== OrderStatus.ACCEPTED && order.status !== OrderStatus.PACKED)
          throw badRequest('INVALID_TRANSITION', 'Only accepted or packed orders can be shipped');
        await this.ship(order, userId, dto);
        break;
      case 'deliver':
        if (order.status !== OrderStatus.SHIPPED)
          throw badRequest('INVALID_TRANSITION', 'Only shipped orders can be marked delivered');
        if (order.shipment && order.shipment.provider !== 'manual')
          throw badRequest('COURIER_MANAGED', 'The courier confirms delivery for this parcel');
        await this.markDelivered(order, userId, dto.note ?? 'Delivered by the shop');
        break;
    }
    return this.sellerGet(userId, orderId);
  }

  async cancelBySeller(userId: string, orderId: string, reason: string): Promise<SellerOrderDto> {
    const { seller } = await this.sellers.approvedMembership(userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, sellerId: seller.id },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    const cancelable: OrderStatus[] = [OrderStatus.PAID, OrderStatus.ACCEPTED, OrderStatus.PACKED];
    if (!(
      cancelable.includes(order.status) ||
      (order.status === OrderStatus.PLACED && order.isCashOnDelivery)
    )) {
      throw badRequest(
        'NOT_CANCELABLE',
        'Shipped, delivered or unpaid orders cannot be canceled by the shop',
      );
    }
    await this.cancel(order, reason, userId, 'seller');
    return this.sellerGet(userId, orderId);
  }

  // ─── Admin ───────────────────────────────────────────────────────────────

  async adminList(
    query: OrderQueryDto & { sellerId?: string; q?: string },
  ): Promise<{ items: SellerOrderDto[]; total: number }> {
    const where: Prisma.OrderWhereInput = {
      status: query.status,
      sellerId: query.sellerId,
      number: query.q ? { contains: query.q.toUpperCase() } : undefined,
    };
    const [total, orders] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: { createdAt: 'desc' },
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items: await this.sellerDtos(orders) };
  }

  async adminGet(orderId: string): Promise<SellerOrderDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    return (await this.sellerDtos([order]))[0];
  }

  async adminCancel(actorUserId: string, orderId: string, reason: string): Promise<SellerOrderDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    const terminal: OrderStatus[] = [
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
      OrderStatus.RETURNED,
    ];
    if (terminal.includes(order.status))
      throw badRequest(
        'NOT_CANCELABLE',
        'This order is already closed; refund the payment instead',
      );
    if (order.status === OrderStatus.PLACED && !order.isCashOnDelivery)
      throw badRequest('NOT_PAID', 'Unpaid orders expire automatically');
    await this.cancel(order, reason, actorUserId, 'admin');
    return this.adminGet(orderId);
  }

  async adminMarkDelivered(actorUserId: string, orderId: string): Promise<SellerOrderDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: orderInclude,
    });
    if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    if (order.status !== OrderStatus.SHIPPED)
      throw badRequest('INVALID_TRANSITION', 'Only shipped orders can be marked delivered');
    await this.markDelivered(order, actorUserId, 'Marked delivered by Pawly support');
    return this.adminGet(orderId);
  }

  // ─── Courier webhooks ────────────────────────────────────────────────────

  verifyWebhookToken(token: string | undefined): void {
    if (!this.webhookToken)
      throw unavailable('WEBHOOK_NOT_CONFIGURED', 'Delivery webhooks are not configured');
    const expected = Buffer.from(this.webhookToken);
    const given = Buffer.from(token ?? '');
    if (expected.length !== given.length || !timingSafeEqual(expected, given))
      throw forbidden('INVALID_WEBHOOK_TOKEN', 'Invalid webhook token');
  }

  async handleCourierWebhook(
    provider: string,
    body: Record<string, unknown>,
  ): Promise<{ updated: boolean }> {
    const adapter = this.couriers.get(provider);
    if (!adapter) throw notFound('UNKNOWN_COURIER', 'Unknown courier');
    const update = adapter.parseWebhook(body);
    if (!update) return { updated: false };
    const shipment = await this.prisma.shipment.findFirst({
      where: {
        provider,
        OR: [
          ...(update.consignmentId ? [{ consignmentId: update.consignmentId }] : []),
          ...(update.invoice ? [{ order: { number: update.invoice } }] : []),
        ],
      },
    });
    if (!shipment) {
      this.logger.warn(
        `${provider} webhook for unknown parcel ${update.consignmentId ?? update.invoice}`,
      );
      return { updated: false };
    }
    const history = Array.isArray(shipment.events) ? shipment.events : [];
    await this.prisma.shipment.update({
      where: { id: shipment.id },
      data: {
        status: update.status,
        events: [
          ...history,
          { at: new Date().toISOString(), status: update.status, note: update.note },
        ].slice(-50),
      },
    });
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: shipment.orderId },
      include: orderInclude,
    });
    if (update.status === ShipmentStatus.DELIVERED && order.status === OrderStatus.SHIPPED) {
      await this.markDelivered(order, null, update.note ?? `Delivered by ${provider}`);
    } else if (update.status === ShipmentStatus.RETURNED && order.status === OrderStatus.SHIPPED) {
      await this.transition(
        order,
        OrderStatus.RETURNED,
        null,
        update.note ?? 'Returned to the shop by the courier',
      );
      if (order.isCashOnDelivery) await this.cancelCodPayment(order.id, 'Parcel returned');
      // Restock returned items.
      await this.restock(order);
    } else if (
      update.status === ShipmentStatus.PICKED_UP ||
      update.status === ShipmentStatus.IN_TRANSIT
    ) {
      await this.prisma.orderEvent.create({
        data: {
          orderId: order.id,
          status: order.status,
          note: update.note ?? update.status.toLowerCase().replace('_', ' '),
        },
      });
    }
    return { updated: true };
  }

  // ─── Internals ───────────────────────────────────────────────────────────

  private async ship(order: OrderFull, userId: string, dto: SellerOrderActionDto): Promise<void> {
    let courier;
    try {
      courier = this.couriers.pick(dto.courier);
    } catch (error) {
      throw badRequest('COURIER_UNAVAILABLE', (error as Error).message);
    }
    const address = order.shippingAddress as unknown as AddressDto;
    let parcel;
    try {
      const variants = await this.prisma.productVariant.findMany({
        where: { id: { in: order.items.map((item) => item.variantId) } },
        select: { id: true, weightGrams: true },
      });
      const weight = new Map(variants.map((variant) => [variant.id, variant.weightGrams ?? 500]));
      parcel = await courier.createParcel({
        invoice: order.number,
        recipientName: address.recipient,
        recipientPhone: address.phone,
        recipientAddress: [address.line1, address.area, address.city, address.postcode]
          .filter(Boolean)
          .join(', '),
        codAmountMinor: order.isCashOnDelivery ? order.totalMinor : 0,
        itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
        weightGrams: order.items.reduce(
          (sum, item) => sum + (weight.get(item.variantId) ?? 500) * item.quantity,
          0,
        ),
        note: order.note,
      });
    } catch (error) {
      if (error instanceof CourierError) throw badRequest('COURIER_ERROR', error.message);
      throw error;
    }
    await this.prisma.shipment.upsert({
      where: { orderId: order.id },
      create: {
        orderId: order.id,
        provider: courier.name,
        consignmentId: parcel.consignmentId,
        trackingCode: parcel.trackingCode ?? dto.trackingCode ?? null,
        status:
          courier.name === 'manual' ? ShipmentStatus.IN_TRANSIT : ShipmentStatus.PICKUP_REQUESTED,
        feeMinor: parcel.feeMinor,
        codAmountMinor: order.isCashOnDelivery ? order.totalMinor : 0,
        events: [
          { at: new Date().toISOString(), status: 'CREATED', note: `Booked with ${courier.name}` },
        ],
      },
      update: {
        provider: courier.name,
        consignmentId: parcel.consignmentId,
        trackingCode: parcel.trackingCode ?? dto.trackingCode ?? null,
        status: ShipmentStatus.PICKUP_REQUESTED,
      },
    });
    await this.transition(
      order,
      OrderStatus.SHIPPED,
      userId,
      dto.note ?? `Shipped with ${courier.name}`,
    );
  }

  private async markDelivered(
    order: OrderFull,
    actorUserId: string | null,
    note: string,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.order.update({ where: { id: order.id }, data: { deliveredAt: new Date() } }),
      this.prisma.shipment.updateMany({
        where: { orderId: order.id },
        data: { status: ShipmentStatus.DELIVERED, codCollected: order.isCashOnDelivery },
      }),
    ]);
    await this.transition(order, OrderStatus.DELIVERED, actorUserId, note);
    if (order.isCashOnDelivery) {
      const payment = await this.prisma.payment.findFirst({
        where: {
          purpose: PaymentPurpose.ORDER,
          referenceId: order.id,
          status: PaymentStatus.PENDING,
        },
      });
      if (payment) await this.payments.markCashCollected(payment.id);
    }
  }

  private async transition(
    order: OrderFull,
    status: OrderStatus,
    actorUserId: string | null,
    note?: string | null,
  ): Promise<void> {
    const claimed = await this.prisma.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status },
    });
    if (claimed.count === 0)
      throw badRequest(
        'ORDER_CHANGED',
        'The order was updated by someone else; refresh and try again',
      );
    await this.prisma.orderEvent.create({
      data: { orderId: order.id, status, note: note ?? null, actorUserId },
    });
    const text = STATUS_TEXT[status];
    if (text) {
      await this.notifications
        .notifyTemplate(
          [order.userId],
          'orderUpdate',
          { number: order.number, status: text },
          { data: { orderId: order.id }, dedupeKey: `order:${order.id}:${status}` },
        )
        .catch(() => undefined);
    }
  }

  private async cancel(
    order: OrderFull,
    reason: string,
    actorUserId: string,
    by: 'customer' | 'seller' | 'admin',
  ): Promise<void> {
    const claimed = await this.prisma.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: OrderStatus.CANCELLED, cancelReason: reason },
    });
    if (claimed.count === 0)
      throw badRequest(
        'ORDER_CHANGED',
        'The order was updated by someone else; refresh and try again',
      );
    await this.prisma.orderEvent.create({
      data: {
        orderId: order.id,
        status: OrderStatus.CANCELLED,
        note: `Canceled by ${by}: ${reason}`,
        actorUserId,
      },
    });
    await this.restock(order);

    if (order.isCashOnDelivery) {
      await this.cancelCodPayment(order.id, reason);
    } else if (order.checkoutGroup.paymentId) {
      const refundable = order.totalMinor - order.refundedMinor;
      if (refundable > 0) {
        await this.payments
          .refund(
            order.checkoutGroup.paymentId,
            refundable,
            `[order:${order.id}] Order ${order.number} canceled by ${by}: ${reason}`.slice(0, 500),
            actorUserId,
          )
          .catch((error: Error) =>
            this.logger.error(`Refund for order ${order.number} failed: ${error.message}`),
          );
      }
    }
    await this.audit.record({
      actorUserId,
      action: `order.cancel.${by}`,
      entityType: 'order',
      entityId: order.id,
      data: { reason },
    });
    const notify =
      by === 'customer'
        ? (
            await this.prisma.sellerMember.findMany({
              where: { sellerId: order.sellerId },
              select: { userId: true },
            })
          ).map((m) => m.userId)
        : [order.userId];
    await this.notifications
      .notifyTemplate(
        notify,
        'orderUpdate',
        { number: order.number, status: 'cancelled' },
        { data: { orderId: order.id }, dedupeKey: `order:${order.id}:CANCELLED` },
      )
      .catch(() => undefined);
  }

  /** Puts committed stock back (paid online or COD orders). */
  private async restock(order: OrderFull): Promise<void> {
    for (const item of order.items) {
      await this.prisma.productVariant
        .update({ where: { id: item.variantId }, data: { stock: { increment: item.quantity } } })
        .catch(() => undefined);
      await this.prisma.product
        .update({
          where: { id: item.productId },
          data: { soldCount: { decrement: item.quantity } },
        })
        .catch(() => undefined);
    }
  }

  private async cancelCodPayment(orderId: string, reason: string): Promise<void> {
    const payment = await this.prisma.payment.findFirst({
      where: { purpose: PaymentPurpose.ORDER, referenceId: orderId, status: PaymentStatus.PENDING },
    });
    if (payment) await this.payments.cancelPending(payment.id, reason);
  }

  // ─── Mapping ─────────────────────────────────────────────────────────────

  private shipmentDto(order: OrderFull): ShipmentDto | null {
    const shipment = order.shipment;
    if (!shipment) return null;
    return {
      provider: shipment.provider,
      consignmentId: shipment.consignmentId,
      trackingCode: shipment.trackingCode,
      trackingUrl:
        this.couriers
          .get(shipment.provider)
          ?.trackingUrl(shipment.trackingCode, shipment.consignmentId) ?? null,
      status: shipment.status,
      codAmountMinor: shipment.codAmountMinor,
      codCollected: shipment.codCollected,
      updatedAt: shipment.updatedAt,
    };
  }

  private async toDtos(orders: OrderFull[]): Promise<OrderDto[]> {
    const itemIds = orders.flatMap((order) => order.items.map((item) => item.id));
    const reviewed = new Set(
      (
        await this.prisma.review.findMany({
          where: { orderItemId: { in: itemIds } },
          select: { orderItemId: true },
        })
      ).map((row) => row.orderItemId),
    );
    return orders.map((order) => ({
      id: order.id,
      number: order.number,
      checkoutGroupId: order.checkoutGroupId,
      status: order.status,
      isCashOnDelivery: order.isCashOnDelivery,
      sellerId: order.sellerId,
      sellerName: order.seller.storeName,
      items: order.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        variantId: item.variantId,
        productName: item.productName,
        variantName: item.variantName,
        imageUrl: item.imageUrl,
        unitPriceMinor: item.unitPriceMinor,
        quantity: item.quantity,
        lineTotalMinor: item.lineTotalMinor,
        canReview: order.status === OrderStatus.DELIVERED && !reviewed.has(item.id),
      })),
      subtotalMinor: order.subtotalMinor,
      deliveryFeeMinor: order.deliveryFeeMinor,
      discountMinor: order.discountMinor,
      totalMinor: order.totalMinor,
      refundedMinor: order.refundedMinor,
      currency: order.currency,
      shippingAddress: order.shippingAddress as unknown as AddressDto,
      note: order.note,
      cancelReason: order.cancelReason,
      shipment: this.shipmentDto(order),
      events: order.events.map((event) => ({
        status: event.status,
        note: event.note,
        createdAt: event.createdAt,
      })),
      paidAt: order.paidAt,
      deliveredAt: order.deliveredAt,
      createdAt: order.createdAt,
      canCancel: order.isCashOnDelivery
        ? order.status === OrderStatus.PLACED
        : order.status === OrderStatus.PAID,
    }));
  }

  private async sellerDtos(orders: OrderFull[]): Promise<SellerOrderDto[]> {
    const base = await this.toDtos(orders);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(orders.map((order) => order.userId))] } },
      select: { id: true, displayName: true, username: true },
    });
    const nameOf = new Map(users.map((user) => [user.id, user.displayName ?? user.username]));
    return base.map((dto, index) => {
      const order = orders[index];
      return {
        ...dto,
        customerName: nameOf.get(order.userId) ?? 'Customer',
        commissionMinor: order.commissionMinor,
        netMinor: order.subtotalMinor - order.commissionMinor,
      };
    });
  }
}
