import {
  type DatabaseOptionColor,
  type DatabaseProperty,
  type DatabaseRow,
  type DatabaseRowPropertyValue,
  type DatabaseView,
  parseDatePropertyConfig,
} from '@exocortex/contracts';

/**
 * One row as the calendar sees it: the span it occupies, independent of which
 * mode is drawing it. Every mode starts from this list.
 */
export interface CalendarEntry {
  row: DatabaseRow;
  start: string;
  /** `null` for a row with no stated end. Modes with a time axis give it a default length. */
  end: string | null;
  allDay: boolean;
  /**
   * The option colour of the view's colour column (issue #408), or `null`
   * for the neutral look: no colour column, an empty cell, or several values.
   */
  color: DatabaseOptionColor | null;
}

export function pad(part: number): string {
  return String(part).padStart(2, '0');
}

/** The local calendar day of a `Date`, as `YYYY-MM-DD`. Never `toISOString`, which is UTC. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Which grid cell an instant belongs in.
 *
 * The two cases are not interchangeable. An all-day value is a *floating*
 * calendar date stored as UTC midnight, so it is read straight off the ISO
 * string: converting it into the viewer's zone would push every birthday a day
 * back for anyone west of Greenwich. A timed value is a real instant, so it
 * belongs in the day the viewer sees it in, which for a 00:30 Berlin
 * appointment is *not* its UTC day.
 */
export function dayKeyOf(iso: string, allDay: boolean): string {
  if (allDay) return iso.slice(0, 10);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return dayKey(date);
}

/**
 * Upper bound on how many cells one row may occupy. A span longer than a year
 * is a data error rather than an appointment, and without the cap a single bad
 * row would allocate an entry per day for as long as it lasts.
 */
const MAX_SPANNED_DAYS = 366;

/**
 * Reads either DATE response shape; null for anything the calendar cannot plot.
 *
 * `includeTime: false` is a column of whole days (issue #408): its values are
 * written as UTC midnight of the day, and reading one as a timed value would
 * put a due date at 01:00 in Berlin and on the previous day west of
 * Greenwich. So such a column is all-day whatever shape the value arrives in.
 */
export function readCalendarDate(
  value: DatabaseRowPropertyValue['value'] | undefined,
  includeTime = true,
): { start: string; end: string | null; allDay: boolean } | null {
  if (typeof value === 'string') return { start: value, end: null, allDay: !includeTime };
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && 'start' in value) {
    return { start: value.start, end: value.end, allDay: value.allDay || !includeTime };
  }
  return null;
}

/**
 * The view's colour column (issue #408), or null when it names none, names a
 * column that is gone, or one that stopped being a choice. A stale id is
 * read as "no colour" rather than as an error, so the calendar keeps drawing
 * even before the server has cleared it.
 */
export function calendarColorProperty(
  view: DatabaseView,
  properties: readonly DatabaseProperty[],
): DatabaseProperty | null {
  const id = view.config.colorPropertyId;
  if (id === null || id === undefined) return null;
  const property = properties.find((entry) => entry.id === id);
  if (property === undefined) return null;
  return isCalendarColorType(property.type) ? property : null;
}

/** The column types whose option colours can fill a calendar entry. */
export function isCalendarColorType(type: DatabaseProperty['type']): boolean {
  return type === 'SELECT' || type === 'MULTI_SELECT';
}

/**
 * The colour a row takes from the view's colour column (issue #408): the
 * colour of the one option it has chosen. An empty cell, an option that is
 * gone, and several chosen options all answer `null`, the neutral look,
 * because picking one of several would say something the row does not.
 */
export function entryColor(
  row: DatabaseRow,
  colorProperty: DatabaseProperty | null | undefined,
): DatabaseOptionColor | null {
  if (colorProperty === null || colorProperty === undefined) return null;
  if (!isCalendarColorType(colorProperty.type)) return null;
  const value = row.values.find((entry) => entry.propertyId === colorProperty.id)?.value;
  const chosen = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  if (chosen.length !== 1) return null;
  return colorProperty.options.find((option) => option.id === chosen[0])?.color ?? null;
}

/**
 * Every day key a value covers. `end` is exclusive, so a span ending at
 * midnight does not bleed into the next cell: the last covered day is the one
 * containing `end - 1ms`.
 */
export function coveredDayKeys(start: string, end: string | null, allDay: boolean): string[] {
  const startKey = dayKeyOf(start, allDay);
  if (end === null) return [startKey];

  const startDate = new Date(start);
  const endDate = new Date(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return [startKey];
  if (endDate.getTime() <= startDate.getTime()) return [startKey];

  const lastKey = dayKeyOf(new Date(endDate.getTime() - 1).toISOString(), allDay);
  const keys: string[] = [];
  const cursor = new Date(startDate);
  while (keys.length < MAX_SPANNED_DAYS) {
    const key = dayKeyOf(cursor.toISOString(), allDay);
    // Stepping 24h can land on the same local date across a DST change, so a
    // repeat is skipped rather than producing the row twice in one cell.
    if (keys[keys.length - 1] !== key) keys.push(key);
    if (key === lastKey) break;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

/**
 * Rows that carry a readable value on the date column, in the order they
 * arrived, each with the colour its colour column gives it.
 */
export function toCalendarEntries(
  rows: readonly DatabaseRow[],
  dateProperty: Pick<DatabaseProperty, 'id' | 'config'>,
  colorProperty?: DatabaseProperty | null,
): CalendarEntry[] {
  const { includeTime } = parseDatePropertyConfig(dateProperty.config);
  const entries: CalendarEntry[] = [];
  for (const row of rows) {
    const span = readCalendarDate(
      row.values.find((e) => e.propertyId === dateProperty.id)?.value,
      includeTime,
    );
    if (span === null) continue;
    entries.push({
      row,
      start: span.start,
      end: span.end,
      allDay: span.allDay,
      color: entryColor(row, colorProperty),
    });
  }
  return entries;
}

const collators = new Map<string, Intl.Collator>();

/** Titles in the reader's alphabetical order, one collator per locale. */
export function compareTitles(locale: string, left: string, right: string): number {
  let collator = collators.get(locale);
  if (collator === undefined) {
    collator = new Intl.Collator(locale);
    collators.set(locale, collator);
  }
  return collator.compare(left, right);
}

/**
 * Chronological, all-day first: the order a single day is read in. The start
 * is an ISO timestamp and compares by code unit; only a tie falls back to the
 * title, which is read alphabetically in `locale`.
 */
export function compareEntries(locale: string, left: CalendarEntry, right: CalendarEntry): number {
  if (left.allDay !== right.allDay) return left.allDay ? -1 : 1;
  if (left.start !== right.start) return left.start < right.start ? -1 : 1;
  return compareTitles(locale, left.row.document.title, right.row.document.title);
}

/**
 * Entries keyed by every day they touch. A span occupies every day it covers,
 * not only the day it starts on: a three-day trip that appears in one cell
 * reads as a one-day trip.
 */
export function groupEntriesByDay(
  entries: readonly CalendarEntry[],
  locale: string,
): Map<string, CalendarEntry[]> {
  const byDay = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    for (const key of coveredDayKeys(entry.start, entry.end, entry.allDay)) {
      const list = byDay.get(key);
      if (list === undefined) byDay.set(key, [entry]);
      else list.push(entry);
    }
  }
  for (const list of byDay.values())
    list.sort((left, right) => compareEntries(locale, left, right));
  return byDay;
}
