import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { type AccessTokenPayload } from '../../common/auth/auth-user';
import { AppException } from '../../common/exceptions/app.exception';
import { forbidden, notFound } from '../../common/exceptions/errors';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { type AuthTokensDto, type SessionDto } from './dto/auth-responses.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ClientContext {
  ipAddress?: string;
  userAgent?: string;
  deviceName?: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Issues access JWTs and opaque rotating refresh tokens. Each refresh token maps to a session row
 * (one per device); presenting an already-rotated token revokes every session of the user (token
 * theft signal). Roles are re-read from the database on every issue/refresh, so role changes
 * (e.g. vet approval) apply within one access-token lifetime.
 */
@Injectable()
export class TokenService {
  private readonly refreshTtlMs: number;
  private readonly accessTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.refreshTtlMs = config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * DAY_MS;
    this.accessTtlSeconds = config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
  }

  async issue(userId: string, client: ClientContext, workspaceId?: string): Promise<AuthTokensDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { roles: true, isSuspended: true, deletedAt: true },
    });
    if (!user || user.deletedAt) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'ACCOUNT_DELETED',
        'This account has been deleted',
      );
    }
    if (user.isSuspended) {
      throw forbidden('ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.');
    }

    const activeWorkspaceId = workspaceId ?? (await this.primaryWorkspaceId(userId));
    const refreshToken = randomBytes(48).toString('base64url');
    const session = await this.prisma.session.create({
      data: {
        userId,
        workspaceId: activeWorkspaceId,
        tokenHash: hashToken(refreshToken),
        deviceName: client.deviceName?.slice(0, 100),
        userAgent: client.userAgent?.slice(0, 255),
        ipAddress: client.ipAddress?.slice(0, 64),
        expiresAt: new Date(Date.now() + this.refreshTtlMs),
      },
    });
    const payload: AccessTokenPayload = {
      sub: userId,
      wid: activeWorkspaceId,
      sid: session.id,
      roles: user.roles,
    };

    await this.prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } });
    return {
      accessToken: await this.jwt.signAsync(payload),
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: this.accessTtlSeconds,
    };
  }

  async rotate(refreshToken: string, client: ClientContext): Promise<AuthTokensDto> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(refreshToken) },
    });
    if (!session || session.expiresAt <= new Date()) {
      throw this.invalid();
    }

    const revoked = await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count === 0) {
      await this.revokeAll(session.userId);
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'REFRESH_TOKEN_REUSED',
        'This session was already refreshed. Please sign in again.',
      );
    }

    // Keep the household the device was using if the user is still a member.
    const stillMember =
      session.workspaceId &&
      (await this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.userId } },
      }));
    return this.issue(
      session.userId,
      { ...client, deviceName: client.deviceName ?? session.deviceName ?? undefined },
      stillMember ? session.workspaceId! : undefined,
    );
  }

  async switchWorkspace(
    userId: string,
    sessionId: string,
    workspaceId: string,
    client: ClientContext,
  ): Promise<AuthTokensDto> {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership)
      throw notFound('HOUSEHOLD_NOT_FOUND', 'You are not a member of this household');
    const current = await this.prisma.session.findUnique({ where: { id: sessionId } });
    await this.revokeSession(sessionId);
    return this.issue(
      userId,
      { ...client, deviceName: current?.deviceName ?? undefined },
      workspaceId,
    );
  }

  async listSessions(userId: string, currentSessionId: string): Promise<SessionDto[]> {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    return sessions.map((session) => ({
      id: session.id,
      deviceName: session.deviceName,
      userAgent: session.userAgent,
      ipAddress: session.ipAddress,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      isCurrent: session.id === currentSessionId,
    }));
  }

  async revokeOwnSession(userId: string, sessionId: string): Promise<void> {
    const result = await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw notFound('SESSION_NOT_FOUND', 'Session not found');
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAll(userId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async primaryWorkspaceId(userId: string): Promise<string> {
    const membership = await this.prisma.workspaceMember.findFirst({
      where: { userId },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });
    if (!membership) {
      throw new Error(`User ${userId} has no workspace`);
    }
    return membership.workspaceId;
  }

  private invalid(): AppException {
    return new AppException(
      HttpStatus.UNAUTHORIZED,
      'REFRESH_TOKEN_INVALID',
      'Refresh token is invalid or expired. Please sign in again.',
    );
  }
}
