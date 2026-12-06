import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type AuthenticatedRequest } from '../../common/auth/current-user.decorator';
import { type EntitlementFeature } from './entitlements';
import { SubscriptionsService } from './subscriptions.service';

export const FEATURE_KEY = 'pawly:feature';

/** Checks the household's entitlement for the feature named by `@RequiresFeature`. */
@Injectable()
export class ActiveSubscriptionGuard implements CanActivate {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<EntitlementFeature | undefined>(FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!feature) return true;
    const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    await this.subscriptions.assertFeature(user.workspaceId, feature);
    return true;
  }
}
