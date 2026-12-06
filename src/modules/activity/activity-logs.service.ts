import { Injectable } from '@nestjs/common';
import {
  type ActivityLog,
  ActivityType,
  FilePurpose,
  Prisma,
  RoutineLogStatus,
} from '@prisma/client';
import { badRequest, notFound } from '../../common/exceptions/errors';
import {
  addDays,
  localDateOf,
  localDayBounds,
  localTimeOf,
  todayIn,
} from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { PetsService } from '../pets/pets.service';
import { ROUTINE_TYPE_META } from '../routines/domain/routine-types';
import { OccurrenceStatus } from '../routines/dto/schedule.dto';
import { RoutineLogsService } from '../routines/routine-logs.service';
import { ScheduleService } from '../routines/schedule.service';
import { UsersService } from '../users/users.service';
import { ACTIVITY_TYPE_META, durationMinutes } from './domain/activity-types';
import {
  type ActivityEntryDto,
  type ActivityTypeDto,
  type CreateActivityLogDto,
  type JournalPageDto,
  type JournalQueryDto,
  type PatternMetricDto,
  type SyncActivityLogItemDto,
  type SyncResultDto,
  type TodayPetDto,
  type TodaySummaryDto,
  type UpdateActivityLogDto,
  type WeeklyPatternsDto,
} from './dto/activity-log.dto';

/** Clients may be a little ahead of the server clock. */
const MAX_FUTURE_SKEW_MS = 5 * 60_000;
/** Offline logs older than this are rejected (keeps the journal sane). */
const MAX_BACKDATE_MS = 90 * 86_400_000;
const TOILET_TYPES: ActivityType[] = [ActivityType.PEE, ActivityType.POTTY, ActivityType.LITTER];

type LogWithRelations = ActivityLog & { pet: { name: string } };

const toNumber = (value: Prisma.Decimal | null): number | null =>
  value === null ? null : Number(value);
const round1 = (value: number) => Math.round(value * 10) / 10;

@Injectable()
export class ActivityLogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pets: PetsService,
    private readonly users: UsersService,
    private readonly files: FilesService,
    private readonly schedule: ScheduleService,
    private readonly routineLogs: RoutineLogsService,
  ) {}

  listTypes(): ActivityTypeDto[] {
    return Object.values(ActivityType).map((type) => ({ type, ...ACTIVITY_TYPE_META[type] }));
  }

  /** One-tap log. Replaying the same idempotencyKey returns the original log. */
  async create(
    workspaceId: string,
    userId: string,
    petId: string,
    dto: CreateActivityLogDto,
  ): Promise<ActivityEntryDto> {
    const { entry } = await this.createOrReplay(workspaceId, userId, petId, dto);
    return entry;
  }

  /** Offline queue upload: each item succeeds or fails on its own. */
  async sync(
    workspaceId: string,
    userId: string,
    items: SyncActivityLogItemDto[],
  ): Promise<SyncResultDto> {
    const results: SyncResultDto['results'] = [];
    for (const item of items) {
      try {
        const { entry, duplicate } = await this.createOrReplay(
          workspaceId,
          userId,
          item.petId,
          item,
        );
        results.push({
          idempotencyKey: item.idempotencyKey,
          status: duplicate ? 'duplicate' : 'created',
          log: entry,
          error: null,
        });
      } catch (error) {
        const code = (error as { code?: string }).code ?? (error as Error).message;
        results.push({
          idempotencyKey: item.idempotencyKey,
          status: 'failed',
          log: null,
          error: String(code).slice(0, 100),
        });
      }
    }
    return { results };
  }

  async get(workspaceId: string, logId: string): Promise<ActivityEntryDto> {
    return this.toEntry(await this.findOrFail(workspaceId, logId));
  }

  async update(
    workspaceId: string,
    userId: string,
    logId: string,
    dto: UpdateActivityLogDto,
  ): Promise<ActivityEntryDto> {
    const existing = await this.findOrFail(workspaceId, logId);
    const occurredAt = dto.occurredAt ?? existing.occurredAt;
    const endedAt = dto.endedAt === undefined ? existing.endedAt : dto.endedAt;
    this.assertTimes(occurredAt, endedAt ?? undefined);
    const photoUrls = dto.photoFileIds ? await this.photoUrls(userId, dto.photoFileIds) : undefined;

    const log = await this.prisma.activityLog.update({
      where: { id: existing.id },
      data: {
        occurredAt,
        endedAt,
        quantity: dto.quantity,
        unit: dto.unit,
        note: dto.note,
        photoUrls,
      },
      include: { pet: { select: { name: true } } },
    });
    if (log.type === ActivityType.WEIGHT && dto.quantity !== undefined) {
      await this.prisma.pet.update({ where: { id: log.petId }, data: { weightKg: dto.quantity } });
    }
    return this.toEntry(log);
  }

  async remove(workspaceId: string, logId: string): Promise<void> {
    const existing = await this.findOrFail(workspaceId, logId);
    await this.prisma.activityLog.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    });
  }

  /** Journal timeline: quick logs and routine check-offs, newest first, keyset-paginated. */
  async journal(workspaceId: string, query: JournalQueryDto): Promise<JournalPageDto> {
    const limit = query.limit ?? 30;
    if (query.petId) await this.pets.findOrFail(workspaceId, query.petId);
    const occurredAt = {
      ...(query.before ? { lt: query.before } : {}),
      ...(query.after ? { gte: query.after } : {}),
    };
    const includeRoutines = query.includeRoutines !== false && !query.types?.length;

    const [activities, routineLogs] = await Promise.all([
      this.prisma.activityLog.findMany({
        where: {
          workspaceId,
          deletedAt: null,
          petId: query.petId,
          type: query.types?.length ? { in: query.types } : undefined,
          occurredAt,
          pet: { deletedAt: null },
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        include: { pet: { select: { name: true } } },
      }),
      includeRoutines
        ? this.prisma.routineLog.findMany({
            where: {
              workspaceId,
              petId: query.petId,
              loggedAt: occurredAt,
              pet: { deletedAt: null },
            },
            orderBy: [{ loggedAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            include: {
              pet: { select: { name: true } },
              routine: { select: { title: true, type: true, emoji: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const entries: ActivityEntryDto[] = [
      ...(await Promise.all(activities.map((log) => this.toEntry(log)))),
      ...routineLogs.map((log): ActivityEntryDto => ({
        id: log.id,
        kind: 'ROUTINE',
        petId: log.petId,
        petName: log.pet.name,
        type: log.routine.type,
        label: log.routine.title,
        emoji:
          log.status === RoutineLogStatus.DONE
            ? (log.routine.emoji ?? ROUTINE_TYPE_META[log.routine.type].emoji)
            : '⏭️',
        occurredAt: log.loggedAt,
        endedAt: null,
        durationMinutes: null,
        quantity: null,
        unit: null,
        note: log.note,
        photoUrls: [],
        routineId: log.routineId,
        routineStatus: log.status,
        loggedBy: null,
        createdAt: log.loggedAt,
      })),
    ].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id.localeCompare(a.id));

    const hasMore = entries.length > limit;
    const items = entries.slice(0, limit);
    await this.attachLoggers(
      items,
      [
        ...activities.map((log) => log.loggedByUserId),
        ...routineLogs.map((log) => log.loggedByUserId),
      ],
      [
        ...activities.map((log) => [log.id, log.loggedByUserId] as const),
        ...routineLogs.map((log) => [log.id, log.loggedByUserId] as const),
      ],
    );
    return {
      items,
      nextBefore: hasMore && items.length ? items[items.length - 1].occurredAt : null,
    };
  }

  /** Today card for every pet: two grouped queries plus the routine schedule (target < 200 ms). */
  async today(workspaceId: string, userId: string): Promise<TodaySummaryDto> {
    const timezone = await this.users.getTimezone(userId);
    const date = todayIn(timezone);
    const { start, end } = localDayBounds(date, timezone);

    const [pets, grouped, durations, schedule] = await Promise.all([
      this.prisma.pet.findMany({
        where: { workspaceId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, imageUrl: true },
      }),
      this.prisma.activityLog.groupBy({
        by: ['petId', 'type'],
        where: { workspaceId, deletedAt: null, occurredAt: { gte: start, lt: end } },
        _count: { _all: true },
        _sum: { quantity: true },
        _max: { occurredAt: true },
      }),
      this.prisma.activityLog.findMany({
        where: {
          workspaceId,
          deletedAt: null,
          occurredAt: { gte: start, lt: end },
          type: { in: [ActivityType.WALK, ActivityType.PLAY, ActivityType.SLEEP] },
        },
        select: {
          petId: true,
          type: true,
          occurredAt: true,
          endedAt: true,
          quantity: true,
          unit: true,
        },
      }),
      this.schedule.entriesForDay({ workspaceId, timezone, date }),
    ]);

    const result: TodayPetDto[] = pets.map((pet) => {
      const rows = grouped.filter((row) => row.petId === pet.id);
      const row = (type: ActivityType) => rows.find((candidate) => candidate.type === type);
      const minutes = (type: ActivityType) =>
        durations
          .filter((log) => log.petId === pet.id && log.type === type)
          .reduce(
            (sum, log) =>
              sum + (durationMinutes({ ...log, quantity: toNumber(log.quantity) }) ?? 0),
            0,
          );
      const lastOf = (types: ActivityType[]) =>
        rows
          .filter((candidate) => types.includes(candidate.type))
          .map((candidate) => candidate._max.occurredAt)
          .filter((value): value is Date => !!value)
          .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
      const routines = schedule.filter((entry) => entry.petId === pet.id);
      const counts = Object.fromEntries(
        rows.map((candidate) => [candidate.type, candidate._count._all]),
      );
      return {
        petId: pet.id,
        name: pet.name,
        imageUrl: pet.imageUrl,
        counts,
        meals: row(ActivityType.MEAL)?._count._all ?? 0,
        waterMl: toNumber(row(ActivityType.WATER)?._sum.quantity ?? null) ?? 0,
        walkMinutes: minutes(ActivityType.WALK),
        playMinutes: minutes(ActivityType.PLAY),
        sleepMinutes: minutes(ActivityType.SLEEP),
        toiletBreaks: TOILET_TYPES.reduce((sum, type) => sum + (row(type)?._count._all ?? 0), 0),
        lastMealAt: lastOf([ActivityType.MEAL]),
        lastWalkAt: lastOf([ActivityType.WALK]),
        lastToiletAt: lastOf(TOILET_TYPES),
        routinesDone: routines.filter((entry) => entry.status === OccurrenceStatus.DONE).length,
        routinesTotal: routines.length,
        nothingLoggedYet: rows.length === 0 && !routines.some((entry) => entry.logId),
      };
    });
    return { date, timezone, pets: result };
  }

  /** Pet Plus: this week (7 days ending today) against the week before, with rule-based insights. */
  async weeklyPatterns(
    workspaceId: string,
    userId: string,
    petId: string,
  ): Promise<WeeklyPatternsDto> {
    const pet = await this.pets.findOrFail(workspaceId, petId);
    const timezone = await this.users.getTimezone(userId);
    const to = todayIn(timezone);
    const from = addDays(to, -6);
    const previousFrom = addDays(from, -7);
    const windowStart = localDayBounds(previousFrom, timezone).start;
    const windowEnd = localDayBounds(to, timezone).end;

    const [logs, weights] = await Promise.all([
      this.prisma.activityLog.findMany({
        where: { petId, deletedAt: null, occurredAt: { gte: windowStart, lt: windowEnd } },
        select: { type: true, occurredAt: true, endedAt: true, quantity: true, unit: true },
      }),
      this.prisma.weightEntry.findMany({
        where: { petId, measuredAt: { gte: windowStart, lt: windowEnd } },
        orderBy: { measuredAt: 'asc' },
        select: { weightKg: true },
      }),
    ]);

    const thisWeek = logs.filter((log) => localDateOf(log.occurredAt, timezone) >= from);
    const lastWeek = logs.filter((log) => localDateOf(log.occurredAt, timezone) < from);

    const days = Array.from({ length: 7 }, (_, index) => {
      const date = addDays(from, index);
      const counts: Record<string, number> = {};
      for (const log of thisWeek) {
        if (localDateOf(log.occurredAt, timezone) === date)
          counts[log.type] = (counts[log.type] ?? 0) + 1;
      }
      return { date, counts };
    });

    const perDay = (subset: typeof logs, pick: (log: (typeof logs)[number]) => number) =>
      round1(subset.reduce((sum, log) => sum + pick(log), 0) / 7);
    const isType = (type: ActivityType | ActivityType[]) => (log: (typeof logs)[number]) =>
      (Array.isArray(type) ? type.includes(log.type) : log.type === type) ? 1 : 0;
    const minutesOf = (type: ActivityType) => (log: (typeof logs)[number]) =>
      log.type === type ? (durationMinutes({ ...log, quantity: toNumber(log.quantity) }) ?? 0) : 0;
    const waterOf = (log: (typeof logs)[number]) =>
      log.type === ActivityType.WATER ? (toNumber(log.quantity) ?? 0) : 0;

    const definitions: Array<[string, string, (log: (typeof logs)[number]) => number]> = [
      ['mealsPerDay', 'Meals per day', isType(ActivityType.MEAL)],
      ['waterMlPerDay', 'Water (ml) per day', waterOf],
      ['walkMinutesPerDay', 'Walk minutes per day', minutesOf(ActivityType.WALK)],
      ['playMinutesPerDay', 'Play minutes per day', minutesOf(ActivityType.PLAY)],
      ['sleepHoursPerDay', 'Sleep hours per day', (log) => minutesOf(ActivityType.SLEEP)(log) / 60],
      ['toiletBreaksPerDay', 'Toilet breaks per day', isType(TOILET_TYPES)],
      ['symptomsLogged', 'Symptoms logged', (log) => isType(ActivityType.SYMPTOM)(log) * 7],
    ];
    const metrics: PatternMetricDto[] = definitions.map(([key, label, pick]) => {
      const current = perDay(thisWeek, pick);
      const previous = perDay(lastWeek, pick);
      return {
        key,
        label,
        thisWeek: current,
        lastWeek: previous,
        changePercent: previous === 0 ? null : Math.round(((current - previous) / previous) * 100),
      };
    });

    const usualTimes: Record<string, string> = {};
    for (const type of [ActivityType.MEAL, ActivityType.WALK]) {
      const minutes = thisWeek
        .filter((log) => log.type === type)
        .map((log) => {
          const [hours, mins] = localTimeOf(log.occurredAt, timezone).split(':').map(Number);
          return hours * 60 + mins;
        })
        .sort((a, b) => a - b);
      if (minutes.length >= 3) {
        const median = minutes[Math.floor(minutes.length / 2)];
        usualTimes[type] =
          `${String(Math.floor(median / 60)).padStart(2, '0')}:${String((Math.round((median % 60) / 15) * 15) % 60).padStart(2, '0')}`;
      }
    }

    const weightChangeKg =
      weights.length >= 2
        ? round1(Number(weights[weights.length - 1].weightKg) - Number(weights[0].weightKg))
        : null;

    return {
      petId,
      from,
      to,
      days,
      metrics,
      usualTimes,
      weightChangeKg,
      insights: this.insights(pet.name, metrics, days, weightChangeKg),
    };
  }

  private insights(
    name: string,
    metrics: PatternMetricDto[],
    days: WeeklyPatternsDto['days'],
    weightChangeKg: number | null,
  ): string[] {
    const metric = (key: string) => metrics.find((candidate) => candidate.key === key)!;
    const notes: string[] = [];
    const loggedDays = days.filter((day) => Object.keys(day.counts).length > 0).length;
    if (loggedDays <= 2) {
      notes.push(
        `Only ${loggedDays} of the last 7 days have logs. Logging daily makes ${name}'s patterns more useful.`,
      );
      return notes;
    }
    const walk = metric('walkMinutesPerDay');
    if (walk.changePercent !== null && walk.changePercent <= -30) {
      notes.push(`${name} walked ${Math.abs(walk.changePercent)}% less than last week.`);
    } else if (walk.changePercent !== null && walk.changePercent >= 30) {
      notes.push(`Great job! ${name} walked ${walk.changePercent}% more than last week. 🦮`);
    }
    const meals = metric('mealsPerDay');
    if (meals.changePercent !== null && meals.changePercent <= -30) {
      notes.push(`${name} had fewer logged meals than last week. Keep an eye on appetite.`);
    }
    const water = metric('waterMlPerDay');
    if (water.changePercent !== null && water.changePercent >= 50) {
      notes.push(
        `${name} drank a lot more water than last week. If this continues, consider asking a vet.`,
      );
    }
    const symptoms = metric('symptomsLogged');
    if (symptoms.thisWeek >= 2) {
      notes.push(`${symptoms.thisWeek} symptoms were logged this week. A vet consult may help.`);
    }
    if (weightChangeKg !== null && Math.abs(weightChangeKg) >= 0.5) {
      notes.push(
        `${name}'s weight changed by ${weightChangeKg > 0 ? '+' : ''}${weightChangeKg} kg this fortnight.`,
      );
    }
    if (notes.length === 0) notes.push(`${name}'s week looks steady. Keep it up! 🐾`);
    return notes;
  }

  private async createOrReplay(
    workspaceId: string,
    userId: string,
    petId: string,
    dto: CreateActivityLogDto,
  ): Promise<{ entry: ActivityEntryDto; duplicate: boolean }> {
    if (dto.idempotencyKey) {
      const existing = await this.prisma.activityLog.findUnique({
        where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey: dto.idempotencyKey } },
        include: { pet: { select: { name: true } } },
      });
      if (existing) return { entry: await this.toEntry(existing), duplicate: true };
    }

    await this.pets.findOrFail(workspaceId, petId);
    const occurredAt = dto.occurredAt ?? new Date();
    this.assertTimes(occurredAt, dto.endedAt);
    if (dto.type === ActivityType.WEIGHT && (dto.quantity === undefined || dto.quantity <= 0)) {
      throw badRequest('WEIGHT_REQUIRED', 'A weight log needs quantity in kg');
    }
    const photoUrls = await this.photoUrls(userId, dto.photoFileIds);
    const meta = ACTIVITY_TYPE_META[dto.type];

    let log: LogWithRelations;
    try {
      log = await this.prisma.$transaction(async (tx) => {
        const created = await tx.activityLog.create({
          data: {
            workspaceId,
            petId,
            loggedByUserId: userId,
            type: dto.type,
            occurredAt,
            endedAt: dto.endedAt,
            quantity: dto.quantity,
            unit: dto.unit ?? (dto.quantity !== undefined ? meta.unit : null),
            note: dto.note,
            photoUrls,
            routineId: dto.routineId,
            idempotencyKey: dto.idempotencyKey,
          },
          include: { pet: { select: { name: true } } },
        });
        if (dto.type === ActivityType.WEIGHT && dto.quantity) {
          await tx.weightEntry.create({
            data: { petId, weightKg: dto.quantity, measuredAt: occurredAt, source: 'log' },
          });
          await tx.pet.update({ where: { id: petId }, data: { weightKg: dto.quantity } });
        }
        return created;
      });
    } catch (error) {
      // A concurrent replay with the same key won the race: return its log.
      if (
        dto.idempotencyKey &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.activityLog.findUniqueOrThrow({
          where: {
            workspaceId_idempotencyKey: { workspaceId, idempotencyKey: dto.idempotencyKey },
          },
          include: { pet: { select: { name: true } } },
        });
        return { entry: await this.toEntry(existing), duplicate: true };
      }
      throw error;
    }

    if (dto.routineId && dto.routineScheduledFor) {
      await this.routineLogs.log(workspaceId, userId, {
        routineId: dto.routineId,
        scheduledFor: dto.routineScheduledFor.toISOString(),
        status: RoutineLogStatus.DONE,
        note: dto.note?.slice(0, 500),
      });
    }
    return { entry: await this.toEntry(log), duplicate: false };
  }

  private assertTimes(occurredAt: Date, endedAt: Date | undefined | null): void {
    const now = Date.now();
    if (occurredAt.getTime() > now + MAX_FUTURE_SKEW_MS) {
      throw badRequest('OCCURRED_IN_FUTURE', 'occurredAt cannot be in the future');
    }
    if (occurredAt.getTime() < now - MAX_BACKDATE_MS) {
      throw badRequest('OCCURRED_TOO_LONG_AGO', 'Logs can be backdated at most 90 days');
    }
    if (endedAt && endedAt.getTime() < occurredAt.getTime()) {
      throw badRequest('INVALID_END_TIME', 'endedAt must be after occurredAt');
    }
    if (endedAt && endedAt.getTime() - occurredAt.getTime() > 24 * 3_600_000) {
      throw badRequest('INVALID_END_TIME', 'An activity can last at most 24 hours');
    }
  }

  private async photoUrls(userId: string, fileIds: string[] | undefined): Promise<string[]> {
    const ids = await this.files.assertAttachable(userId, fileIds, [FilePurpose.ACTIVITY_PHOTO]);
    if (ids.length === 0) return [];
    const files = await this.prisma.fileObject.findMany({ where: { id: { in: ids } } });
    const byId = new Map(files.map((file) => [file.id, file]));
    return ids.map((id) => this.files.publicUrl(byId.get(id)!));
  }

  private async findOrFail(workspaceId: string, logId: string): Promise<LogWithRelations> {
    const log = await this.prisma.activityLog.findFirst({
      where: { id: logId, workspaceId, deletedAt: null },
      include: { pet: { select: { name: true } } },
    });
    if (!log) throw notFound('ACTIVITY_LOG_NOT_FOUND', 'Log not found');
    return log;
  }

  private async toEntry(log: LogWithRelations): Promise<ActivityEntryDto> {
    const meta = ACTIVITY_TYPE_META[log.type];
    const quantity = toNumber(log.quantity);
    const entry: ActivityEntryDto = {
      id: log.id,
      kind: 'ACTIVITY',
      petId: log.petId,
      petName: log.pet.name,
      type: log.type,
      label: meta.label,
      emoji: meta.emoji,
      occurredAt: log.occurredAt,
      endedAt: log.endedAt,
      durationMinutes: meta.timed ? durationMinutes({ ...log, quantity }) : null,
      quantity,
      unit: log.unit,
      note: log.note,
      photoUrls: log.photoUrls,
      routineId: log.routineId,
      routineStatus: null,
      loggedBy: null,
      createdAt: log.createdAt,
    };
    await this.attachLoggers([entry], [log.loggedByUserId], [[log.id, log.loggedByUserId]]);
    return entry;
  }

  private async attachLoggers(
    entries: ActivityEntryDto[],
    userIds: string[],
    pairs: ReadonlyArray<readonly [string, string]>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] } },
      select: { id: true, displayName: true, username: true },
    });
    const byUser = new Map(users.map((user) => [user.id, user]));
    const byEntry = new Map(pairs);
    for (const entry of entries) {
      const user = byUser.get(byEntry.get(entry.id) ?? '');
      entry.loggedBy = user
        ? { userId: user.id, displayName: user.displayName ?? user.username }
        : null;
    }
  }
}
