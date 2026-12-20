import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { type Language, MessageChannel, OutboundStatus } from '@prisma/client';
import type Redis from 'ioredis';
import { AppException } from '../../common/exceptions/app.exception';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../database/prisma/prisma.service';
import { REDIS_CLIENT } from '../cache/redis.module';
import { MAIL_SENDER, type MailSender } from '../mail/mail-sender';
import { type EmailTemplateName, renderEmail } from './email-templates';
import { SMS_SENDER } from './messaging.tokens';
import { smsSegments, type SmsSender } from './sms-sender';

const DAY_SECONDS = 24 * 60 * 60;

export interface SmsOptions {
  purpose: string;
  /** Critical messages (OTP, booking changes) bypass user SMS preferences but not limits. */
  critical?: boolean;
}

/**
 * Sends SMS and transactional email through swappable providers, records every message with its
 * delivery status, enforces per-number and global daily SMS limits and raises cost alerts.
 */
@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async sendSms(to: string, body: string, options: SmsOptions): Promise<void> {
    const segments = smsSegments(body);
    await this.enforceSmsLimits(to, segments);

    const id = randomUUID();
    await this.prisma.outboundMessage.create({
      data: {
        id,
        channel: MessageChannel.SMS,
        recipient: to,
        purpose: options.purpose,
        provider: this.sms.name,
        segments,
      },
    });

    let result;
    try {
      result = await this.sms.send(to, body, id);
    } catch (error) {
      result = { accepted: false, error: (error as Error).message };
    }
    await this.prisma.outboundMessage.update({
      where: { id },
      data: {
        status: result.accepted ? OutboundStatus.SENT : OutboundStatus.FAILED,
        providerMessageId: result.providerMessageId,
        error: result.error?.slice(0, 500),
      },
    });
    if (!result.accepted) {
      this.logger.error(`SMS to ${mask(to)} failed via ${this.sms.name}: ${result.error}`);
      throw new AppException(
        HttpStatus.BAD_GATEWAY,
        'SMS_SEND_FAILED',
        'We could not send the SMS. Please try again shortly.',
      );
    }
  }

  async sendEmail(
    to: string,
    template: EmailTemplateName,
    language: Language,
    vars: Record<string, string | number>,
    purpose: string = template,
  ): Promise<void> {
    const rendered = renderEmail(template, language, vars);
    const record = await this.prisma.outboundMessage.create({
      data: { channel: MessageChannel.EMAIL, recipient: to, purpose, provider: 'mail' },
    });
    try {
      await this.mail.send({
        to,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        attachments: rendered.attachments,
      });
      await this.prisma.outboundMessage.update({
        where: { id: record.id },
        data: { status: OutboundStatus.SENT },
      });
    } catch (error) {
      await this.prisma.outboundMessage.update({
        where: { id: record.id },
        data: { status: OutboundStatus.FAILED, error: (error as Error).message.slice(0, 500) },
      });
      throw error;
    }
  }

  /** Provider delivery report (webhook). */
  async recordDeliveryReport(
    providerMessageId: string,
    delivered: boolean,
    error?: string,
  ): Promise<number> {
    const result = await this.prisma.outboundMessage.updateMany({
      where: { providerMessageId },
      data: {
        status: delivered ? OutboundStatus.DELIVERED : OutboundStatus.FAILED,
        error: error?.slice(0, 500),
      },
    });
    return result.count;
  }

  private async enforceSmsLimits(to: string, segments: number): Promise<void> {
    const limits = await this.settings.get('sms');
    const day = new Date().toISOString().slice(0, 10);
    const numberKey = `sms-count:${day}:${to}`;
    const totalKey = `sms-segments:${day}`;

    const [[, perNumber], [, total]] = (await this.redis
      .multi()
      .incr(numberKey)
      .incrby(totalKey, segments)
      .expire(numberKey, DAY_SECONDS)
      .expire(totalKey, DAY_SECONDS)
      .exec()) as [[null, number], [null, number], unknown, unknown];

    if (perNumber > limits.dailyLimitPerNumber) {
      throw new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        'SMS_LIMIT_REACHED',
        'Too many messages to this number today. Please try again tomorrow.',
      );
    }
    if (total > limits.dailyLimitTotal) {
      this.logger.error(`ALERT: daily SMS limit reached (${total} segments). Sending paused.`);
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SMS_TEMPORARILY_UNAVAILABLE',
        'SMS is temporarily unavailable. Please use email or try again later.',
      );
    }
    if (total >= limits.costAlertSegments && total - segments < limits.costAlertSegments) {
      this.logger.error(
        `ALERT: SMS cost threshold crossed: ${total} segments today (alert at ${limits.costAlertSegments}).`,
      );
    }
  }
}

function mask(phone: string): string {
  return phone.length > 6 ? `${phone.slice(0, 5)}…${phone.slice(-3)}` : '…';
}
