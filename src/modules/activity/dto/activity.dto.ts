import { IsOptional, IsUUID } from 'class-validator';
import { IsLocalDate } from '../../../common/time/validators';
import { PetCategoryDto } from '../../pets/dto/pet-category.dto';
import { DaySummaryDto, ScheduleEntryDto } from '../../routines/dto/schedule.dto';
import { SubscriptionStatusDto } from '../../subscriptions/dto/subscription-status.dto';

export class DayQueryDto {
  /** Calendar day in the user's timezone; defaults to today @example "2026-12-06" */
  @IsOptional()
  @IsLocalDate()
  date?: string;

  /** Only this pet */
  @IsOptional()
  @IsUUID()
  petId?: string;
}

export class CalendarQueryDto {
  /** First day, inclusive @example "2026-12-01" */
  @IsLocalDate()
  from!: string;

  /** Last day, inclusive (max 62 days after `from`) @example "2026-12-31" */
  @IsLocalDate()
  to!: string;

  @IsOptional()
  @IsUUID()
  petId?: string;
}

export class DashboardPetDto {
  id!: string;
  name!: string;
  imageUrl!: string | null;
  category!: PetCategoryDto;
}

export class DashboardDto {
  /** @example "2026-12-06" */
  date!: string;
  /** @example "Asia/Dhaka" */
  timezone!: string;
  isToday!: boolean;
  /** @example "Alex" */
  greetingName!: string;
  subscription!: SubscriptionStatusDto;
  pets!: DashboardPetDto[];
  /** False → show the add-pet prompt */
  hasPets!: boolean;
  /** False → highlight the "Add routine" button */
  hasRoutines!: boolean;
  summary!: DaySummaryDto;
  /** That day's routines, in time order */
  schedule!: ScheduleEntryDto[];
  unreadNotificationCount!: number;
}

export class ActivityLogDto {
  /** @example "2026-12-06" */
  date!: string;
  timezone!: string;
  /** Time-ordered log: ✅ done, ⏭️ skipped, 😿 missed, ⏰ due, 🕒 upcoming */
  entries!: ScheduleEntryDto[];
  summary!: DaySummaryDto;
}

export class CalendarDayDto extends DaySummaryDto {
  /** @example "2026-12-06" */
  date!: string;
}

export class ActivityCalendarDto {
  from!: string;
  to!: string;
  timezone!: string;
  days!: CalendarDayDto[];
}
