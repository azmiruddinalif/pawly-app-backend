import { type ConsultMode } from '@prisma/client';
import { DateTime } from 'luxon';

export interface SlotRule {
  id: string;
  mode: ConsultMode;
  chamberId: string | null;
  dayOfWeek: number; // ISO 1 = Monday … 7 = Sunday
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  slotMinutes: number;
  timezone: string;
}

export interface Leave {
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string;
}

export interface Slot {
  startsAt: Date;
  endsAt: Date;
  mode: ConsultMode;
  chamberId: string | null;
  /** Local date and time at the slot's chamber/vet timezone */
  localDate: string;
  localTime: string;
}

/**
 * Expands weekly availability rules into bookable slots for `days` days starting at `fromDate`
 * (local dates), skipping leave days, taken slots and anything starting before `earliest`.
 * Overlapping rules yield each start time once (the first rule wins).
 */
export function generateSlots(
  rules: SlotRule[],
  leaves: Leave[],
  taken: Set<number>,
  fromDate: string,
  days: number,
  earliest: Date,
): Slot[] {
  const seen = new Set<number>();
  const slots: Slot[] = [];
  for (const rule of rules) {
    const [startHour, startMinute] = rule.startTime.split(':').map(Number);
    const [endHour, endMinute] = rule.endTime.split(':').map(Number);
    const base = DateTime.fromISO(fromDate, { zone: rule.timezone });
    for (let offset = 0; offset < days; offset += 1) {
      const day = base.plus({ days: offset });
      if (day.weekday !== rule.dayOfWeek) continue;
      const localDate = day.toISODate()!;
      if (leaves.some((leave) => leave.startDate <= localDate && localDate <= leave.endDate))
        continue;

      let cursor = day.set({ hour: startHour, minute: startMinute, second: 0, millisecond: 0 });
      const end = day.set({ hour: endHour, minute: endMinute, second: 0, millisecond: 0 });
      while (cursor.plus({ minutes: rule.slotMinutes }) <= end) {
        const startsAt = cursor.toJSDate();
        const key = startsAt.getTime();
        if (startsAt >= earliest && !taken.has(key) && !seen.has(key)) {
          seen.add(key);
          slots.push({
            startsAt,
            endsAt: cursor.plus({ minutes: rule.slotMinutes }).toJSDate(),
            mode: rule.mode,
            chamberId: rule.chamberId,
            localDate,
            localTime: cursor.toFormat('HH:mm'),
          });
        }
        cursor = cursor.plus({ minutes: rule.slotMinutes });
      }
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** Validates a rule's window: start before end, slot fits, same day. */
export function ruleError(
  rule: Pick<SlotRule, 'startTime' | 'endTime' | 'slotMinutes'>,
): string | null {
  const toMinutes = (time: string) => {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  };
  const start = toMinutes(rule.startTime);
  const end = toMinutes(rule.endTime);
  if (end <= start) return 'endTime must be after startTime';
  if (end - start < rule.slotMinutes) return 'The window is shorter than one slot';
  return null;
}
