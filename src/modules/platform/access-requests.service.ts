import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AccessRequest, AccessRequestStatus, Language, UserRole } from '@prisma/client';
import type Redis from 'ioredis';
import { AuditService } from '../../common/audit/audit.service';
import { type AuthUser } from '../../common/auth/auth-user';
import { ADMIN_ROLES } from '../../common/auth/permissions';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { conflict, notFound } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { REDIS_CLIENT } from '../../infrastructure/cache/redis.module';
import { CaptchaVerifier } from '../../infrastructure/captcha/captcha.verifier';
import { MessagingService } from '../../infrastructure/messaging/messaging.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { AccountProvisioningService } from '../auth/account-provisioning.service';
import { OtpService } from '../auth/otp.service';
import {
  type AccessRequestDto,
  type AccessRequestListDto,
  type AccessRequestQueryDto,
  type ApproveAccessRequestDto,
  type CreateAccessRequestDto,
  type RejectAccessRequestDto,
} from './dto/staff.dto';
import { assertSuperAdmin } from './staff-accounts.service';

export const ACCESS_REQUEST_NOTIFY_JOB = 'access-request.notify';

/** Requests from one email address that are acted on per hour; more are accepted and ignored. */
export const ACCESS_REQUEST_EMAIL_LIMIT = 3;
/** Super admins hear about a pending request at most once per this period. */
const NOTIFY_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How long the set-password link for a new staff account works. */
export const SET_PASSWORD_TTL_HOURS = 72;
/** Serialises requests for the same email (pg_advisory_xact_lock key prefix). */
const EMAIL_LOCK_PREFIX = 'pawly:access-request:';

export interface AccessRequestClient {
  ip?: string;
  userAgent?: string;
}

const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super admin',
  OPS: 'Operations',
  SUPPORT: 'Support',
  FINANCE: 'Finance',
  CONTENT: 'Content',
};

const roleLabel = (role: UserRole): string => ROLE_LABELS[role] ?? role;

/** One line, for email subjects: no header injection through a name. */
const oneLine = (value: string): string => value.replace(/[\r\n\t]+/g, ' ').trim();

/**
 * "Request access" from the admin panel sign-in page, and the Super admin review queue.
 * The public endpoint never says whether an account exists or a request was stored.
 */
@Injectable()
export class AccessRequestsService implements OnModuleInit {
  private readonly logger = new Logger(AccessRequestsService.name);
  private readonly panelUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly captcha: CaptchaVerifier,
    private readonly messaging: MessagingService,
    private readonly queue: QueueService,
    private readonly audit: AuditService,
    private readonly provisioning: AccountProvisioningService,
    private readonly otp: OtpService,
    private readonly superAdmins: SuperAdminPolicy,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.panelUrl = config.get('ADMIN_PANEL_URL', { infer: true }).replace(/\/+$/, '');
  }

  onModuleInit(): void {
    this.queue.register<{ requestId: string }>(ACCESS_REQUEST_NOTIFY_JOB, ({ requestId }) =>
      this.notifySuperAdmins(requestId),
    );
  }

  // ─── Public ──────────────────────────────────────────────────────────────────

  /**
   * Stores (or refreshes) a pending request and tells the Super admins. Always resolves the same
   * way, so the caller learns nothing about accounts or earlier requests.
   */
  async create(dto: CreateAccessRequestDto, client: AccessRequestClient): Promise<void> {
    await this.captcha.verify(dto.captchaToken, client.ip);
    if (!(await this.withinEmailLimit(dto.email))) {
      this.logger.warn('Access request ignored: too many from one email this hour');
      return;
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { roles: true, deletedAt: true },
    });
    if (existingUser && !existingUser.deletedAt && existingUser.roles.some(isStaffRole)) {
      // Already staff: nothing to approve. Store nothing and send nothing.
      return;
    }

    const data = {
      fullName: dto.fullName,
      requestedRole: dto.requestedRole,
      reason: dto.reason,
      ip: client.ip?.slice(0, 64) ?? null,
      userAgent: client.userAgent?.slice(0, 500) ?? null,
    };
    const { request, created, notify } = await this.prisma.$transaction(async (tx) => {
      const lockKey = EMAIL_LOCK_PREFIX + dto.email;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`;
      const pending = await tx.accessRequest.findFirst({
        where: { email: dto.email, status: AccessRequestStatus.PENDING },
        orderBy: { createdAt: 'desc' },
      });
      const now = new Date();
      if (pending) {
        const due =
          !pending.notifiedAt || now.getTime() - pending.notifiedAt.getTime() >= NOTIFY_INTERVAL_MS;
        const updated = await tx.accessRequest.update({
          where: { id: pending.id },
          data: { ...data, ...(due ? { notifiedAt: now } : {}) },
        });
        return { request: updated, created: false, notify: due };
      }
      const inserted = await tx.accessRequest.create({
        data: { email: dto.email, ...data, notifiedAt: now },
      });
      return { request: inserted, created: true, notify: true };
    });

    await this.audit.record({
      action: created ? 'access_request.create' : 'access_request.update',
      entityType: 'access_request',
      entityId: request.id,
      ipAddress: client.ip,
      data: { email: request.email, requestedRole: request.requestedRole },
    });
    if (notify) {
      try {
        await this.queue.enqueue(ACCESS_REQUEST_NOTIFY_JOB, { requestId: request.id });
      } catch (error) {
        this.logger.error(`Access request notification not queued: ${(error as Error).message}`);
      }
    }
  }

  /** Queue job: emails every active Super admin and SUPER_ADMIN_EMAIL. Never throws. */
  async notifySuperAdmins(requestId: string): Promise<void> {
    try {
      const request = await this.prisma.accessRequest.findUnique({ where: { id: requestId } });
      if (!request || request.status !== AccessRequestStatus.PENDING) return;
      const admins = await this.prisma.user.findMany({
        where: { roles: { has: UserRole.SUPER_ADMIN }, deletedAt: null, isSuspended: false },
        select: { email: true },
      });
      const recipients = new Set(
        admins
          .map((admin) => admin.email?.toLowerCase())
          .filter((email): email is string => !!email),
      );
      if (this.superAdmins.defaultEmail) recipients.add(this.superAdmins.defaultEmail);
      if (recipients.size === 0) {
        this.logger.warn('Access request received but there is no Super admin to tell');
        return;
      }
      const vars = {
        fullName: oneLine(request.fullName),
        email: request.email,
        role: roleLabel(request.requestedRole),
        reason: request.reason,
        time: formatDhaka(request.updatedAt),
        link: `${this.panelUrl}/settings?tab=access-requests`,
      };
      for (const to of recipients) {
        try {
          await this.messaging.sendEmail(to, 'adminAccessRequest', Language.EN, vars);
        } catch (error) {
          this.logger.error(`Access request email not sent: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      this.logger.error(`Access request notification failed: ${(error as Error).message}`);
    }
  }

  // ─── Super admin ─────────────────────────────────────────────────────────────

  async list(actor: AuthUser, query: AccessRequestQueryDto): Promise<AccessRequestListDto> {
    assertSuperAdmin(actor);
    const where = { status: query.status ?? AccessRequestStatus.PENDING };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.accessRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
      this.prisma.accessRequest.count({ where }),
    ]);
    const emails = [...new Set(rows.map((row) => row.email))];
    const accounts = emails.length
      ? await this.prisma.user.findMany({
          where: { email: { in: emails }, deletedAt: null },
          select: { email: true },
        })
      : [];
    const existing = new Set(accounts.map((account) => account.email));
    return { items: rows.map((row) => toDto(row, existing.has(row.email))), total };
  }

  async approve(
    actor: AuthUser,
    id: string,
    dto: ApproveAccessRequestDto,
  ): Promise<AccessRequestDto> {
    assertSuperAdmin(actor);
    const found = await this.findPending(id);
    const role = dto.role ?? found.requestedRole;

    const { request, userId, createdAccount, fullName } = await this.prisma.$transaction(
      async (tx) => {
        // Claim the request first so two reviewers cannot both approve it.
        const claimed = await tx.accessRequest.updateMany({
          where: { id, status: AccessRequestStatus.PENDING },
          data: {
            status: AccessRequestStatus.APPROVED,
            reviewedByUserId: actor.userId,
            reviewedAt: new Date(),
          },
        });
        if (claimed.count === 0) throw notPending();

        const user = await tx.user.findUnique({ where: { email: found.email } });
        if (user?.deletedAt) {
          throw conflict(
            'ACCOUNT_DELETED',
            'The account with this email was deleted. Restore it or reject the request.',
          );
        }
        let targetId: string;
        let created = false;
        if (user) {
          if (!user.roles.includes(role)) {
            if (role === UserRole.SUPER_ADMIN) {
              await this.superAdmins.assertSlotAvailable(tx, user.id);
            }
            const roles = [...new Set([UserRole.PET_PARENT, ...user.roles, role])];
            // Same rules as PUT /admin/users/:id/roles: new role, default permissions, new sessions.
            await tx.user.update({ where: { id: user.id }, data: { roles, permissions: [] } });
            await tx.session.updateMany({
              where: { userId: user.id, revokedAt: null },
              data: { revokedAt: new Date() },
            });
          }
          targetId = user.id;
        } else {
          if (role === UserRole.SUPER_ADMIN) await this.superAdmins.assertSlotAvailable(tx);
          const account = await this.provisioning.createInTransaction(tx, {
            email: found.email,
            username: await this.provisioning.usernameFromEmail(tx, found.email),
            displayName: found.fullName,
            emailVerified: true,
            roles: [UserRole.PET_PARENT, role],
          });
          targetId = account.id;
          created = true;
        }
        const updated = await tx.accessRequest.update({
          where: { id },
          data: { userId: targetId },
        });
        return {
          request: updated,
          userId: targetId,
          createdAccount: created,
          fullName: user?.displayName ?? found.fullName,
        };
      },
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'access_request.approve',
      entityType: 'access_request',
      entityId: id,
      data: { email: request.email, role, userId, createdAccount },
    });
    await this.sendApprovalEmails(request.email, oneLine(fullName), role, createdAccount);
    return toDto(request, true);
  }

  async reject(
    actor: AuthUser,
    id: string,
    dto: RejectAccessRequestDto,
  ): Promise<AccessRequestDto> {
    assertSuperAdmin(actor);
    await this.findPending(id);
    const reason = dto.reason?.trim() || null;
    const claimed = await this.prisma.accessRequest.updateMany({
      where: { id, status: AccessRequestStatus.PENDING },
      data: {
        status: AccessRequestStatus.REJECTED,
        reviewedByUserId: actor.userId,
        reviewedAt: new Date(),
        rejectionReason: reason,
      },
    });
    if (claimed.count === 0) throw notPending();
    const request = await this.prisma.accessRequest.findUniqueOrThrow({ where: { id } });

    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'access_request.reject',
      entityType: 'access_request',
      entityId: id,
      data: { email: request.email, reason },
    });
    try {
      await this.messaging.sendEmail(request.email, 'adminAccessRejected', Language.EN, {
        fullName: oneLine(request.fullName),
        reason: reason ? `Reason: ${reason}` : '',
      });
    } catch (error) {
      this.logger.error(`Rejection email not sent: ${(error as Error).message}`);
    }
    const account = await this.prisma.user.findFirst({
      where: { email: request.email, deletedAt: null },
      select: { id: true },
    });
    return toDto(request, !!account);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private async findPending(id: string): Promise<AccessRequest> {
    const request = await this.prisma.accessRequest.findUnique({ where: { id } });
    if (!request) throw notFound('ACCESS_REQUEST_NOT_FOUND', 'Access request not found');
    if (request.status !== AccessRequestStatus.PENDING) throw notPending();
    return request;
  }

  /** At most ACCESS_REQUEST_EMAIL_LIMIT per email per hour. Redis trouble lets the request in. */
  private async withinEmailLimit(email: string): Promise<boolean> {
    const key = `access-request:email:${email}`;
    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, 3600);
      return count <= ACCESS_REQUEST_EMAIL_LIMIT;
    } catch (error) {
      this.logger.warn(`Access request rate limit unavailable: ${(error as Error).message}`);
      return true;
    }
  }

  /**
   * New accounts get a set-password email (a 72-hour password-reset code; never a password) and
   * the approval email. Failures are logged: the approval itself already happened.
   */
  private async sendApprovalEmails(
    email: string,
    fullName: string,
    role: UserRole,
    createdAccount: boolean,
  ): Promise<void> {
    try {
      if (createdAccount) {
        const issued = await this.otp.issue('password-reset', email, {
          ttlSeconds: SET_PASSWORD_TTL_HOURS * 3600,
          skipCooldown: true,
        });
        const query = new URLSearchParams({ email, code: issued.code }).toString();
        await this.messaging.sendEmail(
          email,
          'adminSetPassword',
          Language.EN,
          {
            fullName,
            email,
            code: issued.code,
            hours: SET_PASSWORD_TTL_HOURS,
            link: `${this.panelUrl}/reset-password?${query}`,
          },
          'admin-set-password',
        );
      }
      await this.messaging.sendEmail(email, 'adminAccessApproved', Language.EN, {
        fullName,
        role: roleLabel(role),
        nextStep: createdAccount
          ? 'We sent you a separate email with a link to set your password.'
          : 'Sign in with your existing Pawly account.',
        link: `${this.panelUrl}/sign-in`,
      });
    } catch (error) {
      this.logger.error(`Approval email not sent: ${(error as Error).message}`);
    }
  }
}

function isStaffRole(role: UserRole): boolean {
  return ADMIN_ROLES.includes(role);
}

const notPending = () =>
  conflict('REQUEST_NOT_PENDING', 'This request was already approved or rejected');

function toDto(row: AccessRequest, accountExists: boolean): AccessRequestDto {
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    requestedRole: row.requestedRole,
    reason: row.reason,
    status: row.status,
    accountExists,
    userId: row.userId,
    reviewedByUserId: row.reviewedByUserId,
    reviewedAt: row.reviewedAt,
    rejectionReason: row.rejectionReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** e.g. "19 Dec 2026, 6:30 pm (Asia/Dhaka)". */
export function formatDhaka(date: Date): string {
  const text = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${text} (Asia/Dhaka)`;
}
