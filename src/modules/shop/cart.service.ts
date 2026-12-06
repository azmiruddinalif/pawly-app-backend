import { Injectable } from '@nestjs/common';
import { type Address, ProductStatus, VerificationStatus } from '@prisma/client';
import { badRequest, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import {
  type AddCartItemDto,
  type AddressDto,
  type AddressInputDto,
  type CartDto,
  type CartLineDto,
  type CartSellerGroupDto,
  type UpdateAddressDto,
} from './dto/order.dto';

const MAX_LINE_QTY = 50;
const MAX_LINES = 50;
const MAX_ADDRESSES = 10;

export const cartInclude = {
  items: {
    orderBy: { createdAt: 'asc' as const },
  },
};

export interface ResolvedLine extends CartLineDto {
  sellerId: string;
  sellerName: string;
  weightGrams: number;
}

/** Cart (one per user, survives logins across devices) and saved delivery addresses. */
@Injectable()
export class CartService {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Cart ────────────────────────────────────────────────────────────────

  async get(userId: string): Promise<CartDto> {
    return this.toDto(await this.lines(userId));
  }

  async add(userId: string, dto: AddCartItemDto): Promise<CartDto> {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: dto.variantId },
      include: { product: { include: { seller: true } } },
    });
    if (
      !variant ||
      !variant.isActive ||
      variant.product.deletedAt ||
      variant.product.status !== ProductStatus.ACTIVE ||
      variant.product.seller.status !== VerificationStatus.APPROVED
    ) {
      throw notFound('PRODUCT_NOT_FOUND', 'This product is not available');
    }
    const cart = await this.prisma.cart.upsert({
      where: { userId },
      create: { userId },
      update: {},
      include: { items: true },
    });
    const existing = cart.items.find((item) => item.variantId === dto.variantId);
    if (!existing && cart.items.length >= MAX_LINES)
      throw badRequest('CART_FULL', `Up to ${MAX_LINES} different items per cart`);
    const quantity = Math.min(MAX_LINE_QTY, (existing?.quantity ?? 0) + dto.quantity);
    if (quantity > variant.stock - variant.reserved)
      throw badRequest(
        'INSUFFICIENT_STOCK',
        `Only ${Math.max(0, variant.stock - variant.reserved)} left in stock`,
      );
    await this.prisma.cartItem.upsert({
      where: { cartId_variantId: { cartId: cart.id, variantId: dto.variantId } },
      create: { cartId: cart.id, variantId: dto.variantId, quantity },
      update: { quantity },
    });
    await this.prisma.cart.update({ where: { id: cart.id }, data: { updatedAt: new Date() } });
    return this.get(userId);
  }

  async update(userId: string, itemId: string, quantity: number): Promise<CartDto> {
    const item = await this.prisma.cartItem.findFirst({ where: { id: itemId, cart: { userId } } });
    if (!item) throw notFound('CART_ITEM_NOT_FOUND', 'Cart item not found');
    if (quantity === 0) {
      await this.prisma.cartItem.delete({ where: { id: itemId } });
    } else {
      await this.prisma.cartItem.update({ where: { id: itemId }, data: { quantity } });
    }
    return this.get(userId);
  }

  async clear(userId: string): Promise<CartDto> {
    await this.prisma.cartItem.deleteMany({ where: { cart: { userId } } });
    return this.get(userId);
  }

  /** Cart lines with live prices, stock and problems. */
  async lines(userId: string): Promise<ResolvedLine[]> {
    const cart = await this.prisma.cart.findUnique({ where: { userId }, include: cartInclude });
    if (!cart || cart.items.length === 0) return [];
    const variants = await this.prisma.productVariant.findMany({
      where: { id: { in: cart.items.map((item) => item.variantId) } },
      include: {
        product: { include: { seller: { select: { id: true, storeName: true, status: true } } } },
      },
    });
    const byId = new Map(variants.map((variant) => [variant.id, variant]));
    const lines: ResolvedLine[] = [];
    for (const item of cart.items) {
      const variant = byId.get(item.variantId);
      if (!variant) continue;
      const { product } = variant;
      const free = Math.max(0, variant.stock - variant.reserved);
      let problem: string | null = null;
      if (
        product.deletedAt ||
        product.status !== ProductStatus.ACTIVE ||
        !variant.isActive ||
        product.seller.status !== VerificationStatus.APPROVED
      ) {
        problem = 'No longer available';
      } else if (free === 0) {
        problem = 'Out of stock';
      } else if (free < item.quantity) {
        problem = `Only ${free} left`;
      }
      lines.push({
        id: item.id,
        variantId: variant.id,
        productId: product.id,
        productName: product.name,
        variantName: variant.name,
        imageUrl: product.imageUrls[0] ?? null,
        unitPriceMinor: variant.priceMinor,
        quantity: item.quantity,
        lineTotalMinor: variant.priceMinor * item.quantity,
        available: free,
        problem,
        sellerId: product.seller.id,
        sellerName: product.seller.storeName,
        weightGrams: (variant.weightGrams ?? 500) * item.quantity,
      });
    }
    return lines;
  }

  groupBySeller(lines: ResolvedLine[]): CartSellerGroupDto[] {
    const groups = new Map<string, CartSellerGroupDto>();
    for (const line of lines) {
      const group = groups.get(line.sellerId) ?? {
        sellerId: line.sellerId,
        sellerName: line.sellerName,
        items: [],
        subtotalMinor: 0,
      };
      const { sellerId: _s, sellerName: _n, weightGrams: _w, ...dto } = line;
      group.items.push(dto);
      group.subtotalMinor += line.lineTotalMinor;
      groups.set(line.sellerId, group);
    }
    return [...groups.values()];
  }

  private toDto(lines: ResolvedLine[]): CartDto {
    return {
      groups: this.groupBySeller(lines),
      itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
      subtotalMinor: lines.reduce((sum, line) => sum + line.lineTotalMinor, 0),
      currency: 'BDT',
      hasProblems: lines.some((line) => line.problem !== null),
    };
  }

  // ─── Addresses ───────────────────────────────────────────────────────────

  async addresses(userId: string): Promise<AddressDto[]> {
    const rows = await this.prisma.address.findMany({
      where: { userId, deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) => this.addressDto(row));
  }

  async createAddress(userId: string, dto: AddressInputDto): Promise<AddressDto> {
    const count = await this.prisma.address.count({ where: { userId, deletedAt: null } });
    if (count >= MAX_ADDRESSES)
      throw badRequest('ADDRESS_LIMIT', `Up to ${MAX_ADDRESSES} addresses`);
    const isDefault = dto.isDefault ?? count === 0;
    const address = await this.prisma.$transaction(async (tx) => {
      if (isDefault) await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
      return tx.address.create({ data: { ...dto, userId, isDefault } });
    });
    return this.addressDto(address);
  }

  async updateAddress(
    userId: string,
    addressId: string,
    dto: UpdateAddressDto,
  ): Promise<AddressDto> {
    await this.address(userId, addressId);
    const address = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault)
        await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
      return tx.address.update({ where: { id: addressId }, data: dto });
    });
    return this.addressDto(address);
  }

  async removeAddress(userId: string, addressId: string): Promise<void> {
    const address = await this.address(userId, addressId);
    await this.prisma.address.update({
      where: { id: addressId },
      data: { deletedAt: new Date(), isDefault: false },
    });
    if (address.isDefault) {
      const next = await this.prisma.address.findFirst({
        where: { userId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      if (next)
        await this.prisma.address.update({ where: { id: next.id }, data: { isDefault: true } });
    }
  }

  async address(userId: string, addressId: string): Promise<Address> {
    const address = await this.prisma.address.findFirst({
      where: { id: addressId, userId, deletedAt: null },
    });
    if (!address) throw notFound('ADDRESS_NOT_FOUND', 'Address not found');
    return address;
  }

  addressDto(row: Address): AddressDto {
    return {
      id: row.id,
      label: row.label,
      recipient: row.recipient,
      phone: row.phone,
      line1: row.line1,
      area: row.area,
      city: row.city,
      district: row.district,
      postcode: row.postcode,
      latitude: row.latitude,
      longitude: row.longitude,
      isDefault: row.isDefault,
    };
  }
}
