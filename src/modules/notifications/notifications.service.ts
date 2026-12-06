import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { type Notification, type Prisma } from '@prisma/client';
import { isUniqueViolation } from '../../common/database/prisma-errors';
import { pageMeta } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/exceptions/app.exception';
import { quietHoursEnd } from '../../common/time/quiet-hours';
import { PrismaService } from '../../database/prisma/prisma.service';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { PUSH_SENDER, type PushSender } from '../../infrastructure/push/push-sender';
import { QueueService } from '../../infrastructure/queue/queue.service';
import {
  type ListNotificationsQueryDto,
  type MarkedReadDto,
  type NotificationDto,
  type NotificationPageDto,
  type NotificationSettingsDto,
  type RegisterDeviceDto,
  type UpdateNotificationSettingsDto,
} from './dto/notification.dto';
import {
  CRITICAL_TYPES,
  type NotificationTemplateKey,
  renderNotification,
  type TemplateVars,
} from './notification-templates';

export interface NewNotification {
  userId: string;
  type: Notification['type'];
  title: string;
  body: string;
  emoji?: string;
  data?: Record<string, string>;
  /** Same key → created at most once */
  dedupeKey: string;
}

export interface DeliveryOptions {
  /** Also send as SMS (critical messages, or when the user allows SMS). */
  sms?: boolean;
}

export const DELIVER_JOB = 'notifications.deliver';

function toDto(notification: Notification): NotificationDto {
  return {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    emoji: notification.emoji,
    data: (notification.data as Record<string, unknown> | null) ?? null,
    isRead: notification.readAt !== null,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
  };
}

/**
 * In-app inbox plus delivery to push (Expo) and SMS. Creation is idempotent per dedupe key;
 * delivery runs on the job queue, respects muted types and quiet hours (critical messages excepted).
 */
@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly messaging: MessagingService,
    @Inject(PUSH_SENDER) private readonly push: PushSender,
  ) {}

  onModuleInit(): void {
    this.queue.register<{ notificationId: string; sms?: boolean }>(DELIVER_JOB, (data) =>
      this.deliver(data.notificationId, { sms: data.sms }),
    );
  }

  // ─── Inbox ───────────────────────────────────────────────────────────────────

  async list(userId: string, query: ListNotificationsQueryDto): Promise<NotificationPageDto> {
    const where: Prisma.NotificationWhereInput = {
      userId,
      readAt: query.unreadOnly ? null : undefined,
    };
    const [items, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.notification.count({ where }),
      this.unreadCount(userId),
    ]);
    return { items: items.map(toDto), meta: pageMeta(query.page, query.limit, total), unreadCount };
  }

  unreadCount(userId: string): Promise<number> {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  async markRead(userId: string, notificationId: string): Promise<NotificationDto> {
    const notification = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId },
    });
    if (!notification) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'NOTIFICATION_NOT_FOUND',
        'Notification not found',
      );
    }
    if (notification.readAt) {
      return toDto(notification);
    }
    return toDto(
      await this.prisma.notification.update({
        where: { id: notificationId },
        data: { readAt: new Date() },
      }),
    );
  }

  async markAllRead(userId: string): Promise<MarkedReadDto> {
    const result = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  async remove(userId: string, notificationId: string): Promise<void> {
    const result = await this.prisma.notification.deleteMany({
      where: { id: notificationId, userId },
    });
    if (result.count === 0) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'NOTIFICATION_NOT_FOUND',
        'Notification not found',
      );
    }
  }

  // ─── Devices & settings ──────────────────────────────────────────────────────

  async registerDevice(userId: string, dto: RegisterDeviceDto): Promise<void> {
    // A token belongs to one physical device: re-registering moves it to the current user.
    await this.prisma.deviceToken.upsert({
      where: { token: dto.token },
      create: { userId, token: dto.token, platform: dto.platform, app: dto.app },
      update: { userId, platform: dto.platform, app: dto.app, lastSeenAt: new Date() },
    });
  }

  async unregisterDevice(userId: string, token: string): Promise<void> {
    await this.prisma.deviceToken.deleteMany({ where: { userId, token } });
  }

  async getSettings(userId: string): Promise<NotificationSettingsDto> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return {
      pushEnabled: user.pushEnabled,
      smsEnabled: user.smsEnabled,
      emailEnabled: user.emailEnabled,
      quietHoursStart: user.quietHoursStart,
      quietHoursEnd: user.quietHoursEnd,
      mutedTypes: user.mutedNotificationTypes,
      language: user.language,
      timezone: user.timezone,
    };
  }

  async updateSettings(
    userId: string,
    dto: UpdateNotificationSettingsDto,
  ): Promise<NotificationSettingsDto> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        pushEnabled: dto.pushEnabled,
        smsEnabled: dto.smsEnabled,
        emailEnabled: dto.emailEnabled,
        quietHoursStart: dto.quietHoursStart,
        quietHoursEnd: dto.quietHoursEnd,
        mutedNotificationTypes: dto.mutedTypes,
      },
    });
    return this.getSettings(userId);
  }

  // ─── Creating & delivering ───────────────────────────────────────────────────

  /**
   * Stores the notification and queues delivery. Returns false when a notification with the same
   * dedupe key already exists (e.g. another instance created it).
   */
  async notify(notification: NewNotification, options: DeliveryOptions = {}): Promise<boolean> {
    let created: Notification;
    try {
      created = await this.prisma.notification.create({ data: notification });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return false;
      }
      throw error;
    }
    await this.queue.enqueue(DELIVER_JOB, { notificationId: created.id, sms: options.sms });
    return true;
  }

  /** Renders a bilingual template in each recipient's language and notifies them. */
  async notifyTemplate(
    userIds: string[],
    template: NotificationTemplateKey,
    vars: TemplateVars,
    context: { data?: Record<string, string>; dedupeKey: string },
    options: DeliveryOptions = {},
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] }, deletedAt: null },
      select: { id: true, language: true },
    });
    let created = 0;
    for (const user of users) {
      const rendered = renderNotification(template, user.language, vars);
      if (
        await this.notify(
          {
            userId: user.id,
            ...rendered,
            data: context.data,
            dedupeKey: `${context.dedupeKey}:${user.id}`,
          },
          options,
        )
      ) {
        created += 1;
      }
    }
    return created;
  }

  async deliver(notificationId: string, options: DeliveryOptions = {}): Promise<void> {
    const notification = await this.prisma.notification.findUnique({
      where: { id: notificationId },
      include: { user: { include: { deviceTokens: true } } },
    });
    if (!notification || notification.pushedAt) return;
    const { user } = notification;
    if (user.deletedAt || user.mutedNotificationTypes.includes(notification.type)) return;

    const critical = CRITICAL_TYPES.has(notification.type);
    if (!critical) {
      const resumeAt = quietHoursEnd(
        new Date(),
        user.timezone,
        user.quietHoursStart,
        user.quietHoursEnd,
      );
      if (resumeAt) {
        await this.queue.enqueue(
          DELIVER_JOB,
          { notificationId, sms: options.sms },
          { delay: resumeAt.getTime() - Date.now(), jobId: `deliver-${notificationId}` },
        );
        return;
      }
    }

    if (user.pushEnabled && user.deviceTokens.length > 0) {
      try {
        const result = await this.push.send({
          tokens: user.deviceTokens.map((device) => device.token),
          title: notification.title,
          body: notification.body,
          data: {
            notificationId: notification.id,
            type: notification.type,
            ...((notification.data as Record<string, string> | null) ?? {}),
          },
        });
        if (result.invalidTokens.length > 0) {
          await this.prisma.deviceToken.deleteMany({
            where: { token: { in: result.invalidTokens } },
          });
        }
      } catch (error) {
        this.logger.warn(`Push delivery failed: ${(error as Error).message}`);
        throw error; // retried by the queue
      }
    }

    if (options.sms && user.phone && (user.smsEnabled || critical)) {
      try {
        await this.messaging.sendSms(
          user.phone,
          `${notification.title}\n${notification.body}`.slice(0, 300),
          {
            purpose: notification.type.toLowerCase(),
            critical,
          },
        );
      } catch (error) {
        this.logger.warn(
          `SMS for notification ${notification.id} failed: ${(error as Error).message}`,
        );
      }
    }

    await this.prisma.notification.update({
      where: { id: notification.id },
      data: { pushedAt: new Date() },
    });
  }
}
