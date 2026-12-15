import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CouponAppliesTo, CouponScope, PayeeType, SellerRole } from '@prisma/client';
import { type AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { Public } from '../../common/auth/public.decorator';
import { RequirePermissions } from '../../common/auth/roles.decorator';
import { AuditedInterceptor } from '../../common/audit/audited.interceptor';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import {
  ApiEmptyEnvelopedResponse,
  ApiEnvelopedResponse,
  ApiErrorResponse,
} from '../../common/swagger/api-responses';
import { EarningsDto } from '../payments/dto/payment.dto';
import { PayoutsService } from '../payments/payouts.service';
import { CouponDto, UpdateCouponDto } from '../promotions/dto/promotion.dto';
import { CouponsService } from '../promotions/coupons.service';
import { CartService } from './cart.service';
import { CatalogService } from './catalog.service';
import { CheckoutService } from './checkout.service';
import {
  AdminProductQueryDto,
  AdminProductStatusDto,
  CategoryDto,
  CategoryInputDto,
  ProductDetailDto,
  ProductInputDto,
  ProductPageDto,
  ProductQueryDto,
  SellerProductDto,
  SellerProductQueryDto,
  StockUpdateDto,
  UpdateCategoryDto,
  UpdateProductDto,
} from './dto/catalog.dto';
import {
  AddCartItemDto,
  AdminOrderQueryDto,
  AddressDto,
  AddressInputDto,
  CancelOrderDto,
  CartDto,
  CheckoutDto,
  CheckoutQuoteDto,
  CheckoutQuoteQueryDto,
  CheckoutResultDto,
  OrderDto,
  OrderQueryDto,
  SellerOrderActionDto,
  SellerOrderDto,
  UpdateAddressDto,
  UpdateCartItemDto,
} from './dto/order.dto';
import {
  AddSellerMemberDto,
  AdminSellerDto,
  AdminSellerQueryDto,
  ApplySellerDto,
  MySellerDto,
  SellerMemberDto,
  SellerPublicDto,
  SellerCouponDto,
  SellerReviewDecisionDto,
  UpdateSellerDto,
} from './dto/seller.dto';
import { OrdersService } from './orders.service';
import { SellersService } from './sellers.service';

const UUID = new ParseUUIDPipe();

// ─── Public catalog ──────────────────────────────────────────────────────────

@ApiTags('Shop · Catalog')
@Controller('shop')
export class ShopCatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly sellers: SellersService,
  ) {}

  @Public()
  @Get('categories')
  @ResponseMessage('Categories retrieved')
  @ApiOperation({ summary: 'Category tree' })
  @ApiEnvelopedResponse(CategoryDto, {
    status: HttpStatus.OK,
    description: 'Categories',
    message: 'Categories retrieved',
    isArray: true,
  })
  categories(): Promise<CategoryDto[]> {
    return this.catalog.categories();
  }

  @Public()
  @Get('products')
  @ResponseMessage('Products retrieved')
  @ApiOperation({ summary: 'Search and browse products (text, category, species, price, sort)' })
  @ApiEnvelopedResponse(ProductPageDto, {
    status: HttpStatus.OK,
    description: 'Products',
    message: 'Products retrieved',
  })
  products(@Query() query: ProductQueryDto): Promise<ProductPageDto> {
    return this.catalog.search(query);
  }

  @Public()
  @Get('products/:idOrSlug')
  @ResponseMessage('Product retrieved')
  @ApiEnvelopedResponse(ProductDetailDto, {
    status: HttpStatus.OK,
    description: 'Product',
    message: 'Product retrieved',
  })
  @ApiOperation({ summary: 'Product details by ID or slug' })
  product(@Param('idOrSlug') idOrSlug: string): Promise<ProductDetailDto> {
    return this.catalog.detail(idOrSlug);
  }

  @Public()
  @Get('sellers/:idOrSlug')
  @ResponseMessage('Shop retrieved')
  @ApiOperation({ summary: 'Public shop profile (products: GET /shop/products?sellerId=…)' })
  @ApiEnvelopedResponse(SellerPublicDto, {
    status: HttpStatus.OK,
    description: 'Shop',
    message: 'Shop retrieved',
  })
  seller(@Param('idOrSlug') idOrSlug: string): Promise<SellerPublicDto> {
    return this.sellers.publicProfile(idOrSlug);
  }
}

// ─── Customer: cart, addresses, checkout, orders ─────────────────────────────

@ApiTags('Shop · Cart & orders')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller()
export class ShopCustomerController {
  constructor(
    private readonly cart: CartService,
    private readonly checkoutService: CheckoutService,
    private readonly orders: OrdersService,
  ) {}

  @Get('cart')
  @ResponseMessage('Cart retrieved')
  @ApiOperation({ summary: 'Cart grouped by shop, with live prices and stock problems' })
  @ApiEnvelopedResponse(CartDto, {
    status: HttpStatus.OK,
    description: 'Cart',
    message: 'Cart retrieved',
  })
  getCart(@CurrentUser() user: AuthUser): Promise<CartDto> {
    return this.cart.get(user.userId);
  }

  @Post('cart/items')
  @ResponseMessage('Added to cart')
  @ApiEnvelopedResponse(CartDto, {
    status: HttpStatus.CREATED,
    description: 'Cart',
    message: 'Added to cart',
  })
  @ApiOperation({ summary: 'Add a product variant to your cart' })
  addItem(@CurrentUser() user: AuthUser, @Body() dto: AddCartItemDto): Promise<CartDto> {
    return this.cart.add(user.userId, dto);
  }

  @Patch('cart/items/:itemId')
  @ResponseMessage('Cart updated')
  @ApiOperation({ summary: 'Change quantity (0 removes)' })
  @ApiEnvelopedResponse(CartDto, {
    status: HttpStatus.OK,
    description: 'Cart',
    message: 'Cart updated',
  })
  updateItem(
    @CurrentUser() user: AuthUser,
    @Param('itemId', UUID) itemId: string,
    @Body() dto: UpdateCartItemDto,
  ): Promise<CartDto> {
    return this.cart.update(user.userId, itemId, dto.quantity);
  }

  @Delete('cart/items/:itemId')
  @ResponseMessage('Removed from cart')
  @ApiEnvelopedResponse(CartDto, {
    status: HttpStatus.OK,
    description: 'Cart',
    message: 'Removed from cart',
  })
  @ApiOperation({ summary: 'Remove an item from your cart' })
  removeItem(
    @CurrentUser() user: AuthUser,
    @Param('itemId', UUID) itemId: string,
  ): Promise<CartDto> {
    return this.cart.update(user.userId, itemId, 0);
  }

  @Delete('cart')
  @ResponseMessage('Cart cleared')
  @ApiEnvelopedResponse(CartDto, {
    status: HttpStatus.OK,
    description: 'Cart',
    message: 'Cart cleared',
  })
  @ApiOperation({ summary: 'Empty your cart' })
  clearCart(@CurrentUser() user: AuthUser): Promise<CartDto> {
    return this.cart.clear(user.userId);
  }

  @Get('addresses')
  @ResponseMessage('Addresses retrieved')
  @ApiEnvelopedResponse(AddressDto, {
    status: HttpStatus.OK,
    description: 'Addresses',
    message: 'Addresses retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Your delivery addresses' })
  addresses(@CurrentUser() user: AuthUser): Promise<AddressDto[]> {
    return this.cart.addresses(user.userId);
  }

  @Post('addresses')
  @ResponseMessage('Address saved')
  @ApiEnvelopedResponse(AddressDto, {
    status: HttpStatus.CREATED,
    description: 'Address',
    message: 'Address saved',
  })
  @ApiOperation({ summary: 'Add a delivery address' })
  createAddress(@CurrentUser() user: AuthUser, @Body() dto: AddressInputDto): Promise<AddressDto> {
    return this.cart.createAddress(user.userId, dto);
  }

  @Patch('addresses/:addressId')
  @ResponseMessage('Address updated')
  @ApiEnvelopedResponse(AddressDto, {
    status: HttpStatus.OK,
    description: 'Address',
    message: 'Address updated',
  })
  @ApiOperation({ summary: 'Update a delivery address' })
  updateAddress(
    @CurrentUser() user: AuthUser,
    @Param('addressId', UUID) id: string,
    @Body() dto: UpdateAddressDto,
  ): Promise<AddressDto> {
    return this.cart.updateAddress(user.userId, id, dto);
  }

  @Delete('addresses/:addressId')
  @ResponseMessage('Address removed')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Address removed',
  })
  @ApiOperation({ summary: 'Delete a delivery address' })
  async removeAddress(
    @CurrentUser() user: AuthUser,
    @Param('addressId', UUID) id: string,
  ): Promise<null> {
    await this.cart.removeAddress(user.userId, id);
    return null;
  }

  @Get('checkout/quote')
  @ResponseMessage('Checkout quote')
  @ApiOperation({
    summary:
      'Totals per shop: subtotal, delivery (inside/outside Dhaka, free over a threshold), coupon discount',
  })
  @ApiEnvelopedResponse(CheckoutQuoteDto, {
    status: HttpStatus.OK,
    description: 'Quote',
    message: 'Checkout quote',
  })
  quote(
    @CurrentUser() user: AuthUser,
    @Query() query: CheckoutQuoteQueryDto,
  ): Promise<CheckoutQuoteDto> {
    return this.checkoutService.quote(user.userId, query);
  }

  @Post('checkout')
  @ResponseMessage('Order placed')
  @ApiOperation({
    summary: 'Place the order: one order per shop, one payment',
    description:
      'Online methods reserve stock for 30 minutes; open `payment.checkoutUrl` to pay. CASH_ON_DELIVERY confirms immediately and is collected on delivery. Idempotent per idempotencyKey.',
  })
  @ApiEnvelopedResponse(CheckoutResultDto, {
    status: HttpStatus.CREATED,
    description: 'Orders and payment',
    message: 'Order placed',
  })
  @ApiErrorResponse(
    HttpStatus.BAD_REQUEST,
    'CART_EMPTY / CART_HAS_PROBLEMS / INSUFFICIENT_STOCK / COUPON_INVALID',
  )
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto): Promise<CheckoutResultDto> {
    return this.checkoutService.checkout(user.userId, dto);
  }

  @Get('orders')
  @ResponseMessage('Orders retrieved')
  @ApiEnvelopedResponse(OrderDto, {
    status: HttpStatus.OK,
    description: 'Orders',
    message: 'Orders retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Your orders' })
  listOrders(@CurrentUser() user: AuthUser, @Query() query: OrderQueryDto): Promise<OrderDto[]> {
    return this.orders.list(user.userId, query);
  }

  @Get('orders/:orderId')
  @ResponseMessage('Order retrieved')
  @ApiOperation({ summary: 'Order with status timeline and courier tracking' })
  @ApiEnvelopedResponse(OrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order retrieved',
  })
  getOrder(@CurrentUser() user: AuthUser, @Param('orderId', UUID) id: string): Promise<OrderDto> {
    return this.orders.get(user.userId, id);
  }

  @Post('orders/:orderId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order canceled')
  @ApiOperation({ summary: 'Cancel before the shop accepts it (paid orders are refunded)' })
  @ApiEnvelopedResponse(OrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order canceled',
  })
  cancelOrder(
    @CurrentUser() user: AuthUser,
    @Param('orderId', UUID) id: string,
    @Body() dto: CancelOrderDto,
  ): Promise<OrderDto> {
    return this.orders.cancelByCustomer(user.userId, id, dto.reason);
  }
}

// ─── Seller app ──────────────────────────────────────────────────────────────

@ApiTags('Shop · Seller')
@ApiBearerAuth()
@ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token')
@Controller('seller')
export class SellerController {
  constructor(
    private readonly sellers: SellersService,
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
    private readonly payouts: PayoutsService,
    private readonly coupons: CouponsService,
  ) {}

  @Post()
  @ResponseMessage('Seller application submitted')
  @ApiOperation({
    summary:
      'Open a shop: store details, NID/trade licence (encrypted) and KYC uploads; Pawly reviews it',
  })
  @ApiEnvelopedResponse(MySellerDto, {
    status: HttpStatus.CREATED,
    description: 'Seller',
    message: 'Seller application submitted',
  })
  apply(@CurrentUser() user: AuthUser, @Body() dto: ApplySellerDto): Promise<MySellerDto> {
    return this.sellers.apply(user.userId, dto);
  }

  @Get()
  @ResponseMessage('Seller retrieved')
  @ApiEnvelopedResponse(MySellerDto, {
    status: HttpStatus.OK,
    description: 'Seller',
    message: 'Seller retrieved',
  })
  @ApiOperation({ summary: 'Your seller profile' })
  me(@CurrentUser() user: AuthUser): Promise<MySellerDto> {
    return this.sellers.mine(user.userId);
  }

  @Patch()
  @ResponseMessage('Seller updated')
  @ApiEnvelopedResponse(MySellerDto, {
    status: HttpStatus.OK,
    description: 'Seller',
    message: 'Seller updated',
  })
  @ApiOperation({ summary: 'Update your seller profile' })
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateSellerDto): Promise<MySellerDto> {
    return this.sellers.update(user.userId, dto);
  }

  @Get('members')
  @ResponseMessage('Team retrieved')
  @ApiEnvelopedResponse(SellerMemberDto, {
    status: HttpStatus.OK,
    description: 'Team',
    message: 'Team retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List shop team members' })
  members(@CurrentUser() user: AuthUser): Promise<SellerMemberDto[]> {
    return this.sellers.members(user.userId);
  }

  @Post('members')
  @ResponseMessage('Member added')
  @ApiEnvelopedResponse(SellerMemberDto, {
    status: HttpStatus.CREATED,
    description: 'Team',
    message: 'Member added',
    isArray: true,
  })
  @ApiOperation({ summary: 'Add a shop team member' })
  addMember(
    @CurrentUser() user: AuthUser,
    @Body() dto: AddSellerMemberDto,
  ): Promise<SellerMemberDto[]> {
    return this.sellers.addMember(user.userId, dto);
  }

  @Delete('members/:userId')
  @ResponseMessage('Member removed')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Removed',
    message: 'Member removed',
  })
  @ApiOperation({ summary: 'Remove a shop team member' })
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param('userId', UUID) memberId: string,
  ): Promise<null> {
    await this.sellers.removeMember(user.userId, memberId);
    return null;
  }

  // Products

  @Get('products')
  @ResponseMessage('Products retrieved')
  @ApiEnvelopedResponse(SellerProductDto, {
    status: HttpStatus.OK,
    description: 'Products',
    message: 'Products retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List your products' })
  products(
    @CurrentUser() user: AuthUser,
    @Query() query: SellerProductQueryDto,
  ): Promise<SellerProductDto[]> {
    return this.catalog.sellerList(user.userId, query);
  }

  @Post('products')
  @ResponseMessage('Product created')
  @ApiEnvelopedResponse(SellerProductDto, {
    status: HttpStatus.CREATED,
    description: 'Product',
    message: 'Product created',
  })
  @ApiOperation({ summary: 'Create a product' })
  createProduct(
    @CurrentUser() user: AuthUser,
    @Body() dto: ProductInputDto,
  ): Promise<SellerProductDto> {
    return this.catalog.create(user.userId, dto);
  }

  @Get('products/:productId')
  @ResponseMessage('Product retrieved')
  @ApiEnvelopedResponse(SellerProductDto, {
    status: HttpStatus.OK,
    description: 'Product',
    message: 'Product retrieved',
  })
  @ApiOperation({ summary: 'Product details' })
  product(
    @CurrentUser() user: AuthUser,
    @Param('productId', UUID) id: string,
  ): Promise<SellerProductDto> {
    return this.catalog.sellerGet(user.userId, id);
  }

  @Patch('products/:productId')
  @ResponseMessage('Product updated')
  @ApiEnvelopedResponse(SellerProductDto, {
    status: HttpStatus.OK,
    description: 'Product',
    message: 'Product updated',
  })
  @ApiOperation({ summary: 'Update a product' })
  updateProduct(
    @CurrentUser() user: AuthUser,
    @Param('productId', UUID) id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<SellerProductDto> {
    return this.catalog.update(user.userId, id, dto);
  }

  @Delete('products/:productId')
  @ResponseMessage('Product deleted')
  @ApiEmptyEnvelopedResponse({
    status: HttpStatus.OK,
    description: 'Deleted',
    message: 'Product deleted',
  })
  @ApiOperation({ summary: 'Delete a product' })
  async removeProduct(
    @CurrentUser() user: AuthUser,
    @Param('productId', UUID) id: string,
  ): Promise<null> {
    await this.catalog.remove(user.userId, id);
    return null;
  }

  @Post('variants/:variantId/stock')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Stock updated')
  @ApiOperation({ summary: 'Set or adjust on-hand stock (cannot go below reserved units)' })
  @ApiEnvelopedResponse(SellerProductDto, {
    status: HttpStatus.OK,
    description: 'Product',
    message: 'Stock updated',
  })
  stock(
    @CurrentUser() user: AuthUser,
    @Param('variantId', UUID) id: string,
    @Body() dto: StockUpdateDto,
  ): Promise<SellerProductDto> {
    return this.catalog.updateStock(user.userId, id, dto);
  }

  // Orders

  @Get('orders')
  @ResponseMessage('Orders retrieved')
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Orders',
    message: 'Orders retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'Orders for your shop' })
  orderList(
    @CurrentUser() user: AuthUser,
    @Query() query: OrderQueryDto,
  ): Promise<SellerOrderDto[]> {
    return this.orders.sellerList(user.userId, query);
  }

  @Get('orders/:orderId')
  @ResponseMessage('Order retrieved')
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order retrieved',
  })
  @ApiOperation({ summary: 'Order details' })
  order(
    @CurrentUser() user: AuthUser,
    @Param('orderId', UUID) id: string,
  ): Promise<SellerOrderDto> {
    return this.orders.sellerGet(user.userId, id);
  }

  @Post('orders/:orderId/actions')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order updated')
  @ApiOperation({
    summary: 'accept → pack → ship (books Steadfast/Pathao or manual) → deliver (manual only)',
  })
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order updated',
  })
  orderAction(
    @CurrentUser() user: AuthUser,
    @Param('orderId', UUID) id: string,
    @Body() dto: SellerOrderActionDto,
  ): Promise<SellerOrderDto> {
    return this.orders.sellerAction(user.userId, id, dto);
  }

  @Post('orders/:orderId/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order canceled')
  @ApiOperation({ summary: 'Cancel before shipping (customer is refunded, stock restored)' })
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order canceled',
  })
  cancelOrder(
    @CurrentUser() user: AuthUser,
    @Param('orderId', UUID) id: string,
    @Body() dto: CancelOrderDto,
  ): Promise<SellerOrderDto> {
    return this.orders.cancelBySeller(user.userId, id, dto.reason);
  }

  // Money & promotions

  @Get('earnings')
  @ResponseMessage('Earnings retrieved')
  @ApiOperation({ summary: 'Payable balance, queued and paid payouts' })
  @ApiEnvelopedResponse(EarningsDto, {
    status: HttpStatus.OK,
    description: 'Earnings',
    message: 'Earnings retrieved',
  })
  async earnings(@CurrentUser() user: AuthUser): Promise<EarningsDto> {
    const { seller } = await this.sellers.membership(user.userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    return this.payouts.earnings(PayeeType.SELLER, seller.id);
  }

  @Get('coupons')
  @ResponseMessage('Coupons retrieved')
  @ApiEnvelopedResponse(CouponDto, {
    status: HttpStatus.OK,
    description: 'Coupons',
    message: 'Coupons retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List your coupons' })
  async listCoupons(@CurrentUser() user: AuthUser): Promise<CouponDto[]> {
    const { seller } = await this.sellers.membership(user.userId);
    return this.coupons.list(seller.id);
  }

  @Post('coupons')
  @ResponseMessage('Coupon created')
  @ApiOperation({
    summary: 'Shop-funded coupon for your products (discount comes out of your payout)',
  })
  @ApiEnvelopedResponse(CouponDto, {
    status: HttpStatus.CREATED,
    description: 'Coupon',
    message: 'Coupon created',
  })
  async createCoupon(
    @CurrentUser() user: AuthUser,
    @Body() dto: SellerCouponDto,
  ): Promise<CouponDto> {
    const { seller } = await this.sellers.approvedMembership(user.userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    return this.coupons.create(
      { ...dto, scope: CouponScope.SELLER, sellerId: seller.id, appliesTo: CouponAppliesTo.ORDER },
      user.userId,
    );
  }

  @Patch('coupons/:couponId')
  @ResponseMessage('Coupon updated')
  @ApiEnvelopedResponse(CouponDto, {
    status: HttpStatus.OK,
    description: 'Coupon',
    message: 'Coupon updated',
  })
  @ApiOperation({ summary: 'Update one of your coupons' })
  async updateCoupon(
    @CurrentUser() user: AuthUser,
    @Param('couponId', UUID) id: string,
    @Body() dto: UpdateCouponDto,
  ): Promise<CouponDto> {
    const { seller } = await this.sellers.approvedMembership(user.userId, [
      SellerRole.OWNER,
      SellerRole.MANAGER,
    ]);
    return this.coupons.update(id, dto, user.userId, seller.id);
  }
}

// ─── Admin ───────────────────────────────────────────────────────────────────

@ApiTags('Admin · Shop')
@ApiBearerAuth()
@UseInterceptors(AuditedInterceptor)
@Controller('admin')
export class ShopAdminController {
  constructor(
    private readonly sellers: SellersService,
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
  ) {}

  @Get('sellers')
  @RequirePermissions('sellers:read')
  @ResponseMessage('Sellers retrieved')
  @ApiEnvelopedResponse(AdminSellerDto, {
    status: HttpStatus.OK,
    description: 'Sellers',
    message: 'Sellers retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List sellers' })
  sellerList(@Query() query: AdminSellerQueryDto): Promise<AdminSellerDto[]> {
    return this.sellers.adminList(query);
  }

  @Get('sellers/:sellerId')
  @RequirePermissions('sellers:read')
  @ResponseMessage('Seller retrieved')
  @ApiOperation({
    summary: 'Seller with decrypted KYC and signed document links (access is audited)',
  })
  @ApiEnvelopedResponse(AdminSellerDto, {
    status: HttpStatus.OK,
    description: 'Seller',
    message: 'Seller retrieved',
  })
  seller(@Param('sellerId', UUID) id: string): Promise<AdminSellerDto> {
    return this.sellers.adminGet(id);
  }

  @Post('sellers/:sellerId/review')
  @RequirePermissions('sellers:review')
  @ResponseMessage('Decision saved')
  @ApiEnvelopedResponse(AdminSellerDto, {
    status: HttpStatus.CREATED,
    description: 'Seller',
    message: 'Decision saved',
  })
  @ApiOperation({ summary: 'Approve or reject a seller' })
  reviewSeller(
    @CurrentUser() user: AuthUser,
    @Param('sellerId', UUID) id: string,
    @Body() dto: SellerReviewDecisionDto,
  ): Promise<AdminSellerDto> {
    return this.sellers.review(user.userId, id, dto);
  }

  @Get('shop/categories')
  @RequirePermissions('catalog:write')
  @ResponseMessage('Categories retrieved')
  @ApiEnvelopedResponse(CategoryDto, {
    status: HttpStatus.OK,
    description: 'Categories (including inactive)',
    message: 'Categories retrieved',
    isArray: true,
  })
  @ApiOperation({ summary: 'List shop categories' })
  categories(): Promise<CategoryDto[]> {
    return this.catalog.categories(true);
  }

  @Post('shop/categories')
  @RequirePermissions('catalog:write')
  @ResponseMessage('Category created')
  @ApiEnvelopedResponse(CategoryDto, {
    status: HttpStatus.CREATED,
    description: 'Categories',
    message: 'Category created',
    isArray: true,
  })
  @ApiOperation({ summary: 'Create a shop category' })
  createCategory(
    @CurrentUser() user: AuthUser,
    @Body() dto: CategoryInputDto,
  ): Promise<CategoryDto[]> {
    return this.catalog.createCategory(user.userId, dto);
  }

  @Patch('shop/categories/:categoryId')
  @RequirePermissions('catalog:write')
  @ResponseMessage('Category updated')
  @ApiEnvelopedResponse(CategoryDto, {
    status: HttpStatus.OK,
    description: 'Categories',
    message: 'Category updated',
    isArray: true,
  })
  @ApiOperation({ summary: 'Update a shop category' })
  updateCategory(
    @CurrentUser() user: AuthUser,
    @Param('categoryId', UUID) id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryDto[]> {
    return this.catalog.updateCategory(user.userId, id, dto);
  }

  @Get('products')
  @RequirePermissions('catalog:write')
  @ResponseMessage('Products retrieved')
  @ApiEnvelopedResponse(ProductPageDto, {
    status: HttpStatus.OK,
    description: 'Products',
    message: 'Products retrieved',
  })
  @ApiOperation({ summary: 'List products across sellers' })
  productList(@Query() query: AdminProductQueryDto): Promise<ProductPageDto> {
    return this.catalog.adminList(query);
  }

  @Patch('products/:productId/status')
  @RequirePermissions('catalog:write')
  @ResponseMessage('Product moderated')
  @ApiOperation({ summary: 'Block (policy violation), re-activate or archive a product' })
  @ApiEnvelopedResponse(ProductDetailDto, {
    status: HttpStatus.OK,
    description: 'Product',
    message: 'Product moderated',
  })
  productStatus(
    @CurrentUser() user: AuthUser,
    @Param('productId', UUID) id: string,
    @Body() dto: AdminProductStatusDto,
  ): Promise<ProductDetailDto> {
    return this.catalog.adminSetStatus(user.userId, id, dto);
  }

  @Get('orders')
  @RequirePermissions('orders:read')
  @ResponseMessage('Orders retrieved')
  @ApiOperation({ summary: 'List orders across sellers' })
  orderList(
    @Query() query: AdminOrderQueryDto,
  ): Promise<{ items: SellerOrderDto[]; total: number }> {
    return this.orders.adminList(query);
  }

  @Get('orders/:orderId')
  @RequirePermissions('orders:read')
  @ResponseMessage('Order retrieved')
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order retrieved',
  })
  @ApiOperation({ summary: 'Order details' })
  order(@Param('orderId', UUID) id: string): Promise<SellerOrderDto> {
    return this.orders.adminGet(id);
  }

  @Post('orders/:orderId/cancel')
  @RequirePermissions('orders:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order canceled')
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order canceled',
  })
  @ApiOperation({ summary: 'Cancel an order' })
  cancelOrder(
    @CurrentUser() user: AuthUser,
    @Param('orderId', UUID) id: string,
    @Body() dto: CancelOrderDto,
  ): Promise<SellerOrderDto> {
    return this.orders.adminCancel(user.userId, id, dto.reason);
  }

  @Post('orders/:orderId/delivered')
  @RequirePermissions('orders:write')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order marked delivered')
  @ApiOperation({ summary: 'Support override when a courier update is missing (collects COD)' })
  @ApiEnvelopedResponse(SellerOrderDto, {
    status: HttpStatus.OK,
    description: 'Order',
    message: 'Order marked delivered',
  })
  delivered(
    @CurrentUser() user: AuthUser,
    @Param('orderId', UUID) id: string,
  ): Promise<SellerOrderDto> {
    return this.orders.adminMarkDelivered(user.userId, id);
  }
}

// ─── Courier webhooks ────────────────────────────────────────────────────────

@ApiTags('Webhooks')
@Controller('webhooks/delivery')
export class DeliveryWebhookController {
  constructor(private readonly orders: OrdersService) {}

  @Public()
  @Post(':provider')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Webhook received')
  @ApiOperation({
    summary: 'Steadfast / Pathao status updates',
    description:
      'Authenticate with `Authorization: Bearer <DELIVERY_WEBHOOK_TOKEN>`, `X-Webhook-Token` or `?token=`.',
  })
  receive(
    @Param('provider') provider: string,
    @Body() body: Record<string, unknown>,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-webhook-token') headerToken: string | undefined,
    @Query('token') queryToken: string | undefined,
  ): Promise<{ updated: boolean }> {
    const bearer = authorization?.toLowerCase().startsWith('bearer ')
      ? authorization.slice(7)
      : undefined;
    this.orders.verifyWebhookToken(bearer ?? headerToken ?? queryToken);
    return this.orders.handleCourierWebhook(provider, body ?? {});
  }
}
