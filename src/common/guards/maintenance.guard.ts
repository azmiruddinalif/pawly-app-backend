import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { type Request } from 'express';
import { AppException } from '../exceptions/app.exception';
import { ADMIN_ROLES } from '../auth/permissions';
import { type AuthUser } from '../auth/auth-user';
import { SettingsService } from '../settings/settings.service';

/** Paths that keep working during maintenance (health checks, config, sign-in, money callbacks, admin). */
const ALLOWED = [
  /\/health/,
  /\/app\/config/,
  /\/auth\//,
  /\/webhooks\//,
  /\/payments\/callback\//,
  /\/admin(\/|$)/,
];

/**
 * Global guard (after authentication): while `maintenance.enabled` is on, every request except the
 * allow-list and admin users gets 503 MAINTENANCE with the configured message.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly settings: SettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    // Checked before reading settings: health probes must not depend on the database.
    if (ALLOWED.some((pattern) => pattern.test(request.path))) return true;
    const maintenance = await this.settings.get('maintenance');
    if (!maintenance.enabled) return true;
    if (request.user?.roles.some((role) => ADMIN_ROLES.includes(role))) return true;
    throw new AppException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'MAINTENANCE',
      maintenance.message ?? 'Pawly is down for maintenance. Please try again soon.',
    );
  }
}
