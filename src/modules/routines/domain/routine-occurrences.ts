import { RoutineFrequency } from '@prisma/client';
import { DateTime } from 'luxon';
import { addDays } from '../../../common/time/local-date';

export interface RoutineScheduleRule {
  frequency: RoutineFrequency;
  /** ISO weekdays 1 (Mon) … 7 (Sun); used for WEEKLY */
  daysOfWeek: number[];
  /** Local "HH:mm" */
  times: string[];
  timezone: string;
  /** Local YYYY-MM-DD, inclusive */
  startDate: string;
  endDate: string | null;
}

/**
 * UTC instants at which a routine is due on one local calendar date (in the routine's timezone).
 * Times that fall in a DST gap are shifted forward by Luxon, so every listed time yields one instant.
 */
export function occurrencesOn(rule: RoutineScheduleRule, localDate: string): Date[] {
  if (localDate < rule.startDate) {
    return [];
  }
  if (rule.frequency === RoutineFrequency.ONCE) {
    if (localDate !== rule.startDate) return [];
  } else if (rule.endDate && localDate > rule.endDate) {
    return [];
  }
  if (rule.frequency === RoutineFrequency.WEEKLY) {
    const weekday = DateTime.fromISO(localDate, { zone: rule.timezone }).weekday;
    if (!rule.daysOfWeek.includes(weekday)) return [];
  }

  return [...rule.times]
    .sort()
    .map((time) => DateTime.fromISO(`${localDate}T${time}`, { zone: rule.timezone }))
    .filter((instant) => instant.isValid)
    .map((instant) => instant.toJSDate());
}

/** All occurrences with `start <= instant < end`. */
export function occurrencesBetween(rule: RoutineScheduleRule, start: Date, end: Date): Date[] {
  // Walk local dates of the routine's own timezone, padded by one day each side so a viewer in a
  // different timezone still sees occurrences near midnight.
  const first = addDays(DateTime.fromJSDate(start, { zone: rule.timezone }).toISODate()!, -1);
  const last = addDays(DateTime.fromJSDate(end, { zone: rule.timezone }).toISODate()!, 1);
  const results: Date[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) {
    for (const instant of occurrencesOn(rule, date)) {
      if (instant >= start && instant < end) results.push(instant);
    }
  }
  return results;
}

export function isOccurrence(rule: RoutineScheduleRule, instant: Date): boolean {
  const localDate = DateTime.fromJSDate(instant, { zone: rule.timezone }).toISODate()!;
  return occurrencesOn(rule, localDate).some(
    (candidate) => candidate.getTime() === instant.getTime(),
  );
}

const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Human-readable summary, e.g. "Every day at 08:00, 18:00". */
export function describeSchedule(rule: RoutineScheduleRule): string {
  const times = [...rule.times].sort().join(', ');
  switch (rule.frequency) {
    case RoutineFrequency.ONCE:
      return `Once on ${rule.startDate} at ${times}`;
    case RoutineFrequency.DAILY:
      return `Every day at ${times}`;
    case RoutineFrequency.WEEKLY: {
      const days = [...rule.daysOfWeek].sort().map((day) => WEEKDAY_NAMES[day - 1]);
      return `Every ${days.join(', ')} at ${times}`;
    }
  }
}
