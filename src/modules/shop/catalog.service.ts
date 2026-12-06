import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  FilePurpose,
  type Product,
  type ProductCategory,
  ProductStatus,
  type ProductVariant,
  Prisma,
  SellerRole,
  VerificationStatus,
} from '@prisma/client';
import { DateTime } from 'luxon';
import { AuditService } from '../../common/audit/audit.service';
import { badRequest, conflict, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  type AdminProductStatusDto,
  type CategoryDto,
  type CategoryInputDto,
  type ProductDetailDto,
  type ProductInputDto,
  type ProductPageDto,
  type ProductQueryDto,
  type ProductSummaryDto,
  type SellerProductDto,
  type SellerProductQueryDto,
  type StockUpdateDto,
  type UpdateCategoryDto,
  type UpdateProductDto,
  type VariantDto,
  type VariantInputDto,
} from './dto/catalog.dto';
import { SellersService } from './sellers.service';

const productInclude = {
  variants: { orderBy: { priceMinor: 'asc' } },
  seller: { select: { id: true, storeName: true, status: true } },
  category: { select: { id: true, name: true } },
} satisfies Prisma.ProductInclude;

type ProductFull = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

const available = (variant: ProductVariant): number =>
  Math.max(0, variant.stock - variant.reserved);

/** Catalog (KAN-128): categories, products with variants and stock, public search. */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sellers: SellersService,
    private readonly files: FilesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  // ─── Categories ──────────────────────────────────────────────────────────

  async categories(includeInactive = false): Promise<CategoryDto[]> {
    const rows = await this.prisma.productCategory.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    const toDto = (row: ProductCategory): CategoryDto => ({
      id: row.id,
      parentId: row.parentId,
      name: row.name,
      nameBn: row.nameBn,
      slug: row.slug,
      imageUrl: row.imageUrl,
      sortOrder: row.sortOrder,
      isActive: row.isActive,
      children: rows.filter((child) => child.parentId === row.id).map(toDto),
    });
    return rows.filter((row) => !row.parentId).map(toDto);
  }

  async createCategory(userId: string, dto: CategoryInputDto): Promise<CategoryDto[]> {
    const imageUrl = dto.imageFileId
      ? await this.imageUrls(userId, [dto.imageFileId]).then((urls) => urls[0])
      : undefined;
    try {
      await this.prisma.productCategory.create({
        data: {
          name: dto.name,
          nameBn: dto.nameBn,
          slug: dto.slug,
          parentId: dto.parentId,
          sortOrder: dto.sortOrder ?? 0,
          imageUrl,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('SLUG_TAKEN', 'That slug is taken');
      throw error;
    }
    return this.categories(true);
  }

  async updateCategory(
    userId: string,
    categoryId: string,
    dto: UpdateCategoryDto,
  ): Promise<CategoryDto[]> {
    if (dto.parentId === categoryId)
      throw badRequest('INVALID_PARENT', 'A category cannot be its own parent');
    const imageUrl = dto.imageFileId
      ? await this.imageUrls(userId, [dto.imageFileId]).then((urls) => urls[0])
      : undefined;
    const result = await this.prisma.productCategory.updateMany({
      where: { id: categoryId },
      data: {
        name: dto.name,
        nameBn: dto.nameBn,
        slug: dto.slug,
        parentId: dto.parentId,
        sortOrder: dto.sortOrder,
        isActive: dto.isActive,
        imageUrl,
      },
    });
    if (result.count === 0) throw notFound('CATEGORY_NOT_FOUND', 'Category not found');
    return this.categories(true);
  }

  // ─── Public catalog ──────────────────────────────────────────────────────

  async search(query: ProductQueryDto): Promise<ProductPageDto> {
    const where: Prisma.ProductWhereInput = {
      status: ProductStatus.ACTIVE,
      deletedAt: null,
      seller: { status: VerificationStatus.APPROVED },
      sellerId: query.sellerId,
      speciesTags: query.species ? { has: query.species.toUpperCase() } : undefined,
      variants: {
        some: {
          isActive: true,
          priceMinor: { gte: query.minPriceMinor, lte: query.maxPriceMinor },
        },
      },
    };
    if (query.q) {
      where.OR = [
        { name: { contains: query.q, mode: 'insensitive' } },
        { brand: { contains: query.q, mode: 'insensitive' } },
        { tags: { has: query.q.toUpperCase() } },
      ];
    }
    if (query.category) {
      const category = await this.prisma.productCategory.findUnique({
        where: { slug: query.category },
        include: { children: { select: { id: true } } },
      });
      if (!category) return { items: [], total: 0 };
      where.categoryId = { in: [category.id, ...category.children.map((child) => child.id)] };
    }
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const total = await this.prisma.product.count({ where });

    let products: ProductFull[];
    if (query.sort === 'price_asc' || query.sort === 'price_desc') {
      // Order by the cheapest active variant.
      const ids = (
        await this.prisma.product.findMany({ where, select: { id: true }, take: 2000 })
      ).map((row) => row.id);
      if (ids.length === 0) return { items: [], total };
      const ordered = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT product_id AS id FROM product_variants
        WHERE product_id = ANY(${ids}::uuid[]) AND is_active
        GROUP BY product_id
        ORDER BY MIN(price_minor) ${query.sort === 'price_asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`}
        LIMIT ${limit} OFFSET ${offset}`;
      const rows = await this.prisma.product.findMany({
        where: { id: { in: ordered.map((row) => row.id) } },
        include: productInclude,
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      products = ordered.map((row) => byId.get(row.id)).filter((row): row is ProductFull => !!row);
    } else {
      const orderBy: Prisma.ProductOrderByWithRelationInput[] =
        query.sort === 'newest'
          ? [{ createdAt: 'desc' }]
          : query.sort === 'rating'
            ? [{ ratingAverage: 'desc' }, { ratingCount: 'desc' }]
            : [{ soldCount: 'desc' }, { ratingAverage: 'desc' }, { createdAt: 'desc' }];
      products = await this.prisma.product.findMany({
        where,
        orderBy,
        take: limit,
        skip: offset,
        include: productInclude,
      });
    }
    return { items: products.map((product) => this.summary(product)), total };
  }

  async detail(idOrSlug: string): Promise<ProductDetailDto> {
    const isUuid = /^[0-9a-f-]{36}$/i.test(idOrSlug);
    const product = await this.prisma.product.findFirst({
      where: {
        ...(isUuid ? { id: idOrSlug } : { slug: idOrSlug }),
        deletedAt: null,
        status: ProductStatus.ACTIVE,
        seller: { status: VerificationStatus.APPROVED },
      },
      include: productInclude,
    });
    if (!product) throw notFound('PRODUCT_NOT_FOUND', 'Product not found');
    return this.detailDto(product);
  }

  // ─── Seller catalog ──────────────────────────────────────────────────────

  async sellerList(userId: string, query: SellerProductQueryDto): Promise<SellerProductDto[]> {
    const { seller } = await this.sellers.membership(userId);
    const products = await this.prisma.product.findMany({
      where: {
        sellerId: seller.id,
        deletedAt: null,
        status: query.status,
        name: query.q ? { contains: query.q, mode: 'insensitive' } : undefined,
      },
      include: productInclude,
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });
    const filtered = query.lowStock
      ? products.filter((product) =>
          product.variants.some(
            (variant) => variant.isActive && available(variant) <= variant.lowStockThreshold,
          ),
        )
      : products;
    return filtered.map((product) => this.sellerDto(product));
  }

  async sellerGet(userId: string, productId: string): Promise<SellerProductDto> {
    const { seller } = await this.sellers.membership(userId);
    return this.sellerDto(await this.ownProduct(seller.id, productId));
  }

  async create(userId: string, dto: ProductInputDto): Promise<SellerProductDto> {
    const { seller } = await this.sellers.membership(userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    if (dto.status === ProductStatus.ACTIVE && seller.status !== VerificationStatus.APPROVED) {
      throw badRequest(
        'SELLER_NOT_APPROVED',
        'Products can be listed after your shop is approved; save as DRAFT for now',
      );
    }
    await this.assertCategory(dto.categoryId);
    this.assertVariants(dto.variants);
    const imageUrls = await this.imageUrls(userId, dto.imageFileIds);
    try {
      const product = await this.prisma.product.create({
        data: {
          sellerId: seller.id,
          categoryId: dto.categoryId,
          name: dto.name,
          slug: this.slug(dto.name),
          description: dto.description,
          brand: dto.brand,
          speciesTags: dto.speciesTags.map((tag) => tag.toUpperCase()),
          tags: (dto.tags ?? []).map((tag) => tag.toUpperCase()),
          imageUrls,
          status: dto.status ?? ProductStatus.DRAFT,
          variants: {
            create: dto.variants.map((variant) => this.variantData(variant)),
          },
        },
        include: productInclude,
      });
      return this.sellerDto(product);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('SKU_TAKEN', 'A SKU is already used');
      throw error;
    }
  }

  async update(
    userId: string,
    productId: string,
    dto: UpdateProductDto,
  ): Promise<SellerProductDto> {
    const { seller } = await this.sellers.membership(userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    const product = await this.ownProduct(seller.id, productId);
    if (product.status === ProductStatus.BLOCKED && dto.status)
      throw badRequest('PRODUCT_BLOCKED', 'This product was blocked by Pawly; contact support');
    if (dto.status === ProductStatus.ACTIVE && seller.status !== VerificationStatus.APPROVED)
      throw badRequest('SELLER_NOT_APPROVED', 'Your shop must be approved first');
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    if (dto.variants) this.assertVariants(dto.variants);
    const imageUrls = dto.imageFileIds ? await this.imageUrls(userId, dto.imageFileIds) : undefined;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.product.update({
          where: { id: productId },
          data: {
            categoryId: dto.categoryId,
            name: dto.name,
            description: dto.description,
            brand: dto.brand,
            speciesTags: dto.speciesTags?.map((tag) => tag.toUpperCase()),
            tags: dto.tags?.map((tag) => tag.toUpperCase()),
            imageUrls,
            status: dto.status,
          },
        });
        if (dto.variants) {
          const keep: string[] = [];
          for (const variant of dto.variants) {
            if (variant.id) {
              const existing = product.variants.find((row) => row.id === variant.id);
              if (!existing)
                throw notFound(
                  'VARIANT_NOT_FOUND',
                  `Variant ${variant.id} is not part of this product`,
                );
              if (variant.stock < existing.reserved)
                throw badRequest(
                  'STOCK_BELOW_RESERVED',
                  `${variant.sku}: ${existing.reserved} unit(s) are reserved by pending orders`,
                );
              await tx.productVariant.update({
                where: { id: variant.id },
                data: this.variantData(variant),
              });
              keep.push(variant.id);
            } else {
              const created = await tx.productVariant.create({
                data: { ...this.variantData(variant), productId },
              });
              keep.push(created.id);
            }
          }
          await tx.productVariant.updateMany({
            where: { productId, id: { notIn: keep } },
            data: { isActive: false },
          });
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw conflict('SKU_TAKEN', 'A SKU is already used');
      throw error;
    }
    const updated = await this.ownProduct(seller.id, productId);
    void this.checkLowStock(updated.variants.map((variant) => variant.id));
    return this.sellerDto(updated);
  }

  async remove(userId: string, productId: string): Promise<void> {
    const { seller } = await this.sellers.membership(userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    await this.ownProduct(seller.id, productId);
    await this.prisma.product.update({
      where: { id: productId },
      data: { deletedAt: new Date(), status: ProductStatus.ARCHIVED },
    });
  }

  async updateStock(
    userId: string,
    variantId: string,
    dto: StockUpdateDto,
  ): Promise<SellerProductDto> {
    const { seller } = await this.sellers.membership(userId);
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, product: { sellerId: seller.id } },
    });
    if (!variant) throw notFound('VARIANT_NOT_FOUND', 'Variant not found');
    if (dto.stock === undefined && dto.delta === undefined)
      throw badRequest('NOTHING_TO_UPDATE', 'Send stock or delta');
    const next = dto.stock ?? variant.stock + (dto.delta ?? 0);
    if (next < variant.reserved)
      throw badRequest(
        'STOCK_BELOW_RESERVED',
        `${variant.reserved} unit(s) are reserved by pending orders`,
      );
    await this.prisma.productVariant.update({ where: { id: variantId }, data: { stock: next } });
    await this.audit.record({
      actorUserId: userId,
      action: 'product.stock',
      entityType: 'variant',
      entityId: variantId,
      data: { from: variant.stock, to: next },
    });
    void this.checkLowStock([variantId]);
    return this.sellerDto(await this.ownProduct(seller.id, variant.productId));
  }

  async adminSetStatus(
    actorUserId: string,
    productId: string,
    dto: AdminProductStatusDto,
  ): Promise<ProductDetailDto> {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: productInclude,
    });
    if (!product) throw notFound('PRODUCT_NOT_FOUND', 'Product not found');
    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: { status: dto.status },
      include: productInclude,
    });
    await this.audit.record({
      actorUserId,
      action: 'product.moderate',
      entityType: 'product',
      entityId: productId,
      data: { from: product.status, to: dto.status, reason: dto.reason ?? null },
    });
    return this.detailDto(updated);
  }

  async adminList(query: ProductQueryDto & { status?: ProductStatus }): Promise<ProductPageDto> {
    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      status: query.status,
      sellerId: query.sellerId,
      name: query.q ? { contains: query.q, mode: 'insensitive' } : undefined,
    };
    const [total, rows] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: productInclude,
        orderBy: { createdAt: 'desc' },
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
    ]);
    return { total, items: rows.map((row) => this.summary(row)) };
  }

  /** Notifies seller members once a day per variant when available stock hits the threshold. */
  async checkLowStock(variantIds: string[]): Promise<void> {
    try {
      const variants = await this.prisma.productVariant.findMany({
        where: { id: { in: variantIds }, isActive: true },
        include: { product: { select: { name: true, sellerId: true, status: true } } },
      });
      const day = DateTime.now().setZone('Asia/Dhaka').toISODate();
      for (const variant of variants) {
        if (
          variant.product.status !== ProductStatus.ACTIVE ||
          available(variant) > variant.lowStockThreshold
        )
          continue;
        const members = await this.prisma.sellerMember.findMany({
          where: { sellerId: variant.product.sellerId },
          select: { userId: true },
        });
        await this.notifications.notifyTemplate(
          members.map((m) => m.userId),
          'stockAlert',
          {
            product: variant.product.name,
            variant: variant.name,
            stock: String(available(variant)),
          },
          {
            data: { productId: variant.productId, variantId: variant.id },
            dedupeKey: `stock:${variant.id}:${day}`,
          },
        );
      }
    } catch (error) {
      this.logger.warn(`Low-stock check failed: ${(error as Error).message}`);
    }
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async ownProduct(sellerId: string, productId: string): Promise<ProductFull> {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, sellerId, deletedAt: null },
      include: productInclude,
    });
    if (!product) throw notFound('PRODUCT_NOT_FOUND', 'Product not found');
    return product;
  }

  private async assertCategory(categoryId: string): Promise<void> {
    if (
      !(await this.prisma.productCategory.findFirst({ where: { id: categoryId, isActive: true } }))
    ) {
      throw badRequest('INVALID_CATEGORY', 'Choose an active category');
    }
  }

  private assertVariants(variants: VariantInputDto[]): void {
    const skus = variants.map((variant) => variant.sku.toUpperCase());
    if (new Set(skus).size !== skus.length)
      throw badRequest('DUPLICATE_SKU', 'Each variant needs a unique SKU');
    for (const variant of variants) {
      if (variant.compareAtMinor !== undefined && variant.compareAtMinor <= variant.priceMinor) {
        throw badRequest(
          'INVALID_COMPARE_PRICE',
          `${variant.sku}: the compare-at price must be higher than the price`,
        );
      }
    }
  }

  private variantData(
    variant: VariantInputDto,
  ): Omit<Prisma.ProductVariantUncheckedCreateInput, 'productId'> {
    return {
      sku: variant.sku.toUpperCase(),
      name: variant.name,
      priceMinor: variant.priceMinor,
      compareAtMinor: variant.compareAtMinor ?? null,
      stock: variant.stock,
      lowStockThreshold: variant.lowStockThreshold ?? 5,
      weightGrams: variant.weightGrams,
      isActive: variant.isActive ?? true,
    };
  }

  private async imageUrls(userId: string, fileIds: string[]): Promise<string[]> {
    const ids = await this.files.assertAttachable(userId, fileIds, [
      FilePurpose.PRODUCT_IMAGE,
      FilePurpose.CONTENT_IMAGE,
    ]);
    const files = await this.prisma.fileObject.findMany({ where: { id: { in: ids } } });
    const byId = new Map(files.map((file) => [file.id, file]));
    return ids.map((id) => this.files.publicUrl(byId.get(id)!));
  }

  private slug(name: string): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 200) || 'product';
    return `${base}-${randomBytes(3).toString('hex')}`;
  }

  private variantDto(variant: ProductVariant): VariantDto {
    const free = available(variant);
    return {
      id: variant.id,
      sku: variant.sku,
      name: variant.name,
      priceMinor: variant.priceMinor,
      compareAtMinor: variant.compareAtMinor,
      currency: variant.currency,
      available: free,
      inStock: variant.isActive && free > 0,
      weightGrams: variant.weightGrams,
      isActive: variant.isActive,
    };
  }

  summary(product: ProductFull): ProductSummaryDto {
    const active = product.variants.filter((variant) => variant.isActive);
    const cheapest = active[0] ?? product.variants[0];
    return {
      id: product.id,
      slug: product.slug,
      name: product.name,
      brand: product.brand,
      imageUrl: product.imageUrls[0] ?? null,
      priceMinor: cheapest?.priceMinor ?? 0,
      compareAtMinor: cheapest?.compareAtMinor ?? null,
      currency: cheapest?.currency ?? 'BDT',
      ratingAverage: product.ratingAverage,
      ratingCount: product.ratingCount,
      soldCount: product.soldCount,
      inStock: active.some((variant) => available(variant) > 0),
      sellerId: product.seller.id,
      sellerName: product.seller.storeName,
    };
  }

  private detailDto(product: ProductFull): ProductDetailDto {
    return {
      ...this.summary(product),
      description: product.description,
      categoryId: product.categoryId,
      categoryName: product.category.name,
      speciesTags: product.speciesTags,
      tags: product.tags,
      imageUrls: product.imageUrls,
      variants: product.variants
        .filter((variant) => variant.isActive)
        .map((variant) => this.variantDto(variant)),
      status: product.status,
    };
  }

  private sellerDto(product: ProductFull): SellerProductDto {
    const { variants: _variants, ...rest } = this.detailDto(product);
    return {
      ...rest,
      variants: product.variants.map((variant) => ({
        ...this.variantDto(variant),
        stock: variant.stock,
        reserved: variant.reserved,
        lowStockThreshold: variant.lowStockThreshold,
      })),
      createdAt: product.createdAt,
      updatedAt: product.updatedAt,
    };
  }
}

export type { Product };
