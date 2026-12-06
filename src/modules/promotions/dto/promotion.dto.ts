import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { CouponAppliesTo, CouponScope, DiscountType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';

export class ReferralSummaryDto {
  /** Share this code or link @example "BRUNO7K2" */
  code!: string;
  /** @example "https://pawly.app/r/BRUNO7K2" */
  shareUrl!: string;
  /** Free Pet Plus days each person gets @example 30 */
  rewardDays!: number;
  pending!: number;
  rewarded!: number;
  rejected!: number;
}

export class ValidateCouponDto {
  /** @example "PAWLY50" */
  @Trim()
  @IsString()
  @Length(2, 50)
  code!: string;

  @IsEnum(CouponAppliesTo)
  appliesTo!: CouponAppliesTo;

  /** Amount before discount, paisa @example 50000 */
  @IsInt()
  @Min(0)
  amountMinor!: number;

  /** For shop coupons scoped to one seller */
  @IsOptional()
  @IsUUID()
  sellerId?: string;
}

export class CouponQuoteDto {
  couponId!: string;
  code!: string;
  /** @example 5000 */
  discountMinor!: number;
  /** @example 45000 */
  payableMinor!: number;
  @ApiProperty({ enum: CouponScope })
  fundedBy!: CouponScope;
  description!: string | null;
}

export class CreateCouponDto {
  /** Letters, digits, dash @example "MONSOON25" */
  @Trim()
  @Matches(/^[A-Za-z0-9-]{3,50}$/, { message: 'code must be 3-50 letters, digits or dashes' })
  code!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsEnum(CouponScope)
  scope!: CouponScope;

  /** Required when scope is SELLER */
  @IsOptional()
  @IsUUID()
  sellerId?: string;

  @IsEnum(CouponAppliesTo)
  appliesTo!: CouponAppliesTo;

  @IsEnum(DiscountType)
  discountType!: DiscountType;

  /** Percent 1-100, or paisa for AMOUNT @example 25 */
  @IsInt()
  @Min(1)
  value!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  maxDiscountMinor?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  minOrderMinor?: number;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startsAt?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endsAt?: Date;

  @IsOptional()
  @IsInt()
  @Min(1)
  usageLimit?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  perUserLimit?: number;
}

export class UpdateCouponDto extends PartialType(
  OmitType(CreateCouponDto, ['code', 'scope', 'sellerId'] as const),
) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CouponDto {
  id!: string;
  code!: string;
  description!: string | null;
  @ApiProperty({ enum: CouponScope })
  scope!: CouponScope;
  sellerId!: string | null;
  @ApiProperty({ enum: CouponAppliesTo })
  appliesTo!: CouponAppliesTo;
  @ApiProperty({ enum: DiscountType })
  discountType!: DiscountType;
  value!: number;
  maxDiscountMinor!: number | null;
  minOrderMinor!: number;
  startsAt!: Date | null;
  endsAt!: Date | null;
  usageLimit!: number | null;
  perUserLimit!: number;
  usedCount!: number;
  isActive!: boolean;
  createdAt!: Date;
}
