import { quietHoursEnd } from './quiet-hours';

describe('quietHoursEnd', () => {
  const zone = 'Asia/Dhaka'; // UTC+6

  it('returns null without quiet hours', () => {
    expect(quietHoursEnd(new Date('2026-12-06T18:00:00Z'), zone, null, null)).toBeNull();
  });

  it('detects a window that wraps midnight and returns the next morning end', () => {
    // 23:30 local
    const end = quietHoursEnd(new Date('2026-12-06T17:30:00Z'), zone, '22:00', '07:00');
    expect(end?.toISOString()).toBe('2026-12-07T01:00:00.000Z');
  });

  it('detects the early-morning part of a wrapping window', () => {
    // 05:00 local
    const end = quietHoursEnd(new Date('2026-12-06T23:00:00Z'), zone, '22:00', '07:00');
    expect(end?.toISOString()).toBe('2026-12-07T01:00:00.000Z');
  });

  it('is outside the window during the day', () => {
    expect(quietHoursEnd(new Date('2026-12-06T06:00:00Z'), zone, '22:00', '07:00')).toBeNull();
  });

  it('handles same-day windows', () => {
    // 13:30 local inside 13:00-15:00
    const end = quietHoursEnd(new Date('2026-12-06T07:30:00Z'), zone, '13:00', '15:00');
    expect(end?.toISOString()).toBe('2026-12-06T09:00:00.000Z');
  });
});
