import { applyDecorators, HttpStatus, SetMetadata, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ApiErrorResponse } from '../../common/swagger/api-responses';
import { ActiveSubscriptionGuard, FEATURE_KEY } from './active-subscription.guard';
import { type EntitlementFeature } from './entitlements';

/** Pet Plus feature: available during the trial or with a paid plan (402 otherwise). */
export const RequiresFeature = (feature: EntitlementFeature): ClassDecorator & MethodDecorator =>
  applyDecorators(
    SetMetadata(FEATURE_KEY, feature),
    ApiBearerAuth(),
    UseGuards(ActiveSubscriptionGuard),
    ApiErrorResponse(HttpStatus.UNAUTHORIZED, 'Missing or invalid access token'),
    ApiErrorResponse(
      HttpStatus.PAYMENT_REQUIRED,
      `SUBSCRIPTION_REQUIRED: "${feature}" needs Pet Plus`,
    ),
  );
