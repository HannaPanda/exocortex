import {
  combineForeignText,
  type ForeignText,
  parseForeignOrigins,
  parseRelationConfig,
  parseRollupConfig,
  type UntrustedOrigin,
} from '@exocortex/contracts';

import { type PrismaClient } from './client';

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
  if (marked !== null) return { origin: marked, trusted: false };
  const rolledUp = await rolledUpOrigin(prisma, input.collectionId);
  if (rolledUp !== null) return { origin: rolledUp, trusted: false };
  if (input.rowIds.length === 0) return null;
  return aiValuesForeignText(prisma, input.rowIds, input.readerId);
}

/** The origin a database's mark names, or null for an unmarked or unknown one. */
export function collectionOrigin(foreignOrigin: string | null): UntrustedOrigin | null {
  return foreignOrigin === null ? null : (parseForeignOrigins(foreignOrigin)[0] ?? null);
}

/**
 * The mark of a database a rollup of this one reads values out of, or null.
 * One hop is all there is: a rollup never aggregates another derived column
 * (ADR-041), and a relation stays inside its workspace.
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
  for (const property of properties) {
    if (property.type !== 'ROLLUP') continue;
    const rollup = parseRollupConfig(property.config as Record<string, unknown> | null);
    if (rollup === null || rollup.targetPropertyId === null) continue;
    const target = relations.get(rollup.relationPropertyId) ?? null;
    if (target !== null && target !== collectionId) targets.add(target);
  }
  if (targets.size === 0) return null;
  const marked = await prisma.document.findMany({
    where: { id: { in: [...targets] }, foreignOrigin: { not: null } },
    select: { foreignOrigin: true },
  });
  for (const row of marked) {
    const origin = collectionOrigin(row.foreignOrigin);
    if (origin !== null) return origin;
  }
  return null;
}

/** What a cell an AI fill answered read, as far as one value is concerned. */
export interface AiFilledValueSource {
  /** `DatabaseAiFillCell.materialOrigin`; undefined when no cell is left. */
  materialOrigin: string | null | undefined;
  materialTrusted: boolean | null;
  requesterId: string | null;
}

/**
 * The foreign text of one value an AI fill wrote, for `readerId`. Pure, so
 * the rule is a table: a cell that read only our own text writes our own
 * text; anything else is foreign, trusted only by its requester when the
 * material was.
 */
export function aiFilledValueForeignText(
  source: AiFilledValueSource,
  readerId: string,
): ForeignText {
  if (source.materialOrigin === null) return null;
  if (source.materialOrigin === undefined) return { origin: 'attachment', trusted: false };
  const origin = parseForeignOrigins(source.materialOrigin)[0] ?? 'attachment';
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

  return combineForeignText(
    values.map((value) => {
      const cell = cellOf.get(`${value.aiRunId}:${value.documentId}:${value.propertyId}`);
      return aiFilledValueForeignText(
        {
          materialOrigin: cell === undefined ? undefined : cell.materialOrigin,
          materialTrusted: cell?.materialTrusted ?? null,
          requesterId: cell?.run.aiRun.createdById ?? null,
        },
        readerId,
      );
    }),
  );
}
