import { workspacesWithoutEmbedding } from '@exocortex/auth';
import {
  ATTACHMENT_SEARCH_TEXT_MAX_CHARS,
  isLocalEmbeddingModel,
  parseEmbeddingModel,
  QUEUE_NAMES,
  semanticSearchOptions,
} from '@exocortex/contracts';
import {
  CHUNK_THRESHOLD_CHARS,
  embeddingSpaceOf,
  outsideWorkspaces,
  OWED_AN_EMBEDDING,
  Prisma,
} from '@exocortex/database';

import { type MaintenanceContext, type MaintenanceTask } from './context';

/**
 * How long one `backfill-embeddings` run may keep working. Long enough that a
 * first fill of a large workspace is minutes rather than hours, short enough
 * that a restart of the worker never waits long for it.
 */
const EMBEDDING_BACKFILL_RUN_MS = 30_000;

/**
 * Pages per batch for a model this host computes itself. A batch is stored as
 * a whole and the clock is read between two of them, so a hosted model's
 * thirty pages would run on for minutes on a CPU.
 */
const LOCAL_BACKFILL_BATCH_SIZE = 1;

/** Drops index rows whose page no longer exists. */
export const vacuumSearchIndex: MaintenanceTask = async ({ prisma, logger }) => {
  const orphans = await prisma.$executeRaw`
    DELETE FROM "document_search_index"
    WHERE "documentId" NOT IN (SELECT "id" FROM "document")
  `;
  logger.info('Search index vacuumed', { removed: orphans });
};

/** How many pages one backfill run hands to the indexing queue. */
const ATTACHMENT_SEARCH_BACKFILL_BATCH = 200;

/**
 * Re-indexes the pages whose attachment text never reached the projection
 * (issue #101).
 *
 * Every extraction now enqueues a re-index of its page, so the steady state
 * needs no sweep. This is for the attachments read before the projection
 * carried attachment text at all -- on this deployment, every PDF extracted
 * between 2026-08-06 and 2026-09-20 -- and for the occasional re-index that
 * was lost. The comparison is what makes it a no-op afterwards: a projection
 * at least as new as the attachments under it is already correct, so a second
 * run finds nothing.
 */
export const backfillAttachmentSearchText: MaintenanceTask = async ({
  prisma,
  queues,
  payload,
  logger,
}) => {
  const scope =
    payload.workspaceId === null
      ? Prisma.empty
      : Prisma.sql`AND attachment."workspaceId" = ${payload.workspaceId}`;

  const stale = await prisma.$queryRaw<{ documentId: string; workspaceId: string }[]>(Prisma.sql`
    SELECT DISTINCT
      attachment."documentId"  AS "documentId",
      attachment."workspaceId" AS "workspaceId"
    FROM "attachment" AS attachment
    JOIN "document_search_index" AS index
      ON index."documentId" = attachment."documentId"
    WHERE attachment."deletedAt" IS NULL
      AND attachment."documentId" IS NOT NULL
      AND attachment."textStatus" = 'READY'
      AND index."updatedAt" < GREATEST(
        attachment."textExtractedAt",
        COALESCE(attachment."textCorrectedAt", attachment."textExtractedAt")
      )
      ${scope}
    LIMIT ${ATTACHMENT_SEARCH_BACKFILL_BATCH}
  `);

  for (const row of stale) {
    await queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId: payload.correlationId,
      documentId: row.documentId,
      workspaceId: row.workspaceId,
      reason: 'attachment_text',
    });
  }

  if (stale.length > 0) {
    logger.info('Re-indexing pages whose attachment text is newer than their projection', {
      pages: stale.length,
    });
  }
};

/**
 * Re-indexes the pages whose passages were written before a passage carried
 * the heading it sits under (issue #118).
 *
 * The same shape as the sweep above, for the same reason: an ordinary
 * re-index writes the anchor, and because the passage text is unchanged it
 * writes no vector and pays no model. `headingPath IS NULL` is what "nobody
 * has worked it out" looks like; a passage that really sits under no heading
 * carries an empty array, so this sweep runs out of work instead of coming
 * back to the same headingless pages every ten minutes.
 */
export const backfillPassageAnchors: MaintenanceTask = async ({
  prisma,
  queues,
  payload,
  logger,
  settings,
}) => {
  const scope =
    payload.workspaceId === null
      ? Prisma.empty
      : Prisma.sql`AND index."workspaceId" = ${payload.workspaceId}`;

  const semantic = semanticSearchOptions(await settings());
  const kept = [semantic?.model, semantic?.shadowModel].flatMap((slug) => {
    const model = slug == null ? null : parseEmbeddingModel(slug);
    return model === null ? [] : [model.indexKey];
  });
  if (kept.length === 0) return;

  const pending = await prisma.$queryRaw<{ documentId: string; workspaceId: string }[]>(Prisma.sql`
    SELECT DISTINCT
      embedding."documentId" AS "documentId",
      index."workspaceId"    AS "workspaceId"
    FROM "document_embedding" AS embedding
    JOIN "document_search_index" AS index ON index."documentId" = embedding."documentId"
    WHERE embedding."blockId" IS NOT NULL
      AND embedding."headingPath" IS NULL
      -- An index nobody writes any more is never brought up to date either.
      AND embedding."model" = ANY(${kept}::text[])
      ${scope}
    LIMIT ${ATTACHMENT_SEARCH_BACKFILL_BATCH}
  `);

  for (const row of pending) {
    await queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId: payload.correlationId,
      documentId: row.documentId,
      workspaceId: row.workspaceId,
      reason: 'passage_anchors',
    });
  }

  if (pending.length > 0) {
    logger.info('Re-indexing pages whose passages carry no heading yet', { pages: pending.length });
  }
};

/**
 * Re-indexes the pages whose projection has no block map yet (issue #280).
 *
 * Every index writes the map from now on, so this is for the pages indexed
 * before it existed. `blockMap IS NULL` is "still owed"; a page with nothing
 * to locate stores an empty map, so the sweep runs out of work. A page whose
 * text has never been materialized is left out: the indexer cannot build its
 * map without the JSON and would hand back `NULL` every ten minutes, and the
 * materialization indexes it anyway once it runs.
 */
export const backfillSearchBlockMap: MaintenanceTask = async ({
  prisma,
  queues,
  payload,
  logger,
}) => {
  const scope =
    payload.workspaceId === null
      ? Prisma.empty
      : Prisma.sql`AND index."workspaceId" = ${payload.workspaceId}`;

  const pending = await prisma.$queryRaw<{ documentId: string; workspaceId: string }[]>(Prisma.sql`
    SELECT index."documentId" AS "documentId", index."workspaceId" AS "workspaceId"
    FROM "document_search_index" AS index
    LEFT JOIN "document_content" AS content ON content."documentId" = index."documentId"
    WHERE index."blockMap" IS NULL
      AND (content."proseMirrorJson" IS NOT NULL OR COALESCE(content."plainText", '') = '')
      ${scope}
    LIMIT ${ATTACHMENT_SEARCH_BACKFILL_BATCH}
  `);

  for (const row of pending) {
    await queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId: payload.correlationId,
      documentId: row.documentId,
      workspaceId: row.workspaceId,
      reason: 'block_map',
    });
  }

  if (pending.length > 0) {
    logger.info('Re-indexing pages whose search projection has no block map yet', {
      pages: pending.length,
    });
  }
};

/**
 * How many pages one passage backfill hands to the indexing queue. Small on
 * purpose: each re-index reads every file of its page whole, up to five
 * million characters apiece, and the host is shared.
 */
const ATTACHMENT_PASSAGE_BACKFILL_BATCH = 10;

/**
 * Indexes the rest of long attachments as passages (issue #387, ADR-112).
 *
 * Every re-index writes them from now on, so this is for the files read
 * before the passages existed. Owed is a page whose live files hold more text
 * than the projection's budget and that has no passage at all: such a page
 * always gets one, so the sweep runs out of work. The byte length is asked
 * first because PostgreSQL answers it without unpacking the text; only the
 * pages it lets through are counted in characters.
 *
 * It also drops the passages of files that were deleted or moved off their
 * page. The search leaves those out already; this keeps them from piling up.
 */
export const backfillAttachmentSearchPassages: MaintenanceTask = async ({
  prisma,
  queues,
  payload,
  logger,
}) => {
  const scope =
    payload.workspaceId === null
      ? Prisma.empty
      : Prisma.sql`AND attachment."workspaceId" = ${payload.workspaceId}`;

  const dropped = await prisma.$executeRaw(Prisma.sql`
    DELETE FROM "attachment_search_passage" AS passage
    USING "attachment" AS attachment
    WHERE attachment."id" = passage."attachmentId"
      AND (
        attachment."deletedAt" IS NOT NULL
        OR attachment."documentId" IS DISTINCT FROM passage."documentId"
      )
      ${scope}
  `);

  const live = Prisma.sql`
    attachment."deletedAt" IS NULL
    AND attachment."documentId" IS NOT NULL
    AND attachment."textStatus" = 'READY'
  `;
  const owed = await prisma.$queryRaw<{ documentId: string; workspaceId: string }[]>(Prisma.sql`
    WITH large AS MATERIALIZED (
      SELECT attachment."documentId", attachment."workspaceId"
      FROM "attachment" AS attachment
      WHERE ${live} ${scope}
      GROUP BY attachment."documentId", attachment."workspaceId"
      HAVING sum(octet_length(COALESCE(attachment."correctedText", attachment."extractedText")))
        > ${ATTACHMENT_SEARCH_TEXT_MAX_CHARS}
    )
    SELECT large."documentId" AS "documentId", large."workspaceId" AS "workspaceId"
    FROM large
    WHERE NOT EXISTS (
        SELECT 1 FROM "attachment_search_passage" AS passage
        WHERE passage."documentId" = large."documentId"
      )
      AND (
        SELECT sum(length(COALESCE(attachment."correctedText", attachment."extractedText")))
        FROM "attachment" AS attachment
        WHERE attachment."documentId" = large."documentId" AND ${live}
      ) > ${ATTACHMENT_SEARCH_TEXT_MAX_CHARS}
    LIMIT ${ATTACHMENT_PASSAGE_BACKFILL_BATCH}
  `);

  for (const row of owed) {
    await queues.enqueue(QUEUE_NAMES.searchIndexing, {
      correlationId: payload.correlationId,
      documentId: row.documentId,
      workspaceId: row.workspaceId,
      reason: 'attachment_text',
    });
  }

  if (owed.length > 0 || dropped > 0) {
    logger.info('Indexing the rest of long attachments as passages', {
      pages: owed.length,
      droppedPassages: dropped,
    });
  }
};

/**
 * Fills in vectors for the pages a semantic index has never seen: the one the
 * search answers from first, then the one being built beside it (ADR-146),
 * each in its own share of the run, so neither waits for the other to be
 * complete or to be reachable.
 */
export const backfillEmbeddings: MaintenanceTask = async (context) => {
  const semantic = semanticSearchOptions(await context.settings());
  if (semantic === null || !context.search.canEmbed) return;
  const models = [semantic.model, ...(semantic.shadowModel === null ? [] : [semantic.shadowModel])];
  for (const model of models) {
    if (parseEmbeddingModel(model) === null) {
      context.logger.warn('No index can be kept for this embedding model', { model });
      continue;
    }
    await backfillIndex(context, model, EMBEDDING_BACKFILL_RUN_MS / models.length);
  }
};

async function backfillIndex(
  context: MaintenanceContext,
  model: string,
  runMs: number,
): Promise<void> {
  const { prisma, search, payload, logger, reportProgress } = context;
  const { model: indexKey } = embeddingSpaceOf(model);
  const local = isLocalEmbeddingModel(model);
  const batchSize = local ? LOCAL_BACKFILL_BATCH_SIZE : context.embeddingBackfillBatchSize;
  // Their pages are never written, so a batch made of them would settle
  // nothing and end every run before a page that is owed one.
  const passedOver = local
    ? []
    : await workspacesWithoutEmbedding(prisma, context.deploymentEmbeds);

  // Pages the vector index has never seen under the model that is
  // currently configured, plus the long ones that have a whole-document
  // vector but none of the passages issue #36 added: turning chunking on
  // is the same kind of catching up as turning semantic search on, and
  // nothing else would ever revisit a page that is not being edited.
  // Newest first: a deployment that has just switched semantic search on
  // gets the pages it is working on today long before the ones it has not
  // touched in a year.
  const scope =
    payload.workspaceId === null
      ? Prisma.empty
      : Prisma.sql`AND index."workspaceId" = ${payload.workspaceId}`;
  // Pages this run could not settle; the next run asks about them again.
  const unsettled: string[] = [];
  const readBatch = async (): Promise<
    {
      documentId: string;
      workspaceId: string;
      title: string;
      plainText: string;
      description: string | null;
      archivedAt: Date | null;
    }[]
  > =>
    prisma.$queryRaw(Prisma.sql`
      SELECT
        index."documentId"  AS "documentId",
        index."workspaceId" AS "workspaceId",
        index."title"       AS "title",
        index."plainText"   AS "plainText",
        document."databaseDescription" AS "description",
        index."archivedAt"  AS "archivedAt"
      FROM "document_search_index" AS index
      JOIN "document" AS document ON document."id" = index."documentId"
      LEFT JOIN "document_embedding" AS embedding
        ON embedding."documentId" = index."documentId"
       AND embedding."blockId" IS NULL
       AND embedding."model" = ${indexKey}
      WHERE (
          embedding."id" IS NULL
          OR (
            -- A description is not cut into passages (issue #451).
            length(index."plainText") - COALESCE(length(document."databaseDescription") + 2, 0)
              > ${CHUNK_THRESHOLD_CHARS}
            AND NOT EXISTS (
              SELECT 1 FROM "document_embedding" AS passage
              WHERE passage."documentId" = index."documentId"
                AND passage."blockId" IS NOT NULL
                AND passage."model" = ${indexKey}
            )
          )
        )
        -- A database row with nothing but its title gets no vector (issue
        -- #221), so it is not owed one either; left in, a table of empty rows
        -- would fill every batch and stop the sweep before any real page.
        AND ${OWED_AN_EMBEDDING}
        ${scope}
        ${outsideWorkspaces(passedOver)}
        ${unsettled.length === 0 ? Prisma.empty : Prisma.sql`AND index."documentId" NOT IN (${Prisma.join(unsettled)})`}
      ORDER BY index."updatedAt" DESC
      LIMIT ${batchSize}
    `);

  /**
   * Several batches per run, bounded by time rather than by count.
   *
   * A first fill is thousands of pages, and one batch every two minutes
   * would take hours; a fixed higher count would instead run for however
   * long the provider happens to be slow.
   * The budget keeps both ends honest, and the sweep is a no-op once
   * every page has a vector.
   */
  const deadline = Date.now() + runMs;
  let embedded = 0;
  let seen = 0;
  let progressed = false;
  while (Date.now() < deadline) {
    const pending = await readBatch();
    if (pending.length === 0) break;
    if (!progressed) {
      await reportProgress(10, 'backfillingEmbeddings');
      progressed = true;
    }
    // One workspace at a time: each may be paid by a key of its own, and one
    // that is refused must not keep the others waiting (issue #418).
    const workspaceId = pending[0]?.workspaceId ?? '';
    const batch = pending.filter((page) => page.workspaceId === workspaceId);
    seen += batch.length;
    try {
      const written = await search.writeEmbeddings(batch, model);
      embedded += written;
      if (written === 0) {
        // The batch is owed work that writing does not settle -- a page of
        // nothing but blank lines is long enough to be cut up and has no
        // passage to cut. The same batch would come back for the rest of the
        // run and hide every older page, so the run goes on without it.
        logger.warn('A batch of embeddings settled nothing, passing over it', {
          batch: batch.length,
          documentId: batch[0]?.documentId,
        });
        unsettled.push(...batch.map((page) => page.documentId));
      }
    } catch (error) {
      // A batch the model refuses (a rate limit, an exhausted account)
      // must not fail the job into a retry loop. Nothing was written for
      // it, so the next run sees it again; the rest of this one passes the
      // workspace over. A refusal for length does not
      // end up here: the embedding client answers it once with the byte
      // bound, which settles the page (issue #329).
      logger.warn('Could not backfill a batch of embeddings', {
        workspaceId,
        batch: batch.length,
        reason: error instanceof Error ? error.message : String(error),
      });
      passedOver.push(workspaceId);
    }
  }
  if (!progressed) return;

  await reportProgress(100, 'done');
  logger.info('Embeddings backfilled', { embedded, seen, model });
}
