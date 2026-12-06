import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { ProductStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';

export class CategoryInputDto {
  /** @example "Dog food" */
  @Trim()
  @IsString()
  @Length(2, 100)
  name!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  nameBn?: string;

  /** @example "dog-food" */
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @Length(2, 120)
  slug!: string;

  @IsOptional()
  @IsUUID()
  parentId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsUUID()
  imageFileId?: string;
}

export class UpdateCategoryDto extends PartialType(CategoryInputDto) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CategoryDto {
  id!: string;
  parentId!: string | null;
  name!: string;
  nameBn!: string | null;
  slug!: string;
  imageUrl!: string | null;
  sortOrder!: number;
  isActive!: boolean;
  children!: CategoryDto[];
}

export class VariantInputDto {
  /** Omit to create a new variant; pass to update an existing one */
  @IsOptional()
  @IsUUID()
  id?: string;

  /** @example "RC-MINI-ADULT-2KG" */
  @Trim()
  @Matches(/^[A-Za-z0-9._-]{2,80}$/)
  sku!: string;

  /** @example "2 kg" */
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  /** Paisa @example 185000 */
  @IsInt()
  @Min(100)
  @Max(100_000_000)
  priceMinor!: number;

  @IsOptional()
  @IsInt()
  @Min(100)
  compareAtMinor?: number;

  /** Units on hand @example 40 */
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  stock!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockThreshold?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  weightGrams?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ProductInputDto {
  @IsUUID()
  categoryId!: string;

  /** @example "Royal Canin Mini Adult Dry Dog Food" */
  @Trim()
  @IsString()
  @Length(3, 200)
  name!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  brand?: string;

  /** Pet category codes @example ["DOG"] */
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  speciesTags!: string[];

  /** @example ["ADULT"] */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  tags?: string[];

  /** Completed public uploads (purpose PRODUCT_IMAGE), first is the cover */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsUUID('4', { each: true })
  imageFileIds!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants!: VariantInputDto[];

  /** DRAFT (default) or ACTIVE (listed) */
  @IsOptional()
  @IsIn([ProductStatus.DRAFT, ProductStatus.ACTIVE, ProductStatus.ARCHIVED])
  status?: ProductStatus;
}

export class UpdateProductDto extends PartialType(
  OmitType(ProductInputDto, ['variants', 'imageFileIds'] as const),
) {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsUUID('4', { each: true })
  imageFileIds?: string[];

  /** Full list: variants not included are deactivated */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants?: VariantInputDto[];
}

export class StockUpdateDto {
  /** Set the absolute on-hand stock… */
  @IsOptional()
  @IsInt()
  @Min(0)
  stock?: number;

  /** …or adjust by a delta (+ restock, − damage) */
  @IsOptional()
  @IsInt()
  delta?: number;
}

export class ProductQueryDto {
  /** Text search @example "royal canin" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Category slug (includes sub-categories) @example "dog-food" */
  @IsOptional()
  @IsString()
  category?: string;

  /** @example "DOG" */
  @IsOptional()
  @IsString()
  species?: string;

  @IsOptional()
  @IsUUID()
  sellerId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minPriceMinor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxPriceMinor?: number;

  @IsOptional()
  @IsIn(['relevance', 'newest', 'price_asc', 'price_desc', 'rating', 'popular'])
  sort?: 'relevance' | 'newest' | 'price_asc' | 'price_desc' | 'rating' | 'popular';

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

export class SellerProductQueryDto {
  @IsOptional()
  @IsIn(Object.values(ProductStatus))
  status?: ProductStatus;

  @IsOptional()
  @Trim()
  @IsString()
  q?: string;

  /** Only variants at or below their low-stock threshold */
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  lowStock?: boolean;
}

export class VariantDto {
  id!: string;
  sku!: string;
  name!: string;
  priceMinor!: number;
  compareAtMinor!: number | null;
  currency!: string;
  /** Units that can be bought now (stock minus reserved) */
  available!: number;
  inStock!: boolean;
  weightGrams!: number | null;
  isActive!: boolean;
}

export class SellerVariantDto extends VariantDto {
  stock!: number;
  reserved!: number;
  lowStockThreshold!: number;
}

export class ProductSummaryDto {
  id!: string;
  slug!: string;
  name!: string;
  brand!: string | null;
  imageUrl!: string | null;
  /** Lowest active variant price */
  priceMinor!: number;
  compareAtMinor!: number | null;
  currency!: string;
  ratingAverage!: number;
  ratingCount!: number;
  soldCount!: number;
  inStock!: boolean;
  sellerId!: string;
  sellerName!: string;
}

export class ProductDetailDto extends ProductSummaryDto {
  description!: string | null;
  categoryId!: string;
  categoryName!: string;
  speciesTags!: string[];
  tags!: string[];
  imageUrls!: string[];
  variants!: VariantDto[];
  @ApiProperty({ enum: ProductStatus })
  status!: ProductStatus;
}

export class SellerProductDto extends OmitType(ProductDetailDto, ['variants'] as const) {
  variants!: SellerVariantDto[];
  createdAt!: Date;
  updatedAt!: Date;
}

export class ProductPageDto {
  items!: ProductSummaryDto[];
  total!: number;
}

export class AdminProductStatusDto {
  @IsIn([ProductStatus.ACTIVE, ProductStatus.BLOCKED, ProductStatus.ARCHIVED])
  status!: ProductStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AdminProductQueryDto extends ProductQueryDto {
  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;
}
