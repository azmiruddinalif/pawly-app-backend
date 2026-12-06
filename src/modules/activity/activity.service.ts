import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/exceptions/app.exception';
import { daysBetween, todayIn } from '../../common/time/local-date';
import { PrismaService } from '../../database/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { toCategoryDto } from '../pets/pet.mapper';
import { ScheduleService } from '../routines/schedule.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { UsersService } from '../users/users.service';
import {
  type ActivityCalendarDto,
  type ActivityLogDto,
  type CalendarQueryDto,
  type DashboardDto,
  type DayQueryDto,
} from './dto/activity.dto';

const MAX_CALENDAR_DAYS = 62;

@Injectable()
export class ActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly schedule: ScheduleService,
    private readonly users: UsersService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
  ) {}

  async dashboard(workspaceId: string, userId: string, query: DayQueryDto): Promise<DashboardDto> {
    const user = await this.users.findOrFail(userId);
    const today = todayIn(user.timezone);
    const date = query.date ?? today;

    const [subscription, pets, routineCount, schedule, unreadNotificationCount] = await Promise.all(
      [
        this.subscriptions.getStatus(workspaceId),
        this.prisma.pet.findMany({
          where: { workspaceId, deletedAt: null },
          include: { category: true },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.routine.count({
          where: { workspaceId, deletedAt: null, pet: { deletedAt: null } },
        }),
        this.schedule.entriesForDay({
          workspaceId,
          timezone: user.timezone,
          date,
          petId: query.petId,
        }),
        this.notifications.unreadCount(userId),
      ],
    );

    return {
      date,
      timezone: user.timezone,
      isToday: date === today,
      greetingName: user.displayName ?? user.username,
      subscription,
      pets: pets.map((pet) => ({
        id: pet.id,
        name: pet.name,
        imageUrl: pet.imageUrl,
        category: toCategoryDto(pet.category),
      })),
      hasPets: pets.length > 0,
      hasRoutines: routineCount > 0,
      summary: this.schedule.summarize(schedule),
      schedule,
      unreadNotificationCount,
    };
  }

  async dailyLog(workspaceId: string, userId: string, query: DayQueryDto): Promise<ActivityLogDto> {
    const timezone = await this.users.getTimezone(userId);
    const date = query.date ?? todayIn(timezone);
    const entries = await this.schedule.entriesForDay({
      workspaceId,
      timezone,
      date,
      petId: query.petId,
    });
    return { date, timezone, entries, summary: this.schedule.summarize(entries) };
  }

  async calendar(
    workspaceId: string,
    userId: string,
    query: CalendarQueryDto,
  ): Promise<ActivityCalendarDto> {
    const span = daysBetween(query.from, query.to);
    if (span < 0 || span >= MAX_CALENDAR_DAYS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'INVALID_DATE_RANGE',
        `"to" must be on or after "from" and the range at most ${MAX_CALENDAR_DAYS} days`,
      );
    }
    const timezone = await this.users.getTimezone(userId);
    const byDay = await this.schedule.entriesByDay({
      workspaceId,
      timezone,
      from: query.from,
      to: query.to,
      petId: query.petId,
    });
    return {
      from: query.from,
      to: query.to,
      timezone,
      days: [...byDay.entries()].map(([date, entries]) => ({
        date,
        ...this.schedule.summarize(entries),
      })),
    };
  }
}
