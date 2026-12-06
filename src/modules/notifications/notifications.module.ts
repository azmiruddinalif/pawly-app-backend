import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService, PushProvider } from '../../config/environment';
import { ExpoPushSender, LogPushSender, PUSH_SENDER } from '../../infrastructure/push/push-sender';
import { NotificationSchedulerService } from './notification-scheduler.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationSchedulerService,
    {
      provide: PUSH_SENDER,
      inject: [ConfigService],
      useFactory: (config: AppConfigService) =>
        config.get('PUSH_PROVIDER', { infer: true }) === PushProvider.Expo
          ? new ExpoPushSender(config.get('EXPO_ACCESS_TOKEN', { infer: true }))
          : new LogPushSender(),
    },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
