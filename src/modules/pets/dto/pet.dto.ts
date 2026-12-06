import { PetGender } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IfPresent, Trim } from '../../../common/dto/validation';
import { IsLocalDate } from '../../../common/time/validators';
import { HealthInfoDto } from './health-record.dto';
import { PetCategoryDto } from './pet-category.dto';

/** Pet creation screen 1 (Basic). */
export class CreatePetDto {
  /** From `GET /pet-categories` */
  @IsUUID()
  categoryId!: string;

  /** @example "Bruno" */
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  /** @example "Golden Retriever" */
  @Trim()
  @IsString()
  @Length(1, 100)
  breed!: string;

  /** Optional. Send either birthDate or ageInMonths, not both @example "2023-05-14" */
  @IsOptional()
  @IsLocalDate()
  birthDate?: string | null;

  /** Optional. Age today in months; stored as an approximate birth date @example 30 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  ageInMonths?: number;

  @IsOptional()
  @IsEnum(PetGender)
  gender?: PetGender | null;

  /** @example 28.5 */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999)
  weightKg?: number | null;

  /** Spayed / neutered */
  @IsOptional()
  @IsBoolean()
  neutered?: boolean | null;

  /** @example "Golden" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  color?: string | null;

  /** Pet passport: microchip number @example "985112003456789" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  microchipId?: string | null;

  /** Pet passport number @example "BD-PP-000123" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  passportNumber?: string | null;

  /** City corporation / kennel club registration @example "DNCC-2025-0042" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  registrationNo?: string | null;

  /** Health note (can also be saved with the Health Info screen) */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  healthNote?: string | null;
}

export class UpdatePetDto {
  @IfPresent()
  @IsUUID()
  categoryId?: string;

  @IfPresent()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;

  @IfPresent()
  @Trim()
  @IsString()
  @Length(1, 100)
  breed?: string;

  /** Send null to clear */
  @IsOptional()
  @IsLocalDate()
  birthDate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  ageInMonths?: number;

  @IsOptional()
  @IsEnum(PetGender)
  gender?: PetGender | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999)
  weightKg?: number | null;

  /** Spayed / neutered */
  @IsOptional()
  @IsBoolean()
  neutered?: boolean | null;

  /** @example "Golden" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  color?: string | null;

  /** Pet passport: microchip number @example "985112003456789" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  microchipId?: string | null;

  /** Pet passport number @example "BD-PP-000123" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  passportNumber?: string | null;

  /** City corporation / kennel club registration @example "DNCC-2025-0042" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  registrationNo?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  healthNote?: string | null;
}

export class PetAgeDto {
  /** @example 2 */
  years!: number;
  /** @example 6 */
  months!: number;
  /** @example "2 yrs 6 mos" */
  label!: string;
}

export class PetDto {
  id!: string;
  /** @example "Bruno" */
  name!: string;
  /** @example "Golden Retriever" */
  breed!: string | null;
  category!: PetCategoryDto;
  /** @example "2023-05-14" */
  birthDate!: string | null;
  age!: PetAgeDto | null;
  gender!: PetGender | null;
  /** @example 28.5 */
  weightKg!: number | null;
  imageUrl!: string | null;
  healthNote!: string | null;
  neutered!: boolean | null;
  color!: string | null;
  microchipId!: string | null;
  passportNumber!: string | null;
  registrationNo!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class PetDetailDto extends PetDto {
  healthInfo!: HealthInfoDto;
}
