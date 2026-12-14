import { type Readable } from 'node:stream';

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  type CORSRule,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetBucketCorsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { type Logger } from '@exocortex/logger';

import {
  type CopyObjectInput,
  type CreateMultipartUploadInput,
  type DeleteObjectInput,
  type DownloadUrlInput,
  type GetObjectInput,
  type ObjectHead,
  type ObjectStorage,
  ObjectStorageError,
  type OpenMultipartUpload,
  type PutObjectInput,
  type ReadObjectInput,
  type StoredObject,
  type UploadedPart,
} from './object-storage';

/** The one CORS rule this application owns on its bucket; others are kept. */
const UPLOAD_CORS_RULE_ID = 'exocortex-browser-uploads';

function errorName(error: unknown): string | null {
  return error !== null && typeof error === 'object' && 'name' in error
    ? String((error as { name: unknown }).name)
    : null;
}

export interface S3ObjectStorageOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** MinIO requires path-style addressing. */
  forcePathStyle: boolean;
  logger: Logger;
  defaultDownloadExpirySeconds?: number;
}

function contentDisposition(filename: string | undefined): string | undefined {
  if (filename === undefined) return undefined;
  // RFC 5987 encoding so non-ASCII filenames survive.
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** S3-compatible implementation. Used with MinIO locally and any S3 provider in production. */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;
  /**
   * Signs the part addresses a client PUTs to (issue #272). Its own client,
   * because the SDK's default checksum mode would sign a checksum of the empty
   * body into every address, which the real part then fails; the addresses
   * carry no checksum and the storage checks each part's length instead.
   */
  private readonly presignClient: S3Client;
  private readonly bucket: string;
  private readonly logger: Logger;
  private readonly defaultExpiry: number;

  constructor(options: S3ObjectStorageOptions) {
    this.bucket = options.bucket;
    this.logger = options.logger.child({ component: 's3-object-storage' });
    this.defaultExpiry = options.defaultDownloadExpirySeconds ?? 300;
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: options.forcePathStyle,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
    this.presignClient = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: options.forcePathStyle,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  async putObject(input: PutObjectInput): Promise<StoredObject> {
    try {
      const result = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Body: input.body,
          ContentType: input.contentType,
          ContentDisposition: contentDisposition(input.filename),
          Metadata: input.metadata,
        }),
      );
      this.logger.debug('Object stored', { key: input.key, byteSize: input.body.byteLength });
      return {
        key: input.key,
        byteSize: input.body.byteLength,
        etag: result.ETag ?? null,
        contentType: input.contentType,
      };
    } catch (error) {
      this.logger.error('Failed to store object', error, { key: input.key });
      throw new ObjectStorageError(`Failed to store object "${input.key}"`, { cause: error });
    }
  }

  async getObject(input: ReadObjectInput): Promise<Readable> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Range:
            input.range === undefined
              ? undefined
              : `bytes=${String(input.range.start)}-${String(input.range.end)}`,
        }),
      );
      const body = result.Body;
      if (body === undefined) {
        throw new ObjectStorageError(`Object "${input.key}" has no body`);
      }
      // In Node the SDK returns a Readable; the union also covers browser types.
      return body as Readable;
    } catch (error) {
      if (error instanceof ObjectStorageError) throw error;
      this.logger.error('Failed to read object', error, { key: input.key });
      throw new ObjectStorageError(`Failed to read object "${input.key}"`, { cause: error });
    }
  }

  async deleteObject(input: DeleteObjectInput): Promise<void> {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: input.key }));
      this.logger.debug('Object deleted', { key: input.key });
    } catch (error) {
      this.logger.error('Failed to delete object', error, { key: input.key });
      throw new ObjectStorageError(`Failed to delete object "${input.key}"`, { cause: error });
    }
  }

  async copyObject(input: CopyObjectInput): Promise<void> {
    try {
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          // Keys are built server-side from ids and dates, so encoding each
          // segment is all the escaping `CopySource` needs.
          CopySource: `${this.bucket}/${input.sourceKey.split('/').map(encodeURIComponent).join('/')}`,
          // REPLACE, so the copy carries its own disposition and metadata
          // rather than the source's.
          MetadataDirective: 'REPLACE',
          ContentType: input.contentType,
          ContentDisposition: contentDisposition(input.filename),
          Metadata: input.metadata,
        }),
      );
      this.logger.debug('Object copied', { sourceKey: input.sourceKey, key: input.key });
    } catch (error) {
      this.logger.error('Failed to copy object', error, {
        sourceKey: input.sourceKey,
        key: input.key,
      });
      throw new ObjectStorageError(`Failed to copy object "${input.sourceKey}"`, { cause: error });
    }
  }

  async createDownloadUrl(input: DownloadUrlInput): Promise<string> {
    try {
      // The presigning client, so no checksum mode is signed into an address
      // that a browser or `curl` will request without it.
      return await getSignedUrl(
        this.presignClient,
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          ResponseContentDisposition: contentDisposition(input.filename),
          ResponseContentType: input.contentType,
          ResponseCacheControl: input.cacheControl,
        }),
        { expiresIn: input.expiresInSeconds ?? this.defaultExpiry },
      );
    } catch (error) {
      this.logger.error('Failed to sign download URL', error, { key: input.key });
      throw new ObjectStorageError(`Failed to sign download URL for "${input.key}"`, {
        cause: error,
      });
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch (error) {
      this.logger.warn('Object storage health check failed', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async headObject(input: GetObjectInput): Promise<ObjectHead> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: input.key }),
      );
      return { byteSize: result.ContentLength ?? 0, contentType: result.ContentType ?? null };
    } catch (error) {
      this.logger.error('Failed to read object head', error, { key: input.key });
      throw new ObjectStorageError(`Failed to read object "${input.key}"`, { cause: error });
    }
  }

  async readObjectHead(input: { key: string; byteCount: number }): Promise<Buffer> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Range: `bytes=0-${String(Math.max(0, input.byteCount - 1))}`,
        }),
      );
      if (result.Body === undefined) return Buffer.alloc(0);
      return Buffer.from(await result.Body.transformToByteArray());
    } catch (error) {
      this.logger.error('Failed to read object head bytes', error, { key: input.key });
      throw new ObjectStorageError(`Failed to read object "${input.key}"`, { cause: error });
    }
  }

  async readObjectRange(input: { key: string; start: number; length: number }): Promise<Buffer> {
    if (input.length <= 0) return Buffer.alloc(0);
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Range: `bytes=${String(input.start)}-${String(input.start + input.length - 1)}`,
        }),
      );
      if (result.Body === undefined) return Buffer.alloc(0);
      return Buffer.from(await result.Body.transformToByteArray());
    } catch (error) {
      this.logger.error('Failed to read object range', error, { key: input.key });
      throw new ObjectStorageError(`Failed to read object "${input.key}"`, { cause: error });
    }
  }

  async createMultipartUpload(input: CreateMultipartUploadInput): Promise<{ uploadId: string }> {
    try {
      const result = await this.client.send(
        new CreateMultipartUploadCommand({
          Bucket: this.bucket,
          Key: input.key,
          ContentType: input.contentType,
          ContentDisposition: contentDisposition(input.filename),
          Metadata: input.metadata,
        }),
      );
      if (result.UploadId === undefined) {
        throw new ObjectStorageError(`No upload id for "${input.key}"`);
      }
      return { uploadId: result.UploadId };
    } catch (error) {
      if (error instanceof ObjectStorageError) throw error;
      this.logger.error('Failed to start multipart upload', error, { key: input.key });
      throw new ObjectStorageError(`Failed to start an upload of "${input.key}"`, {
        cause: error,
      });
    }
  }

  async createUploadPartUrl(input: {
    key: string;
    uploadId: string;
    partNumber: number;
    expiresInSeconds: number;
  }): Promise<string> {
    try {
      return await getSignedUrl(
        this.presignClient,
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: input.key,
          UploadId: input.uploadId,
          PartNumber: input.partNumber,
        }),
        { expiresIn: input.expiresInSeconds },
      );
    } catch (error) {
      this.logger.error('Failed to sign part URL', error, { key: input.key });
      throw new ObjectStorageError(`Failed to sign a part address for "${input.key}"`, {
        cause: error,
      });
    }
  }

  async listUploadedParts(input: { key: string; uploadId: string }): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let marker: string | undefined;
    try {
      for (;;) {
        const page = await this.client.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: input.key,
            UploadId: input.uploadId,
            PartNumberMarker: marker,
          }),
        );
        for (const part of page.Parts ?? []) {
          if (part.PartNumber === undefined || part.ETag === undefined) continue;
          parts.push({
            partNumber: part.PartNumber,
            byteSize: part.Size ?? 0,
            etag: part.ETag,
          });
        }
        if (page.IsTruncated !== true || page.NextPartNumberMarker === undefined) break;
        marker = page.NextPartNumberMarker;
      }
    } catch (error) {
      this.logger.error('Failed to list uploaded parts', error, { key: input.key });
      throw new ObjectStorageError(`Failed to list the parts of "${input.key}"`, {
        cause: error,
      });
    }
    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(input: {
    key: string;
    uploadId: string;
    parts: readonly UploadedPart[];
  }): Promise<void> {
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: input.key,
          UploadId: input.uploadId,
          MultipartUpload: {
            Parts: input.parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })),
          },
        }),
      );
    } catch (error) {
      this.logger.error('Failed to complete multipart upload', error, { key: input.key });
      throw new ObjectStorageError(`Failed to complete the upload of "${input.key}"`, {
        cause: error,
      });
    }
  }

  async abortMultipartUpload(input: { key: string; uploadId: string }): Promise<void> {
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: input.key,
          UploadId: input.uploadId,
        }),
      );
    } catch (error) {
      if (errorName(error) === 'NoSuchUpload') return;
      this.logger.error('Failed to abort multipart upload', error, { key: input.key });
      throw new ObjectStorageError(`Failed to abort the upload of "${input.key}"`, {
        cause: error,
      });
    }
  }

  async listMultipartUploads(input: { prefix: string }): Promise<OpenMultipartUpload[]> {
    const uploads: OpenMultipartUpload[] = [];
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;
    try {
      for (;;) {
        const page = await this.client.send(
          new ListMultipartUploadsCommand({
            Bucket: this.bucket,
            Prefix: input.prefix,
            KeyMarker: keyMarker,
            UploadIdMarker: uploadIdMarker,
          }),
        );
        for (const upload of page.Uploads ?? []) {
          if (upload.Key === undefined || upload.UploadId === undefined) continue;
          uploads.push({
            key: upload.Key,
            uploadId: upload.UploadId,
            initiatedAt: upload.Initiated ?? null,
          });
        }
        if (page.IsTruncated !== true) break;
        keyMarker = page.NextKeyMarker;
        uploadIdMarker = page.NextUploadIdMarker;
      }
    } catch (error) {
      this.logger.error('Failed to list multipart uploads', error, { prefix: input.prefix });
      throw new ObjectStorageError('Failed to list unfinished uploads', { cause: error });
    }
    return uploads;
  }

  async ensureUploadCors(input: { origins: readonly string[] }): Promise<boolean> {
    const wanted: CORSRule = {
      ID: UPLOAD_CORS_RULE_ID,
      AllowedMethods: ['PUT'],
      AllowedOrigins: [...input.origins],
      AllowedHeaders: ['*'],
      ExposeHeaders: ['ETag'],
      MaxAgeSeconds: 3_600,
    };
    try {
      let existing: CORSRule[] = [];
      try {
        const current = await this.client.send(new GetBucketCorsCommand({ Bucket: this.bucket }));
        existing = current.CORSRules ?? [];
      } catch (error) {
        if (errorName(error) !== 'NoSuchCORSConfiguration') throw error;
      }
      const ours = existing.find((rule) => rule.ID === UPLOAD_CORS_RULE_ID);
      if (
        ours !== undefined &&
        JSON.stringify([...(ours.AllowedOrigins ?? [])].sort()) ===
          JSON.stringify([...input.origins].sort()) &&
        JSON.stringify(ours.AllowedMethods) === JSON.stringify(wanted.AllowedMethods)
      ) {
        return true;
      }
      await this.client.send(
        new PutBucketCorsCommand({
          Bucket: this.bucket,
          CORSConfiguration: {
            CORSRules: [...existing.filter((rule) => rule.ID !== UPLOAD_CORS_RULE_ID), wanted],
          },
        }),
      );
      this.logger.info('Bucket CORS rule for browser uploads written', {
        origins: input.origins.length,
      });
      return true;
    } catch (error) {
      this.logger.warn('Bucket CORS rule for browser uploads could not be written', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  destroy(): void {
    this.client.destroy();
    this.presignClient.destroy();
  }
}
