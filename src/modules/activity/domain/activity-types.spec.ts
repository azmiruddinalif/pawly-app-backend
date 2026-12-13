import { ActivityType } from '@prisma/client';
import { ACTIVITY_TYPE_META, durationMinutes } from './activity-types';

describe('activity types', () => {
  it('has display metadata for every activity type', () => {
    for (const type of Object.values(ActivityType)) {
      expect(ACTIVITY_TYPE_META[type]).toMatchObject({
        label: expect.any(String),
        emoji: expect.any(String),
      });
    }
  });

  it('marks sleep, play and walk as timed', () => {
    const timed = Object.entries(ACTIVITY_TYPE_META)
      .filter(([, meta]) => meta.timed)
      .map(([type]) => type);
    expect(timed.sort()).toEqual(['PLAY', 'SLEEP', 'WALK']);
  });
});

describe('durationMinutes', () => {
  const at = new Date('2026-12-10T10:00:00Z');

  it('uses endedAt when present, never negative', () => {
    expect(
      durationMinutes({
        occurredAt: at,
        endedAt: new Date('2026-12-10T10:45:20Z'),
        quantity: null,
        unit: null,
      }),
    ).toBe(45);
    expect(
      durationMinutes({
        occurredAt: at,
        endedAt: new Date('2026-12-10T09:00:00Z'),
        quantity: null,
        unit: null,
      }),
    ).toBe(0);
  });

  it('falls back to a quantity in minutes or hours', () => {
    expect(durationMinutes({ occurredAt: at, endedAt: null, quantity: 30, unit: 'min' })).toBe(30);
    expect(durationMinutes({ occurredAt: at, endedAt: null, quantity: 1.5, unit: 'h' })).toBe(90);
  });

  it('returns null when there is no duration', () => {
    expect(durationMinutes({ occurredAt: at, endedAt: null, quantity: 200, unit: 'g' })).toBeNull();
    expect(
      durationMinutes({ occurredAt: at, endedAt: null, quantity: null, unit: 'min' }),
    ).toBeNull();
  });
});
