import { HealthRecordType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IfPresent, Trim } from '../../../common/dto/validation';
import { IsLocalDate } from '../../../common/time/validators';
import { FileDto } from '../../files/dto/file.dto';

const MAX_RECORDS_PER_TYPE = 50;

export class HealthRecordInputDto {
  /** Vaccine / injury / disease / allergen name @example "Rabies" */
  @Trim()
  @IsString()
  @Length(1, 200)
  name!: string;

  /** Date given, diagnosed or occurred (YYYY-MM-DD) @example "2026-03-10" */
  @IsOptional()
  @IsLocalDate()
  date?: string | null;

  /** Vaccines: next dose due (YYYY-MM-DD); triggers a reminder notification @example "2027-03-10" */
  @IsOptional()
  @IsLocalDate()
  nextDueDate?: string | null;

  /** @example "Mild swelling afterwards" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  /** Medications: last day of the course (YYYY-MM-DD) @example "2026-12-20" */
  @IsOptional()
  @IsLocalDate()
  endDate?: string | null;

  /** Medications/prescriptions @example "1 tablet (250 mg)" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  dosage?: string | null;

  /** @example "Twice a day after meals" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  frequency?: string | null;

  /** @example "Dr. Nusrat Jahan" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  vetName?: string | null;

  /** @example "Dhaka Pet Care" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(150)
  clinicName?: string | null;

  /** Completed private uploads (purpose HEALTH_DOCUMENT): lab reports, certificates, prescriptions (max 10) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  attachmentFileIds?: string[];
}

export class CreateHealthRecordDto extends HealthRecordInputDto {
  @IsEnum(HealthRecordType)
  type!: HealthRecordType;
}

export class UpdateHealthRecordDto {
  @IfPresent()
  @IsEnum(HealthRecordType)
  type?: HealthRecordType;

  @IfPresent()
  @Trim()
  @IsString()
  @Length(1, 200)
  name?: string;

  @IsOptional()
  @IsLocalDate()
  date?: string | null;

  @IsOptional()
  @IsLocalDate()
  nextDueDate?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsOptional()
  @IsLocalDate()
  endDate?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  dosage?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  frequency?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  vetName?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(150)
  clinicName?: string | null;

  /** Replaces the attachment list */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  attachmentFileIds?: string[];
}

/** Pet creation screen 2 (Health Info): saved in one request. Records are added, not replaced. */
export class SaveHealthInfoDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECORDS_PER_TYPE)
  @ValidateNested({ each: true })
  @Type(() => HealthRecordInputDto)
  vaccines?: HealthRecordInputDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECORDS_PER_TYPE)
  @ValidateNested({ each: true })
  @Type(() => HealthRecordInputDto)
  injuries?: HealthRecordInputDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECORDS_PER_TYPE)
  @ValidateNested({ each: true })
  @Type(() => HealthRecordInputDto)
  diseases?: HealthRecordInputDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECORDS_PER_TYPE)
  @ValidateNested({ each: true })
  @Type(() => HealthRecordInputDto)
  allergies?: HealthRecordInputDto[];

  /** Free-text health note; send null to clear @example "Prefers wet food" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class HealthRecordDto {
  id!: string;
  type!: HealthRecordType;
  name!: string;
  /** @example "2026-03-10" */
  date!: string | null;
  /** @example "2027-03-10" */
  nextDueDate!: string | null;
  /** @example "2026-12-20" */
  endDate!: string | null;
  dosage!: string | null;
  frequency!: string | null;
  vetName!: string | null;
  clinicName!: string | null;
  notes!: string | null;
  /** Signed, short-lived URLs for private documents */
  attachments!: FileDto[];
  /** Written by a vet during a consultation */
  addedByVet!: boolean;
  consultationId!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class HealthInfoDto {
  vaccines!: HealthRecordDto[];
  injuries!: HealthRecordDto[];
  diseases!: HealthRecordDto[];
  allergies!: HealthRecordDto[];
  note!: string | null;
}
