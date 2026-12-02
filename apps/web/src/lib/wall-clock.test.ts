import { describe, expect, it } from 'vitest';

import { fromWallClock, isoToWallClock, toWallClock, wallClockDayKey } from './wall-clock';

const instant = new Date('2026-12-02T20:30:15.250Z');

describe('wall clock in the reader zone (issue #328)', () => {
  it('reads the day and hour a clock in the chosen zone shows', () => {
    const tokyo = toWallClock(instant, 'Pacific/Kiritimati');
    // UTC+14: 20:30 UTC on the 2nd is 10:30 on the 3rd.
    expect([tokyo.getDate(), tokyo.getHours(), tokyo.getMinutes(), tokyo.getSeconds()]).toEqual([
      3, 10, 30, 15,
    ]);
    expect(wallClockDayKey(instant, 'Pacific/Kiritimati')).toBe('2026-12-3');
    expect(wallClockDayKey(instant, 'Pacific/Pago_Pago')).toBe('2026-12-2');
  });

  it('takes a shifted date back to the real instant', () => {
    for (const zone of ['Pacific/Kiritimati', 'America/New_York', 'Europe/Berlin', 'UTC']) {
      expect(fromWallClock(toWallClock(instant, zone), zone).toISOString()).toBe(
        instant.toISOString(),
      );
    }
  });

  it('is the identity without a chosen zone', () => {
    expect(toWallClock(instant, null)).toBe(instant);
    expect(fromWallClock(instant, undefined)).toBe(instant);
    expect(isoToWallClock('not a date', 'Asia/Tokyo')).toBe('not a date');
  });
});
