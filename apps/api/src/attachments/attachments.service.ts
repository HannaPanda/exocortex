import { randomUUID } from 'node:crypto';
import { type Readable } from 'node:stream';

import { Inject, Injectable } from '@nestjs/common';

import {
  assertPolicy,
  canDeleteAttachment,
  canDownloadAttachment,
  canEditAttachmentText,
  WorkspaceAccessService,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  ATTACHMENT_IMAGE_MAX_BYTES,
  attachmentDownloadPath,
  type AttachmentImageResponse,
  attachmentTextEngine,
  type AttachmentTextInfoResponse,
  type AttachmentTextReadQuery,
  type AttachmentTextReadResponse,
  type AttachmentTextResponse,
  attachmentTrustFor,
  isAttachmentImageSource,
  QUEUE_NAMES,
  type UploadAttachmentFromUrlRequest,
  type UploadAttachmentResponse,
} from '@exocortex/contracts';
import {
  attachmentTextJobOptions,
  DELETED_ATTACHMENT_TEXT,
  type PrismaClient,
  validFileMarks,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';
import {
  AgentImageError,
  buildAttachmentKey,
  buildAttachmentPreviewKey,
  createImagePreview,
  detectMimeType,
  type ObjectStorage,
  renderImageForAgent,
  sanitizeFilename,
} from '@exocortex/storage';

import { AppError } from '../common/app-error';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { OutboxService } from '../common/outbox.service';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';
import { assertRunMayReachTheWeb } from '../research/web-reach';

import { type StoredAttachmentRow, toAttachmentContract } from './attachment-contract';
import { reindexPageOfAttachment } from './attachment-search-reindex';
import {
  effectivePageStarts,
  projectAttachmentText,
  shapeTextRead,
} from './attachment-text-projection';
import { CellFilesService } from './cell-files.service';
import {
  openStoredFile,
  type RangeRequest,
  resolveDownloadable,
  type StoredFileDownload,
} from './file-reply';
import { fetchRemoteFile } from './remote-file';
import { assertStorageRoom } from './storage-quota';
import { requireUploadRole } from './upload-access';

export interface UploadInput {
  workspaceId: string;
  userId: string;
  documentId: string | null;
  filename: string;
  declaredMimeType: string | undefined;
  body: Buffer;
  correlationId: string;
  /**
   * The conversation a chat file is put on (issue #223). Such a file hangs on
   * no page, so `documentId` must be null with it; whether the caller owns the
   * conversation is the caller's question, asked before this one.
   */
  conversationId?: string;
  /**
   * Narrows the allowed types for one route, checked against the type read
   * from the bytes. The chat takes pictures only.
   */
  accept?: (mimeType: string) => boolean;
  /**
   * The server fetched the bytes from the web (`uploadFromUrl`): its text is
   * the web's, so it never counts as the uploader's own (ADR-096).
   */
  fetchedFromUrl?: boolean;
  /**
   * A FILES column of the row `documentId` is (issue #245): the file goes
   * into that cell. It still hangs on the row's page, so it ends with the row,
   * and it is marked as the cell's, so the sweep collects it once no value
   * names it any more.
   */
  propertyId?: string | null;
  /**
   * The chat run whose tool call drew this picture (issue #350, ADR-106).
   * Only with `conversationId`, and only after the caller proved the run is
   * the conversation's and the uploader's.
   */
  generatedByRunId?: string | null;
}

/**
 * Attachment upload, download and deletion.
 *
 * Security properties:
 *  * the MIME type is detected from the file's magic bytes, never trusted from
 *    the browser
 *  * the storage object key is derived server-side from the workspace, so a
 *    client can neither traverse paths nor overwrite another workspace's object
 *  * every download is checked here, a direct storage address only after that
 *    check and for five minutes (ADR-126); the bucket itself stays private
 */
@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    private readonly access: WorkspaceAccessService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly cellFiles: CellFilesService,
  ) {}

  async upload(input: UploadInput): Promise<UploadAttachmentResponse> {
    await requireUploadRole(this.access, input);

    if (input.body.byteLength === 0) {
      throw AppError.validation('The uploaded file is empty');
    }
    if (input.body.byteLength > this.env.MAX_UPLOAD_BYTES) {
      throw new AppError(
        'payload_too_large',
        `The file exceeds the maximum upload size of ${this.env.MAX_UPLOAD_BYTES} bytes`,
        { maxBytes: this.env.MAX_UPLOAD_BYTES },
      );
    }

    const detected = detectMimeType(input.body, input.declaredMimeType);
    if (
      detected === null ||
      !(ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(detected.mimeType) ||
      (input.accept !== undefined && !input.accept(detected.mimeType))
    ) {
      throw new AppError(
        'unsupported_media_type',
        'The file type could not be verified or is not allowed',
        { declaredMimeType: input.declaredMimeType ?? null },
      );
    }

    // The deployment's own limit (issue #272), which an admin may set below
    // the request limit above.
    await this.assertWithinUploadLimit(input.body.byteLength);
    // And the workspace's storage limit (issue #272, step 1c). The preview
    // made below is not known yet; it counts towards the next file.
    await this.assertStorageRoom(input.workspaceId, input.body.byteLength);

    await this.assertAttachTarget(input.workspaceId, input.documentId);
    // A file for a database cell (issue #245). Asked only when one is named,
    // so an ordinary upload never reaches the cell's checks.
    const cell =
      (input.propertyId ?? null) === null ? null : await this.cellFiles.resolveTarget(input);

    const filename = sanitizeFilename(input.filename, detected.extension);

    // A file whose text can be read is queued for it right away; the two
    // engines have a switch each, so which one applies is asked first.
    const engine = attachmentTextEngine(detected.mimeType);
    const extractionEnabled =
      engine !== null &&
      (await this.settings.getKey(
        engine === 'pdf' ? 'ai.pdfExtractionEnabled' : 'ai.officeExtractionEnabled',
      ));

    // The row is created first so the object key can embed its identifier.
    // The placeholder is unique per upload, because `storageKey` is: a shared
    // one made two uploads at the same moment refuse each other (issue #223).
    const attachment = await this.prisma.attachment.create({
      data: {
        workspaceId: input.workspaceId,
        documentId: input.documentId,
        filename,
        mimeType: detected.mimeType,
        byteSize: input.body.byteLength,
        storageKey: `pending:${randomUUID()}`,
        createdById: input.userId,
        conversationId: input.conversationId ?? null,
        fetchedFromUrl: input.fetchedFromUrl ?? false,
        propertyId: cell?.propertyId ?? null,
        generatedByRunId: input.generatedByRunId,
        ...(extractionEnabled ? { textStatus: 'PENDING' } : {}),
      },
    });

    const storageKey = buildAttachmentKey({
      workspaceId: input.workspaceId,
      attachmentId: attachment.id,
      extension: detected.extension,
    });

    try {
      await this.storage.putObject({
        key: storageKey,
        body: input.body,
        contentType: detected.mimeType,
        filename,
        metadata: { workspaceId: input.workspaceId, uploadedBy: input.userId },
      });
    } catch (error) {
      // Never leave a row pointing at an object that does not exist.
      await this.prisma.attachment.delete({ where: { id: attachment.id } });
      this.logger.error('Upload failed, attachment row rolled back', error, {
        attachmentId: attachment.id,
        correlationId: input.correlationId,
      });
      throw error;
    }

    const preview = await this.storePreview({
      attachmentId: attachment.id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      storageKey,
      filename,
      mimeType: detected.mimeType,
      body: input.body,
      correlationId: input.correlationId,
    });

    const stored = await this.prisma.attachment.update({
      where: { id: attachment.id },
      data: { storageKey, ...preview },
    });

    // Only now, after the row points at a real object. Enqueuing right after
    // the create raced the upload: the worker reliably won and failed on the
    // placeholder key `pending`, burning a retry and logging an error on every
    // single PDF upload before the retry succeeded.
    if (extractionEnabled) {
      await this.queues.enqueue(
        QUEUE_NAMES.attachmentText,
        {
          correlationId: input.correlationId,
          attachmentId: attachment.id,
          workspaceId: input.workspaceId,
          reason: 'upload',
        },
        await attachmentTextJobOptions(this.prisma, attachment.id, 'upload'),
      );
    }

    if (cell !== null) {
      await this.cellFiles.putIntoCell({
        cell,
        attachmentId: stored.id,
        workspaceId: input.workspaceId,
        correlationId: input.correlationId,
      });
    }

    this.logger.info('Attachment stored', {
      attachmentId: stored.id,
      workspaceId: input.workspaceId,
      byteSize: stored.byteSize,
      mimeType: stored.mimeType,
      correlationId: input.correlationId,
    });

    return this.uploadResponse(stored);
  }

  /**
   * The answer an upload gives for a stored row: the file, a five-minute
   * storage address and the address a page embeds. Shared with the large
   * upload (issue #272), so both answer alike.
   */
  async uploadResponse(stored: StoredAttachmentRow): Promise<UploadAttachmentResponse> {
    return {
      attachment: toAttachmentContract(stored),
      downloadUrl: await this.storage.createDownloadUrl({
        key: stored.storageKey,
        filename: stored.filename,
        expiresInSeconds: 300,
      }),
      // Beside the presigned URL, never instead of it: the two answer different
      // questions, and the one a page needs is this one (issue #117).
      embedUrl: attachmentDownloadPath(stored.id),
    };
  }

  /** Throws when a file is above the deployment's own limit (issue #272). */
  async assertWithinUploadLimit(byteSize: number): Promise<void> {
    const maxBytes = await this.settings.getKey('attachments.maxUploadBytes');
    if (byteSize > maxBytes) {
      throw new AppError(
        'payload_too_large',
        `The file exceeds the maximum upload size of ${maxBytes} bytes`,
        { maxBytes },
      );
    }
  }

  /**
   * Throws when `byteSize` more would take the workspace past its storage
   * limit (issue #272, step 1c). Shared with the large upload, which asks at
   * its start and again before it joins the parts.
   */
  async assertStorageRoom(workspaceId: string, byteSize: number): Promise<void> {
    await assertStorageRoom(this.prisma, this.settings, workspaceId, byteSize);
  }

  /**
   * Refuses a page a file cannot hang on: missing, in another workspace, or
   * archived. `null` is the workspace itself and always a valid target here;
   * whether the caller may upload into it is the access check's question.
   *
   * Public because an upload ticket (ADR-064) asks the same question when it
   * is minted, so an agent hears about a wrong page before it runs a script,
   * not after.
   */
  async assertAttachTarget(workspaceId: string, documentId: string | null): Promise<void> {
    if (documentId === null) return;
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { workspaceId: true, archivedAt: true },
    });
    if (document === null) throw AppError.notFound('Document');
    if (document.workspaceId !== workspaceId) {
      throw new AppError(
        'document_cross_workspace',
        'The document belongs to a different workspace',
      );
    }
    if (document.archivedAt !== null) {
      throw new AppError('document_archived', 'Cannot attach files to an archived document');
    }
  }

  /**
   * Uploads what an address serves (issue #117).
   *
   * The step that was missing between an agent holding the address of a picture
   * and that picture being on a page. Everything after the fetch is the
   * ordinary upload -- same access check, same magic-byte detection, same size
   * limit -- so a file that arrives this way is in no way a different kind of
   * attachment than one somebody dragged into the editor.
   *
   * The address is checked before the request and again after every redirect
   * (ADR-033). The API runs inside this host's Docker network, so a check on
   * the typed string alone would be no check at all: `checkPublicAddress`
   * resolves the name and judges the addresses it answers with.
   */
  async uploadFromUrl(input: {
    workspaceId: string;
    userId: string;
    request: UploadAttachmentFromUrlRequest;
    correlationId: string;
  }): Promise<UploadAttachmentResponse> {
    // Before the fetch, not only before the upload: the access check is what
    // decides whether this deployment makes an outgoing request at all.
    await requireUploadRole(this.access, {
      workspaceId: input.workspaceId,
      userId: input.userId,
      documentId: input.request.documentId,
      propertyId: input.request.propertyId,
    });
    // For a run of the built-in AI the import is web research (issue #425):
    // it follows the switch, asked before anything is fetched.
    await assertRunMayReachTheWeb(this.settings, input.workspaceId);
    // A wrong cell is refused before anything is fetched, too (issue #245).
    if (input.request.propertyId !== null) {
      await this.cellFiles.resolveTarget({
        userId: input.userId,
        documentId: input.request.documentId,
        propertyId: input.request.propertyId,
      });
    }

    const fetched = await fetchRemoteFile(input.request.url, {
      maxBytes: this.env.MAX_UPLOAD_BYTES,
      logger: this.logger,
      correlationId: input.correlationId,
    });

    this.logger.info('Fetched a file for an attachment', {
      workspaceId: input.workspaceId,
      url: fetched.url,
      byteSize: fetched.body.byteLength,
      correlationId: input.correlationId,
    });

    return this.upload({
      workspaceId: input.workspaceId,
      userId: input.userId,
      documentId: input.request.documentId,
      filename: input.request.filename ?? fetched.filename,
      declaredMimeType: fetched.contentType,
      body: fetched.body,
      correlationId: input.correlationId,
      fetchedFromUrl: true,
      propertyId: input.request.propertyId,
    });
  }

  /**
   * Downscales an image and stores the copy next to the original.
   *
   * Deliberately inside the request rather than in a job: the preview exists to
   * make the *first* render cheap, and a page whose cover was just set is
   * rendered immediately. A job would serve the full-size original exactly
   * once, which is the one time it matters. The work itself is a libvips call
   * that runs on libuv's thread pool, so it never blocks the event loop, and it
   * is bounded by `MAX_UPLOAD_BYTES`.
   *
   * Best effort throughout: a failed preview leaves the upload intact and
   * returns empty columns, which every reader already interprets as "serve the
   * original".
   */
  /** Public for the large upload (issue #272), which makes previews the same way. */
  async storePreview(input: {
    attachmentId: string;
    workspaceId: string;
    userId: string;
    storageKey: string;
    filename: string;
    mimeType: string;
    body: Buffer;
    correlationId: string;
  }): Promise<{ previewKey?: string; previewMimeType?: string; previewByteSize?: number }> {
    const preview = await createImagePreview(input.body, input.mimeType, {
      onError: (error) => {
        this.logger.warn('Could not downscale image, serving the original', {
          attachmentId: input.attachmentId,
          mimeType: input.mimeType,
          correlationId: input.correlationId,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    });
    if (preview === null) return {};

    const previewKey = buildAttachmentPreviewKey({
      storageKey: input.storageKey,
      extension: preview.extension,
    });

    try {
      await this.storage.putObject({
        key: previewKey,
        body: preview.body,
        contentType: preview.mimeType,
        filename: input.filename,
        metadata: { workspaceId: input.workspaceId, uploadedBy: input.userId },
      });
    } catch (error) {
      this.logger.error('Could not store image preview, serving the original', error, {
        attachmentId: input.attachmentId,
        correlationId: input.correlationId,
      });
      return {};
    }

    return {
      previewKey,
      previewMimeType: preview.mimeType,
      previewByteSize: preview.body.byteLength,
    };
  }

  /**
   * Returns a stream plus metadata after checking workspace permission.
   *
   * `variant: 'preview'` asks for the downscaled copy and silently falls back
   * to the original when there is none, so a caller that only ever wants to
   * *show* the image can request it unconditionally.
   */
  async download(
    attachmentId: string,
    userId: string,
    variant: 'original' | 'preview' = 'original',
  ): Promise<{ stream: Readable; filename: string; mimeType: string; byteSize: number }> {
    const { storageKey, ...file } = await resolveDownloadable(
      this.access,
      attachmentId,
      userId,
      variant,
    );
    return { ...file, stream: await this.storage.getObject({ key: storageKey }) };
  }

  /**
   * The download route's read (ADR-126): checked again on every request, so
   * a range after a withdrawn grant is refused; only the asked bytes are read.
   */
  async openDownload(
    attachmentId: string,
    userId: string,
    variant: 'original' | 'preview',
    request: RangeRequest,
  ): Promise<StoredFileDownload> {
    const file = await resolveDownloadable(this.access, attachmentId, userId, variant);
    return openStoredFile(this.storage, file, request);
  }

  /**
   * An image attachment as pixels a model can look at (issue #204).
   *
   * The same access check as the download above, so a confined token reads no
   * picture it could not download, and the original rather than the stored
   * preview: the preview is a lossy WebP, and a screenshot diff read through
   * it would show compression noise as change. The bytes are never logged.
   */
  async readImage(
    attachmentId: string,
    userId: string,
    maxEdge: number,
  ): Promise<AttachmentImageResponse> {
    const context = await this.access.findAttachmentContext(attachmentId, userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    const { attachment } = context;
    assertPolicy(canDownloadAttachment(context.role, attachment, attachment.workspaceId));
    if (!isAttachmentImageSource(attachment.mimeType)) {
      throw new AppError(
        'attachment_not_image',
        `Attachment is ${attachment.mimeType}, not a raster image; mint a download ticket for its bytes`,
        { mimeType: attachment.mimeType },
      );
    }

    const stream = await this.storage.getObject({ key: attachment.storageKey });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);

    try {
      const image = await renderImageForAgent(Buffer.concat(chunks), attachment.mimeType, {
        maxEdge,
        maxBytes: ATTACHMENT_IMAGE_MAX_BYTES,
      });
      return {
        attachmentId: attachment.id,
        documentId: attachment.documentId,
        filename: attachment.filename,
        sourceMimeType: attachment.mimeType,
        sourceByteSize: attachment.byteSize,
        originalWidth: image.originalWidth,
        originalHeight: image.originalHeight,
        mimeType: image.mimeType,
        byteSize: image.body.byteLength,
        width: image.width,
        height: image.height,
        resized: image.resized,
        data: image.body.toString('base64'),
      };
    } catch (error) {
      if (!(error instanceof AgentImageError)) throw error;
      throw new AppError(
        'attachment_image_unreadable',
        error.reason === 'too_large'
          ? 'Image does not fit the per-image limit even scaled down'
          : 'Image could not be decoded',
        { reason: error.reason },
      );
    }
  }

  /** Soft-deletes the row, removes the object and writes an audit entry. */
  async delete(input: {
    attachmentId: string;
    userId: string;
    correlationId: string;
  }): Promise<void> {
    const context = await this.access.findAttachmentContext(input.attachmentId, input.userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    assertPolicy(canDeleteAttachment(context.role, context.attachment, input.userId, context.page));

    await this.prisma.$transaction(async (tx) => {
      await tx.attachment.update({
        where: { id: input.attachmentId },
        // Its text goes with its bytes (issue #150): nothing reads a deleted
        // file's text, and it would be the last copy of its content.
        data: { deletedAt: new Date(), ...DELETED_ATTACHMENT_TEXT },
      });
      await this.outbox.writeAudit(tx, {
        workspaceId: context.attachment.workspaceId,
        actorId: input.userId,
        action: 'attachment.deleted',
        targetType: 'attachment',
        targetId: input.attachmentId,
        correlationId: input.correlationId,
        metadata: { filename: context.attachment.filename },
      });
    });

    // Both objects, or the downscaled copy outlives the file it was made from.
    const keys = [context.attachment.storageKey, context.attachment.previewKey].filter(
      (key): key is string => key !== null,
    );
    for (const key of keys) {
      try {
        await this.storage.deleteObject({ key });
      } catch (error) {
        // The row is already marked deleted; log and let maintenance retry.
        this.logger.error('Failed to delete stored object', error, {
          attachmentId: input.attachmentId,
          storageKey: key,
          correlationId: input.correlationId,
        });
      }
    }

    // Its text leaves the page's search projection and passages (issue #387).
    if (context.attachment.textStatus === 'READY') {
      await reindexPageOfAttachment(this.queues, context.attachment, input.correlationId);
    }
  }

  /**
   * Returns cached extracted text, or enqueues extraction and returns
   * `pending` (D6). The MCP request path never extracts synchronously: a
   * stdio server has no Redis access and must answer fast.
   */
  async getText(
    attachmentId: string,
    userId: string,
    correlationId: string,
    query: AttachmentTextReadQuery = {},
  ): Promise<AttachmentTextReadResponse> {
    const { attachment, projected, pageStarts } = await this.readTextState(attachmentId, userId);
    // Every answer goes out as the stretch or map the query asked for (ADR-101).
    const answer = (text: AttachmentTextResponse) => shapeTextRead(text, pageStarts, query);

    // Ready or already running: nothing to start. A caller that wants a fresh
    // attempt of an already-`ready` attachment has to say so explicitly
    // through `forceReextract` (issue #2); this route stays the idempotent one.
    if (projected.status === 'ready' || projected.status === 'pending') return answer(projected);
    // Only a document an engine can read is worth chasing; anything else is
    // settled.
    if (attachmentTextEngine(attachment.mimeType) === null) return answer(projected);

    // A document that was never asked for, or one whose last attempt failed.
    // Reading it is the request to try (again).
    await this.prisma.attachment.update({
      where: { id: attachmentId },
      data: { textStatus: 'PENDING', textExtractionError: null, textErrorCode: null },
    });
    await this.queues.enqueue(QUEUE_NAMES.attachmentText, {
      correlationId,
      attachmentId,
      workspaceId: attachment.workspaceId,
      reason: 'requested',
    });

    // `text` is deliberately not blanked here: a correction, or a machine
    // result from a previous run, stays visible while the new attempt runs.
    return answer({ ...projected, status: 'pending', extractedAt: null, error: null });
  }

  /**
   * Status and metadata without the text, and without starting anything.
   *
   * This is what a rendered PDF block reads. Both halves matter: pulling up to
   * five million characters to draw a one-line header would be wasteful, and an
   * enqueue on render would mean a page full of failed PDFs re-runs extraction
   * every time someone opens it. Starting an extraction stays an explicit act,
   * which is `getText`.
   */
  async getTextInfo(attachmentId: string, userId: string): Promise<AttachmentTextInfoResponse> {
    const { projected } = await this.readTextState(attachmentId, userId);
    const { text: _text, machineText: _machineText, ...info } = projected;
    return info;
  }

  /**
   * Forces a re-extraction even when the attachment is already `ready`
   * (issue #2). A successful extraction can still be a wrong one -- OCR
   * misreads a page, a table falls apart -- and until now the only way out was
   * deleting the attachment and re-uploading it.
   *
   * Requires MEMBER: unlike a plain read, this can spend money on a hosted
   * extraction engine, so a GUEST cannot trigger it just by asking to view a
   * PDF. A human correction, if there is one, is never touched by this: it
   * keeps winning as the effective `text` until someone edits or clears it.
   */
  async forceReextract(
    attachmentId: string,
    userId: string,
    correlationId: string,
  ): Promise<AttachmentTextResponse> {
    const { attachment, projected } = await this.readTextState(attachmentId, userId, {
      requireEdit: true,
    });

    if (attachmentTextEngine(attachment.mimeType) === null) {
      throw new AppError(
        'attachment_text_unavailable',
        'This attachment has no text layer to re-extract',
      );
    }

    await this.prisma.attachment.update({
      where: { id: attachmentId },
      data: { textStatus: 'PENDING', textExtractionError: null, textErrorCode: null },
    });
    await this.queues.enqueue(QUEUE_NAMES.attachmentText, {
      correlationId,
      attachmentId,
      workspaceId: attachment.workspaceId,
      reason: 'forced',
    });

    this.logger.info('Attachment text re-extraction forced', {
      attachmentId,
      correlationId,
    });

    return { ...projected, status: 'pending', extractedAt: null, error: null };
  }

  /**
   * Writes, or clears, a human correction of the extracted text (issue #2).
   *
   * Stored in `correctedText`, next to `extractedText` rather than over it: a
   * later re-extraction must never silently discard what a person fixed by
   * hand. `text: null` clears an existing correction, which reverts the
   * effective text seen by both the UI and `exo_attachment_read_text` back to
   * the machine result -- the explicit "discard my correction" the concept
   * asked for, distinct from correcting to an empty string.
   */
  async correctText(
    attachmentId: string,
    userId: string,
    text: string | null,
    correlationId: string,
  ): Promise<AttachmentTextResponse> {
    const { attachment, projected } = await this.readTextState(attachmentId, userId, {
      requireEdit: true,
    });

    if (attachmentTextEngine(attachment.mimeType) === null) {
      throw new AppError(
        'attachment_text_unavailable',
        'This attachment has no extracted text to correct',
      );
    }

    // The answer about the old text says nothing about the new one (ADR-096):
    // the row is unscreened until the worker has asked again.
    const unscreened = { screening: null, screenedAt: null, screenModel: null, screenScore: null };
    const updated = await this.prisma.attachment.update({
      where: { id: attachmentId },
      data:
        text === null
          ? { correctedText: null, textCorrectedAt: null, textCorrectedById: null, ...unscreened }
          : {
              correctedText: text,
              textCorrectedAt: new Date(),
              textCorrectedById: userId,
              ...unscreened,
            },
    });
    await this.queues.enqueue(QUEUE_NAMES.attachmentText, {
      correlationId,
      attachmentId,
      workspaceId: attachment.workspaceId,
      reason: 'screen',
    });

    // The correction is what the search projection carries (issue #101), so
    // fixing a garbled scan has to reach the index as well as the reader.
    // Clearing one does too: the machine result becomes findable again.
    await reindexPageOfAttachment(this.queues, attachment, correlationId);

    return {
      ...projected,
      trust: attachmentTrustFor({
        createdById: updated.createdById,
        readerId: userId,
        correctedById: updated.correctedText === null ? null : updated.textCorrectedById,
        fetchedFromUrl: updated.fetchedFromUrl,
        screening: null,
        markedSafe: false, // a correction is new content no mark covers
      }),
      text: updated.correctedText ?? updated.extractedText,
      correction:
        updated.correctedText === null || updated.textCorrectedById === null
          ? null
          : {
              editedAt: updated.textCorrectedAt?.toISOString() ?? new Date().toISOString(),
              editedById: updated.textCorrectedById,
            },
    };
  }

  /**
   * Authorizes the read and projects the stored row, truthfully and without
   * side effects. `getText` layers the "reading it starts it" behaviour on top;
   * this reports `failed` as failed.
   *
   * `requireEdit` upgrades the authorization check from "can download" to
   * "can edit the text" (`canEditAttachmentText`), for the two write paths
   * above that share this projection.
   */
  private async readTextState(
    attachmentId: string,
    userId: string,
    options?: { requireEdit?: boolean },
  ) {
    // The row as access read it, its text as the reader gets it, and where
    // that text's pages begin (none for a correction, ADR-101).
    const context = await this.access.findAttachmentContext(attachmentId, userId);
    if (context === null) {
      throw new AppError(
        'attachment_access_denied',
        'Attachment does not exist or is not visible to this user',
      );
    }
    assertPolicy(
      options?.requireEdit === true
        ? canEditAttachmentText(context.role, context.attachment, context.attachment.workspaceId)
        : canDownloadAttachment(context.role, context.attachment, context.attachment.workspaceId),
    );

    const { attachment } = context;
    // The reader's own mark, while the content is unchanged (issue #430).
    const marked = await validFileMarks(this.prisma, userId, [attachmentId]);
    const markedSafe = marked.has(attachmentId);
    const projected = projectAttachmentText(attachmentId, attachment, userId, { markedSafe });
    return { attachment, projected, pageStarts: effectivePageStarts(attachment) };
  }
}
