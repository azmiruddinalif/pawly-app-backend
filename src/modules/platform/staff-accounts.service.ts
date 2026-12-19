import { Injectable } from '@nestjs/common';
import { type User, UserRole } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { type AuthUser } from '../../common/auth/auth-user';
import { MAX_SUPER_ADMINS, SuperAdminPolicy } from '../../common/auth/super-admin.policy';
import { isUniqueViolation } from '../../common/database/prisma-errors';
import { conflict, forbidden } from '../../common/exceptions/errors';
import { hashPassword } from '../../common/security/password-hasher';
import { PrismaService } from '../../database/prisma/prisma.service';
import { AccountProvisioningService } from '../auth/account-provisioning.service';
import { AdminUsersService } from './admin-users.service';
import { type AdminUserDetailDto } from './dto/admin.dto';
import { type CreateStaffUserDto, type SuperAdminListDto } from './dto/staff.dto';

export function assertSuperAdmin(actor: AuthUser): void {
  if (!actor.roles.includes(UserRole.SUPER_ADMIN)) {
    throw forbidden('SUPER_ADMIN_ONLY', 'Only a super admin can do this');
  }
}

export const emailTaken = () =>
  conflict(
    'EMAIL_TAKEN',
    'An account with this email already exists. Give it a staff role from its user page instead.',
    { field: 'email' },
  );

/** Staff accounts created by a Super admin, and the Super admin overview. */
@Injectable()
export class StaffAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioning: AccountProvisioningService,
    private readonly superAdmins: SuperAdminPolicy,
    private readonly audit: AuditService,
    private readonly users: AdminUsersService,
  ) {}

  /**
   * Creates a verified account with roles [PET_PARENT, role], a household and a trial, like
   * sign-up but without OTP or captcha: the Super admin vouches for it.
   */
  async create(actor: AuthUser, dto: CreateStaffUserDto): Promise<AdminUserDetailDto> {
    assertSuperAdmin(actor);
    const passwordHash = await hashPassword(dto.password);
    let user: User;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        if (await tx.user.findUnique({ where: { email: dto.email }, select: { id: true } })) {
          throw emailTaken();
        }
        if (dto.role === UserRole.SUPER_ADMIN) await this.superAdmins.assertSlotAvailable(tx);
        return this.provisioning.createInTransaction(tx, {
          email: dto.email,
          username: await this.provisioning.usernameFromEmail(tx, dto.email),
          displayName: dto.displayName,
          passwordHash,
          emailVerified: true,
          roles: [UserRole.PET_PARENT, dto.role],
        });
      });
    } catch (error) {
      if (isUniqueViolation(error, 'email')) throw emailTaken();
      throw error;
    }
    await this.audit.record({
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      action: 'staff.create',
      entityType: 'user',
      entityId: user.id,
      data: { email: dto.email, role: dto.role },
    });
    return this.users.get(user.id);
  }

  async listSuperAdmins(actor: AuthUser): Promise<SuperAdminListDto> {
    assertSuperAdmin(actor);
    const users = await this.prisma.user.findMany({
      where: { roles: { has: UserRole.SUPER_ADMIN }, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    const items = users
      .map((user) => ({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        isDefault: this.superAdmins.isDefault(user),
        isSuspended: user.isSuspended,
        twoFactorEnabled: !!user.totpEnabledAt,
        createdAt: user.createdAt,
      }))
      // The default Super admin first.
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    return {
      items,
      limit: MAX_SUPER_ADMINS,
      remaining: Math.max(0, MAX_SUPER_ADMINS - items.length),
    };
  }
}
