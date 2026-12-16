import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';
import { type ObjectStorage } from '@exocortex/storage';

import { bufferZipSource, readZipDirectory, readZipEntry } from '../notion-import/zip-reader';
import { createAccountExportProcessor } from '../processors/account-export';
import { pruneAccountExports } from '../processors/maintenance-tasks/account-exports';
import { type MaintenanceContext } from '../processors/maintenance-tasks/context';

/**
 * A personal data export end to end against a real database (issue #150,
 * ADR-128): the person's own records go in, the other member's comments,
 * chats and address stay out, no secret column reaches the archive, and a
 * workspace the person has left gives up its text. The API is a stub that
 * answers the pages it is asked for; the storage is a map.
 */
const logger: Logger = createLogger({ name: 'account-export-test', level: 'silent' });
const SECRET = 'SECRET-MUST-NOT-LEAVE';

let prisma: PrismaClient;
let personId: string;
let otherId: string;
let sharedWorkspaceId: string;
let leftWorkspaceId: string;
let ownPageId: string;
let otherPageId: string;
let leftPageId: string;
const stored = new Map<string, Buffer>();
const pagesAsked: string[] = [];

const storage = {
  putObject: async (input: { key: string; body: Uint8Array | Buffer }) => {
    stored.set(input.key, Buffer.from(input.body));
    return { key: input.key, byteSize: input.body.byteLength, etag: null, contentType: 'x' };
  },
  deleteObject: async (input: { key: string }) => {
    stored.delete(input.key);
  },
} as unknown as ObjectStorage;

function apiClientFor(userId: string): ExocortexApiClient {
  return {
    request: async (input: { path: string }) => {
      const documentId = input.path.split('/')[3] ?? '';
      pagesAsked.push(documentId);
      if (userId !== personId) throw new Error('asked as the wrong person');
      if (documentId === leftPageId) {
        throw new ExocortexApiError('not_found', 'gone', 404, null);
      }
      return {
        documentId,
        filename: 'eigene-seite.md',
        markdown: `# Eigene Seite ${documentId}\n`,
      };
    },
  } as unknown as ExocortexApiClient;
}

async function page(workspaceId: string, createdById: string, title: string): Promise<string> {
  const document = await prisma.document.create({
    data: {
      workspaceId,
      type: 'PAGE',
      title,
      orderKey: generateOrderKey(null, null),
      createdById,
      updatedById: createdById,
    },
  });
  return document.id;
}

async function runExport(): Promise<{ id: string; files: Map<string, string> }> {
  const row = await prisma.accountExport.create({
    data: { userId: personId, correlationId: 'test' },
  });
  const handler = createAccountExportProcessor({
    prisma,
    storage,
    apiClientFor,
    sleep: async () => {},
  });
  await handler({
    payload: { correlationId: 'test', exportId: row.id, userId: personId },
    logger,
  } as unknown as Parameters<typeof handler>[0]);
  const done = await prisma.accountExport.findUniqueOrThrow({ where: { id: row.id } });
  expect(done.status).toBe('READY');
  const archive = stored.get(done.storageKey ?? '');
  expect(archive).toBeDefined();
  const source = bufferZipSource(archive as Buffer);
  const entries = await readZipDirectory(source, { maxDirectoryBytes: 1_000_000 });
  const files = new Map<string, string>();
  for (const entry of entries) {
    files.set(
      entry.name,
      (await readZipEntry(source, entry, { maxBytes: 10_000_000 })).toString('utf8'),
    );
  }
  return { id: row.id, files };
}

beforeAll(async () => {
  const env = loadWorkerEnv();
  prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  const suffix = Date.now().toString(36);

  const person = await prisma.user.create({
    data: { email: `export-person-${suffix}@exocortex.test`, name: 'Person', emailVerified: true },
  });
  const other = await prisma.user.create({
    data: { email: `export-other-${suffix}@exocortex.test`, name: 'Bernd', emailVerified: true },
  });
  personId = person.id;
  otherId = other.id;

  sharedWorkspaceId = (
    await prisma.workspace.create({
      data: {
        name: `Export shared ${suffix}`,
        slug: `export-shared-${suffix}`,
        members: {
          create: [
            { userId: personId, role: 'MEMBER' },
            { userId: otherId, role: 'OWNER' },
          ],
        },
      },
    })
  ).id;
  // A workspace the person wrote in once and is no longer a member of.
  leftWorkspaceId = (
    await prisma.workspace.create({
      data: {
        name: `Export left ${suffix}`,
        slug: `export-left-${suffix}`,
        members: { create: { userId: otherId, role: 'OWNER' } },
      },
    })
  ).id;

  ownPageId = await page(sharedWorkspaceId, personId, 'Meine Seite');
  otherPageId = await page(sharedWorkspaceId, otherId, 'Bernds Seite');
  leftPageId = await page(leftWorkspaceId, personId, 'Alte Strategie');

  await prisma.comment.createMany({
    data: [
      {
        workspaceId: sharedWorkspaceId,
        documentId: ownPageId,
        body: 'Mein Kommentar',
        createdById: personId,
      },
      {
        workspaceId: sharedWorkspaceId,
        documentId: ownPageId,
        body: 'Bernds Antwort bleibt draußen',
        createdById: otherId,
      },
      {
        workspaceId: leftWorkspaceId,
        documentId: leftPageId,
        anchorText: 'vertraulicher Absatz',
        body: 'Mein alter Kommentar',
        createdById: personId,
      },
    ],
  });

  await prisma.session.create({
    data: { userId: personId, token: `${SECRET}-session`, expiresAt: new Date(Date.now() + 1e9) },
  });
  await prisma.apiToken.create({
    data: {
      userId: personId,
      name: 'Agent',
      tokenHash: `${SECRET}-hash-${suffix}`,
      prefix: 'exo_x',
    },
  });
  await prisma.pushSubscription.create({
    data: {
      userId: personId,
      endpoint: `https://push.example.org/${SECRET}-${suffix}`,
      p256dh: SECRET,
      auth: SECRET,
      label: 'Handy',
    },
  });
  await prisma.calendarAccount.create({
    data: {
      workspaceId: sharedWorkspaceId,
      userId: personId,
      provider: 'CALDAV',
      displayName: 'Privat',
      username: 'person',
      baseUrl: 'https://dav.example.org',
      secretCiphertext: SECRET,
      secretIv: SECRET,
      secretAuthTag: SECRET,
      secretKeyVersion: 1,
    },
  });
  await prisma.documentShare.create({
    data: {
      workspaceId: sharedWorkspaceId,
      documentId: ownPageId,
      kind: 'USER',
      granteeId: otherId,
      createdById: personId,
    },
  });
  await prisma.aiConversation.create({
    data: {
      workspaceId: sharedWorkspaceId,
      createdById: personId,
      title: 'Mein Chat',
      messages: {
        create: [
          { role: 'USER', content: 'Meine Frage' },
          { role: 'TOOL', content: 'Bernds Notiz aus einem Werkzeug', toolName: 'exo_page_read' },
          { role: 'ASSISTANT', content: 'Die Antwort an mich' },
        ],
      },
    },
  });
  await prisma.aiConversation.create({
    data: {
      workspaceId: sharedWorkspaceId,
      createdById: otherId,
      title: 'Bernds Chat',
      messages: { create: [{ role: 'USER', content: 'Bernds Frage' }] },
    },
  });
}, 60_000);

afterAll(async () => {
  await prisma.workspace.deleteMany({
    where: { id: { in: [sharedWorkspaceId, leftWorkspaceId] } },
  });
  await prisma.user.deleteMany({ where: { id: { in: [personId, otherId] } } });
  await prisma.$disconnect();
});

describe('a personal data export', () => {
  it('carries the person’s own data and nobody else’s', async () => {
    const { files } = await runExport();
    const everything = [...files.values()].join('\n');

    expect(files.has('manifest.json')).toBe(true);
    expect(JSON.parse(files.get('account.json') ?? '{}')).toMatchObject({ id: personId });
    expect(everything).toContain('Mein Kommentar');
    expect(everything).toContain('Meine Frage');
    expect(everything).toContain('Die Antwort an mich');

    // Nobody else's words, address or name.
    expect(everything).not.toContain('Bernds Antwort');
    expect(everything).not.toContain('Bernds Frage');
    expect(everything).not.toContain('Bernds Notiz');
    expect(everything).not.toContain('export-other-');
    expect(everything).not.toContain('Bernd"');
    // No secret of any table.
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('exo_x');
  });

  it('reads only the person’s own pages, in workspaces they can still read', async () => {
    pagesAsked.length = 0;
    const { files } = await runExport();
    expect(pagesAsked).toEqual([ownPageId]);
    expect(pagesAsked).not.toContain(otherPageId);
    expect([...files.keys()].some((name) => name.endsWith(`-${ownPageId}.md`))).toBe(true);
  });

  it('keeps an old comment but not the text of the workspace the person left', async () => {
    const { files } = await runExport();
    const comments = JSON.parse(files.get('comments.json') ?? '[]') as Record<string, unknown>[];
    const old = comments.find((comment) => comment.body === 'Mein alter Kommentar');
    expect(old).toMatchObject({
      withheld: 'no_current_access',
      anchorText: null,
      documentTitle: null,
    });
    expect([...files.values()].join('\n')).not.toContain('Alte Strategie');
  });

  it('expires the archive and closes a lost export', async () => {
    const { id } = await runExport();
    await prisma.accountExport.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const lost = await prisma.accountExport.create({
      data: {
        userId: personId,
        correlationId: 'test',
        status: 'RUNNING',
        requestedAt: new Date(Date.now() - 7 * 3_600_000),
      },
    });

    await pruneAccountExports({ prisma, storage, logger } as unknown as MaintenanceContext);

    const expired = await prisma.accountExport.findUniqueOrThrow({ where: { id } });
    expect(expired).toMatchObject({ status: 'EXPIRED', storageKey: null });
    expect([...stored.keys()].some((key) => key.includes(id))).toBe(false);
    const closed = await prisma.accountExport.findUniqueOrThrow({ where: { id: lost.id } });
    expect(closed).toMatchObject({ status: 'FAILED', errorCode: 'worker_lost' });
  });
});
