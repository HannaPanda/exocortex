import type { DatabaseRowFile, DatabaseRowPerson } from '@exocortex/contracts';
import type { DatabaseQueryScope, PrismaClient } from '@exocortex/database';

import type { StoredValueRow } from './row-values';

/**
 * What a row's people and files are called, read beside its values. Split
 * out of `database-rows.service.ts` when issue #383 grew it.
 */

/**
 * The name of every account `ids` names, and whether it is still a member
 * of `workspaceId` (issue #314). Read from the account rather than from the
 * membership, so somebody who left stays named; a deleted account is not in
 * the map, which is how a cell learns that it is gone.
 */
export async function peopleNamed(
  prisma: PrismaClient,
  ids: readonly string[],
  workspaceId: string,
): Promise<Map<string, DatabaseRowPerson>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: unique } },
    select: {
      id: true,
      name: true,
      memberships: { where: { workspaceId }, select: { id: true } },
    },
  });
  return new Map(
    users.map((user) => [
      user.id,
      { id: user.id, name: user.name, member: user.memberships.length > 0 },
    ]),
  );
}

/**
 * Name, type and size of every file the FILES values among `values` name
 * (issue #245), by id. A file that was deleted is simply not in the map,
 * which is how a cell learns that it is gone.
 */
export async function filesNamedBy(
  prisma: PrismaClient,
  values: readonly StoredValueRow[],
  scope: DatabaseQueryScope,
): Promise<Map<string, DatabaseRowFile>> {
  const ids = new Set<string>();
  for (const value of values) {
    if (scope.properties.get(value.propertyId)?.type !== 'FILES') continue;
    if (!Array.isArray(value.jsonValue)) continue;
    for (const id of value.jsonValue) if (typeof id === 'string') ids.add(id);
  }
  if (ids.size === 0) return new Map();
  const rows = await prisma.attachment.findMany({
    where: { id: { in: [...ids] }, deletedAt: null },
    select: { id: true, filename: true, mimeType: true, byteSize: true },
  });
  return new Map(rows.map((row) => [row.id, row] as const));
}
