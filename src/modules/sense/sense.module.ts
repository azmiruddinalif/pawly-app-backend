import { Module } from '@nestjs/common';
import { PetsModule } from '../pets/pets.module';
import { RoutinesModule } from '../routines/routines.module';
import { UsersModule } from '../users/users.module';
import { SenseController } from './sense.controller';
import { SenseService } from './sense.service';

@Module({
  imports: [PetsModule, RoutinesModule, UsersModule],
  controllers: [SenseController],
  providers: [SenseService],
})
export class SenseModule {}
