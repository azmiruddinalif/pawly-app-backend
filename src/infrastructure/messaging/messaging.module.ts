import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService, NodeEnvironment, SmsProvider } from '../../config/environment';
import { MailModule } from '../mail/mail.module';
import { MessagingService } from './messaging.service';
import { SMS_SENDER } from './messaging.tokens';
import { BulkSmsBdSender, LogSmsSender, type SmsSender, SslWirelessSender } from './sms-sender';
import { SmsWebhookController } from './sms-webhook.controller';

function createSmsSender(config: AppConfigService): SmsSender {
  const apiKey = config.get('SMS_API_KEY', { infer: true }) ?? '';
  const senderId = config.get('SMS_SENDER_ID', { infer: true });
  const url = config.get('SMS_API_URL', { infer: true });
  switch (config.get('SMS_PROVIDER', { infer: true })) {
    case SmsProvider.BulkSmsBd:
      return new BulkSmsBdSender(apiKey, senderId, url);
    case SmsProvider.SslWireless:
      return new SslWirelessSender(apiKey, senderId ?? '', url);
    default:
      if (config.get('NODE_ENV', { infer: true }) === NodeEnvironment.Production) {
        new Logger('Sms').warn('SMS_PROVIDER=log: SMS are written to the log, not delivered');
      }
      return new LogSmsSender();
  }
}

@Global()
@Module({
  imports: [MailModule],
  controllers: [SmsWebhookController],
  providers: [
    { provide: SMS_SENDER, inject: [ConfigService], useFactory: createSmsSender },
    MessagingService,
  ],
  exports: [MessagingService, MailModule],
})
export class MessagingModule {}
