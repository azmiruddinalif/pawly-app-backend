import { Global, Module } from '@nestjs/common';
import { ActiveSubscriptionGuard } from './active-subscription.guard';
import { SubscriptionBillingService } from './subscription-billing.service';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';

// Global so any feature module can check entitlements or apply @RequiresFeature().
@Global()
@Module({
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService, SubscriptionBillingService, ActiveSubscriptionGuard],
  exports: [SubscriptionsService, SubscriptionBillingService, ActiveSubscriptionGuard],
})
export class SubscriptionsModule {}
