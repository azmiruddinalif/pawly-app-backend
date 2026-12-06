import { RoutineLogStatus } from '@prisma/client';
import { IsEnum, IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { IfPresent, Trim } from '../../../common/dto/validation';

export class CreateRoutineLogDto {
  @IsUUID()
  routineId!: string;

  /** The occurrence being logged, exactly as returned in `scheduledFor` by the dashboard/activity log @example "2026-12-06T02:00:00.000Z" */
  @IsISO8601({ strict: true })
  scheduledFor!: string;

  /** DONE or SKIPPED. Logging the same occurrence again overwrites it. */
  @IsEnum(RoutineLogStatus)
  status!: RoutineLogStatus;

  /** @example "Ate half the bowl" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdateRoutineLogDto {
  @IfPresent()
  @IsEnum(RoutineLogStatus)
  status?: RoutineLogStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class RoutineLogDto {
  id!: string;
  routineId!: string;
  petId!: string;
  scheduledFor!: Date;
  status!: RoutineLogStatus;
  note!: string | null;
  loggedAt!: Date;
  loggedByUserId!: string;
}
