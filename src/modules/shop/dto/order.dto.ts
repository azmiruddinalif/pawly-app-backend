import { ApiProperty, PartialType } from '@nestjs/swagger';
import { OrderStatus, PaymentProvider, ShipmentStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/dto/validation';
import { PaymentDto } from '../../payments/dto/payment.dto';

// ─── Addresses ───────────────────────────────────────────────────────────────

export class AddressInputDto {
  /** @example "Home" */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  label?: string;

  /** @example "Rahim Uddin" */
  @Trim()
  @IsString()
  @Length(2, 100)
  recipient!: string;

  /** @example "+8801712345678" */
  @Trim()
  @Matches(/^\+?[0-9]{10,15}$/)
  phone!: string;

  /** @example "House 5, Road 3, Block C" */
  @Trim()
  @IsString()
  @Length(5, 300)
  line1!: string;

  /** @example "Mirpur 10" */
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

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  district?: string;

  @IsOptional()
  @Matches(/^[0-9]{4}$/)
  postcode?: string;

  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @IsOptional()
  @IsLongitude()
  longitude?: number;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateAddressDto extends PartialType(AddressInputDto) {}

export class AddressDto {
  id!: string;
  label!: string | null;
  recipient!: string;
  phone!: string;
  line1!: string;
  area!: string | null;
  city!: string;
  district!: string | null;
  postcode!: string | null;
  latitude!: number | null;
  longitude!: number | null;
  isDefault!: boolean;
}

// ─── Cart ────────────────────────────────────────────────────────────────────

export class AddCartItemDto {
  @IsUUID()
  variantId!: string;

  /** @example 1 */
  @IsInt()
  @Min(1)
  @Max(50)
  quantity!: number;
}

export class UpdateCartItemDto {
  /** 0 removes the item */
  @IsInt()
  @Min(0)
  @Max(50)
  quantity!: number;
}

export class CartLineDto {
  id!: string;
  variantId!: string;
  productId!: string;
  productName!: string;
  variantName!: string;
  imageUrl!: string | null;
  unitPriceMinor!: number;
  quantity!: number;
  lineTotalMinor!: number;
  available!: number;
  /** Product unlisted, variant inactive or not enough stock */
  problem!: string | null;
}

export class CartSellerGroupDto {
  sellerId!: string;
  sellerName!: string;
  items!: CartLineDto[];
  subtotalMinor!: number;
}

export class CartDto {
  groups!: CartSellerGroupDto[];
  itemCount!: number;
  subtotalMinor!: number;
  currency!: string;
  /** Lines need attention before checkout */
  hasProblems!: boolean;
}

// ─── Checkout ────────────────────────────────────────────────────────────────

export class CheckoutQuoteQueryDto {
  @IsOptional()
  @IsUUID()
  addressId?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(2, 50)
  couponCode?: string;
}

export class CheckoutDto {
  @IsUUID()
  addressId!: string;

  /** BKASH, NAGAD, SSLCOMMERZ, CASH_ON_DELIVERY (or MOCK in sandbox) */
  @IsEnum(PaymentProvider)
  provider!: PaymentProvider;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(2, 50)
  couponCode?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** Retry-safe key (one checkout per key) */
  @Matches(/^[A-Za-z0-9_.:-]{8,100}$/)
  idempotencyKey!: string;
}

export class CheckoutQuoteSellerDto {
  sellerId!: string;
  sellerName!: string;
  subtotalMinor!: number;
  deliveryFeeMinor!: number;
  discountMinor!: number;
  totalMinor!: number;
}

export class CheckoutQuoteDto {
  sellers!: CheckoutQuoteSellerDto[];
  subtotalMinor!: number;
  deliveryFeeMinor!: number;
  discountMinor!: number;
  totalMinor!: number;
  currency!: string;
  couponCode!: string | null;
  couponError!: string | null;
  cashOnDeliveryAvailable!: boolean;
}

// ─── Orders ──────────────────────────────────────────────────────────────────

export class OrderItemDto {
  id!: string;
  productId!: string;
  variantId!: string;
  productName!: string;
  variantName!: string;
  imageUrl!: string | null;
  unitPriceMinor!: number;
  quantity!: number;
  lineTotalMinor!: number;
  canReview!: boolean;
}

export class OrderEventDto {
  @ApiProperty({ enum: OrderStatus })
  status!: OrderStatus;
  note!: string | null;
  createdAt!: Date;
}

export class ShipmentDto {
  provider!: string;
  consignmentId!: string | null;
  trackingCode!: string | null;
  trackingUrl!: string | null;
  @ApiProperty({ enum: ShipmentStatus })
  status!: ShipmentStatus;
  codAmountMinor!: number;
  codCollected!: boolean;
  updatedAt!: Date;
}

export class OrderDto {
  id!: string;
  /** @example "PO-260612-4K7Q" */
  number!: string;
  checkoutGroupId!: string;
  @ApiProperty({ enum: OrderStatus })
  status!: OrderStatus;
  isCashOnDelivery!: boolean;
  sellerId!: string;
  sellerName!: string;
  items!: OrderItemDto[];
  subtotalMinor!: number;
  deliveryFeeMinor!: number;
  discountMinor!: number;
  totalMinor!: number;
  refundedMinor!: number;
  currency!: string;
  shippingAddress!: AddressDto;
  note!: string | null;
  cancelReason!: string | null;
  shipment!: ShipmentDto | null;
  events!: OrderEventDto[];
  paidAt!: Date | null;
  deliveredAt!: Date | null;
  createdAt!: Date;
  canCancel!: boolean;
}

export class SellerOrderDto extends OrderDto {
  customerName!: string;
  commissionMinor!: number;
  /** What the seller earns: subtotal − commission (delivery goes to the platform/courier) */
  netMinor!: number;
}

export class CheckoutResultDto {
  checkoutGroupId!: string;
  orders!: OrderDto[];
  totalMinor!: number;
  /** Open payment.checkoutUrl to pay online; COD payments stay pending until delivery */
  payment!: PaymentDto;
  /** Unpaid online orders are canceled and stock released after this */
  reservationExpiresAt!: Date | null;
}

export class OrderQueryDto {
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class CancelOrderDto {
  /** @example "Ordered the wrong size" */
  @Trim()
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class SellerOrderActionDto {
  @IsIn(['accept', 'pack', 'ship', 'deliver'])
  action!: 'accept' | 'pack' | 'ship' | 'deliver';

  /** For ship: courier to book (defaults to the configured one; "manual" for own delivery) */
  @IsOptional()
  @IsIn(['steadfast', 'pathao', 'manual'])
  courier?: 'steadfast' | 'pathao' | 'manual';

  /** For manual ship: your tracking code */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  trackingCode?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class AdminOrderQueryDto extends OrderQueryDto {
  @IsOptional()
  @IsUUID()
  sellerId?: string;

  /** Order number (partial) @example "PO-261207" */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  q?: string;
}
