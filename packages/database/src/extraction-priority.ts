import { type AttachmentTextJob } from '@exocortex/contracts';

import { type PrismaClient } from './client';

/**
 * How many of one person's files may already be waiting for their text before
 * the next one of theirs stops going to the front of the queue (issue #272).
 *
 * A person who drops one PDF, or a handful, into a page never waits behind
 * anybody's import; the fourth file in a row is the start of a batch.
 */
export const EXTRACTION_FRONT_SLOTS = 3;

/** BullMQ's largest priority, one more is refused; a lower number runs first. */
const MAX_PRIORITY = 2_097_151;

/**
 * The BullMQ priority for one more of an uploader's files, given how many of
 * theirs are already waiting. `undefined` is no priority at all, which BullMQ
 * runs before every prioritized job: the front of the queue.
 *
 * Past the front slots the priority is the uploader's own backlog, so two
 * imports interleave instead of the second waiting for the first to finish:
 * somebody's tenth file outranks somebody else's thousandth, and a single
 * upload still outranks both.
 */
export function extractionPriority(alreadyWaiting: number): number | undefined {
  if (alreadyWaiting < EXTRACTION_FRONT_SLOTS) return undefined;
  return Math.min(alreadyWaiting, MAX_PRIORITY);
}

/**
 * Reasons a person is waiting on right now: a read that asked for the text, a
 * forced re-read, and the screening question, which calls no engine at all.
 * They always go to the front; only an upload and an engine retry are ranked.
 */
const ALWAYS_FRONT: ReadonlySet<AttachmentTextJob['reason']> = new Set([
  'requested',
  'forced',
  'screen',
]);

/**
 * The enqueue options for an `attachment-text` job: the priority that keeps
 * a bulk import behind everybody's single uploads (issue #272, ADR-114).
 *
 * Counted from the rows rather than from the queue, because the rows are what
 * survives a restart and what the progress readout counts too.
 */
export async function attachmentTextJobOptions(
  prisma: PrismaClient,
  attachmentId: string,
  reason: AttachmentTextJob['reason'],
): Promise<{ priority?: number }> {
  if (ALWAYS_FRONT.has(reason)) return {};
  // Nobody waits for a picture's description, so it stands behind every text.
  if (reason === 'describe') return { priority: MAX_PRIORITY };
  const row = await prisma.attachment.findUnique({
    where: { id: attachmentId },
    select: { createdById: true },
  });
  if (row === null) return {};
  const alreadyWaiting = await prisma.attachment.count({
    where: {
      createdById: row.createdById,
      deletedAt: null,
      textStatus: 'PENDING',
      id: { not: attachmentId },
    },
  });
  const priority = extractionPriority(alreadyWaiting);
  return priority === undefined ? {} : { priority };
}
