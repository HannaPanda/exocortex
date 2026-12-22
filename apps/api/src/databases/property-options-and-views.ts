import {
  configWithoutBoardLeftovers,
  configWithoutColorProperty,
  databaseFilterGroupSchema,
  databaseSortSchema,
  filtersMentionProperty,
  filtersWithoutProperty,
  sortsWithoutProperty,
} from '@exocortex/contracts';
import { generateOrderKey, type Prisma } from '@exocortex/database';

import { AppError } from '../common/app-error';

/**
 * Takes a deleted column out of every view's sorts, filters, calendar
 * colour (#408) and board settings (#453), in the transaction that deletes it (issue #296). The query
 * engine refuses a rule naming a property the database no longer has, so a
 * rule left behind would stop the view from rendering at all. A stored blob that does not parse is
 * left alone: the read path refuses it on its own, and rewriting it here
 * would replace something nobody can see with a guess.
 */
export async function dropPropertyFromViews(
  tx: Prisma.TransactionClient,
  collectionDocumentId: string,
  propertyId: string,
): Promise<boolean> {
  const views = await tx.databaseView.findMany({
    where: { documentId: collectionDocumentId },
    select: { id: true, filters: true, sorts: true, config: true },
  });
  const optionIds = (
    await tx.databasePropertyOption.findMany({ where: { propertyId }, select: { id: true } })
  ).map((option) => option.id);
  let changed = false;
  for (const view of views) {
    const sorts = databaseSortSchema.array().safeParse(view.sorts);
    const filters = databaseFilterGroupSchema.safeParse(view.filters);
    const data: Prisma.DatabaseViewUpdateInput = {};
    if (sorts.success && sorts.data.some((sort) => sort.propertyId === propertyId))
      data.sorts = sortsWithoutProperty(sorts.data, propertyId) as Prisma.InputJsonValue;
    // A hand-written recursive interface has no index signature, so it is
    // not structurally Prisma's JSON type; the value was parsed just above.
    if (filters.success && filtersMentionProperty(filters.data, propertyId))
      data.filters = filtersWithoutProperty(
        filters.data,
        propertyId,
      ) as unknown as Prisma.InputJsonValue;
    const colorless = configWithoutColorProperty(view.config, propertyId);
    const config =
      configWithoutBoardLeftovers(colorless ?? view.config, { propertyId, optionIds }) ?? colorless;
    if (config !== null) data.config = config as Prisma.InputJsonObject;
    if (Object.keys(data).length === 0) continue;
    await tx.databaseView.update({ where: { id: view.id }, data });
    changed = true;
  }
  return changed;
}

/** Takes a deleted option out of the board settings of every view (issue #453). */
export async function dropOptionFromViews(
  tx: Prisma.TransactionClient,
  collectionDocumentId: string,
  optionId: string,
): Promise<void> {
  const views = await tx.databaseView.findMany({
    where: { documentId: collectionDocumentId },
    select: { id: true, config: true },
  });
  for (const view of views) {
    const config = configWithoutBoardLeftovers(view.config, { optionIds: [optionId] });
    if (config === null) continue;
    await tx.databaseView.update({
      where: { id: view.id },
      data: { config: config as Prisma.InputJsonObject },
    });
  }
}

/**
 * Puts an option behind another one of its column, or first (issue #453).
 * The whole list gets new keys: it is short, and two options created at the
 * same moment can share a key, between which nothing fits.
 */
export async function placeOption(
  tx: Prisma.TransactionClient,
  propertyId: string,
  optionId: string,
  afterOptionId: string | null,
): Promise<void> {
  // One reordering at a time, or two of them would mix their keys.
  await tx.$queryRaw`SELECT id FROM "database_property" WHERE id = ${propertyId} FOR UPDATE`;
  const siblings = await tx.databasePropertyOption.findMany({
    where: { propertyId, id: { not: optionId } },
    select: { id: true },
    orderBy: [{ orderKey: 'asc' }, { id: 'asc' }],
  });
  const at = siblings.findIndex((sibling) => sibling.id === afterOptionId);
  if (afterOptionId !== null && at === -1) throw AppError.notFound('Sibling option');
  const order = siblings.map((sibling) => sibling.id);
  order.splice(at + 1, 0, optionId);
  let orderKey: string | null = null;
  for (const id of order) {
    orderKey = generateOrderKey(orderKey, null);
    await tx.databasePropertyOption.update({ where: { id }, data: { orderKey } });
  }
}
