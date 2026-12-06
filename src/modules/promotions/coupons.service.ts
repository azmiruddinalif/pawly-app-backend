import { Injectable } from '@nestjs/common';
import { type Coupon, CouponAppliesTo, CouponScope, DiscountType, Prisma } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import {
  type CouponDto,
  type CouponQuoteDto,
  type CreateCouponDto,
  type UpdateCouponDto,
} from './dto/promotion.dto';

type Tx = Prisma.TransactionClient;

/** Discount for an amount, capped by maxDiscount and never more than the amount itself. */
export function computeDiscount(
  coupon: Pick<Coupon, 'discountType' | 'value' | 'maxDiscountMinor'>,
  amountMinor: number,
): number {
  const raw =
    coupon.discountType === DiscountType.PERCENT
      ? Math.floor((amountMinor * coupon.value) / 100)
      : coupon.value;
  const capped = coupon.maxDiscountMinor ? Math.min(raw, coupon.maxDiscountMinor) : raw;
  return Math.max(0, Math.min(capped, amountMinor));
}

const invalid = (reason: string) => badRequest('COUPON_INVALID', reason);

/**
 * Coupons (KAN-244): platform-funded or seller-funded, percent or fixed, with validity window,
 * minimum spend, total and per-user limits. Redemption is recorded when the payment settles.
 */
@Injectable()
export class CouponsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async quote(
    code: string,
    userId: string,
    appliesTo: CouponAppliesTo,
    amountMinor: number,
    sellerId?: string,
  ): Promise<CouponQuoteDto> {
    const coupon = await this.prisma.coupon.findUnique({
      where: { code: code.trim().toUpperCase() },
    });
    const now = new Date();
    if (!coupon || !coupon.isActive) throw invalid('This coupon code is not valid');
    if (coupon.startsAt && coupon.startsAt > now) throw invalid('This coupon is not active yet');
    if (coupon.endsAt && coupon.endsAt <= now) throw invalid('This coupon has expired');
    if (coupon.appliesTo !== CouponAppliesTo.ANY && coupon.appliesTo !== appliesTo) {
      throw invalid(`This coupon can only be used for ${coupon.appliesTo.toLowerCase()}s`);
    }
    if (coupon.scope === CouponScope.SELLER && coupon.sellerId !== sellerId)
      throw invalid('This coupon is for another shop');
    if (amountMinor < coupon.minOrderMinor) {
      throw invalid(
        `Spend at least ৳${(coupon.minOrderMinor / 100).toFixed(0)} to use this coupon`,
      );
    }
    if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit)
      throw invalid('This coupon has been fully used');
    const used = await this.prisma.couponRedemption.count({
      where: { couponId: coupon.id, userId },
    });
    if (used >= coupon.perUserLimit) throw invalid('You have already used this coupon');

    const discountMinor = computeDiscount(coupon, amountMinor);
    return {
      couponId: coupon.id,
      code: coupon.code,
      discountMinor,
      payableMinor: amountMinor - discountMinor,
      fundedBy: coupon.scope,
      description: coupon.description,
    };
  }

  /** Records a redemption inside the settlement transaction. Idempotent per reference. */
  async redeem(
    tx: Tx,
    couponCode: string,
    userId: string,
    referenceType: string,
    referenceId: string,
    discountMinor: number,
  ): Promise<void> {
    const coupon = await tx.coupon.findUnique({ where: { code: couponCode } });
    if (!coupon) return;
    try {
      await tx.couponRedemption.create({
        data: { couponId: coupon.id, userId, referenceType, referenceId, discountMinor },
      });
      await tx.coupon.update({ where: { id: coupon.id }, data: { usedCount: { increment: 1 } } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return;
      throw error;
    }
  }

  async list(sellerId?: string): Promise<CouponDto[]> {
    const coupons = await this.prisma.coupon.findMany({
      where: sellerId ? { sellerId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return coupons.map((coupon) => this.toDto(coupon));
  }

  async create(dto: CreateCouponDto, actorUserId: string): Promise<CouponDto> {
    if (dto.scope === CouponScope.SELLER && !dto.sellerId)
      throw badRequest('SELLER_REQUIRED', 'Seller coupons need sellerId');
    if (dto.discountType === DiscountType.PERCENT && dto.value > 100)
      throw badRequest('INVALID_PERCENT', 'Percent must be 1-100');
    try {
      const coupon = await this.prisma.coupon.create({
        data: {
          ...dto,
          code: dto.code.toUpperCase(),
          sellerId: dto.scope === CouponScope.SELLER ? dto.sellerId : null,
          minOrderMinor: dto.minOrderMinor ?? 0,
          perUserLimit: dto.perUserLimit ?? 1,
          createdByUserId: actorUserId,
        },
      });
      await this.audit.record({
        actorUserId,
        action: 'coupon.create',
        entityType: 'coupon',
        entityId: coupon.id,
        data: { code: coupon.code },
      });
      return this.toDto(coupon);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('COUPON_CODE_TAKEN', 'A coupon with this code already exists');
      }
      throw error;
    }
  }

  async update(
    couponId: string,
    dto: UpdateCouponDto,
    actorUserId: string,
    sellerId?: string,
  ): Promise<CouponDto> {
    const coupon = await this.prisma.coupon.findFirst({
      where: { id: couponId, ...(sellerId ? { sellerId } : {}) },
    });
    if (!coupon) throw notFound('COUPON_NOT_FOUND', 'Coupon not found');
    const updated = await this.prisma.coupon.update({ where: { id: couponId }, data: dto });
    await this.audit.record({
      actorUserId,
      action: 'coupon.update',
      entityType: 'coupon',
      entityId: couponId,
    });
    return this.toDto(updated);
  }

  toDto(coupon: Coupon): CouponDto {
    return {
      id: coupon.id,
      code: coupon.code,
      description: coupon.description,
      scope: coupon.scope,
      sellerId: coupon.sellerId,
      appliesTo: coupon.appliesTo,
      discountType: coupon.discountType,
      value: coupon.value,
      maxDiscountMinor: coupon.maxDiscountMinor,
      minOrderMinor: coupon.minOrderMinor,
      startsAt: coupon.startsAt,
      endsAt: coupon.endsAt,
      usageLimit: coupon.usageLimit,
      perUserLimit: coupon.perUserLimit,
      usedCount: coupon.usedCount,
      isActive: coupon.isActive,
      createdAt: coupon.createdAt,
    };
  }
}
