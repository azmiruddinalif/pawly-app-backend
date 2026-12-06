import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsInt, IsNumber, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { HealthRecordDto } from './health-record.dto';
import { PetDto } from './pet.dto';

export const TIMELINE_KINDS = ['HEALTH_RECORD', 'WEIGHT', 'CONSULTATION', 'SYMPTOM'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export class TimelineItemDto {
  id!: string;
  @ApiProperty({ enum: TIMELINE_KINDS })
  kind!: TimelineKind;
  /** HealthRecordType for records @example "VACCINE" */
  type!: string | null;
  /** @example "Rabies vaccine" */
  title!: string;
  /** @example "Next dose 2027-03-10" */
  subtitle!: string | null;
  /** @example "💉" */
  emoji!: string;
  /** When it happened @example "2026-03-10T00:00:00.000Z" */
  at!: Date;
}

export class TimelineQueryDto {
  /** Items before this instant (pagination) */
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

export class TimelinePageDto {
  items!: TimelineItemDto[];
  nextBefore!: Date | null;
}

export class CreateWeightDto {
  /** @example 12.4 */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(500)
  weightKg!: number;

  /** Defaults to now */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  measuredAt?: Date;
}

export class WeightEntryDto {
  id!: string;
  weightKg!: number;
  measuredAt!: Date;
  /** manual, log, vet */
  source!: string;
}

export class WeightHistoryDto {
  latestKg!: number | null;
  /** Change since the first entry in the list @example -0.4 */
  changeKg!: number | null;
  entries!: WeightEntryDto[];
}

export class PassportDto {
  pet!: PetDto;
  vaccines!: HealthRecordDto[];
  allergies!: HealthRecordDto[];
  conditions!: HealthRecordDto[];
  /** Courses that have not ended */
  currentMedications!: HealthRecordDto[];
  lastDeworming!: HealthRecordDto | null;
  latestWeightKg!: number | null;
  healthNote!: string | null;
  generatedAt!: Date;
}

export class CreateAccessGrantDto {
  /** Share with a vet… */
  @ValidateIf((dto: CreateAccessGrantDto) => !dto.clinicId)
  @IsUUID()
  vetProfileId?: string;

  /** …or with a clinic (all its vets and staff) */
  @ValidateIf((dto: CreateAccessGrantDto) => !dto.vetProfileId)
  @IsUUID()
  clinicId?: string;

  /** Days until access ends automatically (default 30, max 365) @example 30 */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

export class AccessGrantDto {
  id!: string;
  vetProfileId!: string | null;
  /** @example "Dr. Nusrat Jahan" */
  vetName!: string | null;
  clinicId!: string | null;
  clinicName!: string | null;
  bookingId!: string | null;
  startsAt!: Date;
  expiresAt!: Date | null;
  revokedAt!: Date | null;
  active!: boolean;
  createdAt!: Date;
}

export class AccessLogDto {
  id!: string;
  actorUserId!: string;
  /** @example "Dr. Nusrat Jahan" */
  actorName!: string | null;
  /** @example "records.read" */
  action!: string;
  grantId!: string | null;
  createdAt!: Date;
}
