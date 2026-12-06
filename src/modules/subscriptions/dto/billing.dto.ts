import { ApiProperty } from '@nestjs/swagger';
import { PaymentProvider, SubscriptionStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, Length, Matches } from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { PaymentDto } from '../../payments/dto/payment.dto';
import { PlanDto } from './plan.dto';

export class SubscriptionCheckoutDto {
  /** @example "PET_PLUS_MONTHLY" */
  @Trim()
  @IsString()
  @Length(2, 50)
  planCode!: string;

  @IsEnum(PaymentProvider)
  provider!: PaymentProvider;

  /** @example "PAWLY50" */
  @IsOptional()
  @Trim()
  @IsString()
  @Length(2, 50)
  couponCode?: string;

  /** Client key so a double tap never creates two payments @example "sub-6f1c1a8e-8a9b" */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.:-]{8,100}$/)
  idempotencyKey?: string;
}

export class InvoiceDto {
  id!: string;
  plan!: PlanDto;
  amountMinor!: number;
  discountMinor!: number;
  /** Charged amount @example 19900 */
  totalMinor!: number;
  currency!: string;
  couponCode!: string | null;
  periodStart!: Date;
  periodEnd!: Date;
  paidAt!: Date | null;
  paymentId!: string | null;
  createdAt!: Date;
}

export class SubscriptionCheckoutResultDto {
  invoice!: InvoiceDto;
  /** Open payment.checkoutUrl; poll GET /payments/:id or wait for the return deep link */
  payment!: PaymentDto;
}

export class SubscriberStatusDto {
  @ApiProperty({ enum: SubscriptionStatus, nullable: true })
  status!: SubscriptionStatus | null;
  hasAccess!: boolean;
  plan!: PlanDto | null;
  currentPeriodEnd!: Date | null;
  cancelAtPeriodEnd!: boolean;
}
