import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService } from '../../config/environment';
import { BkashGateway } from './gateways/bkash.gateway';
import { MockGateway } from './gateways/mock.gateway';
import { NagadGateway } from './gateways/nagad.gateway';
import { PAYMENT_GATEWAYS, type PaymentGateway } from './gateways/payment-gateway';
import { SslCommerzGateway } from './gateways/sslcommerz.gateway';
import { LedgerService } from './ledger.service';
import { PaymentHooks } from './payment-hooks';
import { PaymentsAdminController } from './payments-admin.controller';
import { PaymentsController, PaymentWebhooksController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PayoutsService } from './payouts.service';

@Global()
@Module({
  controllers: [PaymentsController, PaymentWebhooksController, PaymentsAdminController],
  providers: [
    {
      provide: PAYMENT_GATEWAYS,
      inject: [ConfigService],
      useFactory: (config: AppConfigService): PaymentGateway[] => [
        new BkashGateway({
          baseUrl: config.get('BKASH_BASE_URL', { infer: true }),
          appKey: config.get('BKASH_APP_KEY', { infer: true }),
          appSecret: config.get('BKASH_APP_SECRET', { infer: true }),
          username: config.get('BKASH_USERNAME', { infer: true }),
          password: config.get('BKASH_PASSWORD', { infer: true }),
        }),
        new NagadGateway({
          baseUrl: config.get('NAGAD_BASE_URL', { infer: true }),
          merchantId: config.get('NAGAD_MERCHANT_ID', { infer: true }),
          merchantPrivateKey: config.get('NAGAD_MERCHANT_PRIVATE_KEY', { infer: true }),
          nagadPublicKey: config.get('NAGAD_PUBLIC_KEY', { infer: true }),
          serverIp: config.get('NAGAD_SERVER_IP', { infer: true }),
        }),
        new SslCommerzGateway({
          storeId: config.get('SSLCOMMERZ_STORE_ID', { infer: true }),
          storePassword: config.get('SSLCOMMERZ_STORE_PASSWORD', { infer: true }),
          sandbox: config.get('SSLCOMMERZ_SANDBOX', { infer: true }),
        }),
        new MockGateway(
          config.get('PAYMENT_MOCK_ENABLED', { infer: true }),
          config.get('PUBLIC_BASE_URL', { infer: true }).replace(/\/$/, ''),
        ),
      ],
    },
    LedgerService,
    PaymentHooks,
    PaymentsService,
    PayoutsService,
  ],
  exports: [PaymentsService, LedgerService, PaymentHooks, PayoutsService],
})
export class PaymentsModule {}
