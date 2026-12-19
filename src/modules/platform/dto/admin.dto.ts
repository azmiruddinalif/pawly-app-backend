import { ApiProperty } from '@nestjs/swagger';
import { ClientApp, UserRole } from '@prisma/client';
import { type Permission, PERMISSIONS } from '../../../common/auth/permissions';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { IsLocalDate } from '../../../common/time/validators';

// Users

export class AdminUserQueryDto {
  /** Name, username, email or phone */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @IsOptional()
  @IsIn(['true', 'false'])
  suspended?: 'true' | 'false';

  /** "true": only staff (super admin, ops, support, finance, content), for the team list */
  @IsOptional()
  @IsIn(['true'])
  staff?: 'true';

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

export class AdminUserDto {
  id!: string;
  username!: string;
  displayName!: string | null;
  email!: string | null;
  phone!: string | null;
  @ApiProperty({ enum: UserRole, isArray: true })
  roles!: UserRole[];
  isSuspended!: boolean;
  city!: string | null;
  createdAt!: Date;
  lastSeenAt!: Date | null;
  deletionRequestedAt!: Date | null;
  /** An authenticator app is set up (required for staff) */
  twoFactorEnabled!: boolean;
  /** Unused two-step verification backup codes */
  twoFactorBackupCodesLeft!: number;
  /** Permissions a Super admin ticked for this person; null = the role defaults */
  @ApiProperty({ enum: PERMISSIONS, isArray: true, nullable: true, type: String })
  permissions!: Permission[] | null;
}

export class AdminUserListDto {
  items!: AdminUserDto[];
  /** Matches before paging */
  total!: number;
}

export class AdminUserDetailDto extends AdminUserDto {
  emailVerifiedAt!: Date | null;
  phoneVerifiedAt!: Date | null;
  signInMethods!: string[];
  households!: {
    id: string;
    name: string;
    role: string;
    petCount: number;
    plan: string | null;
    subscriptionStatus: string | null;
  }[];
  activeSessions!: number;
  counts!: { bookings: number; orders: number; reviews: number; tickets: number };
  vetProfileId!: string | null;
  sellerId!: string | null;
}

export class UpdateRolesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(9)
  @IsEnum(UserRole, { each: true })
  roles!: UserRole[];
}

export class UpdatePermissionsDto {
  /** Exactly what this person may do; at least one. The same list as the role defaults is stored as null @example ["users:read", "support:handle"] */
  @ApiProperty({ enum: PERMISSIONS, isArray: true })
  @IsArray()
  @ArrayMinSize(1, { message: 'Tick at least one permission' })
  @ArrayMaxSize(PERMISSIONS.length)
  @IsIn(PERMISSIONS, {
    each: true,
    message: 'Each permission must be one of: ' + PERMISSIONS.join(', '),
  })
  permissions!: Permission[];
}

export class SuspendUserDto {
  /** @example "Fraudulent chargebacks" */
  @Trim()
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class AuditQueryDto {
  @IsOptional()
  @IsString()
  actorUserId?: string;

  /** Prefix match @example "payment." */
  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @IsString()
  entityType?: string;

  @IsOptional()
  @IsString()
  entityId?: string;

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
  @Max(500)
  limit?: number;
}

export class AuditLogDto {
  id!: string;
  actorUserId!: string | null;
  @ApiProperty({ enum: UserRole, isArray: true })
  actorRoles!: UserRole[];
  action!: string;
  entityType!: string | null;
  entityId!: string | null;
  data!: unknown;
  ipAddress!: string | null;
  createdAt!: Date;
}

// Analytics

export class AnalyticsEventInputDto {
  /** snake_case event name @example "booking_started" */
  @Matches(/^[a-z][a-z0-9_]{1,99}$/)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  anonymousId?: string;

  @IsOptional()
  @IsObject()
  properties?: Record<string, unknown>;

  /** Client time; defaults to now (clamped to the last 7 days) */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  occurredAt?: Date;
}

export class AnalyticsBatchDto {
  @IsEnum(ClientApp)
  app!: ClientApp;

  /** @example "android" */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  platform?: string;

  /** @example "1.4.2" */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  appVersion?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AnalyticsEventInputDto)
  events!: AnalyticsEventInputDto[];
}

export class MetricQueryDto {
  /** @example "new_users" */
  @IsString()
  @MaxLength(100)
  metric!: string;

  @IsLocalDate()
  from!: string;

  @IsLocalDate()
  to!: string;

  /** Breakdown value; omit for the total */
  @IsOptional()
  @IsString()
  dimension?: string;
}

export class MetricPointDto {
  date!: string;
  dimension!: string;
  value!: number;
}

export class RecomputeDto {
  /** Dhaka-local date to (re)compute @example "2026-12-06" */
  @IsLocalDate()
  date!: string;
}

export class OverviewDto {
  users!: { total: number; newToday: number; activeToday: number };
  pets!: number;
  subscriptions!: { trialing: number; active: number; pastDue: number };
  vets!: { approved: number; pending: number };
  sellers!: { approved: number; pending: number };
  clinics!: { approved: number; pending: number };
  bookings!: { today: number; upcoming: number };
  orders!: { today: number; awaitingAction: number };
  revenueTodayMinor!: number;
  openTickets!: number;
  flaggedReviews!: number;
}
