import { Reflector } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { httpContext } from '../../testing';
import {
  ActiveSubscriptionGuard,
  FEATURE_KEY,
} from '../../modules/subscriptions/active-subscription.guard';
import { HttpThrottlerGuard } from './http-throttler.guard';

describe('HttpThrottlerGuard', () => {
  it('does not rate-limit socket events (the gateway does)', async () => {
    const guard = Object.create(HttpThrottlerGuard.prototype) as HttpThrottlerGuard;
    await expect(guard.canActivate(httpContext({ type: 'ws' }))).resolves.toBe(true);
  });

  it('delegates HTTP requests to the Nest throttler', async () => {
    const parent = jest.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(false);
    const guard = Object.create(HttpThrottlerGuard.prototype) as HttpThrottlerGuard;
    await expect(guard.canActivate(httpContext())).resolves.toBe(false);
    expect(parent).toHaveBeenCalled();
    parent.mockRestore();
  });
});

describe('ActiveSubscriptionGuard', () => {
  const subscriptions = { assertFeature: jest.fn() };
  const guard = new ActiveSubscriptionGuard(subscriptions as never, new Reflector());

  beforeEach(() => subscriptions.assertFeature.mockReset());

  it('passes routes without @RequiresFeature', async () => {
    await expect(guard.canActivate(httpContext({ user: {} }))).resolves.toBe(true);
    expect(subscriptions.assertFeature).not.toHaveBeenCalled();
  });

  it('checks the household entitlement for the named feature', async () => {
    const context = httpContext({
      metadata: { [FEATURE_KEY]: 'sense' },
      user: { workspaceId: 'ws-9' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(subscriptions.assertFeature).toHaveBeenCalledWith('ws-9', 'sense');

    subscriptions.assertFeature.mockRejectedValue(new Error('SUBSCRIPTION_REQUIRED'));
    await expect(guard.canActivate(context)).rejects.toThrow('SUBSCRIPTION_REQUIRED');
  });
});
