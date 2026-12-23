import { Readable } from 'node:stream';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AiProviderError } from '@exocortex/ai';
import { loadDotEnv } from '@exocortex/config';
import {
  ATTACHMENT_SEARCH_TEXT_MAX_CHARS,
  attachmentDownloadPath,
  type Settings,
  settingsSchema,
} from '@exocortex/contracts';
import {
  createPrismaClient,
  DELETED_ATTACHMENT_TEXT,
  excerptAttachmentTrust,
  generateOrderKey,
  PostgresSearchAdapter,
  type PrismaClient,
} from '@exocortex/database';
import { type JobContext, type QueueRegistry } from '@exocortex/queue';

import { type AttachmentTextDependencies, createAttachmentTextProcessor } from './attachment-text';
import { createIndexDocumentProcessor } from './index-document';
import { type MaintenanceContext } from './maintenance-tasks/context';
import { describePictures } from './maintenance-tasks/pictures';

/**
 * Pictures on pages found by their description (issue #463, ADR-155): the
 * sweep, the job, the search text and the hit, against a real database. The
 * vision model is a function here.
 */
loadDotEnv();

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const silent = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

let prisma: PrismaClient;
let search: PostgresSearchAdapter;
let userId: string;
let strangerId: string;
let workspaceId: string;
let on = true;
let missing = false;
let jobs: { queue: string; payload: Record<string, unknown> }[] = [];
let asked: { label: string; language: string | undefined }[] = [];
let answer: (label: string) => string = () => 'Ein Papagei sitzt auf einem Fahrradlenker.';

const settings = async (): Promise<Settings> =>
  settingsSchema.parse({ 'search.describePictures': on });
const queues = {
  enqueue: async (
    queue: string,
    payload: Record<string, unknown>,
    options?: { priority?: number },
  ) => {
    // BullMQ's own check: the queue of the first rollout refused every job.
    if ((options?.priority ?? 0) > 2 ** 21 - 1) throw new Error('Priority out of range');
    jobs.push({ queue, payload });
  },
} as unknown as QueueRegistry;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  search = new PostgresSearchAdapter(prisma);
  const stamp = Date.now().toString(36);
  const [user, stranger] = await Promise.all([
    prisma.user.create({
      data: { email: `pictures-${stamp}@example.test`, name: 'Pictures', locale: 'fr' },
    }),
    prisma.user.create({ data: { email: `stranger-${stamp}@example.test`, name: 'Stranger' } }),
  ]);
  userId = user.id;
  strangerId = stranger.id;
});

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { members: { some: { userId } } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, strangerId] } } });
  await prisma.$disconnect();
});

beforeEach(async () => {
  on = true;
  missing = false;
  jobs = [];
  asked = [];
  answer = () => 'Ein Papagei sitzt auf einem Fahrradlenker.';
  const workspace = await prisma.workspace.create({
    data: {
      name: 'Pictures',
      slug: `pictures-${Math.random().toString(36).slice(2)}`,
      members: { create: { userId, role: 'OWNER' } },
    },
  });
  workspaceId = workspace.id;
});

async function pageWithPicture(
  picture: { isCover?: boolean; mimeType?: string; description?: string } = {},
): Promise<{ documentId: string; attachmentId: string }> {
  const document = await prisma.document.create({
    data: {
      workspaceId,
      title: 'Reise',
      orderKey: generateOrderKey(null, null),
      createdById: userId,
      updatedById: userId,
    },
  });
  const attachment = await prisma.attachment.create({
    data: {
      workspaceId,
      documentId: document.id,
      filename: 'IMG_0001.png',
      mimeType: picture.mimeType ?? 'image/png',
      byteSize: PNG.length,
      storageKey: `test/${document.id}`,
      createdById: userId,
      isCover: picture.isCover ?? false,
      imageDescription: picture.description ?? null,
    },
  });
  await prisma.documentContent.create({
    data: {
      documentId: document.id,
      yjsState: Buffer.from([0, 0]),
      plainText: 'Der erste Tag',
      proseMirrorJson: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { blockId: 'blockparagraph01' },
            content: [{ type: 'text', text: 'Der erste Tag' }],
          },
          {
            type: 'image',
            attrs: { blockId: 'blockpicture0001', src: attachmentDownloadPath(attachment.id) },
          },
        ],
      },
    },
  });
  await index(document.id);
  return { documentId: document.id, attachmentId: attachment.id };
}

const context = <T>(payload: unknown): T =>
  ({ payload, logger: silent, reportProgress: async () => undefined }) as unknown as T;

async function index(documentId: string): Promise<void> {
  await createIndexDocumentProcessor({ prisma, search, settings })(
    context<JobContext<'search-indexing'>>({
      correlationId: 'pictures-test',
      documentId,
      workspaceId,
      reason: 'test',
    }),
  );
}

const describer = createDescriber();
function createDescriber(): AttachmentTextDependencies['describePicture'] {
  return async () => ({
    model: 'test/vision',
    describe: async (_image, label, language) => {
      asked.push({ label, language });
      return answer(label);
    },
  });
}

/** One sweep, then the jobs it queued, then the jobs those queued. */
async function sweep(): Promise<number> {
  const processor = createAttachmentTextProcessor({
    prisma,
    queues,
    settings,
    decisionsIn: null,
    describePicture: describer,
    storage: {
      getObject: async () => {
        if (!missing) return Readable.from([PNG]);
        const cause = Object.assign(new Error('gone'), { name: 'NoSuchKey' });
        throw new Error('Failed to read object', { cause });
      },
    },
  } as unknown as AttachmentTextDependencies);
  jobs = [];
  await describePictures({
    prisma,
    queues,
    settings,
    logger: silent,
    payload: { correlationId: 'pictures-test', workspaceId },
  } as unknown as MaintenanceContext);
  let done = 0;
  for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) {
    done += 1;
    if (job.queue === 'attachment-text') {
      await processor(context<JobContext<'attachment-text'>>(job.payload));
    } else {
      await index(job.payload.documentId as string);
    }
  }
  return done;
}

const find = (query: string) =>
  search.search({ workspaceId, query, limit: 10, includeArchived: false });
const row = (id: string) => prisma.attachment.findUniqueOrThrow({ where: { id } });
const dueAgain = (id: string) =>
  prisma.attachment.update({ where: { id }, data: { imageDescribeRetryAt: null } });

describe('pictures found by what they show', () => {
  it("describes one in its owner's language, and the hit names the picture", async () => {
    const { documentId, attachmentId } = await pageWithPicture();
    expect(await find('Papagei')).toHaveLength(0);
    await sweep();

    expect(asked).toEqual([{ label: 'IMG_0001.png', language: 'French' }]);
    expect(await row(attachmentId)).toMatchObject({
      imageDescriptionLanguage: 'fr',
      imageDescriptionModel: 'test/vision',
      imageDescribeRetryAt: null,
    });
    const [hit] = await find('Papagei');
    expect(hit).toMatchObject({
      documentId,
      blockId: 'blockpicture0001',
      attachment: { attachmentId, filename: 'IMG_0001.png' },
    });
    // Settled: nothing is asked or indexed a second time.
    expect(await sweep()).toBe(0);
    expect(asked).toHaveLength(1);
  });

  it('treats the words as a file’s, foreign for whoever did not upload it', async () => {
    const { documentId, attachmentId } = await pageWithPicture();
    await sweep();
    await prisma.attachment.update({
      where: { id: attachmentId },
      data: { screening: 'CLEAN' },
    });
    const excerpts = [
      { documentId, snippet: 'Ein <mark>Papagei</mark> sitzt' },
      { documentId, snippet: 'Der erste Tag' },
    ];
    const mine = await excerptAttachmentTrust(prisma, userId, excerpts);
    const theirs = await excerptAttachmentTrust(prisma, strangerId, excerpts);
    expect(mine[0]).toMatchObject({ trusted: true });
    expect(theirs[0]).toMatchObject({ trusted: false });
    expect(mine[1]).toBeNull();
    expect(theirs[1]).toBeNull();
  });

  it('sends nothing while it is off, and takes the words out when it is switched off', async () => {
    on = false;
    await pageWithPicture();
    expect(await sweep()).toBe(0);
    expect(asked).toHaveLength(0);

    on = true;
    await sweep();
    expect(await find('Papagei')).toHaveLength(1);
    on = false;
    await sweep();
    expect(await find('Papagei')).toHaveLength(0);
    on = true;
    await sweep();
    // Back from the row, without another call.
    expect(await find('Papagei')).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it('leaves covers and vector drawings alone', async () => {
    await pageWithPicture({ isCover: true });
    await pageWithPicture({ mimeType: 'image/svg+xml' });
    expect(await sweep()).toBe(0);
    expect(asked).toHaveLength(0);
  });

  it('writes one from a chat again in the language of the workspace', async () => {
    const { attachmentId } = await pageWithPicture({ description: 'A parrot on a bicycle.' });
    await sweep();
    expect(await row(attachmentId)).toMatchObject({
      imageDescription: 'Ein Papagei sitzt auf einem Fahrradlenker.',
      imageDescriptionLanguage: 'fr',
    });
    expect(await find('parrot')).toHaveLength(0);
  });

  it('gives a refused picture up after three days, and never a picture for an outage', async () => {
    const { attachmentId } = await pageWithPicture();
    answer = () => {
      throw new AiProviderError('ai_vision_unavailable', 'filtered', { status: 403 });
    };
    for (let day = 0; day < 5; day += 1) {
      await sweep();
      await dueAgain(attachmentId);
    }
    expect(asked).toHaveLength(3);
    expect(await row(attachmentId)).toMatchObject({
      imageDescription: null,
      imageDescribeAttempts: 3,
    });
    expect(await find('Reise')).toHaveLength(1);

    const second = await pageWithPicture();
    answer = () => {
      throw new AiProviderError('ai_vision_unavailable', 'no credit', { status: 402 });
    };
    await sweep();
    const waiting = await row(second.attachmentId);
    expect(waiting.imageDescribeAttempts).toBe(0);
    expect(waiting.imageDescribeRetryAt?.getTime()).toBeGreaterThan(Date.now());
  });

  it('does not hold it against the pictures when every one of them is refused', async () => {
    const all = await Promise.all(Array.from({ length: 5 }, () => pageWithPicture()));
    answer = () => {
      throw new AiProviderError('ai_vision_unavailable', 'key limit', { status: 403 });
    };
    await sweep();
    const rows = await Promise.all(all.map((page) => row(page.attachmentId)));
    expect(rows.reduce((sum, picture) => sum + picture.imageDescribeAttempts, 0)).toBe(2);
    expect(asked).toHaveLength(3);
  });

  it('finds one whose words had no room beside a long file', async () => {
    const { documentId, attachmentId } = await pageWithPicture();
    await prisma.attachment.create({
      data: {
        workspaceId,
        documentId,
        filename: 'buch.pdf',
        mimeType: 'application/pdf',
        byteSize: 1,
        storageKey: `test/book-${documentId}`,
        createdById: userId,
        createdAt: new Date(0),
        textStatus: 'READY',
        extractedText: 'Wort '.repeat(ATTACHMENT_SEARCH_TEXT_MAX_CHARS / 5),
      },
    });
    await index(documentId);
    await sweep();
    expect((await find('Papagei'))[0]).toMatchObject({ documentId, attachment: { attachmentId } });
    expect(await sweep()).toBe(0);
  });

  it('keeps the words foreign after the file is gone, until they are out of the text', async () => {
    const { documentId, attachmentId } = await pageWithPicture();
    await sweep();
    await prisma.attachment.update({
      where: { id: attachmentId },
      data: { deletedAt: new Date(), ...DELETED_ATTACHMENT_TEXT },
    });
    const excerpt = [{ documentId, snippet: 'Ein <mark>Papagei</mark> sitzt' }];
    expect((await excerptAttachmentTrust(prisma, strangerId, excerpt))[0]).toMatchObject({
      trusted: false,
    });
    await sweep();
    expect(await find('Papagei')).toHaveLength(0);
  });

  it('lets a picture that times out every time stand behind the others', async () => {
    const slow = await pageWithPicture();
    answer = () => {
      throw new Error('timeout');
    };
    await sweep();
    await prisma.attachment.update({
      where: { id: slow.attachmentId },
      data: { imageDescribeRetryAt: new Date(0), createdAt: new Date(Date.now() + 60_000) },
    });
    const others = await Promise.all(Array.from({ length: 10 }, () => pageWithPicture()));
    answer = () => 'Ein Papagei sitzt auf einem Fahrradlenker.';
    await sweep();
    expect((await row(slow.attachmentId)).imageDescription).toBeNull();
    for (const other of others) {
      expect((await row(other.attachmentId)).imageDescription).not.toBeNull();
    }
  });

  it('counts a file missing from the storage against that picture alone', async () => {
    const { attachmentId } = await pageWithPicture();
    missing = true;
    await sweep();
    expect(asked).toHaveLength(0);
    expect((await row(attachmentId)).imageDescribeAttempts).toBe(1);
  });

  it('drops the words of a deleted picture, and does not describe it afterwards', async () => {
    const { attachmentId } = await pageWithPicture();
    await sweep();
    await prisma.attachment.update({
      where: { id: attachmentId },
      data: { deletedAt: new Date(), restorable: true },
    });
    await sweep();
    expect(await find('Papagei')).toHaveLength(0);
    expect(asked).toHaveLength(1);
  });

  it('hands out at most ten in one run', async () => {
    await Promise.all(Array.from({ length: 12 }, () => pageWithPicture()));
    await sweep();
    expect(asked).toHaveLength(10);
    await sweep();
    expect(asked).toHaveLength(12);
  });
});
