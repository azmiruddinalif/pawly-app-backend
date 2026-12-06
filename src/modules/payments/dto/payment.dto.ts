import { ApiProperty } from '@nestjs/swagger';
import {
  PaymentProvider,
  PaymentPurpose,
  PaymentStatus,
  PayeeType,
  PayoutStatus,
  RefundStatus,
} from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { Trim } from '../../../common/dto/validation';

export class PaymentMethodDto {
  @ApiProperty({ enum: PaymentProvider })
  provider!: PaymentProvider;
  /** @example "bKash" */
  label!: string;
  /** Cash on delivery and the sandbox are flagged so the app can style them */
  offline!: boolean;
  sandbox!: boolean;
}

export class PaymentDto {
  id!: string;
  @ApiProperty({ enum: PaymentPurpose })
  purpose!: PaymentPurpose;
  referenceId!: string;
  @ApiProperty({ enum: PaymentProvider })
  provider!: PaymentProvider;
  @ApiProperty({ enum: PaymentStatus })
  status!: PaymentStatus;
  /** Paisa @example 50000 */
  amountMinor!: number;
  refundedMinor!: number;
  currency!: string;
  /** Open this URL (in-app browser) to pay; null for cash on delivery or once settled */
  checkoutUrl!: string | null;
  providerTrxId!: string | null;
  failureReason!: string | null;
  succeededAt!: Date | null;
  createdAt!: Date;
}

export class PaymentListQueryDto {
  @IsOptional()
  @IsEnum(PaymentPurpose)
  purpose?: PaymentPurpose;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class CreateRefundDto {
  /** Paisa; defaults to the full refundable amount @example 50000 */
  @IsOptional()
  @IsInt()
  @Min(1)
  amountMinor?: number;

  /** @example "Vet canceled the appointment" */
  @Trim()
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class RefundDto {
  id!: string;
  paymentId!: string;
  amountMinor!: number;
  reason!: string | null;
  @ApiProperty({ enum: RefundStatus })
  status!: RefundStatus;
  providerRef!: string | null;
  createdAt!: Date;
}

export class CompleteRefundDto {
  /** Provider reference of the manually processed refund */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(150)
  providerRef?: string;
}

export class LedgerBalanceDto {
  /** @example "vet:3f1c…:payable" */
  code!: string;
  name!: string;
  type!: string;
  balanceMinor!: number;
}

export class PayoutDto {
  id!: string;
  @ApiProperty({ enum: PayeeType })
  payeeType!: PayeeType;
  payeeId!: string;
  /** @example "Dr. Nusrat Jahan" */
  payeeName!: string | null;
  amountMinor!: number;
  currency!: string;
  periodStart!: Date;
  periodEnd!: Date;
  @ApiProperty({ enum: PayoutStatus })
  status!: PayoutStatus;
  method!: string | null;
  reference!: string | null;
  note!: string | null;
  paidAt!: Date | null;
  createdAt!: Date;
}

export class PayoutQueryDto {
  @IsOptional()
  @IsEnum(PayoutStatus)
  status?: PayoutStatus;

  @IsOptional()
  @IsEnum(PayeeType)
  payeeType?: PayeeType;
}

export class MarkPayoutPaidDto {
  /** bkash, nagad, bank @example "bank" */
  @Trim()
  @IsString()
  @Length(2, 20)
  method!: string;

  /** Bank or wallet transaction reference @example "TRX123456" */
  @Trim()
  @IsString()
  @Length(2, 150)
  reference!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class MarkPayoutFailedDto {
  @Trim()
  @IsString()
  @Length(3, 500)
  note!: string;
}

export class EarningsDto {
  /** Earned and not yet paid out (paisa) */
  balanceMinor!: number;
  /** Already queued in a pending payout */
  pendingPayoutMinor!: number;
  /** Lifetime paid out */
  paidOutMinor!: number;
  currency!: string;
  payouts!: PayoutDto[];
}
