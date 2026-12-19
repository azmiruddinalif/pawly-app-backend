import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AccessRequestStatus, UserRole } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { DisplayNameField, EmailTransform, PasswordField } from '../../users/dto/user-fields';

/** Roles a Super admin can give a staff account. */
export const STAFF_ROLES = [
  UserRole.SUPER_ADMIN,
  UserRole.OPS,
  UserRole.SUPPORT,
  UserRole.FINANCE,
  UserRole.CONTENT,
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Roles anyone may ask for on the sign-in page: never SUPER_ADMIN. */
export const REQUESTABLE_ROLES = [
  UserRole.OPS,
  UserRole.SUPPORT,
  UserRole.FINANCE,
  UserRole.CONTENT,
] as const;
export type RequestableRole = (typeof REQUESTABLE_ROLES)[number];

// ─── Staff accounts ──────────────────────────────────────────────────────────

export class CreateStaffUserDto {
  /** @example "rafi@pawly.com.bd" */
  @EmailTransform
  @IsEmail()
  @MaxLength(254)
  email!: string;

  /** @example "Rafi Ahmed" */
  @DisplayNameField()
  displayName!: string;

  /** Their first password; they can change it later. 8+ characters with a letter and a number @example "S3cret-pass" */
  @PasswordField()
  password!: string;

  @ApiProperty({ enum: STAFF_ROLES, example: UserRole.OPS })
  @IsIn(STAFF_ROLES)
  role!: StaffRole;
}

export class SuperAdminDto {
  id!: string;
  email!: string | null;
  displayName!: string | null;
  /** The default Super admin (SUPER_ADMIN_EMAIL): cannot be demoted, suspended or reset */
  isDefault!: boolean;
  isSuspended!: boolean;
  /** An authenticator app is set up */
  twoFactorEnabled!: boolean;
  createdAt!: Date;
}

export class SuperAdminListDto {
  items!: SuperAdminDto[];
  /** Most Super admins allowed at once @example 3 */
  limit!: number;
  /** Super admins that can still be added @example 1 */
  remaining!: number;
}

// ─── Access requests ─────────────────────────────────────────────────────────

export class CreateAccessRequestDto {
  /** @example "rafi@pawly.com.bd" */
  @EmailTransform
  @IsEmail()
  @MaxLength(254)
  email!: string;

  /** @example "Rafi Ahmed" */
  @Trim()
  @IsString()
  @Length(2, 100)
  fullName!: string;

  @ApiProperty({ enum: REQUESTABLE_ROLES, example: UserRole.SUPPORT })
  @IsIn(REQUESTABLE_ROLES, {
    message: 'requestedRole must be one of OPS, SUPPORT, FINANCE, CONTENT',
  })
  requestedRole!: RequestableRole;

  /** Why they need access (max 500 characters) @example "I handle customer support tickets." */
  @Trim()
  @IsString()
  @Length(3, 500)
  reason!: string;

  /** Token from the captcha widget. Optional only when the server runs with CAPTCHA_PROVIDER=none */
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  captchaToken?: string;
}

export class AccessRequestQueryDto {
  @ApiPropertyOptional({ enum: AccessRequestStatus, default: AccessRequestStatus.PENDING })
  @IsOptional()
  @IsEnum(AccessRequestStatus)
  status?: AccessRequestStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AccessRequestDto {
  id!: string;
  email!: string;
  fullName!: string;
  @ApiProperty({ enum: REQUESTABLE_ROLES })
  requestedRole!: UserRole;
  reason!: string;
  @ApiProperty({ enum: AccessRequestStatus })
  status!: AccessRequestStatus;
  /** A Pawly account with this email already exists */
  accountExists!: boolean;
  /** The account, if one exists or was created on approval */
  userId!: string | null;
  reviewedByUserId!: string | null;
  reviewedAt!: Date | null;
  rejectionReason!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class AccessRequestListDto {
  items!: AccessRequestDto[];
  /** Matches before paging */
  total!: number;
}

export class ApproveAccessRequestDto {
  /** Defaults to the requested role. SUPER_ADMIN obeys the limit of 3 */
  @ApiPropertyOptional({ enum: STAFF_ROLES })
  @IsOptional()
  @IsIn(STAFF_ROLES)
  role?: StaffRole;
}

export class RejectAccessRequestDto {
  /** Shown to the person in the rejection email @example "We are not adding finance staff right now." */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
