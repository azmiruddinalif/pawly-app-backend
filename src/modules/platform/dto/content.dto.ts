import { ApiProperty, PartialType } from '@nestjs/swagger';
import { ClientApp, ContentStatus, Language, LeadStatus, LeadType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEmail,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class LanguageQueryDto {
  @IsOptional()
  @IsEnum(Language)
  lang?: Language;

  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;
}

// Content blocks

export class ContentBlockInputDto {
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  title?: string;

  /** Any JSON the client renders @example {"headline": "Every pet deserves Pawly", "cta": "Join the waitlist"} */
  @IsObject()
  body!: Record<string, unknown>;

  @IsOptional()
  @IsEnum(ContentStatus)
  status?: ContentStatus;
}

export class ContentBlockDto {
  key!: string;
  @ApiProperty({ enum: Language })
  language!: Language;
  title!: string | null;
  body!: Record<string, unknown>;
  @ApiProperty({ enum: ContentStatus })
  status!: ContentStatus;
  updatedAt!: Date;
}

// FAQ

export class FaqInputDto {
  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;

  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  /** @example "Subscriptions" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  category?: string;

  @Trim()
  @IsString()
  @Length(5, 300)
  question!: string;

  @Trim()
  @IsString()
  @Length(2, 4000)
  answer!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsEnum(ContentStatus)
  status?: ContentStatus;
}

export class UpdateFaqDto extends PartialType(FaqInputDto) {}

export class FaqDto {
  id!: string;
  @ApiProperty({ enum: ClientApp })
  app!: ClientApp;
  @ApiProperty({ enum: Language })
  language!: Language;
  category!: string | null;
  question!: string;
  answer!: string;
  sortOrder!: number;
  @ApiProperty({ enum: ContentStatus })
  status!: ContentStatus;
}

// Blog

export class BlogPostInputDto {
  @Matches(SLUG)
  @Length(3, 200)
  slug!: string;

  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  @Trim()
  @IsString()
  @Length(3, 200)
  title!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  excerpt?: string;

  /** Markdown */
  @IsString()
  @Length(10, 100_000)
  body!: string;

  /** Completed public upload (purpose CONTENT_IMAGE) */
  @IsOptional()
  @IsUUID()
  coverFileId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsEnum(ContentStatus)
  status?: ContentStatus;
}

export class UpdateBlogPostDto extends PartialType(BlogPostInputDto) {}

export class BlogQueryDto extends LanguageQueryDto {
  @IsOptional()
  @IsString()
  tag?: string;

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

export class BlogPostSummaryDto {
  id!: string;
  slug!: string;
  @ApiProperty({ enum: Language })
  language!: Language;
  title!: string;
  excerpt!: string | null;
  coverUrl!: string | null;
  tags!: string[];
  @ApiProperty({ enum: ContentStatus })
  status!: ContentStatus;
  publishedAt!: Date | null;
}

export class BlogPostDto extends BlogPostSummaryDto {
  body!: string;
  authorName!: string | null;
  updatedAt!: Date;
}

// Banners

export class BannerInputDto {
  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;

  /** @example "home.top" */
  @Trim()
  @IsString()
  @Length(2, 50)
  placement!: string;

  @Trim()
  @IsString()
  @Length(2, 150)
  title!: string;

  /** Completed public upload (purpose CONTENT_IMAGE) */
  @IsUUID()
  imageFileId!: string;

  /** Deep link or https URL @example "pawly://shop/category/dog-food" */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  linkUrl?: string;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startsAt?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endsAt?: Date;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateBannerDto extends PartialType(BannerInputDto) {}

export class BannerQueryDto {
  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;

  @IsOptional()
  @IsString()
  placement?: string;
}

export class BannerDto {
  id!: string;
  @ApiProperty({ enum: ClientApp })
  app!: ClientApp;
  placement!: string;
  title!: string;
  imageUrl!: string;
  linkUrl!: string | null;
  startsAt!: Date | null;
  endsAt!: Date | null;
  sortOrder!: number;
  isActive!: boolean;
}

// Leads (website forms)

export class CreateLeadDto {
  @IsEnum(LeadType)
  type!: LeadType;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(150)
  name?: string;

  @ValidateIf((dto: CreateLeadDto) => !dto.phone)
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ValidateIf((dto: CreateLeadDto) => !dto.email)
  @Matches(/^\+?[0-9]{10,15}$/)
  phone?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  message?: string;

  /** Extra form fields (clinic name, pet type …) */
  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;

  /** utm_source / page @example "landing-hero" */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  source?: string;

  /** Hidden honeypot field; must stay empty */
  @IsOptional()
  @IsString()
  @MaxLength(0)
  website?: string;
}

export class LeadQueryDto {
  @IsOptional()
  @IsEnum(LeadType)
  type?: LeadType;

  @IsOptional()
  @IsEnum(LeadStatus)
  status?: LeadStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class UpdateLeadDto {
  @IsEnum(LeadStatus)
  status!: LeadStatus;
}

export class LeadDto {
  id!: string;
  @ApiProperty({ enum: LeadType })
  type!: LeadType;
  name!: string | null;
  email!: string | null;
  phone!: string | null;
  city!: string | null;
  message!: string | null;
  data!: Record<string, unknown> | null;
  source!: string | null;
  @ApiProperty({ enum: LeadStatus })
  status!: LeadStatus;
  createdAt!: Date;
}

// Help center

export class HelpArticleInputDto {
  @Matches(SLUG)
  @Length(3, 200)
  slug!: string;

  @IsOptional()
  @IsEnum(ClientApp)
  app?: ClientApp;

  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  /** @example "Bookings" */
  @Trim()
  @IsString()
  @Length(2, 50)
  category!: string;

  @Trim()
  @IsString()
  @Length(3, 200)
  title!: string;

  /** Markdown */
  @IsString()
  @Length(10, 50_000)
  body!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsEnum(ContentStatus)
  status?: ContentStatus;
}

export class UpdateHelpArticleDto extends PartialType(HelpArticleInputDto) {}

export class HelpQueryDto extends LanguageQueryDto {
  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class HelpArticleDto {
  id!: string;
  slug!: string;
  @ApiProperty({ enum: ClientApp })
  app!: ClientApp;
  @ApiProperty({ enum: Language })
  language!: Language;
  category!: string;
  title!: string;
  body!: string;
  sortOrder!: number;
  @ApiProperty({ enum: ContentStatus })
  status!: ContentStatus;
  updatedAt!: Date;
}

export class UrlDto {
  @IsUrl()
  url!: string;
}
