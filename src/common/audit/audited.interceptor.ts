import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { type Prisma } from '@prisma/client';
import { type Observable, tap } from 'rxjs';
import { type AuthenticatedRequest } from '../auth/current-user.decorator';
import { AuditService } from './audit.service';

/**
 * Writes an audit entry for every successful state-changing request on the controller
 * (used on all admin controllers: "Every admin endpoint is permission-checked and audited").
 */
@Injectable()
export class AuditedInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.method === 'GET' || request.method === 'HEAD') {
      return next.handle();
    }
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    return next.handle().pipe(
      tap(() => {
        const params = request.params as Record<string, string>;
        void this.audit.record({
          actorUserId: request.user?.userId,
          actorRoles: request.user?.roles,
          action: route,
          entityType: context.getClass().name.replace(/^Admin|Controller$/g, ''),
          entityId: params.id,
          data: {
            method: request.method,
            path: request.originalUrl,
            params,
            body: request.body as Prisma.InputJsonValue,
          },
          ipAddress: request.ip,
        });
      }),
    );
  }
}
