import { Module } from '@nestjs/common';
import { PetsModule } from '../pets/pets.module';
import { VetsModule } from '../vets/vets.module';
import { BookingsController, VetBookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';

@Module({
  imports: [PetsModule, VetsModule],
  controllers: [BookingsController, VetBookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
