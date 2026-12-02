import {
  type DatabaseRowPropertyValue,
  databaseUniqueIdConfigRequestSchema,
  type DatabaseUniqueIdPropertyConfig,
  parseUniqueIdPropertyConfig,
} from '@exocortex/contracts';
import {
  type DatabaseQueryScope,
  loadDatabaseScope,
  type PrismaClient,
  type PrismaTransactionClient,
} from '@exocortex/database';

import { AppError } from '../common/app-error';

import { type ColumnData, toColumnData } from './row-values';

/**
 * The numbers of a UNIQUE_ID column (issue #339).
 *
 * A new row is numbered by the database itself: the trigger
 * `document_assign_unique_ids` (migration `20261202000000_database_unique_id`)
 * advances `database_property.nextUniqueId` with an UPDATE and stores the old
 * value, for a row created under a database and for one moved into it. That
 * UPDATE holds the column's row, so it is the lock every number is handed out
 * under, and the helpers here take the same lock before they look at numbers.
 */

/** A UNIQUE_ID column's config as a create or update request names it, split. */
export interface UniqueIdConfigRequest {
  /** Undefined keeps the stored prefix; null or "" removes it. */
  prefix: string | null | undefined;
  /** The number the next row is to get, never below the highest given plus one. */
  startAt: number | undefined;
}

export function parseUniqueIdConfigRequest(
  config: Record<string, unknown> | null | undefined,
): UniqueIdConfigRequest {
  const parsed = databaseUniqueIdConfigRequestSchema.safeParse(config ?? {});
  if (!parsed.success) {
    throw AppError.validation(
      'A UNIQUE_ID config accepts only { prefix, startAt }: a prefix of letters, digits, "_" and "." (at most 20, no dash) and a whole number',
      parsed.error.issues,
    );
  }
  return { prefix: parsed.data.prefix, startAt: parsed.data.startAt };
}

/** The config to store: the prefix only, the counter lives on its own column. */
export function storedUniqueIdConfig(
  current: Record<string, unknown> | null,
  request: UniqueIdConfigRequest,
): DatabaseUniqueIdPropertyConfig {
  if (request.prefix === undefined) return parseUniqueIdPropertyConfig(current);
  return parseUniqueIdPropertyConfig({ prefix: request.prefix });
}

/**
 * Numbers the rows a database already has when the column is added, in the
 * order they were created, from `startAt` on, and sets the counter behind the
 * last one. The database row is locked first: a row created meanwhile waits
 * on its foreign key, and once it goes ahead the trigger already sees the
 * new column, so no row is left without a number and none gets two.
 */
export async function numberExistingRows(
  tx: PrismaTransactionClient,
  input: { collectionDocumentId: string; propertyId: string; startAt: number },
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "document" WHERE "id" = ${input.collectionDocumentId} FOR UPDATE`;
  await tx.$executeRaw`
    INSERT INTO "document_property_value" ("id", "documentId", "propertyId", "numberValue", "updatedAt")
    SELECT gen_random_uuid()::text, row."id", ${input.propertyId},
      ${input.startAt}::int - 1 + row_number() OVER (ORDER BY row."createdAt", row."id"), now()
    FROM "document" AS row
    WHERE row."parentId" = ${input.collectionDocumentId} AND row."type" = 'PAGE'
    ON CONFLICT ("documentId", "propertyId") DO NOTHING`;
  await setNextUniqueId(tx, { propertyId: input.propertyId, startAt: input.startAt });
}

/**
 * Points the counter at `startAt`, but never at a number a row already holds:
 * the next row gets the larger of `startAt` and the highest number plus one.
 */
export async function setNextUniqueId(
  tx: PrismaTransactionClient,
  input: { propertyId: string; startAt: number },
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "database_property"
    SET "nextUniqueId" = GREATEST(
      ${input.startAt}::int,
      COALESCE((
        SELECT max(value."numberValue")::int + 1
        FROM "document_property_value" AS value
        WHERE value."propertyId" = ${input.propertyId}
      ), ${input.startAt}::int)
    )
    WHERE "id" = ${input.propertyId}`;
}

/**
 * An import's own number for a row (issue #339): refused when another row of
 * the column holds it, and moves the counter behind it so the next new row
 * does not run into it. The counter's UPDATE comes first, so the check below
 * runs under the same lock as every number the trigger hands out.
 */
export async function claimUniqueId(
  tx: PrismaTransactionClient,
  input: { propertyId: string; rowId: string; value: number | null },
): Promise<void> {
  if (input.value === null) return;
  await tx.$executeRaw`
    UPDATE "database_property"
    SET "nextUniqueId" = GREATEST(COALESCE("nextUniqueId", 1), ${input.value + 1}::int)
    WHERE "id" = ${input.propertyId}`;
  const holders = await tx.$queryRaw<{ documentId: string }[]>`
    SELECT "documentId" FROM "document_property_value"
    WHERE "propertyId" = ${input.propertyId}
      AND "numberValue" = ${input.value}
      AND "documentId" <> ${input.rowId}
    LIMIT 1`;
  const holder = holders[0];
  if (holder !== undefined) {
    throw new AppError(
      'database_unique_id_taken',
      `Another row of this column already holds the number ${input.value}`,
      { rowId: holder.documentId },
    );
  }
}

/**
 * The values a write may carry, as far as UNIQUE_ID goes: only a row being
 * created may name its number (an import), and an import's empty value is
 * dropped so the row keeps the number the database just gave it. Any other
 * write of one is refused, because the number is the row's.
 */
export function uniqueIdChecked(
  scope: DatabaseQueryScope,
  values: readonly DatabaseRowPropertyValue[],
  mode: 'import' | undefined,
): DatabaseRowPropertyValue[] {
  return values.filter((entry) => {
    if (scope.properties.get(entry.propertyId)?.type !== 'UNIQUE_ID') return true;
    if (mode !== 'import') {
      throw new AppError(
        'database_unique_id_read_only',
        'A UNIQUE_ID value is given by the database; an own number can only be named when the row is created',
      );
    }
    return entry.value !== null;
  });
}

/** `claimUniqueId` for every UNIQUE_ID value of one row's write. */
export async function claimUniqueIds(
  tx: PrismaTransactionClient,
  scope: DatabaseQueryScope,
  rowId: string,
  writes: readonly { propertyId: string; columns: ColumnData }[],
): Promise<void> {
  for (const write of writes) {
    if (scope.properties.get(write.propertyId)?.type !== 'UNIQUE_ID') continue;
    await claimUniqueId(tx, {
      propertyId: write.propertyId,
      rowId,
      value: write.columns.numberValue,
    });
  }
}

/**
 * Refuses an import whose own number another row already holds before the
 * row is created, so a duplicate check by number leaves no stray row behind.
 * The check under the lock in `claimUniqueId` still decides a race; this one
 * spares the common case a half-done create.
 */
export async function assertImportedUniqueIdsFree(
  prisma: PrismaClient,
  collectionDocumentId: string,
  { values }: { values: readonly DatabaseRowPropertyValue[] },
): Promise<void> {
  if (values.length === 0) return;
  const scope = await loadDatabaseScope(prisma, collectionDocumentId);
  for (const entry of values) {
    const property = scope.properties.get(entry.propertyId);
    if (property?.type !== 'UNIQUE_ID' || entry.value === null) continue;
    const { numberValue } = toColumnData(property, entry.value);
    const holder = await prisma.documentPropertyValue.findFirst({
      where: { propertyId: property.id, numberValue },
      select: { documentId: true },
    });
    if (holder !== null) {
      throw new AppError(
        'database_unique_id_taken',
        `Another row of this column already holds the number ${numberValue}`,
        { rowId: holder.documentId },
      );
    }
  }
}
