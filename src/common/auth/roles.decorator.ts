import { applyDecorators, HttpStatus, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiExtension } from '@nestjs/swagger';
import { type UserRole } from '@prisma/client';
import { ApiErrorResponse } from '../swagger/api-responses';
import { type Permission } from './permissions';

export const ROLES_KEY = 'pawly:roles';
export const PERMISSIONS_KEY = 'pawly:permissions';

/**
 * Restricts a route to users holding at least one of the roles. Routes without `@Roles` are open
 * to every signed-in user (pet parents included). Shown in Swagger as `x-roles`.
 */
export const Roles = (...roles: UserRole[]): ClassDecorator & MethodDecorator =>
  applyDecorators(
    SetMetadata(ROLES_KEY, roles),
    ApiBearerAuth(),
    ApiExtension('x-roles', roles),
    ApiErrorResponse(HttpStatus.FORBIDDEN, `FORBIDDEN: requires one of ${roles.join(', ')}`),
  );

/** Admin routes: requires every listed permission (SUPER_ADMIN has all). Shown as `x-permissions`. */
export const RequirePermissions = (
  ...permissions: Permission[]
): ClassDecorator & MethodDecorator =>
  applyDecorators(
    SetMetadata(PERMISSIONS_KEY, permissions),
    ApiBearerAuth(),
    ApiExtension('x-permissions', permissions),
    ApiErrorResponse(HttpStatus.FORBIDDEN, `FORBIDDEN: requires ${permissions.join(', ')}`),
  );
