import { ConsultMode } from '@prisma/client';
import { generateSlots, ruleError, type SlotRule } from './slots';

const rule = (overrides: Partial<SlotRule> = {}): SlotRule => ({
  id: 'r1',
  mode: ConsultMode.CHAT,
  chamberId: null,
  dayOfWeek: 1, // Monday
  startTime: '10:00',
  endTime: '11:00',
  slotMinutes: 20,
  timezone: 'Asia/Dhaka',
  ...overrides,
});

// 2026-12-07 is a Monday.
const monday = '2026-12-07';
const longAgo = new Date('2026-01-01T00:00:00Z');

describe('generateSlots', () => {
  it('splits a window into slots in the rule timezone', () => {
    const slots = generateSlots([rule()], [], new Set(), monday, 1, longAgo);
    expect(slots.map((slot) => slot.localTime)).toEqual(['10:00', '10:20', '10:40']);
    // 10:00 in Dhaka (UTC+6) is 04:00 UTC.
    expect(slots[0].startsAt.toISOString()).toBe('2026-12-07T04:00:00.000Z');
    expect(slots[0].endsAt.toISOString()).toBe('2026-12-07T04:20:00.000Z');
  });

  it('only uses the rule weekday', () => {
    expect(generateSlots([rule({ dayOfWeek: 2 })], [], new Set(), monday, 1, longAgo)).toHaveLength(
      0,
    );
    expect(generateSlots([rule({ dayOfWeek: 2 })], [], new Set(), monday, 7, longAgo)).toHaveLength(
      3,
    );
  });

  it('skips taken slots, leave days and past times', () => {
    const taken = new Set([new Date('2026-12-07T04:20:00.000Z').getTime()]);
    expect(
      generateSlots([rule()], [], taken, monday, 1, longAgo).map((slot) => slot.localTime),
    ).toEqual(['10:00', '10:40']);
    expect(
      generateSlots(
        [rule()],
        [{ startDate: monday, endDate: monday }],
        new Set(),
        monday,
        1,
        longAgo,
      ),
    ).toHaveLength(0);
    const earliest = new Date('2026-12-07T04:30:00.000Z');
    expect(
      generateSlots([rule()], [], new Set(), monday, 1, earliest).map((slot) => slot.localTime),
    ).toEqual(['10:40']);
  });

  it('deduplicates overlapping rules', () => {
    const slots = generateSlots(
      [rule(), rule({ id: 'r2', startTime: '10:20' })],
      [],
      new Set(),
      monday,
      1,
      longAgo,
    );
    expect(slots).toHaveLength(3);
  });
});

describe('ruleError', () => {
  it('rejects inverted and too-short windows', () => {
    expect(ruleError({ startTime: '11:00', endTime: '10:00', slotMinutes: 20 })).not.toBeNull();
    expect(ruleError({ startTime: '10:00', endTime: '10:10', slotMinutes: 20 })).not.toBeNull();
    expect(ruleError({ startTime: '10:00', endTime: '12:00', slotMinutes: 20 })).toBeNull();
  });
});
