import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { type JobPayloadMap, type QUEUE_NAMES } from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';
import { type JobContext } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { buildZip } from '../notion-import/zip-writer.test-support';

import { createNotionImportProcessor } from './notion-import';

/**
 * A database whose rows lie in a folder named by its title alone (issue #423).
 *
 * Newer Notion exports write `Aufgaben <id>.csv` beside a folder `Aufgaben`
 * without the id. Before the fix the analysis read the folder as a folder of
 * its own: the database arrived with its rows from the CSV but without their
 * text, and beside it a page of the same title held the same pages again with
 * their text and without their values. This runs both jobs, `analyze` and
 * `run`, against a real database with a synthetic export of exactly that
 * shape, and an API that records what the worker asks of it.
 */
const ID_DATABASE = 'c0ffee00c0ffee00c0ffee00c0ffee00';
const ID_ONE = '11111111aaaa4bbb8ccc111111111111';
const ID_TWO = '22222222aaaa4bbb8ccc222222222222';
const ID_THREE = '33333333aaaa4bbb8ccc333333333333';

const EXPORT = buildZip([
  {
    name: `Export-423/Aufgaben ${ID_DATABASE}.csv`,
    content: [
      'Name,Notiz',
      'Zeile eins,erste Notiz',
      'Zeile zwei,zweite Notiz',
      'Zeile drei,dritte Notiz',
    ].join('\n'),
  },
  ...[
    ['Zeile eins', ID_ONE, 'erste Notiz', 'Der eigene Text der ersten Zeile.'],
    ['Zeile zwei', ID_TWO, 'zweite Notiz', 'Der eigene Text der zweiten Zeile.'],
    ['Zeile drei', ID_THREE, 'dritte Notiz', 'Der eigene Text der dritten Zeile.'],
  ].map(([title, id, note, text]) => ({
    name: `Export-423/Aufgaben/${title} ${id}.md`,
    content: `# ${title}\n\nNotiz: ${note}\n\n${text}\n`,
  })),
]);

const logger: Logger = createLogger({ name: 'notion-import-test', level: 'silent' });

let prisma: PrismaClient;
let userId: string;
let workspaceId: string;
let targetId: string;
let attachmentId: string;

interface Recorded {
  /** Pages created through the Markdown import: under which parent, with which text. */
  imports: { parentId: string; title: string; markdown: string }[];
  /** Pages and collections created empty. */
  created: { parentId: string; title: string; type: string }[];
  /** Rows created without a page of their own. */
  bareRows: string[];
  columns: { name: string; type: string }[];
  /** Values written onto a row, by the row's title. */
  values: Map<string, unknown[]>;
}

function summary(document: {
  id: string;
  parentId: string | null;
  title: string;
  type: string;
}): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    id: document.id,
    workspaceId,
    parentId: document.parentId,
    type: document.type,
    title: document.title,
    icon: null,
    iconColor: null,
    layout: 'narrow',
    coverAttachmentId: null,
    coverPosition: 50,
    coverPreset: null,
    overviewMode: 'off',
    orderKey: 'a0',
    createdById: userId,
    updatedById: userId,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
}

/**
 * Stands in for the routes the import calls. It creates real `document` rows,
 * because the import records their ids on its entries and on its own row,
 * which are foreign keys.
 */
function recordingApi(recorded: Recorded): ExocortexApiClient {
  const properties = new Map<string, Record<string, unknown>[]>();
  const titles = new Map<string, string>();
  const createDocument = async (input: {
    parentId: string;
    title: string;
    type: 'PAGE' | 'COLLECTION';
  }) => {
    const document = await prisma.document.create({
      data: {
        workspaceId,
        parentId: input.parentId,
        type: input.type,
        title: input.title,
        orderKey: generateOrderKey(null, null),
        createdById: userId,
        updatedById: userId,
      },
    });
    titles.set(document.id, document.title);
    return document;
  };

  interface Call {
    documentId: string;
    body: {
      title?: string;
      parentId?: string;
      type?: 'PAGE' | 'COLLECTION';
      markdown?: string;
      name?: string;
      values?: unknown[];
    };
  }
  /** Each route the import calls, answering what the real one would. */
  const routes: Record<string, (call: Call) => Promise<unknown>> = {
    'POST documents': async ({ body }) => {
      const type = body.type ?? 'PAGE';
      const document = await createDocument({
        parentId: body.parentId ?? targetId,
        title: body.title ?? '',
        type,
      });
      recorded.created.push({ parentId: document.parentId ?? '', title: document.title, type });
      return summary(document);
    },
    'POST import/markdown': async ({ body }) => {
      const document = await createDocument({
        parentId: body.parentId ?? targetId,
        title: body.title ?? '',
        type: 'PAGE',
      });
      recorded.imports.push({
        parentId: document.parentId ?? '',
        title: document.title,
        markdown: body.markdown ?? '',
      });
      return { document: summary(document), warnings: [] };
    },
    'GET properties': async ({ documentId }) => ({
      properties: properties.get(documentId) ?? [],
    }),
    'POST properties': async ({ documentId, body }) => {
      const now = new Date().toISOString();
      const list = properties.get(documentId) ?? [];
      const property = {
        id: `property${list.length + 1}x${documentId}`.slice(0, 64),
        documentId,
        type: body.type,
        name: body.name,
        orderKey: 'a0',
        config: null,
        options: [],
        createdAt: now,
        updatedAt: now,
      };
      properties.set(documentId, [...list, property]);
      recorded.columns.push({ name: body.name ?? '', type: body.type ?? '' });
      return property;
    },
    'POST rows': async ({ documentId, body }) => {
      const document = await createDocument({
        parentId: documentId,
        title: body.title ?? '',
        type: 'PAGE',
      });
      recorded.bareRows.push(document.title);
      return { document: summary(document), values: [] };
    },
    'PATCH values': async ({ documentId, body }) => {
      const title = titles.get(documentId) ?? documentId;
      recorded.values.set(title, body.values ?? []);
      return {
        document: summary({ id: documentId, parentId: null, title, type: 'PAGE' }),
        values: body.values ?? [],
      };
    },
  };

  return {
    // The schema carries the return type, so no cast is needed (CLAUDE.md rule 7).
    async request<T>(input: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      path: string;
      body?: unknown;
      responseSchema: { parse: (value: unknown) => T };
    }): Promise<T> {
      const route =
        /^\/api\/(?:workspaces|documents)\/[^/]+\/(.+)$/.exec(input.path)?.[1] ?? input.path;
      const handler = routes[`${input.method} ${route}`];
      if (handler === undefined) throw new Error(`unexpected call ${input.method} ${input.path}`);
      const documentId = /^\/api\/documents\/([^/]+)/.exec(input.path)?.[1] ?? '';
      const body = (input.body ?? {}) as Call['body'];
      return input.responseSchema.parse(await handler({ documentId, body }));
    },
    upload: () => {
      throw new Error('not used in this test');
    },
  };
}

/** Orders rows of a table by the text in one column. */
function byColumn(index: number): (left: unknown[], right: unknown[]) => number {
  return (left, right) => String(left[index]).localeCompare(String(right[index]));
}

/** Only ranges of the one archive are read. */
function archiveStorage(bytes: Buffer): ObjectStorage {
  const unused = (): Promise<never> => Promise.reject(new Error('not used in this test'));
  return {
    putObject: unused,
    getObject: unused,
    deleteObject: unused,
    copyObject: unused,
    createDownloadUrl: unused,
    healthCheck: async () => true,
    headObject: unused,
    readObjectHead: unused,
    readObjectRange: async ({ start, length }) => bytes.subarray(start, start + length),
    createMultipartUpload: unused,
    createUploadPartUrl: unused,
    listUploadedParts: unused,
    completeMultipartUpload: unused,
    abortMultipartUpload: unused,
    listMultipartUploads: async () => [],
    ensureUploadCors: async () => false,
  };
}

function contextFor(
  payload: JobPayloadMap[typeof QUEUE_NAMES.notionImport],
): JobContext<typeof QUEUE_NAMES.notionImport> {
  return {
    payload,
    job: { id: 'test-job', attemptsMade: 0 },
    logger,
    reportProgress: async () => undefined,
  } as unknown as JobContext<typeof QUEUE_NAMES.notionImport>;
}

beforeAll(async () => {
  const env = loadWorkerEnv();
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const suffix = Date.now().toString(36);
  const user = await prisma.user.create({
    data: { email: `notion-423-${suffix}@exocortex.test`, name: 'Importer', emailVerified: true },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Notion 423 ${suffix}`,
      slug: `notion-423-${suffix}`,
      members: { create: [{ userId, role: 'OWNER' }] },
    },
  });
  workspaceId = workspace.id;
  const target = await prisma.document.create({
    data: {
      workspaceId,
      type: 'PAGE',
      title: 'Ziel',
      orderKey: generateOrderKey(null, null),
      createdById: userId,
      updatedById: userId,
    },
  });
  targetId = target.id;
  const attachment = await prisma.attachment.create({
    data: {
      workspaceId,
      documentId: targetId,
      filename: 'Export.zip',
      mimeType: 'application/zip',
      byteSize: EXPORT.length,
      storageKey: `notion-423-test/${suffix}/Export.zip`,
      createdById: userId,
    },
  });
  attachmentId = attachment.id;
});

afterAll(async () => {
  await prisma.workspace.delete({ where: { id: workspaceId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('a database whose rows lie in a folder without the Notion id (issue #423)', () => {
  it('imports the rows as rows of the database, with text and values, and no page beside it', async () => {
    const recorded: Recorded = {
      imports: [],
      created: [],
      bareRows: [],
      columns: [],
      values: new Map(),
    };
    const processor = createNotionImportProcessor({
      prisma,
      storage: archiveStorage(EXPORT),
      apiClientFor: () => recordingApi(recorded),
      apiBaseUrl: 'http://127.0.0.1:1',
      sleep: async () => undefined,
    });
    const row = await prisma.notionImport.create({
      data: {
        workspaceId,
        createdById: userId,
        sourceAttachmentId: attachmentId,
        sourceFilename: 'Export.zip',
        sourceBytes: EXPORT.length,
        targetDocumentId: targetId,
        status: 'ANALYZING',
      },
    });

    await processor(contextFor({ kind: 'analyze', importId: row.id, correlationId: 'test-423' }));

    const analysed = await prisma.notionImport.findUniqueOrThrow({ where: { id: row.id } });
    expect(analysed.status).toBe('READY');
    expect([analysed.totalDatabases, analysed.totalPages, analysed.totalFolders]).toEqual([
      1, 3, 0,
    ]);
    const entries = await prisma.notionImportEntry.findMany({
      where: { importId: row.id },
      orderBy: [{ parentId: { sort: 'asc', nulls: 'first' } }, { position: 'asc' }],
    });
    const database = entries.find((entry) => entry.kind === 'DATABASE');
    expect(database?.title).toBe('Aufgaben');
    expect(database?.parentId).toBeNull();
    expect(
      entries
        .filter((entry) => entry.parentId === database?.id)
        .map((entry) => [entry.kind, entry.title, entry.path]),
    ).toEqual([
      ['PAGE', 'Zeile drei', `Export-423/Aufgaben/Zeile drei ${ID_THREE}.md`],
      ['PAGE', 'Zeile eins', `Export-423/Aufgaben/Zeile eins ${ID_ONE}.md`],
      ['PAGE', 'Zeile zwei', `Export-423/Aufgaben/Zeile zwei ${ID_TWO}.md`],
    ]);
    expect(entries).toHaveLength(4);

    // What the API's `start` does for an export with nothing left out.
    await prisma.notionImport.update({ where: { id: row.id }, data: { status: 'QUEUED' } });
    await processor(contextFor({ kind: 'run', importId: row.id, correlationId: 'test-423' }));

    const finished = await prisma.notionImport.findUniqueOrThrow({ where: { id: row.id } });
    expect(finished.status).toBe('COMPLETED');
    expect([finished.importedEntries, finished.failedEntries]).toEqual([4, 0]);

    // Created empty: the import's own page and the collection, nothing else.
    expect(recorded.created.map((item) => [item.type, item.title])).toEqual([
      ['PAGE', 'Notion-Import'],
      ['COLLECTION', 'Aufgaben'],
    ]);
    const collectionId = (
      await prisma.notionImportEntry.findUniqueOrThrow({
        where: { id: database?.id ?? '' },
      })
    ).documentId;
    // Every row page is a row of the collection, with its own text and
    // without the value lines, and no CSV row was left without its page.
    expect(
      recorded.imports
        .map((item) => [item.parentId === collectionId, item.title, item.markdown.trim()])
        .sort(byColumn(1)),
    ).toEqual([
      [true, 'Zeile drei', 'Der eigene Text der dritten Zeile.'],
      [true, 'Zeile eins', 'Der eigene Text der ersten Zeile.'],
      [true, 'Zeile zwei', 'Der eigene Text der zweiten Zeile.'],
    ]);
    expect(recorded.bareRows).toEqual([]);
    expect(recorded.columns).toEqual([{ name: 'Notiz', type: 'TEXT' }]);
    expect(
      [...recorded.values.entries()]
        .map(([title, values]) => [title, (values as { value: unknown }[]).map((v) => v.value)])
        .sort(byColumn(0)),
    ).toEqual([
      ['Zeile drei', ['dritte Notiz']],
      ['Zeile eins', ['erste Notiz']],
      ['Zeile zwei', ['zweite Notiz']],
    ]);
  });
});
