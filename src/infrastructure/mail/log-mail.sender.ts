import { Logger } from '@nestjs/common';
import { type MailMessage, type MailSender } from './mail-sender';

/**
 * Development transport: writes the message to the log instead of delivering it, so OTP codes
 * can be read with `npm run docker:logs` without an SMTP server.
 */
export class LogMailSender implements MailSender {
  private readonly logger = new Logger('Mail');

  send(message: MailMessage): Promise<void> {
    this.logger.warn(
      `[MAIL_TRANSPORT=log] To: ${message.to} | Subject: ${message.subject}\n${message.text}`,
    );
    return Promise.resolve();
  }
}
