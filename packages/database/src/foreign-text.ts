import {
  combineForeignText,
  type ForeignText,
  parseForeignOrigins,
  parseRelationConfig,
  parseRollupConfig,
  type UntrustedOrigin,
} from '@exocortex/contracts';

import { Prisma, type PrismaClient } from './client';
import { aiCellKey, validAiCellMarks, validAppointmentMarks } from './foreign-marks';

/**
 * Whether the values of a database's rows hold text that reached this
 * deployment from outside, for one reader (issue #425, ADR-030).
 *
 * Two kinds of stored text are foreign although they sit in ordinary columns:
 *
 * - every row of a database marked with `Document.foreignOrigin`, which a
 *   calendar mirror is (ADR-109): an appointment's description and place are
 *   whatever its organizer wrote;
 * - a rollup over such a database, which shows its values in another one
 *   (ADR-041);
 * - a value an AI fill wrote while it still carries the batch's mark
 *   (`aiRunId`, ADR-099), when the model read foreign text for that cell
 *   (`DatabaseAiFillCell.materialOrigin`). It is trusted only by the person
 *   who started the batch, and only when everything the model read was their
 *   own screened upload (ADR-096); a mark without its cell counts as a file.
 *
 * Asked by the API for a row and a query, and by the worker for a database's
 * description in a prompt, so all three readers decide alike. A row's title is
 * a name, like a file's or a clipped page's, and is not judged here.
 *
 * A reader's mark on a single appointment or AI value (issue #430) makes that
 * one trusted for them while its content is what they marked: fenced still,
 * but no longer closing writing. A mirror's rows are trusted only when every
 * row the answer shows carries such a mark, so the database alone (no rows)
 * and a rollup over it stay foreign; there is no mark for a whole calendar.
 */
export async function rowsForeignText(
  prisma: PrismaClient,
  input: {
    collectionId: string;
    /** The rows the answer shows. Empty asks about the database alone. */
    rowIds: readonly string[];
    readerId: string;
  },
): Promise<ForeignText> {
  const collection = await prisma.document.findUnique({
    where: { id: input.collectionId },
    select: { foreignOrigin: true },
  });
  const marked = collectionOrigin(collection?.foreignOrigin ?? null);
  let appointments: ForeignText = null;
  if (marked !== null) {
    if (input.rowIds.length === 0) return { origin: marked, trusted: false };
    const safe = await validAppointmentMarks(prisma, input.readerId, input.rowIds);
    if (input.rowIds.some((rowId) => !safe.has(rowId))) return { origin: marked, trusted: false };
    appointments = { origin: marked, trusted: true };
  }
  const rolledUp = await rolledUpOrigin(prisma, input.collectionId);
  if (rolledUp !== null) return { origin: rolledUp, trusted: false };
  if (input.rowIds.length === 0) return null;
  return combineForeignText([
    appointments,
    await aiValuesForeignText(prisma, input.rowIds, input.readerId),
  ]);
}

/** The origin a database's mark names, or null for an unmarked or unknown one. */
export function collectionOrigin(foreignOrigin: string | null): UntrustedOrigin | null {
  return foreignOrigin === null ? null : (parseForeignOrigins(foreignOrigin)[0] ?? null);
}

/**
 * The origin of what a rollup of this database reads out of another, or
 * null (issue #425): a marked database (a calendar mirror), or a column there
 * whose values an AI fill wrote from foreign material. One hop is all there
 * is: a rollup never aggregates another derived column (ADR-041), and a
 * relation stays inside its workspace. A rolled-up AI value counts as foreign
 * whoever reads it, because a rollup does not say whose file it came from.
 */
async function rolledUpOrigin(
  prisma: PrismaClient,
  collectionId: string,
): Promise<UntrustedOrigin | null> {
  const properties = await prisma.databaseProperty.findMany({
    where: { documentId: collectionId, type: { in: ['RELATION', 'ROLLUP'] } },
    select: { id: true, type: true, config: true },
  });
  const relations = new Map(
    properties
      .filter((property) => property.type === 'RELATION')
      .map((property) => [
        property.id,
        parseRelationConfig(property.config as Record<string, unknown> | null)
          ?.targetCollectionId ?? null,
      ]),
  );
  const targets = new Set<string>();
  const targetColumns = new Set<string>();
  for (const property of properties) {
    if (property.type !== 'ROLLUP') continue;
    const rollup = parseRollupConfig(property.config as Record<string, unknown> | null);
    if (rollup === null || rollup.targetPropertyId === null) continue;
    const target = relations.get(rollup.relationPropertyId) ?? null;
    if (target === null) continue;
    if (target !== collectionId) targets.add(target);
    targetColumns.add(rollup.targetPropertyId);
  }
  if (targets.size > 0) {
    const marked = await prisma.document.findMany({
      where: { id: { in: [...targets] }, foreignOrigin: { not: null } },
      select: { foreignOrigin: true },
    });
    for (const row of marked) {
      const origin = collectionOrigin(row.foreignOrigin);
      if (origin !== null) return origin;
    }
  }
  return targetColumns.size === 0 ? null : foreignAiValueOrigin(prisma, [...targetColumns]);
}

/**
 * The origin of the first value in these columns that an AI fill wrote from
 * foreign material and that still carries the batch's mark; a mark whose cell
 * is gone counts as a file, as in `aiFilledValueForeignText`.
 */
async function foreignAiValueOrigin(
  prisma: PrismaClient,
  propertyIds: readonly string[],
): Promise<UntrustedOrigin | null> {
  const rows = await prisma.$queryRaw<{ origin: string | null }[]>(Prisma.sql`
    SELECT cell."materialOrigin" AS "origin"
    FROM "document_property_value" AS value
    LEFT JOIN "database_ai_fill_cell" AS cell
      ON cell."aiRunId" = value."aiRunId"
     AND cell."rowId" = value."documentId"
     AND cell."propertyId" = value."propertyId"
    WHERE value."propertyId" = ANY(${[...propertyIds]}::text[])
      AND value."aiRunId" IS NOT NULL
      AND (cell."id" IS NULL OR cell."materialOrigin" IS NOT NULL)
    LIMIT 1
  `);
  const [row] = rows;
  if (row === undefined) return null;
  return row.origin === null ? 'attachment' : (parseForeignOrigins(row.origin)[0] ?? 'attachment');
}

/** What a cell an AI fill answered read, as far as one value is concerned. */
export interface AiFilledValueSource {
  /** `DatabaseAiFillCell.materialOrigin`; undefined when no cell is left. */
  materialOrigin: string | null | undefined;
  materialTrusted: boolean | null;
  requesterId: string | null;
  /**
   * Whether the reader marked exactly this value as safe and it still holds
   * what they marked (issue #430). Required, so no caller forgets to ask.
   */
  markedSafe: boolean;
}

/**
 * The foreign text of one value an AI fill wrote, for `readerId`. Pure, so
 * the rule is a table: a cell that read only our own text writes our own
 * text; anything else is foreign, trusted only by its requester when the
 * material was their own screened file, or by a reader who marked the value
 * itself as safe (issue #430).
 */
export function aiFilledValueForeignText(
  source: AiFilledValueSource,
  readerId: string,
): ForeignText {
  if (source.materialOrigin === null) return null;
  const origin =
    source.materialOrigin === undefined
      ? 'attachment'
      : (parseForeignOrigins(source.materialOrigin)[0] ?? 'attachment');
  if (source.markedSafe) return { origin, trusted: true };
  if (source.materialOrigin === undefined) return { origin, trusted: false };
  const trusted =
    origin === 'attachment' &&
    source.materialTrusted === true &&
    source.requesterId !== null &&
    source.requesterId === readerId;
  return { origin, trusted };
}

async function aiValuesForeignText(
  prisma: PrismaClient,
  rowIds: readonly string[],
  readerId: string,
): Promise<ForeignText> {
  const values = await prisma.documentPropertyValue.findMany({
    where: { documentId: { in: [...rowIds] }, aiRunId: { not: null } },
    select: { documentId: true, propertyId: true, aiRunId: true },
  });
  if (values.length === 0) return null;

  const cells = await prisma.databaseAiFillCell.findMany({
    where: {
      aiRunId: { in: [...new Set(values.map((value) => value.aiRunId as string))] },
      rowId: { in: [...new Set(values.map((value) => value.documentId))] },
    },
    select: {
      aiRunId: true,
      rowId: true,
      propertyId: true,
      materialOrigin: true,
      materialTrusted: true,
      run: { select: { aiRun: { select: { createdById: true } } } },
    },
  });
  const cellOf = new Map(
    cells.map((cell) => [`${cell.aiRunId}:${cell.rowId}:${cell.propertyId}`, cell] as const),
  );
  const safe = await validAiCellMarks(
    prisma,
    readerId,
    values.map((value) => ({ rowId: value.documentId, propertyId: value.propertyId })),
  );

  return combineForeignText(
    values.map((value) => {
      const cell = cellOf.get(`${value.aiRunId}:${value.documentId}:${value.propertyId}`);
      return aiFilledValueForeignText(
        {
          materialOrigin: cell === undefined ? undefined : cell.materialOrigin,
          materialTrusted: cell?.materialTrusted ?? null,
          requesterId: cell?.run.aiRun.createdById ?? null,
          markedSafe: safe.has(aiCellKey(value.documentId, value.propertyId)),
        },
        readerId,
      );
    }),
  );
}
