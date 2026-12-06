import { ApiProperty } from '@nestjs/swagger';
import { ConsultationStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDate,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { BookingDto } from '../../bookings/dto/booking.dto';
import { FileDto } from '../../files/dto/file.dto';

export class SendMessageDto {
  /** Client-generated id; resending it after a reconnect does not duplicate the message @example "m-8a7f2c1e" */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.:-]{4,100}$/)
  clientMessageId?: string;

  /** @example "He has been scratching his left ear since Monday" */
  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 4000)
  body?: string;

  /** Completed uploads with purpose CONSULT_ATTACHMENT (photos, lab reports) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  attachmentFileIds?: string[];
}

export class MessageQueryDto {
  /** Only messages sent before this instant (for scrolling back) */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  before?: Date;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ConsultMessageDto {
  id!: string;
  consultationId!: string;
  senderUserId!: string;
  @ApiProperty({ enum: ['PARENT', 'VET', 'SYSTEM'] })
  senderRole!: 'PARENT' | 'VET' | 'SYSTEM';
  clientMessageId!: string | null;
  body!: string | null;
  attachments!: FileDto[];
  readAt!: Date | null;
  createdAt!: Date;
}

export class EndConsultationDto {
  /** Shown to the parent and saved to the pet's health timeline @example "Mild otitis externa. Ear drops prescribed." */
  @Trim()
  @IsString()
  @Length(3, 4000)
  summary!: string;

  /** Remind the parent to follow up after this many days @example 7 */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(180)
  followUpInDays?: number;

  /** @example "Recheck the ear if redness persists" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  followUpNote?: string;
}

export class PrescriptionItemDto {
  /** @example "Otomax ear drops" */
  @Trim()
  @IsString()
  @Length(1, 150)
  drug!: string;

  /** @example "4 drops" */
  @Trim()
  @IsString()
  @Length(1, 100)
  dose!: string;

  /** @example "Twice daily" */
  @Trim()
  @IsString()
  @Length(1, 100)
  frequency!: string;

  /** @example 7 */
  @IsInt()
  @Min(1)
  @Max(365)
  durationDays!: number;

  /** @example "Clean the ear before applying" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(300)
  instructions?: string;
}

export class CreatePrescriptionDto {
  /** @example "Otitis externa" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  diagnosis?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PrescriptionItemDto)
  items!: PrescriptionItemDto[];

  /** @example "Keep the ears dry; recheck in a week" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  advice?: string;
}

export class PrescriptionDto {
  id!: string;
  consultationId!: string;
  petId!: string;
  vetName!: string;
  diagnosis!: string | null;
  items!: PrescriptionItemDto[];
  advice!: string | null;
  /** PDF with a signed download link */
  pdf!: FileDto | null;
  createdAt!: Date;
}

export class ConsultationDto {
  id!: string;
  @ApiProperty({ enum: ConsultationStatus })
  status!: ConsultationStatus;
  booking!: BookingDto;
  parentJoinedAt!: Date | null;
  startedAt!: Date | null;
  endedAt!: Date | null;
  summary!: string | null;
  followUpInDays!: number | null;
  followUpNote!: string | null;
  prescriptions!: PrescriptionDto[];
  /** Messages can be sent right now */
  chatOpen!: boolean;
  /** The caller is the vet in this consultation */
  isVet!: boolean;
  /** Socket.IO namespace for live chat; pass the access token as `auth.token` @example "/consult" */
  socketNamespace!: string;
}
