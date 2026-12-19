import { Injectable } from '@nestjs/common';
import { Prisma, type User, UserRole } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { type AuthUser } from '../../common/auth/auth-user';
import {
  ADMIN_ROLES,
  customPermissionsOf,
  defaultPermissionsOf,
  type Permission,
  PERMISSIONS,
} from '../../common/auth/permissions';
import { SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { TwoFactorService } from '../auth/two-factor/two-factor.service';
import { badRequest, forbidden, notFound } from '../../common/exceptions/errors';
import { PrismaService } from '../../database/prisma/prisma.service';
import {
  type AdminUserDetailDto,
  type AdminUserDto,
  type AdminUserQueryDto,
  type AuditLogDto,
  type AuditQueryDto,
} from './dto/admin.dto';

/** Roles that come from verification flows and must not be granted by hand. */
const VERIFIED_ROLES: UserRole[] = [UserRole.VET, UserRole.SELLER, UserRole.CLINIC_STAFF];

/** Admin Panel: user search, role management, suspension and the audit trail (KAN-131). */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly twoFactor: TwoFactorService,
    private readonly superAdmins: SuperAdminPolicy,
  ) {}

  async list(query: AdminUserQueryDto): Promise<{ items: AdminUserDto[]; total: number }> {
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      roles: query.role
        ? { has: query.role }
        : query.staff === 'true'
          ? { hasSome: [...ADMIN_ROLES] }
          : undefined,
      isSuspended: query.suspended ? query.suspended === 'true' : undefined,
      ...(query.q
        ? {
            OR: [
              { displayName: { contains: query.q, mode: 'insensitive' } },
              { username: { contains: query.q.toLowerCase() } },
              { email: { contains: query.q.toLowerCase() } },
              { phone: { contains: query.q } },
            ],
          }
        : {}),
    };
    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
    ]);
    const backupCodes = await this.twoFactor.backupCodesLeftFor(
      users.filter((user) => user.totpEnabledAt).map((user) => user.id),
    );
    return { total, items: users.map((user) => this.toDto(user, backupCodes.get(user.id) ?? 0)) };
  }

  async get(userId: string): Promise<AdminUserDetailDto> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    const now = new Date();
    const [memberships, activeSessions, bookings, orders, reviews, tickets, vet, seller, codes] =
      await Promise.all([
        this.prisma.workspaceMember.findMany({
          where: { userId },
          include: {
            workspace: {
              include: {
                subscription: { include: { plan: { select: { code: true } } } },
                _count: { select: { pets: { where: { deletedAt: null } } } },
              },
            },
          },
        }),
        this.prisma.session.count({ where: { userId, revokedAt: null, expiresAt: { gt: now } } }),
        this.prisma.booking.count({ where: { userId } }),
        this.prisma.order.count({ where: { userId } }),
        this.prisma.review.count({ where: { authorUserId: userId } }),
        this.prisma.supportTicket.count({ where: { userId } }),
        this.prisma.vetProfile.findUnique({ where: { userId }, select: { id: true } }),
        this.prisma.sellerMember.findFirst({ where: { userId }, select: { sellerId: true } }),
        this.twoFactor.backupCodesLeftFor([userId]),
      ]);
    const signInMethods = [
      user.passwordHash ? 'password' : null,
      user.phone ? 'phone-otp' : null,
      user.email ? 'email-otp' : null,
      user.googleId ? 'google' : null,
      user.appleId ? 'apple' : null,
    ].filter((method): method is string => !!method);
    return {
      ...this.toDto(user, codes.get(userId) ?? 0),
      emailVerifiedAt: user.emailVerifiedAt,
      phoneVerifiedAt: user.phoneVerifiedAt,
      signInMethods,
      households: memberships.map((m) => ({
        id: m.workspaceId,
        name: m.workspace.name,
        role: m.role,
        petCount: m.workspace._count.pets,
        plan: m.workspace.subscription?.plan?.code ?? null,
        subscriptionStatus: m.workspace.subscription?.status ?? null,
      })),
      activeSessions,
      counts: { bookings, orders, reviews, tickets },
      vetProfileId: vet?.id ?? null,
      sellerId: seller?.sellerId ?? null,
    };
  }

  async setRoles(actor: AuthUser, userId: string, roles: UserRole[]): Promise<AdminUserDetailDto> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    const next = [...new Set(roles)];
    const changed = [
      ...next.filter((r) => !user.roles.includes(r)),
      ...user.roles.filter((r) => !next.includes(r)),
    ];
    if (
      changed.some((role) => ADMIN_ROLES.includes(role)) &&
      !actor.roles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw forbidden('SUPER_ADMIN_ONLY', 'Only a super admin can grant or remove staff roles');
    }
    const added = next.filter((r) => !user.roles.includes(r));
    if (added.some((role) => VERIFIED_ROLES.includes(role))) {
      throw badRequest(
        'USE_VERIFICATION',
        'VET, SELLER and CLINIC_STAFF are granted by approving the application',
      );
    }
    if (
      userId === actor.userId &&
      user.roles.includes(UserRole.SUPER_ADMIN) &&
      !next.includes(UserRole.SUPER_ADMIN)
    ) {
      throw badRequest('CANNOT_DEMOTE_SELF', 'You cannot remove your own super admin role');
    }
    const hadSuperAdmin = user.roles.includes(UserRole.SUPER_ADMIN);
    if (hadSuperAdmin && !next.includes(UserRole.SUPER_ADMIN)) {
      this.superAdmins.assertNotProtected(actor, user);
    }
    if (!next.includes(UserRole.PET_PARENT)) next.push(UserRole.PET_PARENT);
    await this.prisma.$transaction(async (tx) => {
      if (!hadSuperAdmin && next.includes(UserRole.SUPER_ADMIN)) {
        await this.superAdmins.assertSlotAvailable(tx, userId);
      }
      // A new role starts from its defaults: custom ticks belonged to the old role.
      await tx.user.update({ where: { id: userId }, data: { roles: next, permissions: [] } });
      // Role changes take effect on the next sign-in; end sessions so it happens now.
      await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'user.roles',
      entityType: 'user',
      entityId: userId,
      data: { from: user.roles, to: next },
    });
    return this.get(userId);
  }

  /**
   * Ticks exactly what a staff member may do on top of (instead of) their role defaults. The same
   * list as the defaults is stored as "none" so later changes to the defaults still apply.
   */
  async setPermissions(
    actor: AuthUser,
    userId: string,
    permissions: Permission[],
  ): Promise<AdminUserDetailDto> {
    if (!actor.roles.includes(UserRole.SUPER_ADMIN)) {
      throw forbidden('SUPER_ADMIN_ONLY', 'Only a super admin can change permissions');
    }
    if (permissions.length === 0) {
      throw badRequest('PERMISSIONS_REQUIRED', 'Tick at least one permission');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw notFound('USER_NOT_FOUND', 'User not found');
    this.superAdmins.assertNotProtected(actor, user);
    if (user.roles.includes(UserRole.SUPER_ADMIN)) {
      throw badRequest('SUPER_ADMIN_HAS_ALL', 'A Super admin always has every permission');
    }
    if (!user.roles.some((role) => ADMIN_ROLES.includes(role))) {
      throw badRequest('NOT_STAFF', 'Give this person a staff role before ticking permissions');
    }
    const wanted = new Set(permissions);
    const next = PERMISSIONS.filter((permission) => wanted.has(permission));
    const defaults = defaultPermissionsOf(user.roles);
    const isDefault =
      next.length === defaults.length && next.every((permission, i) => permission === defaults[i]);
    const before = customPermissionsOf(user.permissions);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { permissions: isDefault ? [] : next },
      }),
      // Permissions travel in the access token; end sessions so the change applies now.
      this.prisma.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'user.permissions',
      entityType: 'user',
      entityId: userId,
      data: { from: before, to: isDefault ? null : next },
    });
    return this.get(userId);
  }

  async suspend(actor: AuthUser, userId: string, reason: string): Promise<AdminUserDetailDto> {
    if (userId === actor.userId)
      throw badRequest('CANNOT_SUSPEND_SELF', 'You cannot suspend yourself');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    if (user.roles.includes(UserRole.SUPER_ADMIN) && !actor.roles.includes(UserRole.SUPER_ADMIN))
      throw forbidden('SUPER_ADMIN_ONLY', 'Cannot suspend a super admin');
    this.superAdmins.assertNotProtected(actor, user);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { isSuspended: true } }),
      this.prisma.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'user.suspend',
      entityType: 'user',
      entityId: userId,
      data: { reason },
    });
    return this.get(userId);
  }

  async unsuspend(actor: AuthUser, userId: string): Promise<AdminUserDetailDto> {
    const updated = await this.prisma.user.updateMany({
      where: { id: userId },
      data: { isSuspended: false },
    });
    if (updated.count === 0) throw notFound('USER_NOT_FOUND', 'User not found');
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'user.unsuspend',
      entityType: 'user',
      entityId: userId,
    });
    return this.get(userId);
  }

  async revokeSessions(actor: AuthUser, userId: string): Promise<{ revoked: number }> {
    const result = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'user.sessions.revoke',
      entityType: 'user',
      entityId: userId,
      data: { count: result.count },
    });
    return { revoked: result.count };
  }

  async auditLogs(query: AuditQueryDto): Promise<AuditLogDto[]> {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        actorUserId: query.actorUserId,
        action: query.action ? { startsWith: query.action } : undefined,
        entityType: query.entityType,
        entityId: query.entityId,
        createdAt: { gte: query.from, lt: query.to },
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 100,
    });
    return rows.map((row) => ({ ...row, data: row.data }));
  }

  private toDto(user: User, backupCodesLeft = 0): AdminUserDto {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      phone: user.phone,
      roles: user.roles,
      isSuspended: user.isSuspended,
      city: user.city,
      createdAt: user.createdAt,
      lastSeenAt: user.lastSeenAt,
      deletionRequestedAt: user.deletionRequestedAt,
      twoFactorEnabled: !!user.totpEnabledAt,
      twoFactorBackupCodesLeft: user.totpEnabledAt ? backupCodesLeft : 0,
      permissions: customPermissionsOf(user.permissions),
    };
  }
}
