import { Global, Module } from '@nestjs/common';
import { CouponsService } from './coupons.service';
import { CouponsAdminController, ReferralsController } from './promotions.controller';
import { ReferralsService } from './referrals.service';

@Global()
@Module({
  controllers: [ReferralsController, CouponsAdminController],
  providers: [ReferralsService, CouponsService],
  exports: [ReferralsService, CouponsService],
})
export class PromotionsModule {}
