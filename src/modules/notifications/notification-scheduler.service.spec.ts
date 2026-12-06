import { RoutineFrequency, RoutineType } from '@prisma/client';
import { type QueueService } from '../../infrastructure/queue/queue.service';
import { type AppConfigService } from '../../config/environment';
import { type PrismaService } from '../../database/prisma/prisma.service';
import { NotificationSchedulerService } from './notification-scheduler.service';
import { type NotificationsService } from './notifications.service';

const config = {
  get: (key: string) =>
    ({
      NOTIFICATION_SCHEDULER_ENABLED: true,
      NODE_ENV: 'development',
      ROUTINE_MISSED_GRACE_MINUTES: 60,
    })[key],
} as unknown as AppConfigService;

function routine(overrides: Record<string, unknown> = {}) {
  return {
    id: 'routine-1',
    petId: 'pet-1',
    title: 'Morning walk',
    type: RoutineType.WALK,
    emoji: null,
    frequency: RoutineFrequency.DAILY,
    daysOfWeek: [],
    times: ['08:00'],
    timezone: 'Asia/Dhaka',
    startDate: new Date('2026-12-01T00:00:00.000Z'),
    endDate: null,
    reminderMinutesBefore: 10,
    createdAt: new Date('2026-11-30T00:00:00.000Z'),
    pet: { name: 'Bruno' },
    workspace: { members: [{ userId: 'user-1' }] },
    ...overrides,
  };
}

describe('NotificationSchedulerService.sendRoutineAlerts', () => {
  // 08:00 in Dhaka (UTC+6) is 02:00 UTC.
  const occurrence = new Date('2026-12-06T02:00:00.000Z');
  let prisma: { routine: { findMany: jest.Mock }; routineLog: { findMany: jest.Mock } };
  let notifications: { notifyTemplate: jest.Mock };
  let scheduler: NotificationSchedulerService;

  beforeEach(() => {
    prisma = {
      routine: { findMany: jest.fn().mockResolvedValue([routine()]) },
      routineLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    notifications = { notifyTemplate: jest.fn().mockResolvedValue(1) };
    scheduler = new NotificationSchedulerService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      { register: jest.fn() } as unknown as QueueService,
      config,
    );
  });

  it('sends a reminder reminderMinutesBefore the occurrence', async () => {
    await scheduler.sendRoutineAlerts(new Date(occurrence.getTime() - 10 * 60_000));

    expect(notifications.notifyTemplate).toHaveBeenCalledTimes(1);
    expect(notifications.notifyTemplate).toHaveBeenCalledWith(
      ['user-1'],
      'routineUpcoming',
      expect.objectContaining({ pet: 'Bruno', routine: 'Morning walk', time: '08:00' }),
      expect.objectContaining({
        dedupeKey: `routine-reminder:routine-1:${occurrence.toISOString()}`,
      }),
    );
  });

  it('sends a missed alert once the grace period has passed without a log', async () => {
    await scheduler.sendRoutineAlerts(new Date(occurrence.getTime() + 61 * 60_000));

    expect(notifications.notifyTemplate).toHaveBeenCalledWith(
      ['user-1'],
      'routineMissed',
      expect.anything(),
      expect.anything(),
    );
  });

  it('skips occurrences that were already logged', async () => {
    prisma.routineLog.findMany.mockResolvedValue([
      { routineId: 'routine-1', scheduledFor: occurrence },
    ]);

    await scheduler.sendRoutineAlerts(new Date(occurrence.getTime() + 61 * 60_000));

    expect(notifications.notifyTemplate).not.toHaveBeenCalled();
  });

  it('sends nothing between the reminder and the missed deadline', async () => {
    await scheduler.sendRoutineAlerts(new Date(occurrence.getTime() + 30 * 60_000));

    expect(notifications.notifyTemplate).not.toHaveBeenCalled();
  });
});
