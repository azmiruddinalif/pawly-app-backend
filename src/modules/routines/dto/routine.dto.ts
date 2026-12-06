import { RoutineFrequency, RoutineType } from '@prisma/client';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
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
import { IfPresent, Trim } from '../../../common/dto/validation';
import { LOCAL_TIME_PATTERN } from '../../../common/time/local-date';
import { IsIanaTimezone, IsLocalDate } from '../../../common/time/validators';

export class CreateRoutineDto {
  @IsUUID()
  petId!: string;

  /** @example "Morning walk" */
  @Trim()
  @IsString()
  @Length(1, 100)
  title!: string;

  @IsEnum(RoutineType)
  type!: RoutineType;

  /** Defaults to the type's emoji @example "🦮" */
  @IsOptional()
  @IsString()
  @Length(1, 16)
  emoji?: string;

  /** @example "Use the long leash" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  /** ONCE (on startDate), DAILY, or WEEKLY (on daysOfWeek) */
  @IsEnum(RoutineFrequency)
  frequency!: RoutineFrequency;

  /** Required for WEEKLY: ISO weekdays, 1 = Monday … 7 = Sunday @example [1, 3, 5] */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  daysOfWeek?: number[];

  /** Local times of day, 24-hour HH:mm @example ["07:30", "18:00"] */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ArrayUnique()
  @Matches(LOCAL_TIME_PATTERN, { each: true, message: 'each time must be HH:mm (24-hour)' })
  times!: string[];

  /** First day (YYYY-MM-DD); defaults to today @example "2026-12-06" */
  @IsOptional()
  @IsLocalDate()
  startDate?: string;

  /** Last day, inclusive; omit for no end @example "2027-06-30" */
  @IsOptional()
  @IsLocalDate()
  endDate?: string | null;

  /** Defaults to the user's timezone @example "Asia/Dhaka" */
  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;

  /** Send reminder and missed alerts (default true) */
  @IsOptional()
  @IsBoolean()
  remindersEnabled?: boolean;

  /** Remind this many minutes before (default 0 = at the time) @example 10 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  reminderMinutesBefore?: number;
}

export class UpdateRoutineDto {
  @IfPresent()
  @Trim()
  @IsString()
  @Length(1, 100)
  title?: string;

  @IfPresent()
  @IsEnum(RoutineType)
  type?: RoutineType;

  /** Send null to use the type's default emoji */
  @IsOptional()
  @IsString()
  @Length(1, 16)
  emoji?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;

  @IfPresent()
  @IsEnum(RoutineFrequency)
  frequency?: RoutineFrequency;

  @IfPresent()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  daysOfWeek?: number[];

  @IfPresent()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ArrayUnique()
  @Matches(LOCAL_TIME_PATTERN, { each: true, message: 'each time must be HH:mm (24-hour)' })
  times?: string[];

  @IfPresent()
  @IsLocalDate()
  startDate?: string;

  @IsOptional()
  @IsLocalDate()
  endDate?: string | null;

  @IfPresent()
  @IsIanaTimezone()
  timezone?: string;

  @IfPresent()
  @IsBoolean()
  remindersEnabled?: boolean;

  @IfPresent()
  @IsInt()
  @Min(0)
  @Max(1440)
  reminderMinutesBefore?: number;

  /** Pause (false) or resume (true) the routine */
  @IfPresent()
  @IsBoolean()
  isActive?: boolean;
}

export class RoutinePetDto {
  id!: string;
  name!: string;
  imageUrl!: string | null;
}

export class RoutineDto {
  id!: string;
  pet!: RoutinePetDto;
  /** @example "Morning walk" */
  title!: string;
  type!: RoutineType;
  /** @example "🦮" */
  emoji!: string;
  notes!: string | null;
  frequency!: RoutineFrequency;
  /** @example [1, 3, 5] */
  daysOfWeek!: number[];
  /** @example ["07:30", "18:00"] */
  times!: string[];
  /** @example "Asia/Dhaka" */
  timezone!: string;
  /** @example "2026-12-06" */
  startDate!: string;
  endDate!: string | null;
  remindersEnabled!: boolean;
  reminderMinutesBefore!: number;
  isActive!: boolean;
  /** @example "Every day at 07:30, 18:00" */
  scheduleLabel!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export class RoutineTypeDto {
  type!: RoutineType;
  /** @example "Walk" */
  label!: string;
  /** @example "🦮" */
  emoji!: string;
}
