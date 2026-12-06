import { Module } from '@nestjs/common';
import { CartService } from './cart.service';
import { CatalogService } from './catalog.service';
import { CheckoutService } from './checkout.service';
import { CourierRegistry } from './delivery/courier';
import { OrdersService } from './orders.service';
import { SellersService } from './sellers.service';
import {
  DeliveryWebhookController,
  SellerController,
  ShopAdminController,
  ShopCatalogController,
  ShopCustomerController,
} from './shop.controller';

/** Pawly Shop: sellers, catalog, cart, checkout, orders and delivery (KAN-128, KAN-130). */
@Module({
  controllers: [
    ShopCatalogController,
    ShopCustomerController,
    SellerController,
    ShopAdminController,
    DeliveryWebhookController,
  ],
  providers: [
    SellersService,
    CatalogService,
    CartService,
    CheckoutService,
    OrdersService,
    CourierRegistry,
  ],
  exports: [SellersService, CatalogService, OrdersService],
})
export class ShopModule {}
