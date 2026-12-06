import { ApiProperty } from '@nestjs/swagger';
import { ReviewStatus, ReviewTarget } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';

class ReviewBodyDto {
  /** 1–5 stars @example 5 */
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  /** @example "Very patient and explained everything clearly." */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  text?: string;

  /** Completed public uploads (purpose REVIEW_PHOTO) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  photoFileIds?: string[];
}

export class CreateVetReviewDto extends ReviewBodyDto {
  /** A completed booking of yours */
  @IsUUID()
  bookingId!: string;
}

export class CreateProductReviewDto extends ReviewBodyDto {
  /** An item from one of your delivered orders */
  @IsUUID()
  orderItemId!: string;
}

export class CreateSellerReviewDto extends ReviewBodyDto {
  /** One of your delivered orders */
  @IsUUID()
  orderId!: string;
}

export class UpdateReviewDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  text?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  photoFileIds?: string[];
}

export class ReplyReviewDto {
  /** @example "Thank you! Glad Milo is feeling better." */
  @Trim()
  @IsString()
  @Length(2, 2000)
  reply!: string;
}

export class ReportReviewDto {
  /** @example "Contains a phone number / spam" */
  @Trim()
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class ReviewQueryDto {
  @IsOptional()
  @IsIn(['recent', 'highest', 'lowest'])
  sort?: 'recent' | 'highest' | 'lowest';

  /** Only this star rating */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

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

export class AdminReviewQueryDto extends ReviewQueryDto {
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;

  @IsOptional()
  @IsEnum(ReviewTarget)
  target?: ReviewTarget;
}

export class ModerateReviewDto {
  @IsEnum(ReviewStatus)
  status!: ReviewStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReviewDto {
  id!: string;
  @ApiProperty({ enum: ReviewTarget })
  target!: ReviewTarget;
  vetProfileId!: string | null;
  productId!: string | null;
  sellerId!: string | null;
  rating!: number;
  text!: string | null;
  photoUrls!: string[];
  /** Masked for privacy, e.g. "Rahim K." */
  authorName!: string;
  reply!: string | null;
  repliedAt!: Date | null;
  @ApiProperty({ enum: ReviewStatus })
  status!: ReviewStatus;
  isMine!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
}

export class RatingSummaryDto {
  average!: number;
  count!: number;
  /** Count per star, index 0 = 1 star @example [0, 1, 2, 10, 40] */
  distribution!: number[];
}

export class ReviewPageDto {
  summary!: RatingSummaryDto;
  items!: ReviewDto[];
  total!: number;
}

export class AdminReviewDto extends ReviewDto {
  authorUserId!: string;
  reportCount!: number;
  reports!: { reason: string; reporterUserId: string; createdAt: Date }[];
}
