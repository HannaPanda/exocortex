import { assertPolicy, canDeleteAttachment, type WorkspaceAccessService } from '@exocortex/auth';
import { isAttachmentImageSource } from '@exocortex/contracts';
import { DELETED_ATTACHMENT_TEXT, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { AppError } from '../common/app-error';
import { type OutboxService } from '../common/outbox.service';

import { reindexPageOfAttachment } from './attachment-search-reindex';

export interface DeleteAttachmentInput {
  attachmentId: string;
  userId: string;
  correlationId: string;
  /** Set by the route: a run's own token may not take what cannot come back. */
  byRun?: boolean;
  /** Past the trash: the file goes with what it belonged to. */
  forGood?: boolean;
}

/**
 * Puts a file into the trash (issue #413): only the row is marked, objects
 * and text stay until somebody restores it or the retention ends. A chat's
 * file has no trash to be found in, and `forGood` is for a file its owner
 * throws away with itself (a build's artifact, a refused cover): both lose
 * their objects at once.
 */
export async function deleteAttachment(
  deps: {
    prisma: PrismaClient;
    storage: ObjectStorage;
    logger: Logger;
    queues: QueueRegistry;
    access: WorkspaceAccessService;
    outbox: OutboxService;
  },
  input: DeleteAttachmentInput,
): Promise<void> {
  const context = await deps.access.findAttachmentContext(input.attachmentId, input.userId);
  if (context === null) {
    throw new AppError(
      'attachment_access_denied',
      'Attachment does not exist or is not visible to this user',
    );
  }
  assertPolicy(canDeleteAttachment(context.role, context.attachment, input.userId, context.page));
  // Deleted already. In the trash it stays as it is: a repeated call must
  // neither move its date nor take its objects.
  if (context.attachment.deletedAt !== null) return;
  const forGood = input.forGood === true || context.attachment.conversationId !== null;

  if (forGood && input.byRun === true) {
    throw new AppError(
      'run_person_only',
      'A file without a trash is gone at once, so a person deletes it and a run does not',
    );
  }

  const taken = await deps.prisma.$transaction(async (tx) => {
    const claimed = await tx.attachment.updateMany({
      // Not a file a sweep or another delete has taken since it was read.
      where: { id: input.attachmentId, deletedAt: null },
      // Its text goes with its bytes (issue #150): nothing reads a deleted
      // file's text, and it would be the last copy of its content.
      data: forGood
        ? { deletedAt: new Date(), ...DELETED_ATTACHMENT_TEXT }
        : { deletedAt: new Date(), restorable: true, deletedById: input.userId },
    });
    if (claimed.count === 0) return false;
    // A page must not keep a cover nobody can load, and neither must whoever
    // has it open.
    const covered = await tx.document.findMany({
      where: { coverAttachmentId: input.attachmentId },
      select: { id: true, workspaceId: true },
    });
    await tx.document.updateMany({
      where: { coverAttachmentId: input.attachmentId },
      data: { coverAttachmentId: null },
    });
    for (const page of covered) {
      await deps.outbox.writeEvent(tx, {
        workspaceId: page.workspaceId,
        type: 'document.updated',
        payload: { documentId: page.id },
        correlationId: input.correlationId,
      });
    }
    await deps.outbox.writeAudit(tx, {
      workspaceId: context.attachment.workspaceId,
      actorId: input.userId,
      action: 'attachment.deleted',
      targetType: 'attachment',
      targetId: input.attachmentId,
      correlationId: input.correlationId,
      metadata: { filename: context.attachment.filename, trashed: !forGood },
    });
    return true;
  });
  if (!taken) return;

  // Both objects, or the downscaled copy outlives the file it was made from.
  const keys = [context.attachment.storageKey, context.attachment.previewKey].filter(
    (key): key is string => forGood && key !== null,
  );
  for (const key of keys) {
    try {
      await deps.storage.deleteObject({ key });
    } catch (error) {
      // The row is already marked deleted; log and let maintenance retry.
      deps.logger.error('Failed to delete stored object', error, {
        attachmentId: input.attachmentId,
        storageKey: key,
        correlationId: input.correlationId,
      });
    }
  }

  // Its text leaves the page's search projection and passages (issue #387).
  // So does a picture's description, where it is in there (ADR-155).
  if (
    context.attachment.textStatus === 'READY' ||
    isAttachmentImageSource(context.attachment.mimeType)
  ) {
    await reindexPageOfAttachment(deps.queues, context.attachment, input.correlationId);
  }
}
