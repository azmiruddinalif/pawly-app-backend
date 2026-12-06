import { ApiProperty } from '@nestjs/swagger';
import { BookingStatus, ConsultMode, PaymentProvider } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { PaymentDto } from '../../payments/dto/payment.dto';

export class CreateBookingDto {
  @IsUUID()
  vetProfileId!: string;

  @IsUUID()
  petId!: string;

  @IsEnum(ConsultMode)
  mode!: ConsultMode;

  /** A slot's `startsAt` from GET /vets/:id/slots (not needed for EXTERNAL) @example "2026-12-07T11:20:00.000Z" */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startsAt?: Date;

  /** For CLINIC_VISIT: the slot's chamber */
  @IsOptional()
  @IsUUID()
  chamberId?: string;

  /** What is going on @example "Scratching ears for 3 days" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(2, 50)
  couponCode?: string;

  /** How to pay the consult fee (not needed for EXTERNAL) */
  @IsOptional()
  @IsEnum(PaymentProvider)
  provider?: PaymentProvider;

  @IsOptional()
  @Matches(/^[A-Za-z0-9_.:-]{8,100}$/)
  idempotencyKey?: string;
}

export class CancelBookingDto {
  /** @example "My pet is feeling better" */
  @Trim()
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class RescheduleBookingDto {
  /** New slot start from GET /vets/:id/slots */
  @Type(() => Date)
  @IsDate()
  startsAt!: Date;

  @IsOptional()
  @IsUUID()
  chamberId?: string;
}

export class BookingQueryDto {
  /** upcoming (default) or past */
  @IsOptional()
  @IsIn(['upcoming', 'past', 'all'])
  scope?: 'upcoming' | 'past' | 'all';

  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class BookingPartyDto {
  id!: string;
  name!: string;
  photoUrl!: string | null;
}

export class BookingChamberDto {
  id!: string;
  name!: string;
  address!: string;
  latitude!: number;
  longitude!: number;
  phone!: string | null;
}

export class BookingDto {
  id!: string;
  /** @example "PB-7K2Q9X" */
  reference!: string;
  @ApiProperty({ enum: BookingStatus })
  status!: BookingStatus;
  @ApiProperty({ enum: ConsultMode })
  mode!: ConsultMode;
  startsAt!: Date;
  endsAt!: Date;
  pet!: BookingPartyDto;
  vet!: BookingPartyDto;
  /** Pet parent (visible to the vet) */
  owner!: BookingPartyDto;
  chamber!: BookingChamberDto | null;
  feeMinor!: number;
  discountMinor!: number;
  /** Charged amount */
  totalMinor!: number;
  currency!: string;
  couponCode!: string | null;
  reason!: string | null;
  /** Cal.com/Calendly link for EXTERNAL bookings */
  externalUrl!: string | null;
  paymentId!: string | null;
  /** Pay before this or the slot is released */
  holdExpiresAt!: Date | null;
  consultationId!: string | null;
  cancelReason!: string | null;
  canceledAt!: Date | null;
  /** Parent can still cancel with a full refund */
  freeCancellationUntil!: Date | null;
  canReview!: boolean;
  createdAt!: Date;
}

export class BookingCheckoutDto {
  booking!: BookingDto;
  /** Open payment.checkoutUrl to pay; null for EXTERNAL or free bookings */
  payment!: PaymentDto | null;
}
