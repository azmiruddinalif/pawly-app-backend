import { Module } from '@nestjs/common';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { UsersModule } from '../users/users.module';
import { HealthRecordsController } from './health-records.controller';
import { HealthRecordsService } from './health-records.service';
import { MedicalAccessService } from './medical-access.service';
import { PetCategoriesController, PetsController } from './pets.controller';
import { PetsService } from './pets.service';

@Module({
  imports: [UsersModule, StorageModule],
  controllers: [PetCategoriesController, PetsController, HealthRecordsController],
  providers: [PetsService, HealthRecordsService, MedicalAccessService],
  exports: [PetsService, HealthRecordsService, MedicalAccessService],
})
export class PetsModule {}
