import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataExportStatus, FilePurpose, Language, WorkspaceRole } from '@prisma/client';
import { badRequest, conflict } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FILE_STORAGE, type FileStorage } from '../../infrastructure/storage/file-storage';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { OtpService } from '../auth/otp.service';
import { TokenService } from '../auth/token.service';
import { FilesService } from '../files/files.service';
import { NotificationsService } from '../notifications/notifications.service';
import { type DataExportDto, type DeletionStatusDto } from './dto/account.dto';
import { detectImageExtension } from '../pets/image-file';
import { toUserProfile } from './user-profile.mapper';
import { type UserProfileDto } from './dto/user-profile.dto';

const DAY_MS = 86_400_000;
const EXPORT_JOB = 'users.data-export';
const PURGE_JOB = 'users.purge-deleted';

/** Phone verification, avatar, account deletion (with grace period) and data export. */
@Injectable()
export class AccountLifecycleService implements OnModuleInit {
  private readonly logger = new Logger(AccountLifecycleService.name);
  private readonly graceDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly files: FilesService,
    private readonly queue: QueueService,
    private readonly messaging: MessagingService,
    private readonly notifications: NotificationsService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.graceDays = config.get('ACCOUNT_DELETION_GRACE_DAYS', { infer: true });
  }

  onModuleInit(): void {
    this.queue.register<{ requestId: string }>(EXPORT_JOB, (data) =>
      this.buildExport(data.requestId),
    );
    this.queue.register(PURGE_JOB, () => this.purgeDeletedAccounts(new Date()), {
      cron: '30 3 * * *',
    });
  }

  // ─── Phone verification ──────────────────────────────────────────────────────

  async sendPhoneVerification(
    userId: string,
  ): Promise<{ phone: string; expiresInSeconds: number }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.phone) throw badRequest('PHONE_MISSING', 'Add a phone number to your profile first');
    if (user.phoneVerifiedAt)
      throw conflict('PHONE_ALREADY_VERIFIED', 'This phone number is already verified');
    const issued = await this.otp.issue('phone-verify', user.phone);
    await this.messaging.sendSms(
      user.phone,
      user.language === Language.BN
        ? `আপনার Pawly যাচাই কোড ${issued.code}।`
        : `Your Pawly verification code is ${issued.code}.`,
      { purpose: 'otp', critical: true },
    );
    return { phone: user.phone, expiresInSeconds: issued.expiresInSeconds };
  }

  async verifyPhone(userId: string, code: string): Promise<UserProfileDto> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.phone) throw badRequest('PHONE_MISSING', 'Add a phone number to your profile first');
    await this.otp.verify('phone-verify', user.phone, code);
    return toUserProfile(
      await this.prisma.user.update({
        where: { id: userId },
        data: { phoneVerifiedAt: new Date() },
      }),
    );
  }

  // ─── Avatar ──────────────────────────────────────────────────────────────────

  async setAvatar(userId: string, file: Express.Multer.File | undefined): Promise<UserProfileDto> {
    if (!file) throw badRequest('IMAGE_REQUIRED', 'Attach an image in the "image" field');
    const extension = detectImageExtension(file.buffer);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const stored = await this.storage.save(`avatars/${userId}`, file.buffer, extension);
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: stored.url },
    });
    if (user.avatarUrl) await this.storage.deleteByUrl(user.avatarUrl);
    return toUserProfile(updated);
  }

  // ─── Deletion ────────────────────────────────────────────────────────────────

  async requestDeletion(userId: string, reason?: string): Promise<DeletionStatusDto> {
    const now = new Date();
    await this.prisma.user.update({ where: { id: userId }, data: { deletionRequestedAt: now } });
    await this.prisma.auditLog.create({
      data: {
        actorUserId: userId,
        action: 'account.deletion_requested',
        entityType: 'User',
        entityId: userId,
        data: { reason: reason ?? null },
      },
    });
    await this.tokens.revokeAll(userId);
    return {
      deletionRequestedAt: now,
      scheduledFor: new Date(now.getTime() + this.graceDays * DAY_MS),
    };
  }

  /**
   * Anonymises accounts whose grace period ended. Financial records (orders, payments, ledger)
   * are kept for legal reasons but no longer point to identifiable data.
   */
  async purgeDeletedAccounts(now: Date): Promise<number> {
    const due = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        deletionRequestedAt: { lte: new Date(now.getTime() - this.graceDays * DAY_MS) },
      },
      select: { id: true, avatarUrl: true },
    });
    for (const user of due) {
      await this.prisma.$transaction(async (tx) => {
        const owned = await tx.workspace.findMany({
          where: { ownerUserId: user.id },
          include: { members: { orderBy: { createdAt: 'asc' } } },
        });
        for (const workspace of owned) {
          const heir = workspace.members.find((member) => member.userId !== user.id);
          if (heir) {
            await tx.workspace.update({
              where: { id: workspace.id },
              data: { ownerUserId: heir.userId },
            });
            await tx.workspaceMember.update({
              where: { workspaceId_userId: { workspaceId: workspace.id, userId: heir.userId } },
              data: { role: WorkspaceRole.OWNER },
            });
          } else {
            await tx.pet.updateMany({
              where: { workspaceId: workspace.id, deletedAt: null },
              data: { deletedAt: now },
            });
            await tx.routine.updateMany({
              where: { workspaceId: workspace.id, deletedAt: null },
              data: { deletedAt: now, isActive: false },
            });
          }
        }
        await tx.workspaceMember.deleteMany({
          where: { userId: user.id, role: WorkspaceRole.MEMBER },
        });
        await tx.deviceToken.deleteMany({ where: { userId: user.id } });
        await tx.notification.deleteMany({ where: { userId: user.id } });
        await tx.session.deleteMany({ where: { userId: user.id } });
        await tx.address.updateMany({
          where: { userId: user.id },
          data: { deletedAt: now, phone: '', line1: '[deleted]', recipient: '[deleted]' },
        });
        await tx.user.update({
          where: { id: user.id },
          data: {
            email: null,
            phone: null,
            username: `deleted_${user.id.slice(0, 8)}`,
            passwordHash: null,
            googleId: null,
            appleId: null,
            displayName: null,
            avatarUrl: null,
            latitude: null,
            longitude: null,
            city: null,
            area: null,
            deletedAt: now,
          },
        });
      });
      if (user.avatarUrl) await this.storage.deleteByUrl(user.avatarUrl);
    }
    if (due.length > 0) this.logger.log(`Anonymised ${due.length} deleted account(s)`);
    return due.length;
  }

  // ─── Data export ─────────────────────────────────────────────────────────────

  async requestExport(userId: string): Promise<DataExportDto> {
    const pending = await this.prisma.dataExportRequest.findFirst({
      where: { userId, status: DataExportStatus.PENDING },
    });
    if (pending) return this.toDto(pending);
    const request = await this.prisma.dataExportRequest.create({ data: { userId } });
    await this.queue.enqueue(EXPORT_JOB, { requestId: request.id });
    return this.toDto(
      await this.prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } }),
    );
  }

  async listExports(userId: string): Promise<DataExportDto[]> {
    const requests = await this.prisma.dataExportRequest.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return Promise.all(requests.map((request) => this.toDto(request)));
  }

  async buildExport(requestId: string): Promise<void> {
    const request = await this.prisma.dataExportRequest.findUnique({ where: { id: requestId } });
    if (!request || request.status !== DataExportStatus.PENDING) return;
    const userId = request.userId;
    try {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        include: {
          memberships: true,
          addresses: true,
          deviceTokens: { select: { platform: true, app: true, createdAt: true } },
        },
      });
      const workspaceIds = user.memberships.map((membership) => membership.workspaceId);
      const pets = await this.prisma.pet.findMany({
        where: { workspaceId: { in: workspaceIds } },
        include: {
          healthRecords: true,
          routines: true,
          weights: true,
          category: { select: { code: true } },
        },
      });
      const petIds = pets.map((pet) => pet.id);
      const [activityLogs, routineLogs, bookings, orders, payments, notifications, tickets] =
        await Promise.all([
          this.prisma.activityLog.findMany({ where: { petId: { in: petIds } } }),
          this.prisma.routineLog.findMany({ where: { petId: { in: petIds } } }),
          this.prisma.booking.findMany({
            where: { userId },
            include: { consultation: { include: { prescriptions: true } } },
          }),
          this.prisma.order.findMany({ where: { userId }, include: { items: true } }),
          this.prisma.payment.findMany({
            where: { userId },
            select: {
              id: true,
              purpose: true,
              provider: true,
              status: true,
              amountMinor: true,
              currency: true,
              createdAt: true,
            },
          }),
          this.prisma.notification.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            take: 1000,
          }),
          this.prisma.supportTicket.findMany({ where: { userId }, include: { messages: true } }),
        ]);
      const { passwordHash: _password, ...profile } = user;
      const exportData = {
        exportedAt: new Date().toISOString(),
        profile,
        pets,
        activityLogs,
        routineLogs,
        bookings,
        orders,
        payments,
        notifications,
        supportTickets: tickets,
      };
      const file = await this.files.storeBuffer(
        userId,
        FilePurpose.DATA_EXPORT,
        Buffer.from(JSON.stringify(exportData, null, 2)),
        'application/json',
        `pawly-export-${new Date().toISOString().slice(0, 10)}.json`,
      );
      await this.prisma.dataExportRequest.update({
        where: { id: requestId },
        data: { status: DataExportStatus.READY, fileId: file.id, completedAt: new Date() },
      });
      await this.notifications.notifyTemplate(
        [userId],
        'general',
        { title: 'Your data export is ready 📦', body: 'Download it from Profile → Privacy.' },
        { data: { exportId: requestId }, dedupeKey: `data-export:${requestId}` },
      );
      if (user.email) {
        await this.messaging
          .sendEmail(user.email, 'dataExportReady', user.language, {})
          .catch(() => undefined);
      }
    } catch (error) {
      this.logger.error(`Data export ${requestId} failed: ${(error as Error).message}`);
      await this.prisma.dataExportRequest.update({
        where: { id: requestId },
        data: { status: DataExportStatus.FAILED, error: (error as Error).message.slice(0, 500) },
      });
    }
  }

  private async toDto(request: {
    id: string;
    status: DataExportStatus;
    fileId: string | null;
    createdAt: Date;
    completedAt: Date | null;
  }): Promise<DataExportDto> {
    let downloadUrl: string | null = null;
    if (request.status === DataExportStatus.READY && request.fileId) {
      const [file] = await this.files.describe([request.fileId]);
      downloadUrl = file?.url ?? null;
    }
    return {
      id: request.id,
      status: request.status,
      downloadUrl,
      createdAt: request.createdAt,
      completedAt: request.completedAt,
    };
  }
}
