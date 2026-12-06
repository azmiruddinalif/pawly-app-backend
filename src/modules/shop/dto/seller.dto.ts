import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { SellerRole, VerificationStatus } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { FileDto } from '../../files/dto/file.dto';
import { CreateCouponDto } from '../../promotions/dto/promotion.dto';

export class ApplySellerDto {
  /** @example "Happy Tails Pet Shop" */
  @Trim()
  @IsString()
  @Length(2, 150)
  storeName!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  about?: string;

  /** @example "+8801712345678" */
  @Trim()
  @Matches(/^\+?[0-9]{10,15}$/)
  phone!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  /** Where couriers pick up parcels @example "Shop 12, Road 7, Dhanmondi" */
  @Trim()
  @IsString()
  @Length(5, 300)
  pickupAddress!: string;

  /** @example "Dhaka" */
  @Trim()
  @IsString()
  @Length(2, 100)
  city!: string;

  /** Encrypted at rest @example "TRAD/DSCC/045678/2026" */
  @IsOptional()
  @Trim()
  @IsString()
  @Length(3, 100)
  tradeLicenseNo?: string;

  /** Owner NID number, encrypted at rest @example "1990123456789" */
  @Trim()
  @Matches(/^[0-9]{10,17}$/)
  nidNumber!: string;

  /** Completed private uploads (purpose SELLER_KYC): NID front/back, trade licence */
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  kycFileIds!: string[];

  /** Completed public upload (purpose AVATAR or PRODUCT_IMAGE) */
  @IsOptional()
  @IsUUID()
  logoFileId?: string;

  /** bkash, nagad or bank */
  @IsOptional()
  @IsIn(['bkash', 'nagad', 'bank'])
  payoutMethod?: 'bkash' | 'nagad' | 'bank';

  /** Wallet number or "bank name / branch / account no", encrypted at rest */
  @ValidateIf((dto: ApplySellerDto) => !!dto.payoutMethod)
  @Trim()
  @IsString()
  @Length(5, 200)
  payoutAccount?: string;

  @ValidateIf((dto: ApplySellerDto) => !!dto.payoutMethod)
  @Trim()
  @IsString()
  @Length(2, 150)
  payoutAccountName?: string;
}

export class UpdateSellerDto extends PartialType(
  OmitType(ApplySellerDto, ['nidNumber'] as const),
) {}

export class SellerPublicDto {
  id!: string;
  storeName!: string;
  slug!: string;
  about!: string | null;
  logoUrl!: string | null;
  city!: string;
  ratingAverage!: number;
  ratingCount!: number;
  productCount!: number;
}

export class MySellerDto extends SellerPublicDto {
  @ApiProperty({ enum: VerificationStatus })
  status!: VerificationStatus;
  rejectionReason!: string | null;
  phone!: string;
  email!: string | null;
  pickupAddress!: string;
  /** Last 4 characters only */
  tradeLicenseMasked!: string | null;
  nidMasked!: string | null;
  payoutMethod!: string | null;
  payoutAccountMasked!: string | null;
  payoutAccountName!: string | null;
  @ApiProperty({ enum: SellerRole })
  myRole!: SellerRole;
  kycDocuments!: FileDto[];
  commissionPercent!: number;
}

export class AdminSellerDto extends MySellerDto {
  ownerUserId!: string;
  /** Decrypted for verification (admins with sellers:review) */
  tradeLicenseNo!: string | null;
  nidNumber!: string | null;
  payoutAccount!: string | null;
  createdAt!: Date;
}

export class SellerReviewDecisionDto {
  @IsIn([
    VerificationStatus.IN_REVIEW,
    VerificationStatus.APPROVED,
    VerificationStatus.REJECTED,
    VerificationStatus.SUSPENDED,
  ])
  status!: VerificationStatus;

  @ValidateIf(
    (dto: SellerReviewDecisionDto) =>
      dto.status === VerificationStatus.REJECTED || dto.status === VerificationStatus.SUSPENDED,
  )
  @Trim()
  @IsString()
  @Length(3, 1000)
  reason?: string;

  /** Override the platform shop commission for this seller @example 8 */
  @IsOptional()
  commissionPercent?: number;
}

export class AdminSellerQueryDto {
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class AddSellerMemberDto {
  /** Existing Pawly user by phone or email */
  @Trim()
  @IsString()
  @Length(3, 255)
  phoneOrEmail!: string;

  @IsIn([SellerRole.MANAGER, SellerRole.STAFF])
  role!: SellerRole;
}

export class SellerMemberDto {
  userId!: string;
  name!: string;
  @ApiProperty({ enum: SellerRole })
  role!: SellerRole;
  joinedAt!: Date;
}

export class SellerCouponDto extends OmitType(CreateCouponDto, [
  'scope',
  'sellerId',
  'appliesTo',
] as const) {}
