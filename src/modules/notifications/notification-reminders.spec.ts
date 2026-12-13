import { HealthRecordType } from '@prisma/client';
import { mockConfig, mockPrisma, type PrismaMock } from '../../testing';
import { NotificationSchedulerService } from './notification-scheduler.service';

const DAY = 86_400_000;

describe('NotificationSchedulerService reminders', () => {
  let prisma: PrismaMock;
  const notifications = { notifyTemplate: jest.fn().mockResolvedValue(1) };
  const queue = { register: jest.fn() };
  let scheduler: NotificationSchedulerService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = mockPrisma();
    scheduler = new NotificationSchedulerService(
      prisma as never,
      notifications as never,
      queue as never,
      mockConfig({ ROUTINE_MISSED_GRACE_MINUTES: 60 }),
    );
  });

  it('registers the routine, due-date and nudge jobs', async () => {
    scheduler.onModuleInit();
    expect(queue.register).toHaveBeenCalledTimes(3);
    prisma.healthRecord.findMany.mockResolvedValue([]);
    prisma.subscription.findMany.mockResolvedValue([]);
    const dueJob = queue.register.mock.calls[1][1] as () => Promise<object>;
    await expect(dueJob()).resolves.toEqual({ vaccines: 0, medications: 0, trials: 0 });
  });

  it('reminds every household member about a vaccine due in the next days, once per due date', async () => {
    prisma.healthRecord.findMany.mockResolvedValue([
      {
        id: 'rec-1',
        petId: 'pet-1',
        name: 'Rabies',
        nextDueDate: new Date('2026-12-12'),
        pet: { name: 'Bruno', workspace: { members: [{ userId: 'u1' }, { userId: 'u2' }] } },
      },
      {
        id: 'rec-2',
        petId: 'pet-1',
        name: 'x',
        nextDueDate: null,
        pet: { name: 'Bruno', workspace: { members: [] } },
      },
    ]);
    await expect(
      scheduler.sendDueAlerts(new Date('2026-12-10T05:00:00Z'), HealthRecordType.VACCINE),
    ).resolves.toBe(1);
    expect(notifications.notifyTemplate).toHaveBeenCalledWith(
      ['u1', 'u2'],
      'vaccineDue',
      { pet: 'Bruno', name: 'Rabies', date: '2026-12-12' },
      expect.objectContaining({ dedupeKey: 'vaccine-due:rec-1:2026-12-12' }),
    );
    const where = (
      prisma.healthRecord.findMany.mock.calls[0][0] as { where: { nextDueDate: { lte: Date } } }
    ).where;
    expect(where.nextDueDate.lte).toEqual(new Date('2026-12-13'));
  });

  it('uses the medication template for medications', async () => {
    prisma.healthRecord.findMany.mockResolvedValue([
      {
        id: 'rec-3',
        petId: 'p',
        name: 'Pill',
        nextDueDate: new Date('2026-12-10'),
        pet: { name: 'Mini', workspace: { members: [{ userId: 'u1' }] } },
      },
    ]);
    await scheduler.sendDueAlerts(new Date('2026-12-10T05:00:00Z'), HealthRecordType.MEDICATION);
    expect(notifications.notifyTemplate.mock.calls[0][1]).toBe('medicationDue');
  });

  it('warns households whose trial ends within 3 days', async () => {
    const now = new Date('2026-12-10T00:00:00Z');
    prisma.subscription.findMany.mockResolvedValue([
      {
        id: 's1',
        trialEndsAt: new Date(now.getTime() + 1.2 * DAY),
        workspace: { members: [{ userId: 'u1' }] },
      },
      { id: 's2', trialEndsAt: new Date(now.getTime() + DAY), workspace: null },
    ]);
    await expect(scheduler.sendTrialEndingAlerts(now)).resolves.toBe(1);
    expect(notifications.notifyTemplate).toHaveBeenCalledWith(
      ['u1'],
      'trialEnding',
      { days: 2 },
      expect.objectContaining({ dedupeKey: 'trial-ending:s1' }),
    );
  });

  it('nudges at 20:00 local time for pets with nothing logged today', async () => {
    // 14:00 UTC is 20:00 in Dhaka and 15:00 in London.
    const now = new Date('2026-12-10T14:00:00Z');
    prisma.workspaceMember.findMany.mockResolvedValue([
      { workspaceId: 'ws-1', user: { id: 'dhaka-1', timezone: 'Asia/Dhaka' } },
      { workspaceId: 'ws-1', user: { id: 'dhaka-2', timezone: 'Asia/Dhaka' } },
      { workspaceId: 'ws-2', user: { id: 'london', timezone: 'Europe/London' } },
    ]);
    prisma.pet.findMany.mockResolvedValue([
      { id: 'pet-quiet', name: 'Bruno', _count: { activityLogs: 0, routineLogs: 0 } },
      { id: 'pet-logged', name: 'Mini', _count: { activityLogs: 2, routineLogs: 0 } },
    ]);
    await expect(scheduler.sendMissedLogNudges(now)).resolves.toBe(1);
    expect(prisma.pet.findMany).toHaveBeenCalledTimes(1);
    expect(notifications.notifyTemplate).toHaveBeenCalledWith(
      ['dhaka-1', 'dhaka-2'],
      'missedLogNudge',
      { pet: 'Bruno' },
      expect.objectContaining({ dedupeKey: 'missed-log:pet-quiet:2026-12-10' }),
    );
  });
});
