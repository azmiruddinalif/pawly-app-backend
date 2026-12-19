import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AppException } from '../exceptions/app.exception';
import { type AccessTokenPayload } from './auth-user';
import { type AuthenticatedRequest } from './current-user.decorator';
import { Public } from './public.decorator';

export const UNAUTHORIZED = 'UNAUTHORIZED';

/**
 * Global guard: every route requires a valid Bearer access token unless marked `@Public()`.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // WebSocket gateways authenticate the handshake themselves.
    if (context.getType() !== 'http') {
      return true;
    }
    const isPublic = this.reflector.getAllAndOverride(Public, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new AppException(HttpStatus.UNAUTHORIZED, UNAUTHORIZED, 'Authentication required');
    }

    try {
      const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
      request.user = {
        userId: payload.sub,
        workspaceId: payload.wid,
        sessionId: payload.sid,
        roles: payload.roles ?? [],
        mfa: payload.mfa === true,
        ...(payload.perms?.length ? { permissions: payload.perms } : {}),
      };
      return true;
    } catch {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'ACCESS_TOKEN_INVALID',
        'Access token is invalid or expired',
      );
    }
  }

  private extractBearerToken(header: string | undefined): string | undefined {
    const [scheme, value] = header?.split(' ') ?? [];
    return scheme?.toLowerCase() === 'bearer' && value ? value : undefined;
  }
}
