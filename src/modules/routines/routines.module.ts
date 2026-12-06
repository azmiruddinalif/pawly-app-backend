import { Module } from '@nestjs/common';
import { PetsModule } from '../pets/pets.module';
import { UsersModule } from '../users/users.module';
import { RoutineLogsService } from './routine-logs.service';
import { RoutineTemplatesController } from './routine-templates.controller';
import { RoutineTemplatesService } from './routine-templates.service';
import { RoutineLogsController, RoutinesController } from './routines.controller';
import { RoutinesService } from './routines.service';
import { ScheduleService } from './schedule.service';

@Module({
  imports: [PetsModule, UsersModule],
  controllers: [RoutinesController, RoutineLogsController, RoutineTemplatesController],
  providers: [RoutinesService, RoutineLogsService, ScheduleService, RoutineTemplatesService],
  exports: [ScheduleService, RoutinesService, RoutineLogsService],
})
export class RoutinesModule {}
