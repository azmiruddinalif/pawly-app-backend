import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ActivityType, HealthRecordType, SenseRole } from '@prisma/client';
import { AppException } from '../../common/exceptions/app.exception';
import {
  addDays,
  daysBetween,
  fromDbDate,
  localDateOf,
  localDayBounds,
  localTimeOf,
  todayIn,
  toDbDate,
} from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { QueueService } from '../../infrastructure/queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ageFrom } from '../pets/pet.mapper';
import { PetsService } from '../pets/pets.service';
import { ScheduleService } from '../routines/schedule.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { UsersService } from '../users/users.service';
import {
  ageMilestones,
  answerQuestion,
  type DailyTotals,
  detectAnomalies,
  type InsightResult,
  type PetFacts,
  SENSE_DISCLAIMER,
  seasonalTips,
  weightTrend,
} from './domain/sense-rules';
import {
  type SenseForecastDto,
  type SenseHistoryQueryDto,
  type SenseInsightsDto,
  type SenseMessageDto,
  type SenseReplyDto,
  type SenseUpcomingDto,
} from './dto/sense.dto';

const NUDGE_JOB = 'sense.daily-nudges';
const NUDGE_LOCAL_HOUR = 19;
const DAILY_QUESTION_LIMIT = 50;
const BASELINE_DAYS = 14;
const TOILET = new Set<ActivityType>([ActivityType.PEE, ActivityType.POTTY, ActivityType.LITTER]);

@Injectable()
export class SenseService implements OnModuleInit {
  private readonly logger = new Logger(SenseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pets: PetsService,
    private readonly users: UsersService,
    private readonly schedule: ScheduleService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    this.queue.register(NUDGE_JOB, () => this.sendDailyNudges(new Date()), { cron: '10 * * * *' });
  }

  async forecast(workspaceId: string, userId: string, petId: string): Promise<SenseForecastDto> {
    const timezone = await this.users.getTimezone(userId);
    const today = todayIn(timezone);
    const facts = await this.facts(workspaceId, petId, today);
    const to = addDays(today, 7);

    const [records, weights, routines, insights] = await Promise.all([
      this.prisma.healthRecord.findMany({
        where: {
          petId,
          deletedAt: null,
          OR: [
            { nextDueDate: { gte: toDbDate(today), lte: toDbDate(addDays(today, 30)) } },
            {
              type: HealthRecordType.MEDICATION,
              endDate: { gte: toDbDate(today), lte: toDbDate(addDays(today, 30)) },
            },
          ],
        },
      }),
      this.prisma.weightEntry.findMany({
        where: { petId, measuredAt: { gte: new Date(Date.now() - 180 * 86_400_000) } },
        select: { weightKg: true, measuredAt: true },
      }),
      this.schedule.entriesByDay({ workspaceId, timezone, from: addDays(today, 1), to, petId }),
      this.insightsFor(petId, facts, timezone),
    ]);

    const upcoming: SenseUpcomingDto[] = records
      .flatMap((record) => {
        const items: SenseUpcomingDto[] = [];
        if (record.nextDueDate) {
          const date = fromDbDate(record.nextDueDate);
          items.push({
            kind: record.type,
            title: `${record.name} due`,
            date,
            inDays: daysBetween(today, date),
          });
        }
        if (record.type === HealthRecordType.MEDICATION && record.endDate) {
          const date = fromDbDate(record.endDate);
          items.push({
            kind: 'MEDICATION_END',
            title: `${record.name} course ends`,
            date,
            inDays: daysBetween(today, date),
          });
        }
        return items;
      })
      .sort((a, b) => a.inDays - b.inDays);

    const trend = weightTrend(
      facts,
      weights.map((entry) => ({ weightKg: Number(entry.weightKg), measuredAt: entry.measuredAt })),
    );
    const latest = facts.weightKg;
    const allInsights = trend.insight ? [trend.insight, ...insights] : insights;
    const month = Number(today.slice(5, 7));

    return {
      petId,
      from: today,
      to,
      upcoming,
      expectedRoutines: [...routines.values()].reduce((sum, entries) => sum + entries.length, 0),
      weightTrendKgPerWeek: trend.slopeKgPerWeek,
      projectedWeightKg:
        latest !== null && trend.slopeKgPerWeek !== null
          ? Math.round((latest + trend.slopeKgPerWeek * 4) * 10) / 10
          : null,
      insights: allInsights,
      seasonalTips: seasonalTips(facts.species, month),
      milestones: ageMilestones(facts),
      disclaimer: SENSE_DISCLAIMER,
    };
  }

  async insights(workspaceId: string, userId: string, petId: string): Promise<SenseInsightsDto> {
    const timezone = await this.users.getTimezone(userId);
    const facts = await this.facts(workspaceId, petId, todayIn(timezone));
    return {
      petId,
      insights: await this.insightsFor(petId, facts, timezone),
      disclaimer: SENSE_DISCLAIMER,
    };
  }

  async ask(
    workspaceId: string,
    userId: string,
    message: string,
    petId?: string,
  ): Promise<SenseReplyDto> {
    const since = new Date(Date.now() - 86_400_000);
    const asked = await this.prisma.senseMessage.count({
      where: { userId, role: SenseRole.USER, createdAt: { gte: since } },
    });
    if (asked >= DAILY_QUESTION_LIMIT) {
      throw new AppException(
        429,
        'SENSE_DAILY_LIMIT',
        `You can ask Sense up to ${DAILY_QUESTION_LIMIT} questions a day`,
      );
    }
    const timezone = await this.users.getTimezone(userId);
    const facts = petId ? await this.facts(workspaceId, petId, todayIn(timezone)) : null;
    const answer = answerQuestion(message, facts);

    const [question, reply] = await this.prisma.$transaction([
      this.prisma.senseMessage.create({
        data: { userId, petId, role: SenseRole.USER, body: message, topic: answer.topic },
      }),
      this.prisma.senseMessage.create({
        data: { userId, petId, role: SenseRole.SENSE, body: answer.body, topic: answer.topic },
      }),
    ]);
    // Make sure the reply sorts after the question.
    if (reply.createdAt <= question.createdAt) {
      await this.prisma.senseMessage.update({
        where: { id: reply.id },
        data: { createdAt: new Date(question.createdAt.getTime() + 1) },
      });
    }
    return {
      question: this.toMessage(question),
      reply: this.toMessage(reply),
      emergency: answer.emergency,
      suggestions: answer.suggestions,
      disclaimer: SENSE_DISCLAIMER,
    };
  }

  async history(userId: string, query: SenseHistoryQueryDto): Promise<SenseMessageDto[]> {
    const messages = await this.prisma.senseMessage.findMany({
      where: { userId, petId: query.petId },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 50,
    });
    return messages.reverse().map((message) => this.toMessage(message));
  }

  async clearHistory(userId: string): Promise<void> {
    await this.prisma.senseMessage.deleteMany({ where: { userId } });
  }

  /**
   * Hourly; for households whose owner is at 19:00 local time and who have Sense, sends one push
   * per pet with WATCH/VET insights (deduplicated per pet per day).
   */
  async sendDailyNudges(now: Date): Promise<number> {
    const workspaces = await this.prisma.workspace.findMany({
      where: { owner: { deletedAt: null }, pets: { some: { deletedAt: null } } },
      select: {
        id: true,
        owner: { select: { timezone: true } },
        members: { select: { userId: true } },
        pets: { where: { deletedAt: null }, select: { id: true } },
      },
    });
    let sent = 0;
    for (const workspace of workspaces) {
      const timezone = workspace.owner.timezone;
      if (Number(localTimeOf(now, timezone).slice(0, 2)) !== NUDGE_LOCAL_HOUR) continue;
      const entitlements = await this.subscriptions.getEntitlements(workspace.id);
      if (!entitlements.sense) continue;
      const today = todayIn(timezone, now);
      for (const pet of workspace.pets) {
        try {
          const facts = await this.facts(workspace.id, pet.id, today);
          const important = (await this.insightsFor(pet.id, facts, timezone, now)).filter(
            (insight) => insight.severity !== 'INFO',
          );
          if (important.length === 0) continue;
          const top = important.find((insight) => insight.severity === 'VET') ?? important[0];
          sent += await this.notifications.notifyTemplate(
            workspace.members.map((member) => member.userId),
            'senseInsight',
            { title: `✨ ${top.title}`, body: top.detail },
            { data: { petId: pet.id, code: top.code }, dedupeKey: `sense:${pet.id}:${today}` },
          );
        } catch (error) {
          this.logger.warn(`Sense nudge failed for pet ${pet.id}: ${(error as Error).message}`);
        }
      }
    }
    return sent;
  }

  private async insightsFor(
    petId: string,
    facts: PetFacts,
    timezone: string,
    now: Date = new Date(),
  ): Promise<InsightResult[]> {
    const today = todayIn(timezone, now);
    const start = localDayBounds(addDays(today, -BASELINE_DAYS), timezone).start;
    const logs = await this.prisma.activityLog.findMany({
      where: { petId, deletedAt: null, occurredAt: { gte: start, lte: now } },
      select: { type: true, occurredAt: true, endedAt: true, quantity: true, unit: true },
    });
    const totals = new Map<string, DailyTotals>();
    for (let offset = BASELINE_DAYS; offset >= 0; offset -= 1) {
      const date = addDays(today, -offset);
      totals.set(date, {
        date,
        meals: 0,
        waterMl: 0,
        walkMinutes: 0,
        toilet: 0,
        symptoms: 0,
        logs: 0,
      });
    }
    for (const log of logs) {
      const day = totals.get(localDateOf(log.occurredAt, timezone));
      if (!day) continue;
      day.logs += 1;
      if (log.type === ActivityType.MEAL) day.meals += 1;
      if (log.type === ActivityType.WATER) day.waterMl += Number(log.quantity ?? 0);
      if (log.type === ActivityType.WALK) {
        day.walkMinutes += log.endedAt
          ? (log.endedAt.getTime() - log.occurredAt.getTime()) / 60_000
          : log.unit === 'min'
            ? Number(log.quantity ?? 0)
            : 20;
      }
      if (TOILET.has(log.type)) day.toilet += 1;
      if (log.type === ActivityType.SYMPTOM) day.symptoms += 1;
    }
    const ordered = [...totals.values()];
    const todayTotals = ordered.pop()!;
    const hour = Number(localTimeOf(now, timezone).slice(0, 2));
    return detectAnomalies(facts, todayTotals, ordered, hour);
  }

  private async facts(workspaceId: string, petId: string, today: string): Promise<PetFacts> {
    const pet = await this.pets.findOrFail(workspaceId, petId);
    const age = pet.birthDate ? ageFrom(pet.birthDate, today) : null;
    return {
      name: pet.name,
      species: pet.category.code,
      ageMonths: age ? age.years * 12 + age.months : null,
      weightKg: pet.weightKg ? Number(pet.weightKg) : null,
    };
  }

  private toMessage(message: {
    id: string;
    role: SenseRole;
    body: string;
    petId: string | null;
    topic: string | null;
    createdAt: Date;
  }): SenseMessageDto {
    return {
      id: message.id,
      role: message.role,
      body: message.body,
      petId: message.petId,
      topic: message.topic,
      createdAt: message.createdAt,
    };
  }
}
