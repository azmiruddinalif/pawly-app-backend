import { type Routine } from '@prisma/client';
import { fromDbDate } from '../../common/time/local-date';
import { type RoutineScheduleRule } from './domain/routine-occurrences';

export function ruleOf(routine: Routine): RoutineScheduleRule {
  return {
    frequency: routine.frequency,
    daysOfWeek: routine.daysOfWeek,
    times: routine.times,
    timezone: routine.timezone,
    startDate: fromDbDate(routine.startDate),
    endDate: routine.endDate ? fromDbDate(routine.endDate) : null,
  };
}
