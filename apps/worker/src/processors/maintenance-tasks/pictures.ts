import { ATTACHMENT_IMAGE_SOURCE_MIME_TYPES, QUEUE_NAMES } from '@exocortex/contracts';
import { attachmentTextJobOptions, Prisma } from '@exocortex/database';

import { describesPictures, PICTURE_MAX_ATTEMPTS } from '../picture-search';

import { type MaintenanceTask } from './context';

/** Pictures per run: an archive is caught up over hours, not in one bill. */
const DESCRIBE_BATCH = 10;
/** Pages per run whose search text is brought in line. */
const REINDEX_BATCH = 100;
/** A job that vanished is handed out again after this long. */
const LEASE_MS = 60 * 60 * 1000;

const PICTURE_TYPES = Prisma.sql`${[...ATTACHMENT_IMAGE_SOURCE_MIME_TYPES]}::text[]`;

/**
 * Pictures on pages found by what they show (issue #463, ADR-155).
 *
 * Two halves. The first hands the pictures nobody has described in the
 * workspace's language to the extraction queue, ten per run, newest first,
 * and leases them there so that a slow queue is not filled with the same ten.
 * The second compares what the search text holds with what it should hold and
 * re-indexes the pages where the two differ. That one comparison is what makes
 * the switch work in both directions and what catches a file moved, deleted
 * or described by a chat without anybody having to announce it.
 */
export const describePictures: MaintenanceTask = async (context) => {
  const { prisma, settings, payload } = context;
  const scope = payload.workspaceId === null ? {} : { workspaceId: payload.workspaceId };
  const workspaces = await prisma.attachment.groupBy({
    by: ['workspaceId'],
    where: {
      ...scope,
      documentId: { not: null },
      isCover: false,
      mimeType: { in: [...ATTACHMENT_IMAGE_SOURCE_MIME_TYPES] },
    },
  });
  const describing: string[] = [];
  const searching: string[] = [];
  for (const { workspaceId } of workspaces) {
    const resolved = await settings(workspaceId);
    if (describesPictures(resolved)) describing.push(workspaceId);
    if (resolved['search.describePictures']) searching.push(workspaceId);
  }
  if (describing.length > 0) await queueUndescribed(context, describing);
  await reindexWhereDifferent(
    context,
    workspaces.map((row) => row.workspaceId),
    searching,
  );
};

async function queueUndescribed(
  { prisma, queues, payload, logger }: Parameters<MaintenanceTask>[0],
  workspaceIds: string[],
): Promise<void> {
  // Claimed in the statement that reads them, so two runs never take one twice.
  const rows = await prisma.$queryRaw<{ id: string; workspaceId: string }[]>(Prisma.sql`
    UPDATE "attachment" SET "imageDescribeRetryAt" = ${new Date(Date.now() + LEASE_MS)}
    WHERE "id" IN (
      SELECT a."id"
      FROM "attachment" a
      JOIN "document" d ON d."id" = a."documentId"
      WHERE a."workspaceId" = ANY(${workspaceIds}::text[])
        AND a."deletedAt" IS NULL
        AND NOT a."isCover"
        AND a."mimeType" = ANY(${PICTURE_TYPES})
        AND d."archivedAt" IS NULL
        AND d."type" <> 'PROJECT'
        AND (a."imageDescription" IS NULL OR a."imageDescriptionLanguage" IS NULL)
        AND a."imageDescribeAttempts" < ${PICTURE_MAX_ATTEMPTS}
        AND (a."imageDescribeRetryAt" IS NULL OR a."imageDescribeRetryAt" < ${new Date()})
      -- Never asked about first, then whoever waited longest: a picture that
      -- runs into the timeout every time must not stand in front of the rest.
      ORDER BY a."imageDescribeRetryAt" ASC NULLS FIRST, a."createdAt" DESC
      LIMIT ${DESCRIBE_BATCH}
      FOR UPDATE OF a SKIP LOCKED
    )
    RETURNING "id", "workspaceId"
  `);
  for (const row of rows) {
    await queues.enqueue(
      QUEUE_NAMES.attachmentText,
      {
        correlationId: payload.correlationId,
        attachmentId: row.id,
        workspaceId: row.workspaceId,
        reason: 'describe',
      },
      await attachmentTextJobOptions(prisma, row.id, 'describe'),
    );
  }
  if (rows.length > 0) logger.info('Pictures queued to be described', { count: rows.length });
}

async function reindexWhereDifferent(
  { prisma, queues, payload, logger }: Parameters<MaintenanceTask>[0],
  workspaceIds: string[],
  searching: string[],
): Promise<void> {
  if (workspaceIds.length === 0) return;
  // The projection's block map names every file whose text it holds; one the
  // budget had no room for stands in the passages (ADR-112). A page still owed
  // its map is left to the sweep that writes it.
  const pages = await prisma.$queryRaw<{ documentId: string; workspaceId: string }[]>(Prisma.sql`
    SELECT DISTINCT i."documentId" AS "documentId", i."workspaceId" AS "workspaceId"
    FROM "attachment" a
    JOIN "document_search_index" i ON i."documentId" = a."documentId"
    JOIN "document" d ON d."id" = a."documentId"
    WHERE a."workspaceId" = ANY(${workspaceIds}::text[])
      -- One deleted for good has lost its description, not its place in the text.
      AND (a."imageDescription" IS NOT NULL OR a."deletedAt" IS NOT NULL)
      AND a."mimeType" = ANY(${PICTURE_TYPES})
      AND i."blockMap" IS NOT NULL
      AND (
        i."blockMap"->'f' @> jsonb_build_array(jsonb_build_object('id', a."id"))
        OR EXISTS (
          SELECT 1 FROM "attachment_search_passage" p
          WHERE p."documentId" = a."documentId" AND p."attachmentId" = a."id"
        )
      ) <> (
        a."deletedAt" IS NULL
        AND NOT a."isCover"
        AND d."type" <> 'PROJECT'
        AND a."workspaceId" = ANY(${searching}::text[])
      )
    LIMIT ${REINDEX_BATCH}
  `);
  for (const page of pages) {
    await queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId: payload.correlationId,
      documentId: page.documentId,
      workspaceId: page.workspaceId,
      reason: 'attachment_text',
    });
  }
  if (pages.length > 0) {
    logger.info('Re-indexing pages whose pictures and search text differ', { pages: pages.length });
  }
}
