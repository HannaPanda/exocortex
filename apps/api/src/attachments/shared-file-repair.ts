import { randomUUID } from 'node:crypto';

import { type PrismaClient } from '@exocortex/database';
import {
  copyDocumentForNewPage,
  renameAttachmentsInState,
  yjsStateToProseMirrorJson,
} from '@exocortex/editor';

import { type PageFileCopyService, type PageFilePlan } from './page-file-copy.service';

export interface SharedFileFinding {
  documentId: string;
  workspaceId: string;
  files: number;
  bytes: number;
  /** Named, but not the writer's to copy, or not copyable: left as it is. */
  left: number;
  repaired: boolean;
}

/**
 * One page that shows files hanging on another page, given files of its own
 * (issue #414): pages made from a template or by duplicating a row before
 * their files were copied with them. Null when there is nothing to do.
 *
 * Both the person who made the page and the one who last changed it have to
 * be allowed to read a file, because the copy hands it to the page's readers.
 * The page's state is written only while it is still the one that was read, a
 * version is kept first, and the change is the addresses alone.
 */
export async function repairSharedFiles(
  dependencies: { prisma: PrismaClient; pageFiles: PageFileCopyService },
  input: { documentId: string; apply: boolean },
): Promise<SharedFileFinding | null> {
  const { prisma, pageFiles } = dependencies;
  const page = await prisma.document.findUnique({
    where: { id: input.documentId },
    select: {
      workspaceId: true,
      coverAttachmentId: true,
      createdById: true,
      updatedById: true,
      content: { select: { yjsState: true, yjsUpdatedAt: true, schemaVersion: true } },
    },
  });
  if (page === null || page.content === null) return null;
  const { content, workspaceId } = page;
  const { attachmentIds: inText } = copyDocumentForNewPage(
    yjsStateToProseMirrorJson(new Uint8Array(content.yjsState)),
  );
  const named = [...inText, ...(page.coverAttachmentId === null ? [] : [page.coverAttachmentId])];
  if (named.length === 0) return null;
  const foreign = (
    await prisma.attachment.findMany({
      where: {
        id: { in: named },
        workspaceId,
        deletedAt: null,
        conversationId: null,
        documentId: { not: input.documentId },
      },
      select: { id: true },
    })
  ).map((row) => row.id);
  if (foreign.length === 0) return null;

  let ids = foreign;
  let plan: PageFilePlan = { sources: [], coverOnlyId: null, left: 0, bytes: 0 };
  for (const userId of new Set([page.createdById, page.updatedById])) {
    plan = await pageFiles.plan({
      attachmentIds: ids,
      coverAttachmentId: null,
      workspaceId,
      userId,
    });
    ids = plan.sources.map((source) => source.id);
  }
  if (page.coverAttachmentId !== null && !inText.includes(page.coverAttachmentId)) {
    plan = { ...plan, coverOnlyId: page.coverAttachmentId };
  }
  const finding: SharedFileFinding = {
    documentId: input.documentId,
    workspaceId,
    files: plan.sources.length,
    bytes: plan.bytes,
    left: foreign.length - plan.sources.length,
    repaired: false,
  };
  if (!input.apply || plan.sources.length === 0) return finding;

  const correlationId = randomUUID();
  const copies = await pageFiles.copy(plan, {
    workspaceId,
    userId: page.updatedById,
    correlationId,
  });
  const renamed = renameAttachmentsInState(new Uint8Array(content.yjsState), copies.ids);
  const cover =
    page.coverAttachmentId === null ? undefined : copies.ids.get(page.coverAttachmentId);
  const written = await prisma
    .$transaction(async (tx) => {
      if (renamed !== null) {
        const claimed = await tx.documentContent.updateMany({
          where: { documentId: input.documentId, yjsUpdatedAt: content.yjsUpdatedAt },
          // The materialization sweep picks the page up: its derived text is
          // older than its state now.
          data: { yjsState: Buffer.from(renamed), yjsUpdatedAt: new Date() },
        });
        if (claimed.count === 0) return false;
        await tx.documentSnapshot.create({
          data: {
            documentId: input.documentId,
            yjsState: content.yjsState,
            schemaVersion: content.schemaVersion,
            reason: 'MANUAL',
          },
        });
      }
      if (cover !== undefined) {
        await tx.document.updateMany({
          where: { id: input.documentId, coverAttachmentId: page.coverAttachmentId },
          data: { coverAttachmentId: cover },
        });
      }
      return true;
    })
    .catch(async (error: unknown) => {
      await pageFiles.discard(copies);
      throw error;
    });
  if (!written) {
    await pageFiles.discard(copies);
    return finding;
  }
  await pageFiles.attach(copies, { documentId: input.documentId, workspaceId, correlationId });
  return { ...finding, repaired: true };
}
