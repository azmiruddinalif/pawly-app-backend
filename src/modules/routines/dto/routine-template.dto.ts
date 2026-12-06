import { ApiProperty } from '@nestjs/swagger';
import { RoutineFrequency, RoutineType } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsOptional, IsUUID } from 'class-validator';

export class RoutineTemplateQueryDto {
  /** Suggest for this pet's species and age */
  @IsUUID()
  petId!: string;
}

export class RoutineTemplateDto {
  id!: string;
  /** @example "Morning walk" */
  title!: string;
  /** @example "সকালের হাঁটা" */
  titleBn!: string | null;
  @ApiProperty({ enum: RoutineType })
  type!: RoutineType;
  emoji!: string;
  @ApiProperty({ enum: RoutineFrequency })
  frequency!: RoutineFrequency;
  daysOfWeek!: number[];
  /** @example ["07:30"] */
  times!: string[];
  notes!: string | null;
  /** The pet already has a routine created from this template */
  alreadyAdded!: boolean;
}

export class ApplyRoutineTemplatesDto {
  @IsUUID()
  petId!: string;

  /** Templates to add; omit to add every suggested template not yet added */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('4', { each: true })
  templateIds?: string[];
}
