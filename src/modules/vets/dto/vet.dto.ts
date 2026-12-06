import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { ConsultMode, VerificationStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { LOCAL_TIME_PATTERN } from '../../../common/time/local-date';
import { IsIanaTimezone, IsLocalDate } from '../../../common/time/validators';
import { FileDto } from '../../files/dto/file.dto';

export class ApplyVetDto {
  /** Bangladesh Veterinary Council registration number @example "BVC-12345" */
  @Trim()
  @IsString()
  @Length(3, 50)
  registrationNumber!: string;

  /** @example "DVM, MS (Surgery)" */
  @Trim()
  @IsString()
  @Length(2, 200)
  qualification!: string;

  /** @example ["Small animals", "Dermatology"] */
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @Length(2, 60, { each: true })
  specialities!: string[];

  /** Category codes @example ["DOG", "CAT"] */
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  speciesTreated!: string[];

  /** @example ["Bangla", "English"] */
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true })
  languages!: string[];

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  bio?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(70)
  yearsOfExperience?: number;

  /** Chat consult fee, paisa @example 50000 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  chatFeeMinor?: number;

  /** Chamber visit fee, paisa @example 80000 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  visitFeeMinor?: number;

  /** Cal.com / Calendly link for EXTERNAL bookings @example "https://cal.com/dr-nusrat" */
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  externalBookingUrl?: string;

  /** Completed private uploads (purpose VET_DOCUMENT): BVC certificate, NID, degree */
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  documentFileIds!: string[];

  /** Completed public upload (purpose AVATAR) */
  @IsOptional()
  @IsUUID()
  photoFileId?: string;
}

export class UpdateVetDto extends PartialType(ApplyVetDto) {
  @IsOptional()
  @IsBoolean()
  isAcceptingBookings?: boolean;
}

export class VetChamberDto {
  id!: string;
  name!: string;
  address!: string;
  area!: string | null;
  city!: string;
  latitude!: number;
  longitude!: number;
  phone!: string | null;
  clinicId!: string | null;
  clinicName!: string | null;
  /** Distance from the search point, km @example 2.4 */
  distanceKm!: number | null;
}

export class VetSummaryDto {
  id!: string;
  /** @example "Dr. Nusrat Jahan" */
  name!: string;
  photoUrl!: string | null;
  qualification!: string;
  specialities!: string[];
  speciesTreated!: string[];
  languages!: string[];
  yearsOfExperience!: number | null;
  chatFeeMinor!: number | null;
  visitFeeMinor!: number | null;
  currency!: string;
  ratingAverage!: number;
  ratingCount!: number;
  /** Modes the vet currently offers */
  @ApiProperty({ enum: ConsultMode, isArray: true })
  modes!: ConsultMode[];
  externalBookingUrl!: string | null;
  /** Nearest chamber distance, km */
  distanceKm!: number | null;
  nextAvailableAt!: Date | null;
}

export class VetReviewSnippetDto {
  id!: string;
  rating!: number;
  text!: string | null;
  authorName!: string;
  reply!: string | null;
  createdAt!: Date;
}

export class VetDetailDto extends VetSummaryDto {
  bio!: string | null;
  registrationNumber!: string;
  chambers!: VetChamberDto[];
  recentReviews!: VetReviewSnippetDto[];
}

export class MyVetProfileDto extends VetDetailDto {
  @ApiProperty({ enum: VerificationStatus })
  status!: VerificationStatus;
  rejectionReason!: string | null;
  isAcceptingBookings!: boolean;
  documents!: FileDto[];
  /** Plan status for the Independent Vet plan */
  subscriptionActive!: boolean;
}

export class VetSearchQueryDto {
  /** Search near this point (required for CLINIC_VISIT) @example 23.7808 */
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  /** @example 90.4152 */
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  lng?: number;

  /** Default 10 km, max 50 @example 10 */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(50)
  radiusKm?: number;

  @IsOptional()
  @IsEnum(ConsultMode)
  mode?: ConsultMode;

  /** Category code @example "CAT" */
  @IsOptional()
  @Trim()
  @IsString()
  species?: string;

  /** @example "Dermatology" */
  @IsOptional()
  @Trim()
  @IsString()
  speciality?: string;

  /** @example "Bangla" */
  @IsOptional()
  @Trim()
  @IsString()
  language?: string;

  /** Name or text search @example "nusrat" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Max fee in paisa for the chosen mode */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxFeeMinor?: number;

  @IsOptional()
  @IsIn(['distance', 'rating', 'fee'])
  sort?: 'distance' | 'rating' | 'fee';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class VetSearchResultDto {
  items!: VetSummaryDto[];
  total!: number;
}

export class ChamberInputDto {
  /** @example "Pet Care Chamber, Gulshan" */
  @Trim()
  @IsString()
  @Length(2, 150)
  name!: string;

  /** @example "House 12, Road 45, Gulshan 2" */
  @Trim()
  @IsString()
  @Length(5, 300)
  address!: string;

  /** @example "Gulshan" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  area?: string;

  /** @example "Dhaka" */
  @Trim()
  @IsString()
  @Length(2, 100)
  city!: string;

  @IsLatitude()
  latitude!: number;

  @IsLongitude()
  longitude!: number;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;
}

export class UpdateChamberDto extends PartialType(ChamberInputDto) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class AvailabilityRuleInputDto {
  @IsEnum(ConsultMode)
  mode!: ConsultMode;

  /** Required for CLINIC_VISIT */
  @IsOptional()
  @IsUUID()
  chamberId?: string;

  /** ISO weekday 1 = Monday … 7 = Sunday @example 1 */
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek!: number;

  /** @example "17:00" */
  @Matches(LOCAL_TIME_PATTERN, { message: 'startTime must be HH:mm' })
  startTime!: string;

  /** @example "21:00" */
  @Matches(LOCAL_TIME_PATTERN, { message: 'endTime must be HH:mm' })
  endTime!: string;

  /** @example 20 */
  @IsInt()
  @Min(10)
  @Max(120)
  slotMinutes!: number;

  @IsOptional()
  @IsIanaTimezone()
  timezone?: string;
}

export class SetAvailabilityDto {
  /** Replaces all weekly rules */
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AvailabilityRuleInputDto)
  rules!: AvailabilityRuleInputDto[];
}

export class AvailabilityRuleDto extends OmitType(AvailabilityRuleInputDto, [
  'chamberId',
  'timezone',
] as const) {
  id!: string;
  chamberId!: string | null;
  timezone!: string;
}

export class LeaveInputDto {
  @IsLocalDate()
  startDate!: string;

  @IsLocalDate()
  endDate!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class LeaveDto {
  id!: string;
  startDate!: string;
  endDate!: string;
  reason!: string | null;
}

export class SlotQueryDto {
  /** First local day @example "2026-12-07" */
  @IsOptional()
  @IsLocalDate()
  from?: string;

  /** Days to show (1-14) @example 7 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(14)
  days?: number;

  @IsOptional()
  @IsEnum(ConsultMode)
  mode?: ConsultMode;

  @IsOptional()
  @IsUUID()
  chamberId?: string;
}

export class SlotDto {
  startsAt!: Date;
  endsAt!: Date;
  @ApiProperty({ enum: ConsultMode })
  mode!: ConsultMode;
  chamberId!: string | null;
  /** @example "2026-12-07" */
  localDate!: string;
  /** @example "17:20" */
  localTime!: string;
}

export class VetReviewDecisionDto {
  @IsIn([
    VerificationStatus.IN_REVIEW,
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
    VerificationStatus.SUSPENDED,
  ])
  status!: VerificationStatus;

  /** Shown to the applicant for REJECTED/SUSPENDED @example "Registration number could not be verified" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class AdminVetQueryDto {
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class VerificationEventDto {
  @ApiProperty({ enum: VerificationStatus })
  status!: VerificationStatus;
  reason!: string | null;
  actorUserId!: string | null;
  createdAt!: Date;
}

export class AdminVetDto extends MyVetProfileDto {
  userId!: string;
  email!: string | null;
  phone!: string | null;
  history!: VerificationEventDto[];
  submittedAt!: Date;
}
