import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class PaginationQueryDto {
  /** 1-based page number */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  /** Items per page */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class PageMetaDto {
  page!: number;
  limit!: number;
  total!: number;
  totalPages!: number;
}

export function pageMeta(page: number, limit: number, total: number): PageMetaDto {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}
