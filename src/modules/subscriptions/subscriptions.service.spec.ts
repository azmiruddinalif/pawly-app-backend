import { PlanAudience, SubscriptionStatus } from '@prisma/client';
import { mockConfig, mockPrisma, type PrismaMock } from '../../testing';
import { FREE_ENTITLEMENTS, parseEntitlements } from './entitlements';
import { GRACE_DAYS, SubscriptionsService, toPlanDto } from './subscriptions.service';

const DAY = 86_400_000;
const NOW = new Date('2026-12-10T00:00:00Z');

const plan = (
  code: string,
  entitlements: object,
  audience: PlanAudience = PlanAudience.PET_PARENT,
) => ({
  id: `plan-${code}`,
  code,
  name: code,
  description: null,
  audience,
  priceMinor: 19_900,
  currency: 'BDT',
  interval: 'MONTH',
  features: [],
  entitlements,
  trialDays: 0,
  isActive: true,
  sortOrder: 0,
});
const FREE = plan('FREE', { maxPets: 1, householdMembers: 1 });
const PLUS = plan('PET_PLUS_MONTHLY', {
  maxPets: 10,
  householdMembers: 6,
  sense: true,
  senseChat: true,
  weeklyPatterns: true,
});
const VET = plan('VET_INDEPENDENT_MONTHLY', { analytics: true }, PlanAudience.VET);

describe('entitlements', () => {
  it('parses plan JSON with Free-plan fallbacks', () => {
    expect(parseEntitlements(null)).toEqual(FREE_ENTITLEMENTS);
    expect(parseEntitlements({ maxPets: 5, sense: 'yes' })).toEqual({
      ...FREE_ENTITLEMENTS,
      maxPets: 5,
    });
  });

  it('maps plans to DTOs with the major-unit price', () => {
    expect(toPlanDto(PLUS as never)).toMatchObject({
      code: 'PET_PLUS_MONTHLY',
      price: 199,
      priceMinor: 19_900,
    });
  });
});

describe('SubscriptionsService', () => {
  let prisma: PrismaMock;
  let service: SubscriptionsService;

  const subscription = (fields: object) => ({
    id: 'sub-1',
    workspaceId: 'ws-1',
    plan: null,
    trialStartedAt: null,
    trialEndsAt: null,
    currentPeriodEnd: null,
    graceEndsAt: null,
    cancelAtPeriodEnd: false,
    ...fields,
  });

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    prisma = mockPrisma();
    prisma.plan.findMany.mockResolvedValue([FREE, PLUS, VET]);
    prisma.subscription.update.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(subscription({ ...data })),
    );
    service = new SubscriptionsService(prisma as never, mockConfig({ TRIAL_DAYS: 15 }));
  });
  afterEach(() => jest.useRealTimers());

  it('starts a trial of TRIAL_DAYS inside the sign-up transaction', async () => {
    const tx = mockPrisma();
    await service.startTrial(tx as never, 'ws-1', NOW);
    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: {
        workspaceId: 'ws-1',
        status: SubscriptionStatus.TRIALING,
        trialStartedAt: NOW,
        trialEndsAt: new Date(NOW.getTime() + 15 * DAY),
      },
    });
  });

  it('filters plans by audience and caches them', async () => {
    expect((await service.listPlans(PlanAudience.VET)).map((p) => p.code)).toEqual([
      'VET_INDEPENDENT_MONTHLY',
    ]);
    expect(await service.listPlans()).toHaveLength(3);
    expect(prisma.plan.findMany).toHaveBeenCalledTimes(1);
  });

  it('gives a trialing household Pet Plus entitlements', async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      subscription({
        status: SubscriptionStatus.TRIALING,
        trialEndsAt: new Date(NOW.getTime() + 3 * DAY),
      }),
    );
    await expect(service.getEntitlements('ws-1')).resolves.toMatchObject({
      maxPets: 10,
      sense: true,
    });
  });

  it('expires a lapsed trial on read and falls back to Free', async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      subscription({
        status: SubscriptionStatus.TRIALING,
        trialEndsAt: new Date(NOW.getTime() - DAY),
      }),
    );
    await expect(service.getEntitlements('ws-1')).resolves.toMatchObject({
      maxPets: 1,
      sense: false,
    });
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: SubscriptionStatus.EXPIRED }),
      }),
    );
  });

  it('moves an ended paid period to PAST_DUE with a grace period that keeps access', async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      subscription({
        status: SubscriptionStatus.ACTIVE,
        plan: PLUS,
        currentPeriodEnd: new Date(NOW.getTime() - 1000),
      }),
    );
    prisma.subscription.update.mockImplementation(({ data }: { data: { graceEndsAt: Date } }) =>
      Promise.resolve(subscription({ ...data, plan: PLUS })),
    );
    await expect(service.getEntitlements('ws-1')).resolves.toMatchObject({ maxPets: 10 });
    const update = prisma.subscription.update.mock.calls[0][0] as {
      data: { status: string; graceEndsAt: Date };
    };
    expect(update.data.status).toBe(SubscriptionStatus.PAST_DUE);
    expect(update.data.graceEndsAt).toEqual(new Date(NOW.getTime() + GRACE_DAYS * DAY));
  });

  it('keeps access for a canceled plan until the paid period ends', async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      subscription({
        status: SubscriptionStatus.CANCELED,
        plan: PLUS,
        currentPeriodEnd: new Date(NOW.getTime() + DAY),
      }),
    );
    await expect(service.getEntitlements('ws-1')).resolves.toMatchObject({ maxPets: 10 });
  });

  it('treats a household without a subscription as Free with no access', async () => {
    prisma.subscription.findUnique.mockResolvedValue(null);
    prisma.pet.count.mockResolvedValue(0);
    prisma.workspaceMember.count.mockResolvedValue(1);
    await expect(service.getStatus('ws-1')).resolves.toMatchObject({
      status: SubscriptionStatus.EXPIRED,
      hasAccess: false,
      effectivePlanCode: 'FREE',
      usage: { pets: 0, householdMembers: 1 },
    });
  });

  it('reports trial days left', async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      subscription({
        status: SubscriptionStatus.TRIALING,
        trialEndsAt: new Date(NOW.getTime() + 2.5 * DAY),
      }),
    );
    prisma.pet.count.mockResolvedValue(2);
    prisma.workspaceMember.count.mockResolvedValue(1);
    await expect(service.getStatus('ws-1')).resolves.toMatchObject({
      isTrial: true,
      trialDaysLeft: 3,
    });
  });

  describe('limits', () => {
    beforeEach(() => {
      prisma.subscription.findUnique.mockResolvedValue(
        subscription({ status: SubscriptionStatus.EXPIRED }),
      );
    });

    it('blocks a second pet on the Free plan with 402 PLAN_LIMIT_REACHED', async () => {
      prisma.pet.count.mockResolvedValue(1);
      await expect(service.assertCanAddPet('ws-1')).rejects.toMatchObject({
        status: 402,
        response: expect.objectContaining({ error: 'PLAN_LIMIT_REACHED' }),
      });
      prisma.pet.count.mockResolvedValue(0);
      await expect(service.assertCanAddPet('ws-1')).resolves.toBeUndefined();
    });

    it('counts pending invites against household members', async () => {
      prisma.workspaceMember.count.mockResolvedValue(1);
      prisma.householdInvite.count.mockResolvedValue(0);
      await expect(service.assertCanAddMember('ws-1')).rejects.toMatchObject({ status: 402 });
    });

    it('requires Pet Plus for Sense features', async () => {
      await expect(service.assertFeature('ws-1', 'sense')).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'SUBSCRIPTION_REQUIRED' }),
      });
    });

    it('reports the plan maximum when a paid plan is full', async () => {
      prisma.subscription.findUnique.mockResolvedValue(
        subscription({
          status: SubscriptionStatus.ACTIVE,
          plan: PLUS,
          currentPeriodEnd: new Date(NOW.getTime() + DAY),
        }),
      );
      prisma.pet.count.mockResolvedValue(10);
      await expect(service.assertCanAddPet('ws-1')).rejects.toThrow('up to 10 pets');
      await expect(service.assertFeature('ws-1', 'senseChat')).resolves.toBeUndefined();
    });
  });

  it('applies the daily lifecycle: lapsed → PAST_DUE, ended grace/trial → EXPIRED', async () => {
    prisma.subscription.updateMany
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValueOnce({ count: 5 });
    await expect(service.applyLifecycle(NOW)).resolves.toEqual({ pastDue: 2, expired: 5 });
  });
});
