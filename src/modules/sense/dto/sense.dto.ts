import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { Trim } from '../../../common/dto/validation';

export class SenseInsightDto {
  /** @example "WATER_SPIKE" */
  code!: string;
  @ApiProperty({ enum: ['INFO', 'WATCH', 'VET'] })
  severity!: 'INFO' | 'WATCH' | 'VET';
  title!: string;
  detail!: string;
}

export class SenseTipDto {
  code!: string;
  title!: string;
  detail!: string;
}

export class SenseUpcomingDto {
  /** @example "VACCINE" */
  kind!: string;
  /** @example "Rabies booster" */
  title!: string;
  /** @example "2026-12-12" */
  date!: string;
  /** @example 6 */
  inDays!: number;
}

export class SenseForecastDto {
  petId!: string;
  /** @example "2026-12-06" */
  from!: string;
  /** @example "2026-12-13" */
  to!: string;
  /** Vaccines, deworming and medication end dates in the next 30 days */
  upcoming!: SenseUpcomingDto[];
  /** Routine occurrences expected in the next 7 days */
  expectedRoutines!: number;
  /** Linear trend of recorded weights @example 0.05 */
  weightTrendKgPerWeek!: number | null;
  /** Projected weight in 4 weeks if the trend continues @example 12.6 */
  projectedWeightKg!: number | null;
  insights!: SenseInsightDto[];
  seasonalTips!: SenseTipDto[];
  milestones!: SenseTipDto[];
  disclaimer!: string;
}

export class SenseInsightsDto {
  petId!: string;
  insights!: SenseInsightDto[];
  disclaimer!: string;
}

export class AskSenseDto {
  /** Ask about this pet (personalises the answer) */
  @IsOptional()
  @IsUUID()
  petId?: string;

  /** @example "How much should I feed my 4 month old puppy?" */
  @Trim()
  @IsString()
  @Length(2, 1000)
  message!: string;
}

export class SenseMessageDto {
  id!: string;
  @ApiProperty({ enum: ['USER', 'SENSE'] })
  role!: 'USER' | 'SENSE';
  body!: string;
  petId!: string | null;
  topic!: string | null;
  createdAt!: Date;
}

export class SenseReplyDto {
  question!: SenseMessageDto;
  reply!: SenseMessageDto;
  /** True → show the emergency banner with "Find a vet" */
  emergency!: boolean;
  /** Quick-reply chips @example ["Book a vet consult"] */
  suggestions!: string[];
  disclaimer!: string;
}

export class SenseHistoryQueryDto {
  @IsOptional()
  @IsUUID()
  petId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
