import { createHash } from 'node:crypto';

import { canonicalJson } from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';

/**
 * A person's mark that one piece of stored foreign text is safe for their
 * own runs (issue #430, ADR-096 addendum), and the fingerprint that binds the
 * mark to the content.
 *
 * The fingerprint covers exactly what a run reads of the subject:
 *
 * - a file: the row and its stored object (`id`, `storageKey`, which no
 *   upload ever reuses, so it stands for the bytes a model that sees gets as
 *   pixels), the effective text (`correctedText ?? extractedText`) and the
 *   picture's description;
 * - an appointment: the row's title and every value it holds;
 * - an AI value: the row, the column, the batch that wrote it and the value.
 *
 * A new extraction, a correction, a new description, a new version of the
 * appointment (its sync writes new values) or a new value all change it, and
 * a mark whose fingerprint no longer matches counts for nothing. Nobody has
 * to delete it: the next read simply finds it stale.
 *
 * A file's text can be five million characters, so the text and the
 * description go in as digests (`contentDigest`), which PostgreSQL computes
 * for the list without handing the text over (`fileDigestColumns`). The
 * composition is one function either way, so both sides agree by
 * construction; an integration test holds the two digest implementations to
 * each other.
 */

const FINGERPRINT_DOMAIN = 'exocortex.foreign-mark';
const FINGERPRINT_VERSION = 1;

/** What stands for a missing text in a digest. */
const NO_TEXT = '-';

/** SHA-256 (hex) of a text's UTF-8 bytes; `-` for no text. */
export function contentDigest(text: string | null): string {
  return text === null ? NO_TEXT : createHash('sha256').update(text, 'utf8').digest('hex');
}

function fingerprintOf(parts: readonly unknown[]): string {
  return createHash('sha256')
    .update(canonicalJson([FINGERPRINT_DOMAIN, FINGERPRINT_VERSION, ...parts]), 'utf8')
    .digest('hex');
}

/** What a run reads of a file, as digests. */
export interface FileContent {
  id: string;
  storageKey: string;
  /** `contentDigest(correctedText ?? extractedText)`. */
  textDigest: string;
  /** `contentDigest(imageDescription)`. */
  descriptionDigest: string;
}

export function fileFingerprint(file: FileContent): string {
  return fingerprintOf(['file', file.id, file.storageKey, file.textDigest, file.descriptionDigest]);
}

/** One stored value as a fingerprint reads it: every column, normalised to JSON. */
export interface StoredValue {
  propertyId: string;
  textValue: string | null;
  numberValue: string | null;
  boolValue: boolean | null;
  dateValue: string | null;
  dateEndValue: string | null;
  dateAllDay: boolean | null;
  jsonValue: unknown;
}

function valueTuple(value: StoredValue): unknown[] {
  return [
    value.propertyId,
    value.textValue,
    value.numberValue,
    value.boolValue,
    value.dateValue,
    value.dateEndValue,
    value.dateAllDay,
    value.jsonValue ?? null,
  ];
}

/** The fingerprint of an appointment: its title and all its values, in column order of ids. */
export function appointmentFingerprint(row: {
  rowId: string;
  title: string;
  values: readonly StoredValue[];
}): string {
  const values = [...row.values]
    .sort((a, b) => (a.propertyId < b.propertyId ? -1 : a.propertyId > b.propertyId ? 1 : 0))
    .map(valueTuple);
  return fingerprintOf(['appointment', row.rowId, row.title, values]);
}

/** The fingerprint of one value an AI fill wrote. */
export function aiCellFingerprint(cell: {
  rowId: string;
  propertyId: string;
  aiRunId: string;
  value: StoredValue;
}): string {
  return fingerprintOf([
    'ai_cell',
    cell.rowId,
    cell.propertyId,
    cell.aiRunId,
    valueTuple(cell.value),
  ]);
}

/** A stored row of `document_property_value` as `StoredValue`. */
export function storedValueOf(row: {
  propertyId: string;
  textValue: string | null;
  numberValue: Prisma.Decimal | null;
  boolValue: boolean | null;
  dateValue: Date | null;
  dateEndValue: Date | null;
  dateAllDay: boolean | null;
  jsonValue: Prisma.JsonValue | null;
}): StoredValue {
  return {
    propertyId: row.propertyId,
    textValue: row.textValue,
    numberValue: row.numberValue === null ? null : row.numberValue.toString(),
    boolValue: row.boolValue,
    dateValue: row.dateValue?.toISOString() ?? null,
    dateEndValue: row.dateEndValue?.toISOString() ?? null,
    dateAllDay: row.dateAllDay,
    jsonValue: row.jsonValue,
  };
}

const VALUE_SELECT = {
  documentId: true,
  propertyId: true,
  textValue: true,
  numberValue: true,
  boolValue: true,
  dateValue: true,
  dateEndValue: true,
  dateAllDay: true,
  jsonValue: true,
  aiRunId: true,
} as const;

/** The key of an AI value: its row and its column. */
export function aiCellKey(rowId: string, propertyId: string): string {
  return `${rowId}:${propertyId}`;
}

/**
 * The digest columns of a file, computed by PostgreSQL. Must agree with
 * `contentDigest`: `convert_to(…, 'UTF8')` is the text's UTF-8 bytes.
 */
export function fileDigestColumns(alias: string): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  return Prisma.sql`
    CASE WHEN COALESCE(${a}."correctedText", ${a}."extractedText") IS NULL THEN ${NO_TEXT}
      ELSE encode(sha256(convert_to(COALESCE(${a}."correctedText", ${a}."extractedText"), 'UTF8')), 'hex')
    END AS "textDigest",
    CASE WHEN ${a}."imageDescription" IS NULL THEN ${NO_TEXT}
      ELSE encode(sha256(convert_to(${a}."imageDescription", 'UTF8')), 'hex')
    END AS "descriptionDigest"`;
}

/** The fingerprints of these files as they are now; a file that is gone is left out. */
export async function currentFileFingerprints(
  prisma: PrismaClient,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.$queryRaw<FileContent[]>(Prisma.sql`
    SELECT "id", "storageKey", ${fileDigestColumns('attachment')}
    FROM "attachment"
    WHERE "id" = ANY(${[...new Set(ids)]}::text[]) AND "deletedAt" IS NULL
  `);
  return new Map(rows.map((row) => [row.id, fileFingerprint(row)]));
}

/** The fingerprints of these appointments (rows) as they are now. */
export async function currentAppointmentFingerprints(
  prisma: PrismaClient,
  rowIds: readonly string[],
): Promise<Map<string, string>> {
  if (rowIds.length === 0) return new Map();
  const unique = [...new Set(rowIds)];
  const [rows, values] = await Promise.all([
    prisma.document.findMany({ where: { id: { in: unique } }, select: { id: true, title: true } }),
    prisma.documentPropertyValue.findMany({
      where: { documentId: { in: unique } },
      select: VALUE_SELECT,
    }),
  ]);
  const valuesOf = new Map<string, StoredValue[]>();
  for (const value of values) {
    valuesOf.set(value.documentId, [
      ...(valuesOf.get(value.documentId) ?? []),
      storedValueOf(value),
    ]);
  }
  return new Map(
    rows.map((row) => [
      row.id,
      appointmentFingerprint({
        rowId: row.id,
        title: row.title,
        values: valuesOf.get(row.id) ?? [],
      }),
    ]),
  );
}

/**
 * The fingerprints of these AI values as they are now, by `aiCellKey`. A
 * value no AI fill marks any more (somebody wrote it since) is left out: it
 * is this deployment's own text again and needs no mark.
 */
export async function currentAiCellFingerprints(
  prisma: PrismaClient,
  cells: readonly { rowId: string; propertyId: string }[],
): Promise<Map<string, string>> {
  if (cells.length === 0) return new Map();
  const wanted = new Set(cells.map((cell) => aiCellKey(cell.rowId, cell.propertyId)));
  const values = await prisma.documentPropertyValue.findMany({
    where: {
      documentId: { in: [...new Set(cells.map((cell) => cell.rowId))] },
      propertyId: { in: [...new Set(cells.map((cell) => cell.propertyId))] },
      aiRunId: { not: null },
    },
    select: VALUE_SELECT,
  });
  const out = new Map<string, string>();
  for (const value of values) {
    const key = aiCellKey(value.documentId, value.propertyId);
    if (!wanted.has(key) || value.aiRunId === null) continue;
    out.set(
      key,
      aiCellFingerprint({
        rowId: value.documentId,
        propertyId: value.propertyId,
        aiRunId: value.aiRunId,
        value: storedValueOf(value),
      }),
    );
  }
  return out;
}

type MarkKind = 'FILE' | 'APPOINTMENT' | 'AI_CELL';

async function marksOf(
  prisma: PrismaClient,
  readerId: string,
  kind: MarkKind,
  subjectIds: readonly string[],
): Promise<{ subjectId: string; propertyId: string; fingerprint: string }[]> {
  if (subjectIds.length === 0) return [];
  return prisma.foreignContentMark.findMany({
    where: { userId: readerId, kind, subjectId: { in: [...new Set(subjectIds)] } },
    select: { subjectId: true, propertyId: true, fingerprint: true },
  });
}

/**
 * The files `readerId` marked as safe whose content is still what they
 * marked. One indexed query when there are no marks, which is the ordinary
 * case; the digests are computed only for the files that carry one.
 */
export async function validFileMarks(
  prisma: PrismaClient,
  readerId: string,
  attachmentIds: readonly string[],
): Promise<Set<string>> {
  const marks = await marksOf(prisma, readerId, 'FILE', attachmentIds);
  if (marks.length === 0) return new Set();
  const current = await currentFileFingerprints(
    prisma,
    marks.map((mark) => mark.subjectId),
  );
  return new Set(
    marks
      .filter((mark) => current.get(mark.subjectId) === mark.fingerprint)
      .map((mark) => mark.subjectId),
  );
}

/** The appointments (rows) `readerId` marked as safe whose content is still what they marked. */
export async function validAppointmentMarks(
  prisma: PrismaClient,
  readerId: string,
  rowIds: readonly string[],
): Promise<Set<string>> {
  const marks = await marksOf(prisma, readerId, 'APPOINTMENT', rowIds);
  if (marks.length === 0) return new Set();
  const current = await currentAppointmentFingerprints(
    prisma,
    marks.map((mark) => mark.subjectId),
  );
  return new Set(
    marks
      .filter((mark) => current.get(mark.subjectId) === mark.fingerprint)
      .map((mark) => mark.subjectId),
  );
}

/** The AI values `readerId` marked as safe that still hold what they marked, by `aiCellKey`. */
export async function validAiCellMarks(
  prisma: PrismaClient,
  readerId: string,
  cells: readonly { rowId: string; propertyId: string }[],
): Promise<Set<string>> {
  const marks = await marksOf(
    prisma,
    readerId,
    'AI_CELL',
    cells.map((cell) => cell.rowId),
  );
  const wanted = new Set(cells.map((cell) => aiCellKey(cell.rowId, cell.propertyId)));
  const relevant = marks.filter((mark) => wanted.has(aiCellKey(mark.subjectId, mark.propertyId)));
  if (relevant.length === 0) return new Set();
  const current = await currentAiCellFingerprints(
    prisma,
    relevant.map((mark) => ({ rowId: mark.subjectId, propertyId: mark.propertyId })),
  );
  return new Set(
    relevant
      .map((mark) => ({
        key: aiCellKey(mark.subjectId, mark.propertyId),
        fingerprint: mark.fingerprint,
      }))
      .filter((mark) => current.get(mark.key) === mark.fingerprint)
      .map((mark) => mark.key),
  );
}
