import { Module } from '@nestjs/common';
import { VetDirectoryService } from './vet-directory.service';
import {
  VetDirectoryController,
  VetProfileController,
  VetsAdminController,
} from './vets.controller';
import { VetsService } from './vets.service';

@Module({
  controllers: [VetDirectoryController, VetProfileController, VetsAdminController],
  providers: [VetsService, VetDirectoryService],
  exports: [VetsService, VetDirectoryService],
})
export class VetsModule {}
