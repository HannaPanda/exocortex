import { type Readable } from 'node:stream';

export interface PutObjectInput {
  key: string;
  body: Uint8Array | Buffer;
  contentType: string;
  /** Attachment filename used for `Content-Disposition` on download. */
  filename?: string;
  metadata?: Record<string, string>;
}

export interface StoredObject {
  key: string;
  byteSize: number;
  etag: string | null;
  contentType: string;
}

export interface GetObjectInput {
  key: string;
}

/** Inclusive byte positions, as an HTTP `Range` names them. */
export interface ObjectByteRange {
  start: number;
  end: number;
}

export interface ReadObjectInput extends GetObjectInput {
  /**
   * Only these bytes (issue #272): a video player asks for the part it is
   * about to play, and a seek must not wait for everything before it.
   */
  range?: ObjectByteRange;
}

export interface DeleteObjectInput {
  key: string;
}

export interface CopyObjectInput {
  /** The object that already exists. */
  sourceKey: string;
  /** The new object. The source is left as it was. */
  key: string;
  contentType: string;
  filename?: string;
  metadata?: Record<string, string>;
}

export interface DownloadUrlInput {
  key: string;
  /** Seconds the URL stays valid. */
  expiresInSeconds?: number;
  filename?: string;
  /**
   * The type the storage answers with, overriding what was stored with the
   * object: the application's record of a file's type is the one it read from
   * the file's bytes (issue #272).
   */
  contentType?: string;
  /** `Cache-Control` of the storage's answer, so no shared cache keeps it. */
  cacheControl?: string;
}

export interface ObjectHead {
  byteSize: number;
  contentType: string | null;
}

export interface CreateMultipartUploadInput {
  key: string;
  contentType: string;
  filename?: string;
  metadata?: Record<string, string>;
}

export interface UploadedPart {
  partNumber: number;
  byteSize: number;
  etag: string;
}

export interface OpenMultipartUpload {
  key: string;
  uploadId: string;
  initiatedAt: Date | null;
}

/**
 * Storage abstraction used by the application.
 *
 * The only implementation today is S3-compatible (`S3ObjectStorage`, MinIO
 * locally). A different backend only has to implement this interface; see
 * docs/architecture.md, "Adding a storage backend".
 */
export interface ObjectStorage {
  putObject(input: PutObjectInput): Promise<StoredObject>;
  getObject(input: ReadObjectInput): Promise<Readable>;
  deleteObject(input: DeleteObjectInput): Promise<void>;
  /**
   * A second object with the bytes of an existing one, copied by the storage
   * itself: the bytes never pass through the application (issue #316).
   */
  copyObject(input: CopyObjectInput): Promise<void>;
  /** Pre-signed, time-limited URL. Never a public bucket URL. */
  createDownloadUrl(input: DownloadUrlInput): Promise<string>;
  /** Readiness probe used by `GET /health/ready`. */
  healthCheck(): Promise<boolean>;

  /** Size and type of a stored object, without reading it. */
  headObject(input: GetObjectInput): Promise<ObjectHead>;
  /**
   * The first `byteCount` bytes of an object, held in memory. For reading a
   * type from the head of a file that is too large to read whole.
   */
  readObjectHead(input: { key: string; byteCount: number }): Promise<Buffer>;
  /**
   * `length` bytes of an object from `start` on, held in memory; fewer at the
   * end of the object. For reading inside an archive that is far too large to
   * read whole, such as a Notion export (issue #390).
   */
  readObjectRange(input: { key: string; start: number; length: number }): Promise<Buffer>;

  /*
   * A large upload goes into the storage in parts, straight from the client
   * through pre-signed addresses (issue #272): the bytes never pass through
   * the application. The application starts it, signs one address per part,
   * reads which parts arrived and finishes or aborts it.
   */
  createMultipartUpload(input: CreateMultipartUploadInput): Promise<{ uploadId: string }>;
  /** Pre-signed, time-limited address one part is PUT to. */
  createUploadPartUrl(input: {
    key: string;
    uploadId: string;
    partNumber: number;
    expiresInSeconds: number;
  }): Promise<string>;
  /** The parts the storage holds, in part order. */
  listUploadedParts(input: { key: string; uploadId: string }): Promise<UploadedPart[]>;
  completeMultipartUpload(input: {
    key: string;
    uploadId: string;
    parts: readonly UploadedPart[];
  }): Promise<void>;
  /** Drops the parts. An upload the storage no longer knows is not an error. */
  abortMultipartUpload(input: { key: string; uploadId: string }): Promise<void>;
  /** Unfinished multipart uploads under a prefix, for the sweep that ends them. */
  listMultipartUploads(input: { prefix: string }): Promise<OpenMultipartUpload[]>;
  /**
   * Lets a browser on `origins` PUT parts to pre-signed addresses (issue #272).
   * Idempotent; a storage that keeps no CORS rules answers false.
   */
  ensureUploadCors(input: { origins: readonly string[] }): Promise<boolean>;
}

export class ObjectStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ObjectStorageError';
  }
}

/**
 * Builds the storage object key.
 *
 * Keys are always derived server-side from the workspace, the current date and a
 * random identifier. Clients can never choose a key, which prevents both path
 * traversal and cross-workspace overwrites.
 */
export function buildAttachmentKey(input: {
  workspaceId: string;
  attachmentId: string;
  extension: string;
  now?: Date;
}): string {
  const now = input.now ?? new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const safeExtension = /^[a-z0-9]{1,10}$/.test(input.extension) ? input.extension : 'bin';
  return `workspaces/${input.workspaceId}/${year}/${month}/${input.attachmentId}.${safeExtension}`;
}

/**
 * Key of the downscaled copy that belongs to an attachment.
 *
 * Derived from the original's key rather than built from scratch, so the two
 * objects always share a prefix: a workspace's storage stays browsable, and a
 * bucket lifecycle rule written for one of them cannot miss the other.
 */
export function buildAttachmentPreviewKey(input: {
  storageKey: string;
  extension: string;
}): string {
  const safeExtension = /^[a-z0-9]{1,10}$/.test(input.extension) ? input.extension : 'bin';
  const withoutExtension = input.storageKey.replace(/\.[^./]*$/, '');
  return `${withoutExtension}.preview.${safeExtension}`;
}
