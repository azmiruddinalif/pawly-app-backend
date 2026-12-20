import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService, MailTransport, NodeEnvironment } from '../../config/environment';
import { LogMailSender } from './log-mail.sender';
import { MAIL_SENDER, type MailSender } from './mail-sender';
import { MailtrapMailSender } from './mailtrap-mail.sender';
import { SmtpMailSender } from './smtp-mail.sender';

function createMailSender(config: AppConfigService): MailSender {
  if (config.get('MAIL_TRANSPORT', { infer: true }) === MailTransport.Smtp) {
    return new SmtpMailSender(config);
  }
  if (config.get('MAIL_TRANSPORT', { infer: true }) === MailTransport.Mailtrap) {
    return new MailtrapMailSender(config);
  }
  if (config.get('NODE_ENV', { infer: true }) === NodeEnvironment.Production) {
    new Logger('Mail').warn('MAIL_TRANSPORT=log: emails are written to the log, not delivered');
  }
  return new LogMailSender();
}

@Module({
  providers: [{ provide: MAIL_SENDER, inject: [ConfigService], useFactory: createMailSender }],
  exports: [MAIL_SENDER],
})
export class MailModule {}
