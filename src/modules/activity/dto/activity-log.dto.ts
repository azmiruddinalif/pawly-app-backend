import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { ActivityType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDate,
  IsEnum,
  IsInt,
  IsNumber,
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

export class CreateActivityLogDto {
  @IsEnum(ActivityType)
  type!: ActivityType;

  /** When it happened; defaults to now. Offline clients send their own time. @example "2026-12-06T08:15:00.000Z" */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  occurredAt?: Date;

  /** End time for sleep, walk or play @example "2026-12-06T08:45:00.000Z" */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endedAt?: Date;

  /** Amount (grams of food, ml of water, minutes, kg for WEIGHT) @example 150 */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99_999)
  quantity?: number;

  /** Defaults per type (g, ml, min, kg) @example "g" */
  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 20)
  unit?: string;

  /** @example "Ate everything, very happy 😋" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  note?: string;

  /** Completed uploads with purpose ACTIVITY_PHOTO (max 4) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsUUID('4', { each: true })
  photoFileIds?: string[];

  /** Also marks this routine occurrence done (with `routineScheduledFor`) */
  @IsOptional()
  @IsUUID()
  routineId?: string;

  /** The routine occurrence instant from the schedule @example "2026-12-06T02:00:00.000Z" */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  routineScheduledFor?: Date;

  /** Client-generated key (e.g. a UUID) so offline retries never create duplicates @example "6f1c1a8e-8a9b-4d0b-9a55-0b3e2f8d4a11" */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{8,100}$/, {
    message: 'idempotencyKey must be 8-100 letters, digits or _.:-',
  })
  idempotencyKey?: string;
}

export class UpdateActivityLogDto extends PartialType(
  OmitType(CreateActivityLogDto, [
    'type',
    'routineId',
    'routineScheduledFor',
    'idempotencyKey',
  ] as const),
) {}

export class SyncActivityLogItemDto extends CreateActivityLogDto {
  @IsUUID()
  petId!: string;

  /** Required for sync so replays are safe */
  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{8,100}$/, {
    message: 'idempotencyKey must be 8-100 letters, digits or _.:-',
  })
  declare idempotencyKey: string;
}

export class SyncActivityLogsDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SyncActivityLogItemDto)
  logs!: SyncActivityLogItemDto[];
}

export class ActivityLoggerDto {
  userId!: string;
  displayName!: string | null;
}

export class ActivityEntryDto {
  id!: string;
  /** ACTIVITY for quick logs, ROUTINE for routine check-offs */
  @ApiProperty({ enum: ['ACTIVITY', 'ROUTINE'] })
  kind!: 'ACTIVITY' | 'ROUTINE';
  petId!: string;
  petName!: string;
  /** ActivityType for quick logs, RoutineType for routines @example "MEAL" */
  type!: string;
  /** @example "Meal" */
  label!: string;
  /** @example "🍖" */
  emoji!: string;
  occurredAt!: Date;
  endedAt!: Date | null;
  durationMinutes!: number | null;
  quantity!: number | null;
  unit!: string | null;
  note!: string | null;
  photoUrls!: string[];
  routineId!: string | null;
  /** DONE or SKIPPED for routine entries */
  routineStatus!: string | null;
  loggedBy!: ActivityLoggerDto | null;
  createdAt!: Date;
}

export class SyncResultItemDto {
  idempotencyKey!: string;
  @ApiProperty({ enum: ['created', 'duplicate', 'failed'] })
  status!: 'created' | 'duplicate' | 'failed';
  log!: ActivityEntryDto | null;
  /** @example "PET_NOT_FOUND" */
  error!: string | null;
}

export class SyncResultDto {
  results!: SyncResultItemDto[];
}

export class JournalQueryDto {
  @IsOptional()
  @IsUUID()
  petId?: string;

  /** Only these types (comma-separated) @example "MEAL,WALK" */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @IsEnum(ActivityType, { each: true })
  types?: ActivityType[];

  /** Include routine check-offs (default true) */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  includeRoutines?: boolean;

  /** Entries before this instant @example "2026-12-06T00:00:00.000Z" */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  before?: Date;

  /** Entries at or after this instant */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  after?: Date;

  /** @example 30 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class JournalPageDto {
  items!: ActivityEntryDto[];
  /** Pass as `before` to load older entries; null at the end */
  nextBefore!: Date | null;
}

export class ActivityTypeDto {
  @ApiProperty({ enum: ActivityType })
  type!: ActivityType;
  label!: string;
  labelBn!: string;
  emoji!: string;
  unit!: string | null;
  timed!: boolean;
}

export class TodayPetDto {
  petId!: string;
  name!: string;
  imageUrl!: string | null;
  /** Number of logs per type today @example {"MEAL": 2, "WALK": 1} */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  counts!: Record<string, number>;
  meals!: number;
  waterMl!: number;
  walkMinutes!: number;
  playMinutes!: number;
  sleepMinutes!: number;
  toiletBreaks!: number;
  lastMealAt!: Date | null;
  lastWalkAt!: Date | null;
  lastToiletAt!: Date | null;
  routinesDone!: number;
  routinesTotal!: number;
  /** True → show the "log something" nudge */
  nothingLoggedYet!: boolean;
}

export class TodaySummaryDto {
  /** @example "2026-12-06" */
  date!: string;
  timezone!: string;
  pets!: TodayPetDto[];
}

export class PatternMetricDto {
  /** @example "walkMinutesPerDay" */
  key!: string;
  /** @example "Walk minutes per day" */
  label!: string;
  thisWeek!: number;
  lastWeek!: number;
  /** null when last week is 0 @example -25 */
  changePercent!: number | null;
}

export class PatternDayDto {
  /** @example "2026-12-06" */
  date!: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  counts!: Record<string, number>;
}

export class WeeklyPatternsDto {
  petId!: string;
  /** First day of this week window (7 days ending today) */
  from!: string;
  to!: string;
  days!: PatternDayDto[];
  metrics!: PatternMetricDto[];
  /** Typical local hour for meals and walks @example {"MEAL": "08:00", "WALK": "18:00"} */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  usualTimes!: Record<string, string>;
  weightChangeKg!: number | null;
  /** Plain-language observations (not medical advice) */
  insights!: string[];
}
