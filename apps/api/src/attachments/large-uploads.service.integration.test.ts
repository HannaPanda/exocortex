import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { generateApiToken, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { LARGE_UPLOAD_MIN_PART_BYTES } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';

import { currentPageScopeRestriction, runWithRequestContext } from '../common/correlation';
import { OutboxService } from '../common/outbox.service';
import { type RealtimeService } from '../realtime/realtime.service';

import { AttachmentsService } from './attachments.service';
import { CellFilesService } from './cell-files.service';
import { LargeUploadsService } from './large-uploads.service';
import { MemoryStorage } from './memory-storage.test-support';
import { storageUsedBytes } from './storage-quota';
import { type TicketMinter } from './upload-tickets.service';

/**
 * Large uploads (issue #272, ADR-113) against the real database, with the
 * real `AttachmentsService` behind them and the bucket as a map. The parts are
 * put straight into the map, where a client's PUT to a signed address would
 * put them.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });
const PART = LARGE_UPLOAD_MIN_PART_BYTES;

let prisma: PrismaClient;
let storage: MemoryStorage;
let uploads: LargeUploadsService;
let workspaceId: string;
let ownerId: string;
let strangerId: string;
let pageId: string;
let maxUploadBytes = 10 * 1_024 * 1_024 * 1_024;
let workspaceStorageLimitBytes = 0;
const createdTokenIds: string[] = [];

function inRequest<T>(operation: () => Promise<T>): Promise<T> {
  return runWithRequestContext(
    {
      correlationId: `large-upload-test-${Math.random().toString(36).slice(2)}`,
    } as Parameters<typeof runWithRequestContext>[0],
    operation,
  );
}

function starter(tokenId?: string): TicketMinter {
  return {
    userId: ownerId,
    credential: tokenId === undefined ? 'session' : 'api_token',
    apiTokenId: tokenId,
    credentialExpiresAt: new Date('2999-01-01'),
  };
}

function secretOf(partsUrl: string): string {
  const parts = partsUrl.split('/');
  return parts[parts.length - 2] ?? '';
}

/** A PDF of `size` bytes: the magic at the start, filler after it. */
function pdfBytes(size: number): Buffer {
  const body = Buffer.alloc(size, 0x20);
  body.write('%PDF-1.7\n', 0);
  return body;
}

async function start(byteSize: number, filename = 'video.pdf') {
  return inRequest(() =>
    uploads.start({
      workspaceId,
      starter: starter(),
      request: { documentId: pageId, propertyId: null, filename, byteSize, mimeType: null },
    }),
  );
}

/** Puts the parts of `body` into the storage, as the client would. */
async function sendParts(uploadId: string, body: Buffer, only?: number[]): Promise<void> {
  const row = await prisma.attachmentLargeUpload.findUniqueOrThrow({ where: { id: uploadId } });
  for (let number = 1; number <= row.partCount; number += 1) {
    if (only !== undefined && !only.includes(number)) continue;
    storage.putPart(
      row.s3UploadId,
      number,
      body.subarray((number - 1) * row.partSize, number * row.partSize),
    );
  }
}

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  storage = new MemoryStorage();
  const access = new WorkspaceAccessService(prisma, { current: currentPageScopeRestriction });
  const env = { MAX_UPLOAD_BYTES: 1_024 * 1_024, APP_URL: 'https://exocortex.test' } as ApiEnv;
  const settings = {
    getKey: async (key: string) => (key === 'attachments.maxUploadBytes' ? maxUploadBytes : false),
    forWorkspace: async () => ({
      settings: { 'attachments.workspaceStorageLimitBytes': workspaceStorageLimitBytes },
    }),
  };
  const cellFiles = new CellFilesService(prisma, access, new OutboxService(prisma, logger), {
    emit: async () => undefined,
  } as unknown as RealtimeService);
  const attachments = new AttachmentsService(
    prisma,
    storage,
    env,
    logger,
    // Extraction is switched off by the settings stand-in, so nothing is queued.
    {} as unknown as ConstructorParameters<typeof AttachmentsService>[4],
    access,
    new OutboxService(prisma, logger),
    settings as unknown as ConstructorParameters<typeof AttachmentsService>[7],
    cellFiles,
  );
  uploads = new LargeUploadsService(
    prisma,
    storage,
    env,
    logger,
    // Extraction is switched off by the settings stand-in, so nothing is queued.
    {} as unknown as ConstructorParameters<typeof LargeUploadsService>[4],
    access,
    attachments,
    cellFiles,
    settings as unknown as ConstructorParameters<typeof LargeUploadsService>[8],
  );

  const suffix = Date.now().toString(36);
  const [owner, stranger] = await Promise.all([
    prisma.user.create({
      data: { email: `large-owner-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
    }),
    prisma.user.create({
      data: {
        email: `large-stranger-${suffix}@exocortex.test`,
        name: 'Stranger',
        emailVerified: true,
      },
    }),
  ]);
  ownerId = owner.id;
  strangerId = stranger.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Large uploads ${suffix}`,
      slug: `large-uploads-${suffix}`,
      members: { create: [{ userId: ownerId, role: 'MEMBER' }] },
    },
  });
  workspaceId = workspace.id;
  const page = await prisma.document.create({
    data: {
      workspaceId,
      title: 'Ziel',
      orderKey: 'a0',
      createdById: ownerId,
      updatedById: ownerId,
    },
  });
  pageId = page.id;
});

afterAll(async () => {
  await prisma.apiToken.deleteMany({ where: { id: { in: createdTokenIds } } });
  await prisma.workspace.delete({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, strangerId] } } });
  await prisma.$disconnect();
});

describe('a large upload', () => {
  it('joins the parts the storage holds into an attachment on the page', async () => {
    const body = pdfBytes(2 * PART + 1_000);
    const started = await start(body.byteLength);
    expect(started.upload.partCount).toBe(3);
    expect(started.upload.state).toBe('open');
    expect(started.partsUrl.startsWith('https://exocortex.test/api/large-uploads/parts/')).toBe(
      true,
    );

    const url = await inRequest(() => uploads.signPart(secretOf(started.partsUrl), 2));
    expect(url).toContain('/2');

    await sendParts(started.upload.id, body, [1, 3]);
    const half = await uploads.get(started.upload.id, ownerId);
    expect(half.uploadedParts.map((part) => part.partNumber)).toEqual([1, 3]);
    await expect(
      inRequest(() => uploads.complete(started.upload.id, ownerId, 'test')),
    ).rejects.toMatchObject({ code: 'large_upload_incomplete' });

    await sendParts(started.upload.id, body, [2]);
    const result = await inRequest(() => uploads.complete(started.upload.id, ownerId, 'test'));
    expect(result.attachment.mimeType).toBe('application/pdf');
    expect(result.attachment.byteSize).toBe(body.byteLength);
    expect(result.attachment.documentId).toBe(pageId);

    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: result.attachment.id } });
    expect(storage.objects.get(row.storageKey)?.equals(body)).toBe(true);
    const ended = await uploads.get(started.upload.id, ownerId);
    expect(ended.upload.state).toBe('completed');
    expect(ended.upload.attachmentId).toBe(result.attachment.id);
    await expect(
      inRequest(() => uploads.signPart(secretOf(started.partsUrl), 1)),
    ).rejects.toMatchObject({ code: 'large_upload_invalid' });
  });

  it('records a file above 2 GiB with its exact size', async () => {
    const started = await start(5 * 1_024 * 1_024 * 1_024 + 7);
    expect(started.upload.byteSize).toBe(5 * 1_024 * 1_024 * 1_024 + 7);
    await inRequest(() => uploads.abort(started.upload.id, ownerId));
  });

  it('refuses a file above the limit before anything is stored', async () => {
    maxUploadBytes = 30 * 1_024 * 1_024;
    try {
      await expect(start(31 * 1_024 * 1_024)).rejects.toMatchObject({
        code: 'payload_too_large',
        details: { maxBytes: 30 * 1_024 * 1_024 },
      });
    } finally {
      maxUploadBytes = 10 * 1_024 * 1_024 * 1_024;
    }
  });

  it('holds the workspace to its storage limit at the start and again at the end', async () => {
    const used = await storageUsedBytes(prisma, workspaceId);
    const body = pdfBytes(PART + 1_000);
    workspaceStorageLimitBytes = used + body.byteLength;
    try {
      await expect(start(body.byteLength + 1)).rejects.toMatchObject({
        code: 'storage_limit_reached',
        details: {
          limitBytes: used + body.byteLength,
          usedBytes: used,
          requestedBytes: body.byteLength + 1,
        },
      });

      // Fits at the start, and no longer once the limit came down meanwhile:
      // the upload stays open, so the parts are kept for a later attempt.
      const started = await start(body.byteLength);
      await sendParts(started.upload.id, body);
      workspaceStorageLimitBytes = used + body.byteLength - 1;
      await expect(
        inRequest(() => uploads.complete(started.upload.id, ownerId, 'test')),
      ).rejects.toMatchObject({ code: 'storage_limit_reached' });
      expect((await uploads.get(started.upload.id, ownerId)).upload.state).toBe('open');

      workspaceStorageLimitBytes = used + body.byteLength;
      const result = await inRequest(() => uploads.complete(started.upload.id, ownerId, 'test'));
      expect(result.attachment.byteSize).toBe(body.byteLength);
    } finally {
      workspaceStorageLimitBytes = 0;
    }
  });

  it('refuses a type that is not allowed and removes the joined object', async () => {
    const body = Buffer.alloc(PART + 10, 0x00);
    const started = await start(body.byteLength, 'programm.exe');
    await sendParts(started.upload.id, body);
    await expect(
      inRequest(() => uploads.complete(started.upload.id, ownerId, 'test')),
    ).rejects.toMatchObject({ code: 'unsupported_media_type' });
    const row = await prisma.attachmentLargeUpload.findUniqueOrThrow({
      where: { id: started.upload.id },
    });
    expect(row.status).toBe('ABORTED');
    expect(row.failureCode).toBe('type_refused');
    expect(storage.objects.has(row.storageKey)).toBe(false);
  });

  it('ends an upload whose parts do not add up to the announced size', async () => {
    const started = await start(PART + 100);
    const row = await prisma.attachmentLargeUpload.findUniqueOrThrow({
      where: { id: started.upload.id },
    });
    storage.putPart(row.s3UploadId, 1, pdfBytes(PART));
    storage.putPart(row.s3UploadId, 2, Buffer.alloc(50));
    await expect(
      inRequest(() => uploads.complete(started.upload.id, ownerId, 'test')),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect((await uploads.get(started.upload.id, ownerId)).upload.failureCode).toBe(
      'size_mismatch',
    );
    expect(storage.multipart.has(row.s3UploadId)).toBe(false);
  });

  it('cancels and drops the parts; nobody else sees the upload', async () => {
    const started = await start(PART * 2);
    await sendParts(started.upload.id, pdfBytes(PART * 2), [1]);
    await expect(uploads.get(started.upload.id, strangerId)).rejects.toMatchObject({
      code: 'not_found',
    });
    const cancelled = await inRequest(() => uploads.abort(started.upload.id, ownerId));
    expect(cancelled.upload.state).toBe('aborted');
    expect(cancelled.upload.failureCode).toBe('cancelled');
    await expect(
      inRequest(() => uploads.signPart(secretOf(started.partsUrl), 1)),
    ).rejects.toMatchObject({ code: 'large_upload_invalid' });
    const listed = await uploads.list(workspaceId, ownerId);
    expect(listed.uploads.some((upload) => upload.id === started.upload.id)).toBe(true);
  });

  it('stops signing parts once the token that started it is revoked', async () => {
    const generated = generateApiToken();
    const token = await prisma.apiToken.create({
      data: {
        userId: ownerId,
        name: 'large upload test',
        tokenHash: generated.tokenHash,
        prefix: generated.prefix,
        scopes: ['write'],
      },
    });
    createdTokenIds.push(token.id);
    const started = await inRequest(() =>
      uploads.start({
        workspaceId,
        starter: starter(token.id),
        request: {
          documentId: pageId,
          propertyId: null,
          filename: 'a.pdf',
          byteSize: PART + 1,
          mimeType: 'application/pdf',
        },
      }),
    );
    const secret = secretOf(started.partsUrl);
    await expect(inRequest(() => uploads.signPart(secret, 1))).resolves.toContain('/1');
    await expect(inRequest(() => uploads.signPart(secret, 3))).rejects.toMatchObject({
      code: 'validation_failed',
    });
    await prisma.apiToken.update({ where: { id: token.id }, data: { revokedAt: new Date() } });
    await expect(inRequest(() => uploads.signPart(secret, 1))).rejects.toMatchObject({
      code: 'api_token_invalid',
    });
  });
});
