import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { VetsModule } from '../vets/vets.module';
import { ClinicsAdminController, ClinicsController } from './clinics.controller';
import { ClinicsService } from './clinics.service';

@Module({
  imports: [VetsModule, BookingsModule],
  controllers: [ClinicsController, ClinicsAdminController],
  providers: [ClinicsService],
  exports: [ClinicsService],
})
export class ClinicsModule {}
