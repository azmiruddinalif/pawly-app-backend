import { HttpStatus, Injectable } from '@nestjs/common';
import { type User } from '@prisma/client';
import { isUniqueViolation } from '../../common/database/prisma-errors';
import { AppException } from '../../common/exceptions/app.exception';
import { hashPassword, verifyPassword } from '../../common/security/password-hasher';
import { PrismaService } from '../../database/prisma/prisma.service';
import { type ChangePasswordDto } from './dto/change-password.dto';
import { type UpdateProfileDto } from './dto/update-profile.dto';
import { type UserProfileDto } from './dto/user-profile.dto';
import { toUserProfile } from './user-profile.mapper';

export function assertPasswordsMatch(password: string, confirmation: string): void {
  if (password !== confirmation) {
    throw new AppException(HttpStatus.BAD_REQUEST, 'PASSWORD_MISMATCH', 'Passwords do not match', {
      errors: [{ field: 'confirmPassword', messages: ['confirmPassword must match password'] }],
    });
  }
}

/** Maps a unique violation on users to a field-specific 409. Rethrows anything else. */
export function rethrowUserConflict(error: unknown): never {
  for (const field of ['email', 'username', 'phone'] as const) {
    if (isUniqueViolation(error, field)) {
      throw new AppException(
        HttpStatus.CONFLICT,
        `${field.toUpperCase()}_TAKEN`,
        `This ${field} is already in use`,
        { field },
      );
    }
  }
  throw error;
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string): Promise<UserProfileDto> {
    return toUserProfile(await this.findOrFail(userId));
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<UserProfileDto> {
    try {
      const current = await this.findOrFail(userId);
      const phoneChanged = dto.phone !== undefined && dto.phone !== current.phone;
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: { ...dto, ...(phoneChanged ? { phoneVerifiedAt: null } : {}) },
      });
      return toUserProfile(user);
    } catch (error) {
      rethrowUserConflict(error);
    }
  }

  async changePassword(userId: string, sessionId: string, dto: ChangePasswordDto): Promise<void> {
    assertPasswordsMatch(dto.newPassword, dto.confirmPassword);
    const user = await this.findOrFail(userId);

    if (user.passwordHash) {
      const valid =
        dto.currentPassword !== undefined &&
        (await verifyPassword(dto.currentPassword, user.passwordHash));
      if (!valid) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'CURRENT_PASSWORD_INCORRECT',
          'Current password is incorrect',
        );
      }
    }

    const passwordHash = await hashPassword(dto.newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      // Sign out every other device; keep the session that made the change.
      this.prisma.session.updateMany({
        where: { userId, revokedAt: null, id: { not: sessionId } },
        data: { revokedAt: new Date() },
      }),
    ]);
  }

  async getTimezone(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    return user?.timezone ?? 'UTC';
  }

  async findOrFail(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new AppException(HttpStatus.NOT_FOUND, 'USER_NOT_FOUND', 'User not found');
    }
    return user;
  }
}
