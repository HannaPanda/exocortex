import { instantAtLocalTime, localTimeParts } from '@exocortex/contracts';

/**
 * Wall-clock arithmetic in the zone the reader reads times in (issue #328).
 *
 * The browser's `Date` only knows the device's zone, and the account may
 * have chosen another. Code that asks a `Date` for its day or hour
 * (`getDate`, `getHours`, `new Date(y, m, d)`) works on a *shifted* date
 * instead: the instant whose device-local wall clock shows what a clock in
 * `timeZone` shows at the real instant. `fromWallClock` takes such a date
 * back to the real instant, for anything that is sent or stored.
 *
 * A zone that is the device's own is the identity both ways, which is the
 * common case and the behaviour before the account could choose.
 */

function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function isDeviceZone(timeZone: string | null | undefined): timeZone is null | undefined {
  return timeZone === null || timeZone === undefined || timeZone === deviceZone();
}

/** The date whose device-local getters read the wall clock in `timeZone`. */
export function toWallClock(instant: Date, timeZone: string | null | undefined): Date {
  if (isDeviceZone(timeZone) || Number.isNaN(instant.getTime())) return instant;
  const parts = localTimeParts(instant, timeZone);
  return new Date(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    instant.getUTCSeconds(),
    instant.getUTCMilliseconds(),
  );
}

/** The real instant behind a date shifted by `toWallClock`. */
export function fromWallClock(shifted: Date, timeZone: string | null | undefined): Date {
  if (isDeviceZone(timeZone) || Number.isNaN(shifted.getTime())) return shifted;
  const instant = instantAtLocalTime(
    {
      year: shifted.getFullYear(),
      month: shifted.getMonth() + 1,
      day: shifted.getDate(),
      hour: shifted.getHours(),
      minute: shifted.getMinutes(),
    },
    timeZone,
  );
  return new Date(instant.getTime() + shifted.getSeconds() * 1000 + shifted.getMilliseconds());
}

/** `toWallClock` over an ISO instant, answered as an ISO string again. */
export function isoToWallClock(iso: string, timeZone: string | null | undefined): string {
  if (isDeviceZone(timeZone)) return iso;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : toWallClock(date, timeZone).toISOString();
}

/** The calendar day an instant falls on in `timeZone`, as `YYYY-M-D`, unpadded. */
export function wallClockDayKey(instant: Date, timeZone: string | null | undefined): string {
  const date = toWallClock(instant, timeZone);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}
