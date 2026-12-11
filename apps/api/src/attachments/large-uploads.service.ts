import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  attachmentDownloadPath,
  attachmentTextEngine,
  type CreateLargeUploadRequest,
  type CreateLargeUploadResponse,
  LARGE_UPLOAD_IDLE_SECONDS,
  LARGE_UPLOAD_PART_URL_SECONDS,
  type LargeUpload,
  type LargeUploadFailure,
  largeUploadFailureSchema,
  type LargeUploadListResponse,
  largeUploadPartSize,
  type LargeUploadResponse,
  QUEUE_NAMES,
  type UploadAttachmentResponse,
} from '@exocortex/contracts';
import { attachmentTextJobOptions, type Prisma, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';
import {
  buildAttachmentKey,
  detectMimeType,
  type ObjectStorage,
  sanitizeFilename,
  type UploadedPart,
} from '@exocortex/storage';

import { API_TOKEN_CREDENTIAL_SELECT } from '../auth/api-token-credential';
import { AppError } from '../common/app-error';
import { API_ENV, LOGGER } from '../common/logger.provider';
import { OBJECT_STORAGE, PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { AttachmentsService } from './attachments.service';
import { CellFilesService } from './cell-files.service';
import { requireUploadRole } from './upload-access';
import { actAsMintingCredential, ticketExpiry, type TicketMinter } from './upload-tickets.service';

/**
 * Domain-separated from every other secret hashed in this database, for the
 * reason `packages/auth/src/upload-ticket.ts` gives: a value valid in one
 * table's hash column must match nothing in another.
 */
const SECRET_PURPOSE = 'attachment-large-upload-parts:';

function hashPartsSecret(secret: string): string {
  return createHash('sha256')
    .update(SECRET_PURPOSE + secret, 'utf8')
    .digest('hex');
}

function looksLikePartsSecret(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

const UPLOAD_SELECT = {
  id: true,
  workspaceId: true,
  documentId: true,
  propertyId: true,
  createdById: true,
  filename: true,
  declaredMimeType: true,
  byteSize: true,
  partSize: true,
  partCount: true,
  storageKey: true,
  s3UploadId: true,
  status: true,
  failureCode: true,
  attachmentId: true,
  expiresAt: true,
  createdAt: true,
  completedAt: true,
} satisfies Prisma.AttachmentLargeUploadSelect;

type UploadRow = Prisma.AttachmentLargeUploadGetPayload<{ select: typeof UPLOAD_SELECT }>;

/** The extension the announced name carries, for the object key only. */
function extensionOf(filename: string): string {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(filename);
  return match?.[1]?.toLowerCase() ?? 'bin';
}

function toContract(row: UploadRow): LargeUpload {
  const failure = largeUploadFailureSchema.safeParse(row.failureCode);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    propertyId: row.propertyId,
    filename: row.filename,
    byteSize: row.byteSize,
    partSize: row.partSize,
    partCount: row.partCount,
    state: row.status === 'OPEN' ? 'open' : row.status === 'COMPLETED' ? 'completed' : 'aborted',
    failureCode: failure.success ? failure.data : null,
    attachmentId: row.attachmentId,
    embedUrl: row.attachmentId === null ? null : attachmentDownloadPath(row.attachmentId),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

/**
 * Large uploads straight into the storage (issue #272).
 *
 * The API holds no byte of the file. Starting an upload creates the storage's
 * multipart upload and a row; each part is PUT by the client to an address
 * signed for that one part; completing reads from the storage which parts
 * arrived (never from the client), checks that they add up to the announced
 * size, joins them, and turns the object into an ordinary attachment through
 * `AttachmentsService.registerStoredObject`. What happens to the file after
 * that (text, preview, screening) is the ordinary path's, bounded by its own
 * size limits.
 *
 * The part addresses are fetched with a secret of their own, like an upload
 * ticket (ADR-064): an agent's script holds no bearer token, and signing a
 * part re-checks the token that started the upload. The secret only lets its
 * holder add parts; finishing, cancelling and reading the upload take the
 * starter's credential.
 */
@Injectable()
export class LargeUploadsService implements OnApplicationBootstrap {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    private readonly access: WorkspaceAccessService,
    private readonly attachments: AttachmentsService,
    private readonly cellFiles: CellFilesService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * A browser PUTs parts to the storage's own origin, which the storage only
   * allows with a CORS rule naming this application. Written at start rather
   * than by hand, so a new bucket or a moved address needs nobody to remember
   * it; not awaited, because the API must start whatever the storage says.
   */
  onApplicationBootstrap(): void {
    void this.storage.ensureUploadCors({ origins: [new URL(this.env.APP_URL).origin] });
  }

  async start(input: {
    workspaceId: string;
    starter: TicketMinter;
    request: CreateLargeUploadRequest;
  }): Promise<CreateLargeUploadResponse> {
    const { request } = input;
    await this.attachments.assertWithinUploadLimit(request.byteSize);
    await requireUploadRole(this.access, {
      workspaceId: input.workspaceId,
      userId: input.starter.userId,
      documentId: request.documentId,
      propertyId: request.propertyId,
    });
    // The announced size against the workspace's storage limit (issue #272,
    // step 1c), so a file that cannot fit is refused before a single part
    // travels. Asked again before the parts are joined.
    await this.attachments.assertStorageRoom(input.workspaceId, request.byteSize);
    await this.attachments.assertAttachTarget(input.workspaceId, request.documentId);
    if (request.propertyId !== null) {
      await this.cellFiles.resolveTarget({
        userId: input.starter.userId,
        documentId: request.documentId,
        propertyId: request.propertyId,
      });
    }

    const partSize = largeUploadPartSize(request.byteSize);
    const partCount = Math.ceil(request.byteSize / partSize);
    const extension = extensionOf(request.filename);
    const filename = sanitizeFilename(request.filename, extension);
    const declared =
      request.mimeType !== null &&
      (ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(request.mimeType)
        ? request.mimeType
        : null;
    const secret = randomBytes(32).toString('base64url');
    const now = Date.now();

    const created = await this.prisma.attachmentLargeUpload.create({
      data: {
        workspaceId: input.workspaceId,
        documentId: request.documentId,
        propertyId: request.propertyId,
        createdById: input.starter.userId,
        apiTokenId: input.starter.apiTokenId ?? null,
        filename,
        declaredMimeType: declared,
        byteSize: request.byteSize,
        partSize,
        partCount,
        // Unique placeholders until the key, which embeds the row's id, exists.
        storageKey: `pending:${randomUUID()}`,
        s3UploadId: 'pending',
        partsSecretHash: hashPartsSecret(secret),
        expiresAt: ticketExpiry(input.starter, now, LARGE_UPLOAD_IDLE_SECONDS),
      },
      select: { id: true },
    });

    const storageKey = buildAttachmentKey({
      workspaceId: input.workspaceId,
      attachmentId: created.id,
      extension,
    });
    let row: UploadRow;
    try {
      const { uploadId } = await this.storage.createMultipartUpload({
        key: storageKey,
        contentType: declared ?? 'application/octet-stream',
        filename,
        metadata: { workspaceId: input.workspaceId, uploadedBy: input.starter.userId },
      });
      row = await this.prisma.attachmentLargeUpload.update({
        where: { id: created.id },
        data: { storageKey, s3UploadId: uploadId },
        select: UPLOAD_SELECT,
      });
    } catch (error) {
      await this.prisma.attachmentLargeUpload.delete({ where: { id: created.id } });
      throw error;
    }

    this.logger.info('Large upload started', {
      uploadId: row.id,
      workspaceId: row.workspaceId,
      byteSize: row.byteSize,
      partCount,
    });
    return {
      upload: toContract(row),
      partsUrl: `${this.env.APP_URL}/api/large-uploads/parts/${secret}/`,
    };
  }

  /**
   * The signed address for one part, for the holder of the parts secret.
   * Every call moves the expiry on, so an upload that keeps going stays open.
   */
  async signPart(secret: string, partNumber: number): Promise<string> {
    if (!looksLikePartsSecret(secret)) throw invalidUpload();
    const now = new Date();
    const row = await this.prisma.attachmentLargeUpload.findUnique({
      where: { partsSecretHash: hashPartsSecret(secret) },
      select: {
        ...UPLOAD_SELECT,
        createdBy: { select: { disabledAt: true } },
        apiToken: { select: API_TOKEN_CREDENTIAL_SELECT },
      },
    });
    if (row?.status !== 'OPEN' || row.expiresAt <= now) throw invalidUpload();
    if (row.createdBy.disabledAt !== null) {
      throw new AppError('user_disabled', 'This account is disabled');
    }
    actAsMintingCredential(row.apiToken, 'write');
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > row.partCount) {
      throw AppError.validation(`The part number must lie between 1 and ${row.partCount}`, {
        partCount: row.partCount,
      });
    }

    await this.prisma.attachmentLargeUpload.update({
      where: { id: row.id },
      data: { expiresAt: new Date(now.getTime() + LARGE_UPLOAD_IDLE_SECONDS * 1_000) },
    });
    return this.storage.createUploadPartUrl({
      key: row.storageKey,
      uploadId: row.s3UploadId,
      partNumber,
      expiresInSeconds: LARGE_UPLOAD_PART_URL_SECONDS,
    });
  }

  /** An upload the caller started, with the parts the storage holds while it is open. */
  async get(uploadId: string, userId: string): Promise<LargeUploadResponse> {
    const row = await this.ownRow(uploadId, userId);
    if (row.status !== 'OPEN') {
      return { upload: toContract(row), uploadedParts: [], uploadedBytes: 0 };
    }
    const parts = await this.storage.listUploadedParts({
      key: row.storageKey,
      uploadId: row.s3UploadId,
    });
    return {
      upload: toContract(row),
      uploadedParts: parts.map((part) => ({
        partNumber: part.partNumber,
        byteSize: part.byteSize,
      })),
      uploadedBytes: parts.reduce((sum, part) => sum + part.byteSize, 0),
    };
  }

  /** The caller's uploads in a workspace from the last seven days, newest first. */
  async list(workspaceId: string, userId: string): Promise<LargeUploadListResponse> {
    await this.access.requireRole(workspaceId, userId);
    const rows = await this.prisma.attachmentLargeUpload.findMany({
      where: {
        workspaceId,
        createdById: userId,
        createdAt: { gt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: UPLOAD_SELECT,
    });
    return { uploads: rows.map(toContract) };
  }

  /**
   * Joins the parts and makes the file an attachment. Which parts exist is
   * asked of the storage, so a client cannot claim a part it never sent.
   */
  async complete(
    uploadId: string,
    userId: string,
    correlationId: string,
  ): Promise<UploadAttachmentResponse> {
    const row = await this.ownRow(uploadId, userId);
    if (row.status !== 'OPEN') {
      throw new AppError('large_upload_ended', 'This upload has already ended', {
        state: toContract(row).state,
      });
    }
    await requireUploadRole(this.access, {
      workspaceId: row.workspaceId,
      userId,
      documentId: row.documentId,
      propertyId: row.propertyId,
    });

    const parts = await this.storage.listUploadedParts({
      key: row.storageKey,
      uploadId: row.s3UploadId,
    });
    const byNumber = new Map(parts.map((part) => [part.partNumber, part]));
    const missing: number[] = [];
    const ordered: UploadedPart[] = [];
    for (let number = 1; number <= row.partCount; number += 1) {
      const part = byNumber.get(number);
      if (part === undefined) missing.push(number);
      else ordered.push(part);
    }
    const uploadedBytes = ordered.reduce((sum, part) => sum + part.byteSize, 0);
    if (missing.length > 0) {
      throw new AppError('large_upload_incomplete', 'Parts of this upload are still missing', {
        missingParts: missing.slice(0, 50),
        missingCount: missing.length,
        uploadedBytes,
      });
    }
    // Every part but the last has exactly the agreed size, and together they
    // are exactly the announced file: anything else is not the file whose
    // size the limit was checked against.
    const wrongSize = ordered.some(
      (part) => part.partNumber < row.partCount && part.byteSize !== row.partSize,
    );
    if (wrongSize || uploadedBytes !== row.byteSize) {
      await this.end(row, 'size_mismatch');
      throw AppError.validation('The parts do not add up to the announced file', {
        byteSize: row.byteSize,
        uploadedBytes,
      });
    }

    // Again at the end: other files may have arrived while the parts did. The
    // upload stays open on a refusal, so freeing room and completing again
    // keeps the parts; the nightly sweep ends it after a day like any other.
    await this.attachments.assertStorageRoom(row.workspaceId, row.byteSize);

    await this.storage.completeMultipartUpload({
      key: row.storageKey,
      uploadId: row.s3UploadId,
      parts: ordered,
    });

    let result: UploadAttachmentResponse | null;
    try {
      result = await this.registerStoredObject({
        workspaceId: row.workspaceId,
        userId,
        documentId: row.documentId,
        propertyId: row.propertyId,
        filename: row.filename,
        declaredMimeType: row.declaredMimeType ?? undefined,
        storageKey: row.storageKey,
        byteSize: row.byteSize,
        correlationId,
      });
    } catch (error) {
      await this.removeObject(row.storageKey);
      await this.markEnded(row.id, 'failed');
      throw error;
    }
    if (result === null) {
      await this.removeObject(row.storageKey);
      await this.markEnded(row.id, 'type_refused');
      throw new AppError(
        'unsupported_media_type',
        'The file type could not be verified or is not allowed',
        { declaredMimeType: row.declaredMimeType },
      );
    }

    await this.prisma.attachmentLargeUpload.update({
      where: { id: row.id },
      data: { status: 'COMPLETED', attachmentId: result.attachment.id, completedAt: new Date() },
    });
    return result;
  }

  /** Cancels an open upload and drops the parts already stored. */
  async abort(uploadId: string, userId: string): Promise<LargeUploadResponse> {
    const row = await this.ownRow(uploadId, userId);
    if (row.status !== 'OPEN') {
      throw new AppError('large_upload_ended', 'This upload has already ended', {
        state: toContract(row).state,
      });
    }
    await this.end(row, 'cancelled');
    return this.get(uploadId, userId);
  }

  /**
   * Turns the joined object into an attachment. Everything the ordinary
   * upload decides is decided here too, from the object rather than from a
   * buffer: the type is read from the first 512 KiB, which is as far as
   * `detectMimeType` ever looks, and the whole file is never held in memory.
   * Only a picture small enough for the ordinary upload gets a preview,
   * because making one reads it whole. Whether its text is read is the
   * extraction's own size limit (`ai.pdfMaxBytes`, `ai.officeMaxBytes`),
   * checked before it reads a byte.
   *
   * Null for a type that is not allowed; the caller removes the object.
   */
  private async registerStoredObject(input: {
    workspaceId: string;
    userId: string;
    documentId: string;
    propertyId: string | null;
    filename: string;
    declaredMimeType: string | undefined;
    storageKey: string;
    byteSize: number;
    correlationId: string;
  }): Promise<UploadAttachmentResponse | null> {
    await requireUploadRole(this.access, input);
    const head = await this.storage.readObjectHead({
      key: input.storageKey,
      byteCount: 512 * 1_024,
    });
    const detected = detectMimeType(head, input.declaredMimeType);
    if (
      detected === null ||
      !(ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(detected.mimeType)
    ) {
      return null;
    }

    await this.attachments.assertAttachTarget(input.workspaceId, input.documentId);
    const cell = input.propertyId === null ? null : await this.cellFiles.resolveTarget(input);
    const filename = sanitizeFilename(input.filename, detected.extension);
    const engine = attachmentTextEngine(detected.mimeType);
    const extractionEnabled =
      engine !== null &&
      (await this.settings.getKey(
        engine === 'pdf' ? 'ai.pdfExtractionEnabled' : 'ai.officeExtractionEnabled',
      ));

    let stored = await this.prisma.attachment.create({
      data: {
        workspaceId: input.workspaceId,
        documentId: input.documentId,
        filename,
        mimeType: detected.mimeType,
        byteSize: input.byteSize,
        storageKey: input.storageKey,
        createdById: input.userId,
        propertyId: cell?.propertyId ?? null,
        ...(extractionEnabled ? { textStatus: 'PENDING' } : {}),
      },
    });
    if (detected.mimeType.startsWith('image/') && input.byteSize <= this.env.MAX_UPLOAD_BYTES) {
      const stream = await this.storage.getObject({ key: input.storageKey });
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      const preview = await this.attachments.storePreview({
        attachmentId: stored.id,
        workspaceId: input.workspaceId,
        userId: input.userId,
        storageKey: input.storageKey,
        filename,
        mimeType: detected.mimeType,
        body: Buffer.concat(chunks),
        correlationId: input.correlationId,
      });
      stored = await this.prisma.attachment.update({ where: { id: stored.id }, data: preview });
    }

    if (extractionEnabled) {
      await this.queues.enqueue(
        QUEUE_NAMES.attachmentText,
        {
          correlationId: input.correlationId,
          attachmentId: stored.id,
          workspaceId: input.workspaceId,
          reason: 'upload',
        },
        await attachmentTextJobOptions(this.prisma, stored.id, 'upload'),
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
    this.logger.info('Large upload stored as attachment', {
      attachmentId: stored.id,
      workspaceId: input.workspaceId,
      byteSize: stored.byteSize,
      mimeType: stored.mimeType,
      correlationId: input.correlationId,
    });
    return this.attachments.uploadResponse(stored);
  }

  private async ownRow(uploadId: string, userId: string): Promise<UploadRow> {
    const row = await this.prisma.attachmentLargeUpload.findFirst({
      where: { id: uploadId, createdById: userId },
      select: UPLOAD_SELECT,
    });
    if (row === null) throw AppError.notFound('Upload');
    // Still able to reach the page it lands on: an upload is not a way to keep
    // looking at a workspace one has left.
    const role =
      row.propertyId === null
        ? await this.access.requireRoleOnPage(row.workspaceId, userId, row.documentId)
        : await this.access.requireRoleAnchoredAt(row.workspaceId, userId, row.documentId);
    if (role === null) throw AppError.notFound('Upload');
    return row;
  }

  private async end(row: UploadRow, failure: LargeUploadFailure): Promise<void> {
    await this.storage.abortMultipartUpload({ key: row.storageKey, uploadId: row.s3UploadId });
    await this.markEnded(row.id, failure);
  }

  private async markEnded(id: string, failure: LargeUploadFailure): Promise<void> {
    await this.prisma.attachmentLargeUpload.update({
      where: { id },
      data: { status: 'ABORTED', failureCode: failure, completedAt: new Date() },
    });
  }

  private async removeObject(key: string): Promise<void> {
    await this.storage.deleteObject({ key }).catch((error: unknown) => {
      this.logger.warn('Could not remove the object of a refused large upload', {
        reason: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

function invalidUpload(): AppError {
  return new AppError('large_upload_invalid', 'This upload address is not valid');
}
