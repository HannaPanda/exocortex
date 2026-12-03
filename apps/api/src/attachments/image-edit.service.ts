import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canDownloadAttachment,
  canEditDocument,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  type EditImageRequest,
  type EditImageResponse,
  isEditableImage,
  type UploadAttachmentResponse,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { editImage, ImageEditError, type ObjectStorage } from '@exocortex/storage';

import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { OBJECT_STORAGE } from '../platform/platform.module';

import { AttachmentsService } from './attachments.service';

/**
 * Crop, turn and mirror (issue #311), beside the upload it ends in rather
 * than inside it: the edit reads one stored picture and hands the result to
 * `AttachmentsService.upload`, which stays the one way a file comes into
 * being.
 */
@Injectable()
export class ImageEditService {
  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly attachments: AttachmentsService,
  ) {}

  /**
   * A cropped, turned or mirrored copy of a picture (issue #311).
   *
   * The original is read, never written: the copy is an ordinary upload onto
   * the same page, with the same access check, type detection, size limit and
   * preview, so it is in no way a different kind of attachment. Which picture
   * the page shows is the caller's next step (the editor swaps the address in
   * one undoable edit, an agent writes the block), which is why the old file
   * stays reachable for `Strg + Z` and the page history.
   */
  async editImage(input: {
    attachmentId: string;
    userId: string;
    edit: EditImageRequest;
    correlationId: string;
  }): Promise<EditImageResponse> {
    const context = await this.access.findAttachmentContext(input.attachmentId, input.userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    const { attachment } = context;
    assertPolicy(canDownloadAttachment(context.role, attachment, attachment.workspaceId));
    // A chat picture belongs to its conversation and is shown nowhere else
    // (ADR-095); there is no page an edited copy could go on.
    if (attachment.conversationId !== null || !isEditableImage(attachment.mimeType)) {
      throw new AppError(
        'attachment_not_editable',
        `Attachment is ${attachment.mimeType}; only PNG, JPEG, WebP and AVIF pictures on a page can be edited`,
        { mimeType: attachment.mimeType },
      );
    }

    const stream = await this.storage.getObject({ key: attachment.storageKey });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);

    let edited;
    try {
      edited = await editImage(Buffer.concat(chunks), attachment.mimeType, input.edit);
    } catch (error) {
      if (!(error instanceof ImageEditError)) throw error;
      throw new AppError('attachment_not_editable', error.message, { reason: error.reason });
    }

    const uploaded = await this.attachments.upload({
      workspaceId: attachment.workspaceId,
      userId: input.userId,
      documentId: attachment.documentId,
      filename: attachment.filename,
      declaredMimeType: edited.mimeType,
      body: edited.body,
      correlationId: input.correlationId,
    });

    this.logger.info('Image edited into a new attachment', {
      sourceAttachmentId: attachment.id,
      attachmentId: uploaded.attachment.id,
      rotate: input.edit.rotate,
      cropped: input.edit.crop !== null,
      correlationId: input.correlationId,
    });

    return {
      ...uploaded,
      sourceAttachmentId: attachment.id,
      width: edited.width,
      height: edited.height,
    };
  }

  /**
   * A file the caller can read, copied onto a page they can change (issue
   * #350): how a picture drawn in a chat, which belongs to its conversation
   * and is shown nowhere else (ADR-095), becomes part of a page. The copy is
   * an ordinary upload onto that page, with the same checks and preview, and
   * keeps nothing of the original; the original stays where it was. Placing
   * it in the text is the caller's next step, as after any upload.
   */
  async copyToPage(input: {
    attachmentId: string;
    documentId: string;
    userId: string;
    correlationId: string;
  }): Promise<UploadAttachmentResponse> {
    const context = await this.access.findAttachmentContext(input.attachmentId, input.userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    const { attachment } = context;
    assertPolicy(canDownloadAttachment(context.role, attachment, attachment.workspaceId));
    const page = await this.access.requireDocumentContext(input.documentId, input.userId);
    assertPolicy(canEditDocument(page.role, page.document));

    const stream = await this.storage.getObject({ key: attachment.storageKey });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);

    const uploaded = await this.attachments.upload({
      workspaceId: page.workspaceId,
      userId: input.userId,
      documentId: input.documentId,
      filename: attachment.filename,
      declaredMimeType: attachment.mimeType,
      body: Buffer.concat(chunks),
      correlationId: input.correlationId,
    });
    this.logger.info('Attachment copied onto a page', {
      sourceAttachmentId: attachment.id,
      attachmentId: uploaded.attachment.id,
      documentId: input.documentId,
      correlationId: input.correlationId,
    });
    return uploaded;
  }
}
