import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { attachmentDownloadPath } from '@exocortex/contracts';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { proseMirrorJsonToYjsState } from '@exocortex/editor';
import { createLogger, type Logger } from '@exocortex/logger';
import { QueueRegistry, testQueuePrefix } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { AttachmentsService } from '../attachments/attachments.service';
import { CellFilesService } from '../attachments/cell-files.service';
import { storageUsedBytes } from '../attachments/storage-quota';
import { OutboxService } from '../common/outbox.service';
import { type SettingsService } from '../platform/settings.service';
import { type RealtimeService } from '../realtime/realtime.service';

import { DeletedFilesService } from './deleted-files.service';
import { type DocumentContentService } from './document-content.service';

/**
 * The trash for files (issue #413), against the real database; the object
 * store and the page write are stood in, because what matters is which objects
 * go and what the page is asked to append.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });
const correlationId = 'deleted-files-test';
const suffix = Date.now().toString(36);

let prisma: PrismaClient;
let queues: QueueRegistry;
let attachments: AttachmentsService;
let trash: DeletedFilesService;
let workspaceId: string;
let ownerId: string;
let memberId: string;
let guestId: string;
let strangerId: string;

const deletedKeys: string[] = [];
const appended: { documentId: string; markdown: string; mode: string }[] = [];

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  queues = new QueueRegistry({
    redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
    logger,
    prefix: testQueuePrefix('api-deleted-files'),
  });
  const access = new WorkspaceAccessService(prisma);
  const outbox = new OutboxService(prisma, logger);
  const realtime = {
    emit: async () => undefined,
    revoke: async () => undefined,
  } as unknown as RealtimeService;
  const storage = {
    deleteObject: async ({ key }: { key: string }) => {
      deletedKeys.push(key);
    },
  } as unknown as ObjectStorage;
  const settings = {
    get: async () => ({ 'retention.deletedFileDays': 30 }),
  } as unknown as SettingsService;
  const cells = new CellFilesService(prisma, access, outbox, realtime);
  attachments = new AttachmentsService(
    prisma,
    storage,
    {} as ApiEnv,
    logger,
    queues,
    access,
    outbox,
    settings,
    cells,
  );
  const content = {
    write: async (input: {
      documentId: string;
      request: { markdown: string; mode: string };
    }): Promise<void> => {
      if (writeFails) throw new Error('page is not writable');
      appended.push({ documentId: input.documentId, ...input.request });
    },
  } as unknown as DocumentContentService;
  trash = new DeletedFilesService(
    prisma,
    queues,
    logger,
    storage,
    access,
    outbox,
    settings,
    cells,
    content,
  );

  const users = await Promise.all(
    ['owner', 'member', 'guest', 'stranger'].map((name) =>
      prisma.user.create({
        data: {
          email: `deleted-files-${name}-${suffix}@exocortex.test`,
          name,
          emailVerified: true,
        },
      }),
    ),
  );
  [ownerId, memberId, guestId, strangerId] = users.map((user) => user.id) as [
    string,
    string,
    string,
    string,
  ];
  workspaceId = (
    await prisma.workspace.create({
      data: {
        name: `Deleted files ${suffix}`,
        slug: `deleted-files-${suffix}`,
        members: {
          create: [
            { userId: ownerId, role: 'OWNER' },
            { userId: memberId, role: 'MEMBER' },
            { userId: guestId, role: 'GUEST' },
          ],
        },
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({
    where: { id: { in: [ownerId, memberId, guestId, strangerId] } },
  });
  await queues.obliterateAll();
  await queues.close();
  await prisma.$disconnect();
});

beforeEach(() => {
  writeFails = false;
  deletedKeys.length = 0;
  appended.length = 0;
});

let writeFails = false;
let counter = 0;

async function page(shows: readonly string[] = [], type: 'PAGE' | 'COLLECTION' = 'PAGE') {
  counter += 1;
  const state = proseMirrorJsonToYjsState({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Text' }] },
      ...shows.map((id) => ({
        type: 'pdf',
        attrs: { src: attachmentDownloadPath(id), name: 'x.pdf' },
      })),
    ],
  });
  const row = await prisma.document.create({
    data: {
      workspaceId,
      title: `Seite ${counter}`,
      type,
      orderKey: `a${counter}`,
      createdById: ownerId,
      updatedById: ownerId,
      content: { create: { yjsState: Buffer.from(state) } },
    },
  });
  return row.id;
}

async function file(
  data: {
    documentId?: string | null;
    propertyId?: string;
    isCover?: boolean;
    conversationId?: string;
  } = {},
) {
  counter += 1;
  return prisma.attachment.create({
    data: {
      workspaceId,
      documentId: null,
      filename: `bericht-${counter}.pdf`,
      mimeType: 'application/pdf',
      byteSize: 1000,
      previewByteSize: 24,
      storageKey: `test/${suffix}/${counter}`,
      previewKey: `test/${suffix}/${counter}-preview`,
      createdById: ownerId,
      textStatus: 'READY',
      extractedText: 'Ausgelesen',
      correctedText: 'Von Hand korrigiert',
      ...data,
    },
  });
}

const act = (attachmentId: string, userId = ownerId) => ({ attachmentId, userId, correlationId });
const row = (id: string) => prisma.attachment.findUniqueOrThrow({ where: { id } });

describe('the trash for files', () => {
  it('keeps objects, text and storage use, and closes every way to the file', async () => {
    const pageId = await page();
    const { id } = await file({ documentId: pageId });
    const used = await storageUsedBytes(prisma, workspaceId);
    await attachments.delete(act(id));

    expect(await row(id)).toMatchObject({
      restorable: true,
      deletedById: ownerId,
      correctedText: 'Von Hand korrigiert',
    });
    expect(deletedKeys).toEqual([]);
    expect(await storageUsedBytes(prisma, workspaceId)).toBe(used);
    await expect(attachments.openDownload(id, ownerId, 'original', {})).rejects.toThrow();
    await expect(attachments.getText(id, ownerId, correlationId)).rejects.toThrow();

    // Deleting again neither moves the date nor takes the objects.
    const before = await row(id);
    await attachments.delete({ ...act(id), forGood: true });
    expect((await row(id)).deletedAt).toEqual(before.deletedAt);
    expect(deletedKeys).toEqual([]);
  });

  it('lists a file with its page, who deleted it and the retention', async () => {
    const pageId = await page();
    const { id } = await file({ documentId: pageId });
    await file({ documentId: pageId });
    await attachments.delete(act(id, memberId));

    const list = await trash.list({ workspaceId, userId: memberId, documentId: pageId });
    expect(list.files.map((entry) => entry.id)).toEqual([id]);
    expect(list.files[0]!.deletedBy).toEqual({ id: memberId, name: 'member' });
    expect(list).toMatchObject({ totalBytes: 1024, retentionDays: 30, truncated: false });
    const all = await trash.list({ workspaceId, userId: ownerId });
    expect(all.files.map((entry) => entry.id)).toContain(id);
  });

  it('shows and gives nothing to somebody who may not delete the file', async () => {
    const pageId = await page();
    const { id } = await file({ documentId: pageId });
    await attachments.delete(act(id));

    expect((await trash.list({ workspaceId, userId: guestId })).files).toEqual([]);
    await expect(trash.list({ workspaceId, userId: strangerId })).rejects.toThrow();
    for (const userId of [guestId, strangerId]) {
      await expect(trash.restore(act(id, userId))).rejects.toThrow();
      await expect(trash.purge(act(id, userId))).rejects.toThrow();
    }
    expect((await row(id)).restorable).toBe(true);
  });

  it('restores a file the page still shows without touching the page', async () => {
    const { id } = await file();
    const pageId = await page([id]);
    await prisma.attachment.update({ where: { id }, data: { documentId: pageId } });
    await attachments.delete(act(id));

    expect((await trash.restore(act(id))).place).toBe('shown');
    expect(await row(id)).toMatchObject({
      deletedAt: null,
      restorable: false,
      deletedById: null,
      correctedText: 'Von Hand korrigiert',
    });
    expect(appended).toEqual([]);
    await expect(trash.restore(act(id))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('waits for a page that is still being saved when a file is taken back at once', async () => {
    const { id } = await file();
    const pageId = await page([id]);
    await prisma.attachment.update({ where: { id }, data: { documentId: pageId } });
    await attachments.delete(act(id));
    const restoring = trash.restore(act(id));
    // The editor's own change, stored a moment later: the block is gone.
    const empty = await prisma.documentContent.findUniqueOrThrow({
      where: { documentId: await page() },
    });
    await prisma.documentContent.update({
      where: { documentId: pageId },
      data: { yjsState: empty.yjsState },
    });
    expect((await restoring).place).toBe('appended');
  });

  it('appends a block when the page shows the file no more', async () => {
    const pageId = await page();
    const { id } = await file({ documentId: pageId });
    await attachments.delete(act(id));

    expect((await trash.restore(act(id))).place).toBe('appended');
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ documentId: pageId, mode: 'append' });
    expect(appended[0]!.markdown).toContain(':::pdf');
    expect(appended[0]!.markdown).toContain(attachmentDownloadPath(id));
  });

  it('puts a cell file back into its cell', async () => {
    const databaseId = await page([], 'COLLECTION');
    const rowId = await page();
    await prisma.document.update({ where: { id: rowId }, data: { parentId: databaseId } });
    const property = await prisma.databaseProperty.create({
      data: { documentId: databaseId, name: 'Dateien', type: 'FILES', orderKey: 'a0' },
    });
    const { id } = await file({ documentId: rowId, propertyId: property.id });
    await attachments.delete(act(id));

    expect((await trash.restore(act(id))).place).toBe('cell');
    const value = await prisma.documentPropertyValue.findUniqueOrThrow({
      where: { documentId_propertyId: { documentId: rowId, propertyId: property.id } },
    });
    expect(value.jsonValue).toEqual([id]);
    expect((await row(id)).propertyId).toBe(property.id);

    // The column is gone: the file stays with the row, and no sweep collects it.
    await attachments.delete(act(id));
    await prisma.databaseProperty.delete({ where: { id: property.id } });
    expect((await trash.restore(act(id))).place).toBe('appended');
    expect((await row(id)).propertyId).toBeNull();
  });

  it('writes no cell of a row nobody may edit, and leaves the file to no sweep', async () => {
    const databaseId = await page([], 'COLLECTION');
    const rowId = await page();
    const property = await prisma.databaseProperty.create({
      data: { documentId: databaseId, name: 'Dateien', type: 'FILES', orderKey: 'a0' },
    });
    const { id } = await file({ documentId: rowId, propertyId: property.id });
    await attachments.delete(act(id));
    await prisma.document.update({
      where: { id: rowId },
      data: { parentId: databaseId, archivedAt: new Date() },
    });

    expect((await trash.restore(act(id))).place).toBe('none');
    expect(await prisma.documentPropertyValue.count({ where: { documentId: rowId } })).toBe(0);
    expect(await row(id)).toMatchObject({ deletedAt: null, propertyId: null });
  });

  it('brings a file back even when its page cannot be written', async () => {
    const pageId = await page();
    const { id } = await file({ documentId: pageId });
    await attachments.delete(act(id));
    writeFails = true;
    expect((await trash.restore(act(id))).place).toBe('none');
    expect((await row(id)).deletedAt).toBeNull();
  });

  it('takes a cover off its page and puts it back while the page has no other', async () => {
    const pageId = await page();
    const { id } = await file({ documentId: pageId, isCover: true });
    await prisma.document.update({ where: { id: pageId }, data: { coverAttachmentId: id } });
    const cover = async () =>
      (await prisma.document.findUniqueOrThrow({ where: { id: pageId } })).coverAttachmentId;

    // Everybody who has the page open hears of both.
    const announced = () =>
      prisma.outboxEvent.count({
        where: {
          type: 'document.updated',
          payload: { path: ['documentId'], equals: pageId },
        },
      });

    await attachments.delete(act(id));
    expect(await cover()).toBeNull();
    expect(await announced()).toBe(1);
    expect((await trash.restore(act(id))).place).toBe('cover');
    expect(await cover()).toBe(id);
    expect(await announced()).toBe(2);

    await attachments.delete(act(id));
    const other = await file({ documentId: pageId, isCover: true });
    await prisma.document.update({ where: { id: pageId }, data: { coverAttachmentId: other.id } });
    expect((await trash.restore(act(id))).place).toBe('appended');
    expect(await cover()).toBe(other.id);
    expect((await row(id)).isCover).toBe(false);
  });

  it('purges objects and text, and nothing brings the file back', async () => {
    const { id, storageKey, previewKey } = await file({ documentId: await page() });
    await expect(trash.purge(act(id))).rejects.toMatchObject({ code: 'not_found' });
    await attachments.delete(act(id));
    await trash.purge(act(id));

    expect(deletedKeys).toEqual([storageKey, previewKey]);
    expect(await row(id)).toMatchObject({
      restorable: false,
      extractedText: null,
      correctedText: null,
    });
    await expect(trash.restore(act(id))).rejects.toMatchObject({ code: 'not_found' });
    const actions = await prisma.auditLog.findMany({
      where: { targetId: id },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    });
    expect(actions.map((entry) => entry.action)).toEqual([
      'attachment.deleted',
      'attachment.purged',
    ]);
  });

  it('has no trash for a file that goes with what it belonged to', async () => {
    const { id, storageKey, previewKey } = await file();
    await attachments.delete({ ...act(id), forGood: true });
    expect(deletedKeys).toEqual([storageKey, previewKey]);
    expect(await row(id)).toMatchObject({ restorable: false, extractedText: null });
    await expect(trash.restore(act(id))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('lets a run delete nothing that has no trash', async () => {
    const conversation = await prisma.aiConversation.create({
      data: { workspaceId, createdById: ownerId, title: 'Chat' },
    });
    const { id } = await file({ conversationId: conversation.id });
    await expect(attachments.delete({ ...act(id), byRun: true })).rejects.toMatchObject({
      code: 'run_person_only',
    });
    expect((await row(id)).deletedAt).toBeNull();
    await attachments.delete(act(id));
    expect(await row(id)).toMatchObject({ restorable: false, extractedText: null });

    const onPage = await file({ documentId: await page() });
    await attachments.delete({ ...act(onPage.id), byRun: true });
    expect((await row(onPage.id)).restorable).toBe(true);
  });
});
