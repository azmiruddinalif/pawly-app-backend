import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { PetsModule } from '../pets/pets.module';
import { ConsultGateway } from './consult.gateway';
import { ConsultEventsService } from './consult-events.service';
import { ConsultationsController } from './consultations.controller';
import { ConsultationsService } from './consultations.service';

@Module({
  imports: [PetsModule, BookingsModule],
  controllers: [ConsultationsController],
  providers: [ConsultationsService, ConsultEventsService, ConsultGateway],
  exports: [ConsultationsService],
})
export class ConsultationsModule {}
