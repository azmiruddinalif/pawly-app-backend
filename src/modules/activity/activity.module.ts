import { Module } from '@nestjs/common';
import { PetsModule } from '../pets/pets.module';
import { RoutinesModule } from '../routines/routines.module';
import { UsersModule } from '../users/users.module';
import { ActivityLogsController } from './activity-logs.controller';
import { ActivityLogsService } from './activity-logs.service';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';

@Module({
  imports: [RoutinesModule, UsersModule, PetsModule],
  controllers: [ActivityController, ActivityLogsController],
  providers: [ActivityService, ActivityLogsService],
  exports: [ActivityLogsService],
})
export class ActivityModule {}
