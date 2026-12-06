import { ApiProperty, PartialType } from '@nestjs/swagger';
import { ClinicRole, VerificationStatus } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { IsIanaTimezone } from '../../../common/time/validators';
import { VetChamberDto } from '../../vets/dto/vet.dto';

export class ApplyClinicDto {
  /** @example "Paws & Claws Veterinary Clinic" */
  @Trim()
  @IsString()
  @Length(2, 150)
  name!: string;

  /** @example "+8801712345678" */
  @Trim()
  @IsString()
  @Length(6, 20)
  phone!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  about?: string;

  /** @example "TRAD/DNCC/012345/2026" */
  @Trim()
  @IsString()
  @Length(3, 100)
  tradeLicenseNo!: string;

  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;

  /** Completed public upload (purpose AVATAR) */
  @IsOptional()
  @IsUUID()
  logoFileId?: string;
}

export class UpdateClinicDto extends PartialType(ApplyClinicDto) {}

export class AddClinicMemberDto {
  /** Existing Pawly user, by phone or email @example "+8801812345678" */
  @Trim()
  @IsString()
  @Length(3, 255)
  phoneOrEmail!: string;

  @IsEnum(ClinicRole)
  role!: ClinicRole;
}

export class UpdateClinicMemberDto {
  @IsEnum(ClinicRole)
  role!: ClinicRole;
}

export class ClinicMemberDto {
  userId!: string;
  name!: string;
  phone!: string | null;
  email!: string | null;
  @ApiProperty({ enum: ClinicRole })
  role!: ClinicRole;
  /** Approved vet profile id, for VET members */
  vetProfileId!: string | null;
  joinedAt!: Date;
}

export class ClinicDto {
  id!: string;
  name!: string;
  slug!: string;
  @ApiProperty({ enum: VerificationStatus })
  status!: VerificationStatus;
  phone!: string | null;
  email!: string | null;
  logoUrl!: string | null;
  about!: string | null;
  timezone!: string;
  chambers!: VetChamberDto[];
  /** Your role in the clinic, if any */
  @ApiProperty({ enum: ClinicRole, nullable: true })
  myRole!: ClinicRole | null;
  createdAt!: Date;
}

export class ClinicDetailDto extends ClinicDto {
  members!: ClinicMemberDto[];
  tradeLicenseNo!: string | null;
  subscriptionActive!: boolean;
  /** From the plan: vetSeats, staffSeats, chambers */
  limits!: Record<string, unknown>;
}

export class ClinicReviewDecisionDto {
  @IsIn([
    VerificationStatus.IN_REVIEW,
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
    VerificationStatus.SUSPENDED,
  ])
  status!: VerificationStatus;

  @ValidateIf(
    (dto: ClinicReviewDecisionDto) =>
      dto.status === VerificationStatus.REJECTED || dto.status === VerificationStatus.SUSPENDED,
  )
  @Trim()
  @IsString()
  @Length(3, 1000)
  reason?: string;
}

export class AdminClinicQueryDto {
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;
}
