import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type UserRole } from '@prisma/client';
import { AppException } from '../exceptions/app.exception';
import { type AuthenticatedRequest } from './current-user.decorator';
import { effectivePermissions, type Permission } from './permissions';
import { PERMISSIONS_KEY, ROLES_KEY } from './roles.decorator';

/**
 * Global guard (after JwtAuthGuard): enforces `@Roles` and `@RequirePermissions`.
 * Permission-guarded routes are the admin API, so they also need a session that passed two-step
 * verification (KAN-173); `TWO_FACTOR_REQUIRED` tells the admin panel to ask for a code.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }
    const targets = [context.getHandler(), context.getClass()];
    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, targets);
    const permissions = this.reflector.getAllAndOverride<Permission[] | undefined>(
      PERMISSIONS_KEY,
      targets,
    );
    if (!roles?.length && !permissions?.length) {
      return true;
    }

    const user = context.switchToHttp().getRequest<AuthenticatedRequest>().user;
    if (!user) {
      return true; // Public route: JwtAuthGuard already allowed it.
    }
    if (roles?.length && !roles.some((role) => user.roles.includes(role))) {
      throw forbidden(`This action requires one of these roles: ${roles.join(', ')}`);
    }
    if (permissions?.length) {
      const granted = effectivePermissions(user.roles, user.permissions);
      const missing = permissions.filter((permission) => !granted.has(permission));
      if (missing.length > 0) {
        throw forbidden(`Missing permission: ${missing.join(', ')}`);
      }
      if (!user.mfa) {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          'TWO_FACTOR_REQUIRED',
          'Enter the code from your authenticator app to use admin tools',
        );
      }
    }
    return true;
  }
}

function forbidden(message: string): AppException {
  return new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
}
