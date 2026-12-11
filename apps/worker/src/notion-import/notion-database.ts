/**
 * A Notion database as its CSV says it is (issue #390, stage 2).
 *
 * Notion exports a database as `Title <id>.csv` (the current view) and
 * `Title <id>_all.csv` (every row): a header line, then one line per row,
 * the first column always the row's title. The CSV carries no types, so a
 * column's type is read from its values, and only where the values leave no
 * doubt: every non-empty cell a number, a date, `Yes`/`No` or a web address.
 * A column of short, repeating values becomes a select; one whose cells list
 * repeating values separated by `, ` a multi-select. Everything else, people,
 * rollups and formulas included, stays text, because a wrong type would
 * lose what a cell said. A relation (every cell a list of `Title (path)`
 * naming pages of the export) is recognised since stage 3, and becomes a
 * relation once both databases exist.
 *
 * Every row also has its own page, `Row <id>.md`, which opens with `# Row`
 * and the row's values as `Name: value` lines. The values come from the CSV;
 * those lines are taken off the page so they do not stand there twice.
 *
 * Pure functions only: reading the archive and writing through the API is
 * the processor's.
 */

export type NotionColumnType =
  'TEXT' | 'NUMBER' | 'DATE' | 'SELECT' | 'MULTI_SELECT' | 'CHECKBOX' | 'URL' | 'RELATION';

export interface NotionColumn {
  /** Position in the CSV line. */
  index: number;
  /** The header, trimmed, unique within the table, at most 100 characters. */
  name: string;
  type: NotionColumnType;
  /** SELECT and MULTI_SELECT: the labels in the order they first appear. */
  options: string[];
  /** DATE: whether any value carries a time of day. */
  includeTime: boolean;
  /** DATE: whether any value is a span (`start → end`). */
  isRange: boolean;
  /**
   * TEXT made from a relation whose database is not imported: a cell keeps
   * the titles it names and loses the paths behind them.
   */
  fromReferences?: boolean;
}

export interface NotionTableRow {
  title: string;
  /** The cells by column index, the title cell included. */
  cells: string[];
}

export interface NotionTable {
  /** The title column's header (`Name` in a new Notion database). */
  titleName: string;
  /** Every column except the title. */
  columns: NotionColumn[];
  rows: NotionTableRow[];
  /** RELATION columns by CSV index: the database entry each points at (stage 3). */
  relationTargets?: Map<number, string>;
}

/** A value as the row-values route takes it. */
export type NotionCellValue =
  string | number | boolean | string[] | { start: string; end: string | null; allDay: boolean };

const MAX_NAME = 100;
const MAX_OPTION_LABEL = 100;
/** A column with more distinct values than a column may start with is not a choice. */
const MAX_OPTIONS = 100;

/** RFC 4180: quoted fields, doubled quotes, line breaks inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^﻿/, '');
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && field === '') quoted = true;
    else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  // A blank line is no row.
  return records.filter((line) => !(line.length === 1 && line[0] === ''));
}

/** The table a Notion CSV describes, with a type for every column but the title. */
export function readNotionTable(text: string): NotionTable {
  const [header = [], ...lines] = parseCsv(text);
  const width = Math.max(header.length, ...lines.map((line) => line.length), 1);
  const names = uniqueNames(Array.from({ length: width }, (_, index) => header[index] ?? ''));
  const rows = lines.map((line) => {
    const cells = Array.from({ length: width }, (_, index) => (line[index] ?? '').trim());
    return { title: cells[0] ?? '', cells };
  });
  const columns: NotionColumn[] = [];
  for (let index = 1; index < width; index += 1) {
    columns.push({
      index,
      name: names[index] ?? `#${index + 1}`,
      ...inferColumnType(rows.map((row) => row.cells[index] ?? '')),
    });
  }
  return { titleName: names[0] ?? 'Name', columns, rows };
}

function uniqueNames(headers: readonly string[]): string[] {
  const seen = new Set<string>();
  return headers.map((header, index) => {
    const base = header.trim().slice(0, MAX_NAME) || `#${index + 1}`;
    let name = base;
    for (let suffix = 2; seen.has(name.toLowerCase()); suffix += 1) {
      const tail = ` (${suffix})`;
      name = `${base.slice(0, MAX_NAME - tail.length)}${tail}`;
    }
    seen.add(name.toLowerCase());
    return name;
  });
}

const NUMBER = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
const WEB_ADDRESS = /^https?:\/\/\S+$/i;
/** A relation or a link to a page of the export: `Title (Title%20abc.md)`. */
const EXPORT_REFERENCE = /\.(?:md|csv)\)|%20/i;

export interface NotionReference {
  title: string;
  /** The path or address behind the title, as Notion wrote it. */
  target: string;
  /** The 32 hexadecimal digits of the page it names, when the target carries them. */
  notionId: string | null;
}

const REFERENCE_ITEM = /(.+?) \(([^()]*)\)(?:, |$)/y;
const NOTION_ID_IN_TARGET = /([0-9a-f]{32})(?![0-9a-f])/gi;

function isPageTarget(target: string): boolean {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // Left as it is.
  }
  return /\.md$/i.test(decoded.replace(/[?#].*$/, '')) || /notion\.so\//i.test(target);
}

/**
 * A relation cell, `Alpha (Projekte%20abc/Alpha%20def.md), Beta (…)`, as the
 * pages it names; `null` when the cell is not entirely such a list.
 */
export function parseReferences(value: string): NotionReference[] | null {
  const references: NotionReference[] = [];
  REFERENCE_ITEM.lastIndex = 0;
  while (REFERENCE_ITEM.lastIndex < value.length) {
    const match = REFERENCE_ITEM.exec(value);
    if (match === null) return null;
    const title = (match[1] ?? '').trim();
    const target = match[2] ?? '';
    if (title === '' || !isPageTarget(target)) return null;
    const ids = [...target.matchAll(NOTION_ID_IN_TARGET)].map((id) => (id[1] ?? '').toLowerCase());
    references.push({ title, target, notionId: ids.at(-1) ?? null });
  }
  return references.length === 0 ? null : references;
}

/** What a column's values say about its type; ambiguous is text. */
export function inferColumnType(
  cells: readonly string[],
): Pick<NotionColumn, 'type' | 'options' | 'includeTime' | 'isRange'> {
  const text = { type: 'TEXT' as const, options: [], includeTime: false, isRange: false };
  const values = cells.map((cell) => cell.trim()).filter((cell) => cell !== '');
  if (values.length === 0) return text;
  if (values.every((value) => value === 'Yes' || value === 'No')) {
    return { ...text, type: 'CHECKBOX' };
  }
  if (values.every((value) => NUMBER.test(value))) return { ...text, type: 'NUMBER' };
  const dates = values.map(parseNotionDate);
  if (dates.every((date) => date !== null)) {
    return {
      ...text,
      type: 'DATE',
      includeTime: dates.some((date) => date?.hasTime === true),
      isRange: dates.some((date) => date?.end !== null),
    };
  }
  if (values.every((value) => WEB_ADDRESS.test(value))) return { ...text, type: 'URL' };
  if (values.every((value) => parseReferences(value) !== null)) {
    return { ...text, type: 'RELATION' };
  }
  if (values.some((value) => EXPORT_REFERENCE.test(value) || value.includes('\n'))) return text;

  if (values.some((value) => value.includes(', '))) {
    const parts = values.flatMap(splitMultiValue);
    const distinct = [...new Set(parts)];
    if (
      distinct.length <= MAX_OPTIONS &&
      distinct.length < parts.length &&
      distinct.every((part) => part.length <= MAX_OPTION_LABEL)
    ) {
      return { ...text, type: 'MULTI_SELECT', options: distinct };
    }
  }
  const distinct = [...new Set(values)];
  if (
    distinct.length <= MAX_OPTIONS &&
    distinct.length < values.length &&
    distinct.every((value) => value.length <= MAX_OPTION_LABEL)
  ) {
    return { ...text, type: 'SELECT', options: distinct };
  }
  return text;
}

function splitMultiValue(value: string): string[] {
  return value
    .split(', ')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

export interface NotionDate {
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`, without a zone. */
  start: string;
  end: string | null;
  hasTime: boolean;
}

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  januar: 1,
  februar: 2,
  märz: 3,
  mai: 5,
  juni: 6,
  juli: 7,
  oktober: 10,
  dezember: 12,
};

const TIME = String.raw`(?:,?\s+(\d{1,2}):(\d{2})(?:\s*([AP]M))?)?`;
const ISO_DATE = new RegExp(String.raw`^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T\s](\d{2}):(\d{2}))?$`);
/** Notion's own: `December 11, 2026` or `December 11, 2026 3:00 PM`. */
const MONTH_FIRST = new RegExp(String.raw`^([A-Za-z]+)\.?\s+(\d{1,2}),\s+(\d{4})${TIME}$`, 'i');
/** A German interface: `11. Dezember 2026 15:00`. */
const DAY_FIRST = new RegExp(String.raw`^(\d{1,2})\.?\s+([A-Za-zä]+)\.?\s+(\d{4})${TIME}$`, 'i');

const pad = (value: number): string => String(value).padStart(2, '0');

function dayPart(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
}

function timePart(
  hour: string | undefined,
  minute: string | undefined,
  meridiem: string | undefined,
): string | null | undefined {
  if (hour === undefined || minute === undefined) return undefined;
  let hours = Number(hour);
  const minutes = Number(minute);
  if (meridiem !== undefined) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (meridiem.toUpperCase() === 'PM' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59) return null;
  return `${pad(hours)}:${pad(minutes)}`;
}

function parseSingleDate(value: string): { at: string; hasTime: boolean } | null {
  let day: string | null = null;
  let time: string | null | undefined;
  const iso = ISO_DATE.exec(value);
  const monthFirst = iso === null ? MONTH_FIRST.exec(value) : null;
  const dayFirst = iso === null && monthFirst === null ? DAY_FIRST.exec(value) : null;
  if (iso !== null) {
    day = dayPart(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    time = timePart(iso[4], iso[5], undefined);
  } else if (monthFirst !== null) {
    const month = MONTHS[(monthFirst[1] ?? '').toLowerCase()];
    if (month === undefined) return null;
    day = dayPart(Number(monthFirst[3]), month, Number(monthFirst[2]));
    time = timePart(monthFirst[4], monthFirst[5], monthFirst[6]);
  } else if (dayFirst !== null) {
    const month = MONTHS[(dayFirst[2] ?? '').toLowerCase()];
    if (month === undefined) return null;
    day = dayPart(Number(dayFirst[3]), month, Number(dayFirst[1]));
    time = timePart(dayFirst[4], dayFirst[5], dayFirst[6]);
  }
  if (day === null || time === null) return null;
  return time === undefined ? { at: day, hasTime: false } : { at: `${day}T${time}`, hasTime: true };
}

/** A date as Notion writes it, or a span `start → end`; null when it is none. */
export function parseNotionDate(value: string): NotionDate | null {
  const [first = '', second, ...rest] = value.split('→').map((part) => part.trim());
  if (rest.length > 0) return null;
  const start = parseSingleDate(first);
  if (start === null) return null;
  if (second === undefined) return { start: start.at, end: null, hasTime: start.hasTime };
  const end = parseSingleDate(second);
  if (end === null) return null;
  return { start: start.at, end: end.at, hasTime: start.hasTime || end.hasTime };
}

/**
 * One cell as the value its column takes. `undefined` for an empty cell and
 * for a choice the column does not offer, so nothing is written for it.
 */
export function cellValue(
  column: NotionColumn,
  raw: string,
  optionIds: ReadonlyMap<string, string>,
): NotionCellValue | undefined {
  const value = raw.trim();
  if (value === '') return undefined;
  switch (column.type) {
    case 'CHECKBOX':
      return value === 'Yes';
    case 'NUMBER': {
      const number = Number(value.replaceAll(',', ''));
      return Number.isFinite(number) ? number : undefined;
    }
    case 'DATE': {
      const date = parseNotionDate(value);
      if (date === null) return undefined;
      if (!column.isRange) return date.start;
      return { start: date.start, end: date.end, allDay: !column.includeTime };
    }
    case 'SELECT':
      return optionIds.get(value);
    case 'MULTI_SELECT': {
      const ids = splitMultiValue(value).flatMap((label) => {
        const id = optionIds.get(label);
        return id === undefined ? [] : [id];
      });
      return ids.length === 0 ? undefined : [...new Set(ids)];
    }
    case 'RELATION':
      // Rows are ids that exist only once both databases do: the second step's.
      return undefined;
    case 'URL':
      return value;
    case 'TEXT':
      if (column.fromReferences === true) {
        const titles = parseReferences(value)?.map((reference) => reference.title);
        return titles === undefined ? value : titles.join(', ');
      }
      return value;
  }
}

export interface RowPage {
  /** The page's own title: its `# heading`, else its file name. */
  title: string;
  /** The `Name: value` lines under the heading, by name. */
  properties: Map<string, string>;
  /** What is left of the page. */
  body: string;
}

/**
 * A row's page split into its title, the property lines Notion writes under
 * the heading, and its own text. Only lines naming a column of the table
 * count as properties, and only in the first block after the heading.
 */
export function splitRowPage(
  markdown: string,
  fallbackTitle: string,
  columnNames: ReadonlySet<string>,
): RowPage {
  const lines = markdown.split('\n');
  let index = 0;
  while (index < lines.length && (lines[index] ?? '').trim() === '') index += 1;
  let title = fallbackTitle;
  const heading = /^#\s+(.+?)\s*#*\s*$/.exec(lines[index] ?? '');
  if (heading !== null) {
    title = (heading[1] ?? '').trim() || fallbackTitle;
    index += 1;
  }
  let cursor = index;
  while (cursor < lines.length && (lines[cursor] ?? '').trim() === '') cursor += 1;
  const properties = new Map<string, string>();
  while (cursor < lines.length) {
    const match = /^([^:\n]+):(?:\s(.*))?$/.exec(lines[cursor] ?? '');
    const name = match?.[1]?.trim();
    if (match === null || name === undefined || !columnNames.has(name)) break;
    properties.set(name, (match[2] ?? '').trim());
    cursor += 1;
  }
  const rest = properties.size > 0 ? lines.slice(cursor) : lines.slice(index);
  return { title, properties, body: rest.join('\n').trim() };
}

/**
 * Which CSV row each row page is. A page takes the first free row with its
 * title; among several, the one whose values agree with most of the page's
 * property lines. A page with no row of its title gets none, and a row no
 * page took is created on its own.
 */
export function matchRowPages(
  table: NotionTable,
  pages: readonly { key: string; title: string; properties: ReadonlyMap<string, string> }[],
): { rowOf: Map<string, number>; unmatched: number[] } {
  const free = new Map<string, number[]>();
  table.rows.forEach((row, index) => {
    const key = normalizeTitle(row.title);
    free.set(key, [...(free.get(key) ?? []), index]);
  });
  const rowOf = new Map<string, number>();
  for (const page of pages) {
    const candidates = free.get(normalizeTitle(page.title)) ?? [];
    if (candidates.length === 0) continue;
    let best = candidates[0] ?? 0;
    let bestScore = -1;
    for (const candidate of candidates) {
      const cells = table.rows[candidate]?.cells ?? [];
      const score = table.columns.filter(
        (column) => page.properties.get(column.name) === (cells[column.index] ?? ''),
      ).length;
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    rowOf.set(page.key, best);
    free.set(
      normalizeTitle(page.title),
      candidates.filter((candidate) => candidate !== best),
    );
  }
  const taken = new Set(rowOf.values());
  const unmatched = table.rows.map((_, index) => index).filter((index) => !taken.has(index));
  return { rowOf, unmatched };
}

function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase();
}
