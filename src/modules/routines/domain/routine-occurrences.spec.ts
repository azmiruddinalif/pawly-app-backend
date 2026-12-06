import { RoutineFrequency } from '@prisma/client';
import {
  describeSchedule,
  isOccurrence,
  occurrencesBetween,
  occurrencesOn,
  type RoutineScheduleRule,
} from './routine-occurrences';

const daily: RoutineScheduleRule = {
  frequency: RoutineFrequency.DAILY,
  daysOfWeek: [],
  times: ['18:00', '08:00'],
  timezone: 'Asia/Dhaka', // UTC+6, no DST
  startDate: '2026-12-01',
  endDate: '2026-12-31',
};

describe('routine occurrences', () => {
  it('converts local times to UTC instants, sorted', () => {
    expect(occurrencesOn(daily, '2026-12-06').map((d) => d.toISOString())).toEqual([
      '2026-12-06T02:00:00.000Z',
      '2026-12-06T12:00:00.000Z',
    ]);
  });

  it('respects the start and end dates', () => {
    expect(occurrencesOn(daily, '2026-11-30')).toEqual([]);
    expect(occurrencesOn(daily, '2027-01-01')).toEqual([]);
  });

  it('only schedules ONCE routines on the start date', () => {
    const once = { ...daily, frequency: RoutineFrequency.ONCE, endDate: null };
    expect(occurrencesOn(once, '2026-12-01')).toHaveLength(2);
    expect(occurrencesOn(once, '2026-12-02')).toEqual([]);
  });

  it('only schedules WEEKLY routines on the chosen weekdays', () => {
    const weekly = { ...daily, frequency: RoutineFrequency.WEEKLY, daysOfWeek: [1, 3] };
    expect(occurrencesOn(weekly, '2026-12-07')).toHaveLength(2); // Monday
    expect(occurrencesOn(weekly, '2026-12-08')).toEqual([]); // Tuesday
  });

  it('handles DST transitions in the routine timezone', () => {
    const newYork = {
      ...daily,
      timezone: 'America/New_York',
      startDate: '2026-03-01',
      endDate: null,
      times: ['02:30'],
    };
    // 02:30 does not exist on 2026-03-08 in New York; it is shifted forward rather than dropped.
    expect(occurrencesOn(newYork, '2026-03-08')).toHaveLength(1);
    expect(occurrencesOn(newYork, '2026-03-09')[0].toISOString()).toBe('2026-03-09T06:30:00.000Z');
  });

  it('finds occurrences in a UTC window that crosses the routine-local midnight', () => {
    const found = occurrencesBetween(
      daily,
      new Date('2026-12-06T00:00:00.000Z'),
      new Date('2026-12-07T00:00:00.000Z'),
    );
    expect(found.map((d) => d.toISOString())).toEqual([
      '2026-12-06T02:00:00.000Z',
      '2026-12-06T12:00:00.000Z',
    ]);
  });

  it('recognises exact occurrences only', () => {
    expect(isOccurrence(daily, new Date('2026-12-06T02:00:00.000Z'))).toBe(true);
    expect(isOccurrence(daily, new Date('2026-12-06T02:01:00.000Z'))).toBe(false);
  });

  it('describes the schedule', () => {
    expect(describeSchedule(daily)).toBe('Every day at 08:00, 18:00');
    expect(
      describeSchedule({ ...daily, frequency: RoutineFrequency.WEEKLY, daysOfWeek: [3, 1] }),
    ).toBe('Every Mon, Wed at 08:00, 18:00');
  });
});
