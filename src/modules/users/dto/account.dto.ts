import { DataExportStatus } from '@prisma/client';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class VerifyPhoneDto {
  /** 6-digit code sent by SMS @example "482913" */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp must be a 6-digit code' })
  otp!: string;
}

export class RequestDeletionDto {
  /** Optional feedback @example "I no longer have a pet" */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class PhoneVerificationSentDto {
  /** The number on your profile the code was sent to @example "+8801712345678" */
  phone!: string;
  /** Seconds until the code expires @example 600 */
  expiresInSeconds!: number;
}

export class DeletionStatusDto {
  deletionRequestedAt!: Date;
  /** After this date the account is permanently anonymised. Signing in before then cancels it. */
  scheduledFor!: Date;
}

export class DataExportDto {
  id!: string;
  status!: DataExportStatus;
  /** Signed download link while READY (valid ~10 minutes; call again for a fresh one) */
  downloadUrl!: string | null;
  createdAt!: Date;
  completedAt!: Date | null;
}
