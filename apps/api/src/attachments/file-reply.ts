import { type Readable } from 'node:stream';

import { type FastifyReply } from 'fastify';

import { assertPolicy, canDownloadAttachment, type WorkspaceAccessService } from '@exocortex/auth';
import { type ObjectStorage } from '@exocortex/storage';

import { AppError } from '../common/app-error';

import { type ByteRangeAnswer, resolveByteRange } from './byte-range';
import { type FileDisposition, fileResponseHeaders } from './file-response-headers';

/**
 * A stored file opened for one HTTP answer: the whole object, the bytes a
 * `Range` header asked for, or nothing when it asked past the end
 * (issue #272, ADR-126).
 */
export interface StoredFileDownload {
  filename: string;
  mimeType: string;
  /** The size of the whole file, whatever part of it is sent. */
  byteSize: number;
  answer: ByteRangeAnswer;
  /** Null exactly when the answer is `unsatisfiable`. */
  stream: Readable | null;
}

/**
 * The object a reader may download, or a refusal: the file's own access, which
 * is its page's (ADR-044). `preview` falls back to the original when there is
 * no downscaled copy.
 */
export async function resolveDownloadable(
  access: WorkspaceAccessService,
  attachmentId: string,
  userId: string,
  variant: 'original' | 'preview',
): Promise<{ storageKey: string; filename: string; mimeType: string; byteSize: number }> {
  const context = await access.findAttachmentContext(attachmentId, userId);
  if (context === null) {
    throw new AppError(
      'attachment_access_denied',
      'Attachment does not exist or is not visible to this user',
    );
  }
  const { attachment } = context;
  assertPolicy(canDownloadAttachment(context.role, attachment, attachment.workspaceId));
  const { previewKey, previewMimeType, previewByteSize, filename } = attachment;
  if (
    variant === 'preview' &&
    previewKey !== null &&
    previewMimeType !== null &&
    previewByteSize !== null
  ) {
    return {
      storageKey: previewKey,
      filename,
      mimeType: previewMimeType,
      byteSize: previewByteSize,
    };
  }
  const { storageKey, mimeType, byteSize } = attachment;
  return { storageKey, filename, mimeType, byteSize };
}

/** What the request asked for, as the two headers that decide it. */
export interface RangeRequest {
  range?: string;
  ifRange?: string;
}

/**
 * Opens the part of an object a request asked for. Only the asked bytes are
 * read from the storage, so a seek to the last minute of a 5 GB film costs
 * the last minute, not the film.
 */
export async function openStoredFile(
  storage: ObjectStorage,
  file: { storageKey: string; filename: string; mimeType: string; byteSize: number },
  request: RangeRequest | undefined,
): Promise<StoredFileDownload> {
  const answer = resolveByteRange(request?.range, file.byteSize, request?.ifRange);
  const meta = { filename: file.filename, mimeType: file.mimeType, byteSize: file.byteSize };
  if (answer.kind === 'unsatisfiable') return { ...meta, answer, stream: null };
  const stream = await storage.getObject({
    key: file.storageKey,
    range: answer.kind === 'partial' ? answer.range : undefined,
  });
  return { ...meta, answer, stream };
}

/** The two request headers, read once from Fastify's header object. */
export function rangeRequestOf(
  headers: Record<string, string | string[] | undefined>,
): RangeRequest {
  const first = (value: string | string[] | undefined): string | undefined =>
    Array.isArray(value) ? value[0] : value;
  return { range: first(headers.range), ifRange: first(headers['if-range']) };
}

/**
 * Sends an opened file: 200 with the whole of it, 206 with the part, 416 with
 * none. Every answer says `accept-ranges: bytes`, which is what tells a
 * player that seeking is worth asking for.
 */
export function sendStoredFile(
  reply: FastifyReply,
  download: StoredFileDownload,
  disposition: FileDisposition,
  extraHeaders: Record<string, string> = {},
): void {
  const headers = {
    ...fileResponseHeaders({
      mimeType: download.mimeType,
      byteSize: download.byteSize,
      filename: download.filename,
      disposition,
    }),
    'accept-ranges': 'bytes',
    ...extraHeaders,
  };
  const { answer } = download;
  if (answer.kind === 'unsatisfiable' || download.stream === null) {
    void reply
      .code(416)
      .headers({
        ...headers,
        'content-length': '0',
        'content-range': `bytes */${String(download.byteSize)}`,
      })
      .send();
    return;
  }
  if (answer.kind === 'partial') {
    const { start, end } = answer.range;
    void reply
      .code(206)
      .headers({
        ...headers,
        'content-length': String(end - start + 1),
        'content-range': `bytes ${String(start)}-${String(end)}/${String(download.byteSize)}`,
      })
      .send(download.stream);
    return;
  }
  void reply.headers(headers).send(download.stream);
}
