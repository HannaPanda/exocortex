import { type PrismaClient } from '@exocortex/database';

/**
 * Creating each page once, even across a crash (issue #390, stage 4, ADR-115).
 *
 * The worker creates a page through the API and then records it on its
 * entry. A worker that dies between the two leaves a page the entry does not
 * know, and the redelivered run would create it again. So before the first
 * step of an entry a run writes `claimedAt`; a later run that finds an entry
 * claimed by an earlier one, but without its page or file, looks for what
 * that run created before it creates anything: as the importer, under the
 * same parent, with the same title or file name, since the claim, and not
 * already recorded on another entry of this import. Only one entry is ever
 * between "claimed" and "recorded" at a time, because a run works one entry
 * after another.
 *
 * The lookup reads the database directly (the worker owns this table and
 * reads `document_content` the same way); every write still goes through the
 * API. An entry claimed in this run has nothing to find, so the lookup costs
 * nothing on the ordinary path: the claim a caller passes is the one the run
 * found when it started (`RunEntry.claimedAt`), null when there was none.
 */
export interface Adopter {
  /** The page an earlier run created under `parentId` (null: the top) since the claim. */
  page(claimedAt: Date | null, parentId: string | null, title: string): Promise<string | null>;
  /** The attachment an earlier run created on `documentId` since the claim. */
  file(claimedAt: Date | null, documentId: string, filename: string): Promise<string | null>;
  /**
   * The titles of rows an earlier run created under a collection that no
   * entry records: the rows without a page of their own, which a database
   * entry creates in one go.
   */
  unownedRows(claimedAt: Date | null, collectionId: string): Promise<string[]>;
}

const CANDIDATES = 50;

export function createAdopter(
  prisma: PrismaClient,
  scope: { importId: string; workspaceId: string; userId: string },
): Adopter {
  /** The documents among `ids` that no entry of this import records, nor the import itself. */
  const unowned = async (ids: string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const [entries, root] = await Promise.all([
      prisma.notionImportEntry.findMany({
        where: { importId: scope.importId, documentId: { in: ids } },
        select: { documentId: true },
      }),
      prisma.notionImport.findUnique({
        where: { id: scope.importId },
        select: { rootDocumentId: true },
      }),
    ]);
    const owned = new Set(entries.map((entry) => entry.documentId));
    if (root?.rootDocumentId) owned.add(root.rootDocumentId);
    return new Set(ids.filter((id) => !owned.has(id)));
  };

  const childrenSince = async (parentId: string | null, since: Date, title: string | null) =>
    prisma.document.findMany({
      where: {
        workspaceId: scope.workspaceId,
        parentId,
        createdById: scope.userId,
        createdAt: { gte: since },
        ...(title === null ? {} : { title }),
      },
      orderBy: { createdAt: 'asc' },
      take: CANDIDATES,
      select: { id: true, title: true },
    });

  return {
    async page(claimedAt, parentId, title) {
      if (claimedAt === null) return null;
      const candidates = await childrenSince(parentId, claimedAt, title.trim());
      const free = await unowned(candidates.map((candidate) => candidate.id));
      return candidates.find((candidate) => free.has(candidate.id))?.id ?? null;
    },

    async file(claimedAt, documentId, filename) {
      if (claimedAt === null) return null;
      const candidates = await prisma.attachment.findMany({
        where: {
          documentId,
          createdById: scope.userId,
          filename,
          deletedAt: null,
          createdAt: { gte: claimedAt },
        },
        orderBy: { createdAt: 'asc' },
        take: CANDIDATES,
        select: { id: true },
      });
      if (candidates.length === 0) return null;
      const owned = new Set(
        (
          await prisma.notionImportEntry.findMany({
            where: {
              importId: scope.importId,
              attachmentId: { in: candidates.map((candidate) => candidate.id) },
            },
            select: { attachmentId: true },
          })
        ).map((owner) => owner.attachmentId),
      );
      return candidates.find((candidate) => !owned.has(candidate.id))?.id ?? null;
    },

    async unownedRows(claimedAt, collectionId) {
      if (claimedAt === null) return [];
      const rows = await prisma.document.findMany({
        where: {
          workspaceId: scope.workspaceId,
          parentId: collectionId,
          createdById: scope.userId,
          createdAt: { gte: claimedAt },
        },
        select: { id: true, title: true },
      });
      const free = await unowned(rows.map((row) => row.id));
      return rows.filter((row) => free.has(row.id)).map((row) => row.title);
    },
  };
}

/**
 * Takes one title out of `titles` if it is there: a row an earlier run
 * already created, so it is not created again.
 */
export function takeTitle(titles: string[], title: string): boolean {
  const index = titles.indexOf(title);
  if (index < 0) return false;
  titles.splice(index, 1);
  return true;
}
