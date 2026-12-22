import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { type Prisma, type PrismaClient } from '@exocortex/database';
import {
  type CopyObjectInput,
  type ObjectHead,
  type ObjectStorage,
  type OpenMultipartUpload,
  type PutObjectInput,
  type StoredObject,
  type UploadedPart,
} from '@exocortex/storage';

/**
 * The bucket as a map, for tests that need to see which objects exist: a
 * copied row's files (issue #316) are only copies when their objects are.
 */
export class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, Buffer>();
  readonly copies: CopyObjectInput[] = [];
  /** Unfinished multipart uploads: upload id to key and parts. */
  readonly multipart = new Map<string, { key: string; parts: Map<number, Buffer> }>();

  putObject(input: PutObjectInput): Promise<StoredObject> {
    const body = Buffer.from(input.body);
    this.objects.set(input.key, body);
    return Promise.resolve({
      key: input.key,
      byteSize: body.byteLength,
      etag: null,
      contentType: input.contentType,
    });
  }

  getObject(input: { key: string; range?: { start: number; end: number } }): Promise<Readable> {
    const body = this.objects.get(input.key);
    if (body === undefined) return Promise.reject(new Error(`no object ${input.key}`));
    const bytes =
      input.range === undefined ? body : body.subarray(input.range.start, input.range.end + 1);
    return Promise.resolve(Readable.from([bytes]));
  }

  deleteObject(input: { key: string }): Promise<void> {
    this.objects.delete(input.key);
    return Promise.resolve();
  }

  copyObject(input: CopyObjectInput): Promise<void> {
    const body = this.objects.get(input.sourceKey);
    if (body === undefined) return Promise.reject(new Error(`no object ${input.sourceKey}`));
    this.objects.set(input.key, body);
    this.copies.push(input);
    return Promise.resolve();
  }

  createDownloadUrl(input: { key: string }): Promise<string> {
    return Promise.resolve(`memory://${input.key}`);
  }

  healthCheck(): Promise<boolean> {
    return Promise.resolve(true);
  }

  headObject(input: { key: string }): Promise<ObjectHead> {
    const body = this.objects.get(input.key);
    if (body === undefined) return Promise.reject(new Error(`no object ${input.key}`));
    return Promise.resolve({ byteSize: body.byteLength, contentType: null });
  }

  readObjectHead(input: { key: string; byteCount: number }): Promise<Buffer> {
    const body = this.objects.get(input.key);
    if (body === undefined) return Promise.reject(new Error(`no object ${input.key}`));
    return Promise.resolve(body.subarray(0, input.byteCount));
  }

  readObjectRange(input: { key: string; start: number; length: number }): Promise<Buffer> {
    const body = this.objects.get(input.key);
    if (body === undefined) return Promise.reject(new Error(`no object ${input.key}`));
    return Promise.resolve(body.subarray(input.start, input.start + input.length));
  }

  createMultipartUpload(input: { key: string }): Promise<{ uploadId: string }> {
    const uploadId = randomUUID();
    this.multipart.set(uploadId, { key: input.key, parts: new Map() });
    return Promise.resolve({ uploadId });
  }

  /** Stands in for the client's PUT to a signed address. */
  putPart(uploadId: string, partNumber: number, body: Buffer): void {
    const upload = this.multipart.get(uploadId);
    if (upload === undefined) throw new Error(`no upload ${uploadId}`);
    upload.parts.set(partNumber, body);
  }

  createUploadPartUrl(input: { uploadId: string; partNumber: number }): Promise<string> {
    return Promise.resolve(`memory://parts/${input.uploadId}/${String(input.partNumber)}`);
  }

  listUploadedParts(input: { uploadId: string }): Promise<UploadedPart[]> {
    const upload = this.multipart.get(input.uploadId);
    if (upload === undefined) return Promise.reject(new Error(`no upload ${input.uploadId}`));
    return Promise.resolve(
      [...upload.parts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([partNumber, body]) => ({
          partNumber,
          byteSize: body.byteLength,
          etag: `"${String(partNumber)}"`,
        })),
    );
  }

  completeMultipartUpload(input: {
    uploadId: string;
    parts: readonly UploadedPart[];
  }): Promise<void> {
    const upload = this.multipart.get(input.uploadId);
    if (upload === undefined) return Promise.reject(new Error(`no upload ${input.uploadId}`));
    const bodies = input.parts.map((part) => upload.parts.get(part.partNumber) ?? Buffer.alloc(0));
    this.objects.set(upload.key, Buffer.concat(bodies));
    this.multipart.delete(input.uploadId);
    return Promise.resolve();
  }

  abortMultipartUpload(input: { uploadId: string }): Promise<void> {
    this.multipart.delete(input.uploadId);
    return Promise.resolve();
  }

  listMultipartUploads(input: { prefix: string }): Promise<OpenMultipartUpload[]> {
    return Promise.resolve(
      [...this.multipart.entries()]
        .filter(([, upload]) => upload.key.startsWith(input.prefix))
        .map(([uploadId, upload]) => ({ key: upload.key, uploadId, initiatedAt: null })),
    );
  }

  ensureUploadCors(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * A file in a FILES cell as an upload leaves it, written straight to the
 * table and the bucket: the row, the mark, the object and, when given, the
 * text and the preview. The tests that use it are about what happens to such
 * a file afterwards, not about the upload.
 */
export async function seedCellFile(
  prisma: PrismaClient,
  storage: MemoryStorage,
  input: {
    workspaceId: string;
    rowId: string | null;
    propertyId: string | null;
    createdById: string;
    filename: string;
    mimeType: string;
    body: Buffer;
    extension: string;
    preview?: Buffer;
    text?: Partial<Prisma.AttachmentUncheckedCreateInput>;
  },
): Promise<{ id: string; storageKey: string; previewKey: string | null }> {
  const created = await prisma.attachment.create({
    data: {
      workspaceId: input.workspaceId,
      documentId: input.rowId,
      propertyId: input.propertyId,
      filename: input.filename,
      mimeType: input.mimeType,
      byteSize: input.body.byteLength,
      storageKey: `pending:${randomUUID()}`,
      createdById: input.createdById,
      ...input.text,
    },
  });
  const storageKey = `workspaces/${input.workspaceId}/2026/11/${created.id}.${input.extension}`;
  const previewKey =
    input.preview === undefined ? null : storageKey.replace(/\.[^.]+$/, '.preview.webp');
  storage.objects.set(storageKey, input.body);
  if (input.preview !== undefined && previewKey !== null) {
    storage.objects.set(previewKey, input.preview);
  }
  await prisma.attachment.update({
    where: { id: created.id },
    data: {
      storageKey,
      ...(previewKey === null || input.preview === undefined
        ? {}
        : {
            previewKey,
            previewMimeType: 'image/webp',
            previewByteSize: input.preview.byteLength,
          }),
    },
  });
  return { id: created.id, storageKey, previewKey };
}
