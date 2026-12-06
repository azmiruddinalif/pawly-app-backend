import { Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppConfigService } from '../../config/environment';
import {
  addDays,
  localDateOf,
  localDayBounds,
  localTimeOf,
  toDbDate,
} from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { occurrencesBetween } from './domain/routine-occurrences';
import { routineEmoji } from './domain/routine-types';
import {
  type DaySummaryDto,
  OccurrenceStatus,
  type ScheduleEntryDto,
  STATUS_EMOJI,
} from './dto/schedule.dto';
import { ruleOf } from './routine-rule';

const MINUTE_MS = 60_000;

export interface ScheduleQuery {
  workspaceId: string;
  /** Viewer's timezone: days are calendar days in this zone */
  timezone: string;
  from: string;
  to: string;
  petId?: string;
}

/**
 * Builds the per-day routine timeline: scheduled occurrences merged with what was logged.
 * Logs whose routine was later edited or deleted still appear, so history is never lost.
 */
@Injectable()
export class ScheduleService {
  private readonly graceMs: number;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ConfigService) config: AppConfigService,
  ) {
    this.graceMs = config.get('ROUTINE_MISSED_GRACE_MINUTES', { infer: true }) * MINUTE_MS;
  }

  async entriesByDay(
    query: ScheduleQuery,
    now = new Date(),
  ): Promise<Map<string, ScheduleEntryDto[]>> {
    const { start } = localDayBounds(query.from, query.timezone);
    const { end } = localDayBounds(query.to, query.timezone);

    const [routines, logs] = await Promise.all([
      this.prisma.routine.findMany({
        where: {
          workspaceId: query.workspaceId,
          petId: query.petId,
          deletedAt: null,
          isActive: true,
          pet: { deletedAt: null },
          // Padded by a day: routine timezones can differ from the viewer's.
          startDate: { lte: toDbDate(addDays(query.to, 1)) },
          OR: [{ endDate: null }, { endDate: { gte: toDbDate(addDays(query.from, -1)) } }],
        },
        include: { pet: { select: { id: true, name: true, imageUrl: true } } },
      }),
      this.prisma.routineLog.findMany({
        where: {
          workspaceId: query.workspaceId,
          petId: query.petId,
          scheduledFor: { gte: start, lt: end },
          pet: { deletedAt: null },
        },
        include: {
          routine: { select: { title: true, type: true, emoji: true } },
          pet: { select: { id: true, name: true, imageUrl: true } },
        },
      }),
    ]);

    const logByKey = new Map(
      logs.map((log) => [`${log.routineId}|${log.scheduledFor.getTime()}`, log]),
    );
    const entries: ScheduleEntryDto[] = [];

    for (const routine of routines) {
      for (const scheduledFor of occurrencesBetween(ruleOf(routine), start, end)) {
        const key = `${routine.id}|${scheduledFor.getTime()}`;
        const log = logByKey.get(key);
        // Times that had already passed when the routine was created are not counted as missed.
        if (!log && scheduledFor < routine.createdAt) continue;
        logByKey.delete(key);

        const status = log
          ? (log.status as unknown as OccurrenceStatus)
          : this.pendingStatus(scheduledFor, now);
        entries.push({
          routineId: routine.id,
          logId: log?.id ?? null,
          petId: routine.pet.id,
          petName: routine.pet.name,
          petImageUrl: routine.pet.imageUrl,
          title: routine.title,
          type: routine.type,
          emoji: routineEmoji(routine.type, routine.emoji),
          scheduledFor,
          localTime: localTimeOf(scheduledFor, query.timezone),
          status,
          statusEmoji: STATUS_EMOJI[status],
          note: log?.note ?? null,
          loggedAt: log?.loggedAt ?? null,
        });
      }
    }

    // Logged occurrences no longer produced by the current routine settings.
    for (const log of logByKey.values()) {
      const status = log.status as unknown as OccurrenceStatus;
      entries.push({
        routineId: log.routineId,
        logId: log.id,
        petId: log.pet.id,
        petName: log.pet.name,
        petImageUrl: log.pet.imageUrl,
        title: log.routine.title,
        type: log.routine.type,
        emoji: routineEmoji(log.routine.type, log.routine.emoji),
        scheduledFor: log.scheduledFor,
        localTime: localTimeOf(log.scheduledFor, query.timezone),
        status,
        statusEmoji: STATUS_EMOJI[status],
        note: log.note,
        loggedAt: log.loggedAt,
      });
    }

    entries.sort(
      (a, b) =>
        a.scheduledFor.getTime() - b.scheduledFor.getTime() || a.title.localeCompare(b.title),
    );

    const byDay = new Map<string, ScheduleEntryDto[]>();
    for (let date = query.from; date <= query.to; date = addDays(date, 1)) {
      byDay.set(date, []);
    }
    for (const entry of entries) {
      byDay.get(localDateOf(entry.scheduledFor, query.timezone))?.push(entry);
    }
    return byDay;
  }

  async entriesForDay(
    query: Omit<ScheduleQuery, 'from' | 'to'> & { date: string },
  ): Promise<ScheduleEntryDto[]> {
    const byDay = await this.entriesByDay({ ...query, from: query.date, to: query.date });
    return byDay.get(query.date) ?? [];
  }

  summarize(entries: ScheduleEntryDto[]): DaySummaryDto {
    const count = (status: OccurrenceStatus): number =>
      entries.filter((entry) => entry.status === status).length;
    const total = entries.length;
    const done = count(OccurrenceStatus.DONE);
    const missed = count(OccurrenceStatus.MISSED);

    let emoji: string | null = null;
    if (total > 0) {
      if (done === total) emoji = '🌟';
      else if (missed > 0) emoji = '😿';
      else if (done > 0) emoji = '👍';
      else emoji = '🕒';
    }

    return {
      total,
      done,
      skipped: count(OccurrenceStatus.SKIPPED),
      missed,
      due: count(OccurrenceStatus.DUE),
      upcoming: count(OccurrenceStatus.UPCOMING),
      completionPercent: total === 0 ? 0 : Math.round((done / total) * 100),
      emoji,
    };
  }

  private pendingStatus(scheduledFor: Date, now: Date): OccurrenceStatus {
    if (now.getTime() >= scheduledFor.getTime() + this.graceMs) return OccurrenceStatus.MISSED;
    if (now >= scheduledFor) return OccurrenceStatus.DUE;
    return OccurrenceStatus.UPCOMING;
  }
}
