import { DateTime } from 'luxon';

/**
 * Returns when quiet hours end if `at` falls inside them (local "HH:mm" window that may wrap
 * midnight, e.g. 22:00–07:00), otherwise null.
 */
export function quietHoursEnd(
  at: Date,
  timezone: string,
  start: string | null,
  end: string | null,
): Date | null {
  if (!start || !end || start === end) return null;
  const local = DateTime.fromJSDate(at, { zone: timezone });
  const minutes = local.hour * 60 + local.minute;
  const [startH, startM] = start.split(':').map(Number);
  const [endH, endM] = end.split(':').map(Number);
  const startMin = startH * 60 + startM;
  const endMin = endH * 60 + endM;

  const wraps = startMin > endMin;
  const inside = wraps
    ? minutes >= startMin || minutes < endMin
    : minutes >= startMin && minutes < endMin;
  if (!inside) return null;

  let endAt = local.set({ hour: endH, minute: endM, second: 0, millisecond: 0 });
  if (endAt <= local) endAt = endAt.plus({ days: 1 });
  return endAt.toJSDate();
}
