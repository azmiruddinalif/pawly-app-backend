import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HealthRecordType, SubscriptionStatus } from '@prisma/client';
import { DateTime } from 'luxon';
import { addDays, fromDbDate, localTimeOf, toDbDate } from '../../common/time/local-date';
import { type AppConfigService } from '../../config/environment';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { occurrencesBetween } from '../routines/domain/routine-occurrences';
import { routineEmoji } from '../routines/domain/routine-types';
import { ruleOf } from '../routines/routine-rule';
import { type NotificationTemplateKey } from './notification-templates';
import { NotificationsService } from './notifications.service';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Alerts whose moment passed less than this long ago are still sent (tolerates a late tick). */
const LOOKBACK_MS = 10 * MINUTE_MS;
const DUE_LEAD_DAYS = 3;
const TRIAL_ENDING_LEAD_MS = 3 * DAY_MS;
/** Local hour at which households with nothing logged today get a gentle nudge. */
const NUDGE_LOCAL_HOUR = 20;

export const JOBS = {
  routineAlerts: 'notifications.routine-alerts',
  dueAlerts: 'notifications.due-alerts',
  missedLogNudges: 'notifications.missed-log-nudges',
} as const;

/**
 * Recurring jobs (BullMQ) that create routine reminders, missed-routine alerts, vaccine and
 * medication due alerts, trial-ending alerts and missed-log nudges. Safe on several instances:
 * every alert has a unique dedupe key.
 */
@Injectable()
export class NotificationSchedulerService implements OnModuleInit {
  private readonly logger = new Logger(NotificationSchedulerService.name);
  private readonly graceMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly queue: QueueService,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.graceMs = config.get('ROUTINE_MISSED_GRACE_MINUTES', { infer: true }) * MINUTE_MS;
  }

  onModuleInit(): void {
    this.queue.register(JOBS.routineAlerts, () => this.sendRoutineAlerts(new Date()), {
      everyMs: MINUTE_MS,
    });
    this.queue.register(
      JOBS.dueAlerts,
      async () => {
        const now = new Date();
        return {
          vaccines: await this.sendDueAlerts(now, HealthRecordType.VACCINE),
          medications: await this.sendDueAlerts(now, HealthRecordType.MEDICATION),
          trials: await this.sendTrialEndingAlerts(now),
        };
      },
      { cron: '5 * * * *' },
    );
    this.queue.register(JOBS.missedLogNudges, () => this.sendMissedLogNudges(new Date()), {
      cron: '0 * * * *',
    });
  }

  async sendRoutineAlerts(now: Date): Promise<number> {
    const today = now.toISOString().slice(0, 10);
    const routines = await this.prisma.routine.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        remindersEnabled: true,
        pet: { deletedAt: null },
        startDate: { lte: toDbDate(addDays(today, 2)) },
        OR: [{ endDate: null }, { endDate: { gte: toDbDate(addDays(today, -2)) } }],
      },
      include: {
        pet: { select: { name: true } },
        workspace: { include: { members: { select: { userId: true } } } },
      },
    });

    const windowStart = new Date(now.getTime() - this.graceMs - LOOKBACK_MS);
    const candidates: {
      template: NotificationTemplateKey;
      vars: Record<string, string>;
      data: Record<string, string>;
      key: string;
      routineId: string;
      scheduledFor: Date;
      userIds: string[];
    }[] = [];

    for (const routine of routines) {
      const leadMs = routine.reminderMinutesBefore * MINUTE_MS;
      const windowEnd = new Date(now.getTime() + leadMs + MINUTE_MS);
      const userIds = routine.workspace.members.map((member) => member.userId);
      const emoji = routineEmoji(routine.type, routine.emoji);

      for (const scheduledFor of occurrencesBetween(ruleOf(routine), windowStart, windowEnd)) {
        if (scheduledFor < routine.createdAt) continue;
        const vars = {
          routine: routine.title,
          pet: routine.pet.name,
          time: localTimeOf(scheduledFor, routine.timezone),
          emoji,
        };
        const data = {
          routineId: routine.id,
          petId: routine.petId,
          scheduledFor: scheduledFor.toISOString(),
        };

        const remindAt = scheduledFor.getTime() - leadMs;
        if (remindAt <= now.getTime() && remindAt > now.getTime() - LOOKBACK_MS) {
          candidates.push({
            template: leadMs > 0 ? 'routineUpcoming' : 'routineReminder',
            vars,
            data,
            key: `routine-reminder:${routine.id}:${scheduledFor.toISOString()}`,
            routineId: routine.id,
            scheduledFor,
            userIds,
          });
        }

        const missedAt = scheduledFor.getTime() + this.graceMs;
        if (missedAt <= now.getTime() && missedAt > now.getTime() - LOOKBACK_MS) {
          candidates.push({
            template: 'routineMissed',
            vars,
            data,
            key: `routine-missed:${routine.id}:${scheduledFor.toISOString()}`,
            routineId: routine.id,
            scheduledFor,
            userIds,
          });
        }
      }
    }

    if (candidates.length === 0) return 0;

    // Nothing to remind about or flag as missed once the occurrence has been logged.
    const logged = await this.prisma.routineLog.findMany({
      where: {
        OR: candidates.map((c) => ({ routineId: c.routineId, scheduledFor: c.scheduledFor })),
      },
      select: { routineId: true, scheduledFor: true },
    });
    const loggedKeys = new Set(
      logged.map((log) => `${log.routineId}|${log.scheduledFor.getTime()}`),
    );

    let created = 0;
    for (const candidate of candidates) {
      if (loggedKeys.has(`${candidate.routineId}|${candidate.scheduledFor.getTime()}`)) continue;
      created += await this.notifications.notifyTemplate(
        candidate.userIds,
        candidate.template,
        candidate.vars,
        {
          data: candidate.data,
          dedupeKey: candidate.key,
        },
      );
    }
    return created;
  }

  async sendDueAlerts(now: Date, type: 'VACCINE' | 'MEDICATION'): Promise<number> {
    const today = now.toISOString().slice(0, 10);
    const records = await this.prisma.healthRecord.findMany({
      where: {
        type,
        deletedAt: null,
        nextDueDate: { gte: toDbDate(today), lte: toDbDate(addDays(today, DUE_LEAD_DAYS)) },
        pet: { deletedAt: null },
      },
      include: {
        pet: {
          select: { name: true, workspace: { include: { members: { select: { userId: true } } } } },
        },
      },
    });

    let created = 0;
    for (const record of records) {
      if (!record.nextDueDate) continue;
      const due = fromDbDate(record.nextDueDate);
      created += await this.notifications.notifyTemplate(
        record.pet.workspace.members.map((member) => member.userId),
        type === 'VACCINE' ? 'vaccineDue' : 'medicationDue',
        { pet: record.pet.name, name: record.name, date: due },
        {
          data: { petId: record.petId, healthRecordId: record.id, dueDate: due },
          dedupeKey: `${type.toLowerCase()}-due:${record.id}:${due}`,
        },
      );
    }
    return created;
  }

  async sendTrialEndingAlerts(now: Date): Promise<number> {
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.TRIALING,
        workspaceId: { not: null },
        trialEndsAt: { gt: now, lte: new Date(now.getTime() + TRIAL_ENDING_LEAD_MS) },
      },
      include: { workspace: { include: { members: { select: { userId: true } } } } },
    });

    let created = 0;
    for (const subscription of subscriptions) {
      if (!subscription.workspace || !subscription.trialEndsAt) continue;
      const days = Math.max(
        1,
        Math.ceil((subscription.trialEndsAt.getTime() - now.getTime()) / DAY_MS),
      );
      created += await this.notifications.notifyTemplate(
        subscription.workspace.members.map((member) => member.userId),
        'trialEnding',
        { days },
        {
          data: { trialEndsAt: subscription.trialEndsAt.toISOString() },
          dedupeKey: `trial-ending:${subscription.id}`,
        },
      );
    }
    return created;
  }

  /** Once a day at 20:00 local: households that logged nothing today for a pet get a nudge. */
  async sendMissedLogNudges(now: Date): Promise<number> {
    const members = await this.prisma.workspaceMember.findMany({
      where: { user: { deletedAt: null } },
      select: {
        workspaceId: true,
        user: { select: { id: true, timezone: true } },
      },
    });

    // Group members whose local time is in the nudge hour, by household.
    const due = new Map<string, { userIds: string[]; day: string; dayStart: Date }>();
    for (const member of members) {
      const local = DateTime.fromJSDate(now, { zone: member.user.timezone });
      if (local.hour !== NUDGE_LOCAL_HOUR) continue;
      const entry = due.get(member.workspaceId) ?? {
        userIds: [],
        day: local.toISODate()!,
        dayStart: local.startOf('day').toJSDate(),
      };
      entry.userIds.push(member.user.id);
      due.set(member.workspaceId, entry);
    }

    let created = 0;
    for (const [workspaceId, entry] of due) {
      const pets = await this.prisma.pet.findMany({
        where: { workspaceId, deletedAt: null },
        select: {
          id: true,
          name: true,
          _count: {
            select: {
              activityLogs: { where: { occurredAt: { gte: entry.dayStart }, deletedAt: null } },
              routineLogs: { where: { loggedAt: { gte: entry.dayStart } } },
            },
          },
        },
      });
      for (const pet of pets) {
        if (pet._count.activityLogs + pet._count.routineLogs > 0) continue;
        created += await this.notifications.notifyTemplate(
          entry.userIds,
          'missedLogNudge',
          { pet: pet.name },
          {
            data: { petId: pet.id, date: entry.day },
            dedupeKey: `missed-log:${pet.id}:${entry.day}`,
          },
        );
      }
    }
    if (created > 0) this.logger.log(`Sent ${created} missed-log nudges`);
    return created;
  }
}
