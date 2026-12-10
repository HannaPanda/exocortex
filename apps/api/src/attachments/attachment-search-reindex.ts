import { QUEUE_NAMES } from '@exocortex/contracts';
import { type QueueRegistry } from '@exocortex/queue';

/**
 * Re-indexes the page a file's text belongs to (issues #101, #387).
 *
 * A file's text is part of its page's search projection and, past the
 * projection's budget, of passages of its own (ADR-112). A correction has to
 * reach both, and so does a deletion: the search already leaves a deleted
 * file's passages out, and the re-index removes them and the projection's
 * copy. A file on no page has nothing to re-index.
 */
export async function reindexPageOfAttachment(
  queues: QueueRegistry,
  attachment: { documentId: string | null; workspaceId: string },
  correlationId: string,
): Promise<void> {
  if (attachment.documentId === null) return;
  await queues.enqueue(QUEUE_NAMES.searchIndexing, {
    correlationId,
    documentId: attachment.documentId,
    workspaceId: attachment.workspaceId,
    reason: 'attachment_text',
  });
}
