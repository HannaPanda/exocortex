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
let grantWorkspaceId: string;
let grantedAuthoredId: string;
let ungrantedAuthoredId: string;
let collectionId: string;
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
      if (documentId === leftPageId || documentId === ungrantedAuthoredId) {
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
  await seedStageFour(suffix);
}, 60_000);

/**
 * Stage 4 of issue #150: a workspace the person reaches only through a share,
 * with a page they wrote under the shared one and one they wrote beside it;
 * a favourite, a work item with a note of each, an automation with a signing
 * secret, an agent message each way and a question somebody else answered.
 */
async function seedStageFour(suffix: string): Promise<void> {
  grantWorkspaceId = (
    await prisma.workspace.create({
      data: {
        name: `Export grant ${suffix}`,
        slug: `export-grant-${suffix}`,
        members: { create: { userId: otherId, role: 'OWNER' } },
      },
    })
  ).id;
  const sharedRoot = await page(grantWorkspaceId, otherId, 'Geteilter Bereich');
  grantedAuthoredId = (
    await prisma.document.create({
      data: {
        workspaceId: grantWorkspaceId,
        parentId: sharedRoot,
        type: 'PAGE',
        title: 'Mein Beitrag über die Freigabe',
        orderKey: generateOrderKey(null, null),
        createdById: personId,
        updatedById: personId,
      },
    })
  ).id;
  ungrantedAuthoredId = await page(grantWorkspaceId, personId, 'Nicht mehr freigegeben');
  await prisma.documentShare.create({
    data: {
      workspaceId: grantWorkspaceId,
      documentId: sharedRoot,
      kind: 'USER',
      scope: 'SUBTREE',
      permission: 'WRITE',
      granteeId: personId,
      createdById: otherId,
    },
  });

  collectionId = (
    await prisma.document.create({
      data: {
        workspaceId: sharedWorkspaceId,
        type: 'COLLECTION',
        title: 'Meine Datenbank',
        orderKey: generateOrderKey(null, null),
        createdById: personId,
        updatedById: personId,
        databaseProperties: {
          create: { type: 'TEXT', name: 'Notiz', orderKey: generateOrderKey(null, null) },
        },
      },
    })
  ).id;
  await prisma.documentFavorite.create({
    data: { userId: personId, documentId: ownPageId, orderKey: generateOrderKey(null, null) },
  });
  const workItem = await prisma.workItem.create({
    data: {
      workspaceId: sharedWorkspaceId,
      title: 'Mein Auftrag',
      goal: 'Etwas erledigen',
      requesterKind: 'HUMAN',
      requesterId: personId,
      assigneeKind: 'HUMAN',
      assigneeId: otherId,
    },
  });
  await prisma.workItemEvent.createMany({
    data: [
      {
        workItemId: workItem.id,
        kind: 'NOTE',
        actorKind: 'HUMAN',
        actorId: personId,
        note: 'Meine Auftragsnotiz',
        correlationId: 'test',
      },
      {
        workItemId: workItem.id,
        kind: 'NOTE',
        actorKind: 'HUMAN',
        actorId: otherId,
        note: 'Bernds Auftragsnotiz',
        correlationId: 'test',
      },
    ],
  });
  await prisma.attentionItem.create({
    data: {
      workspaceId: sharedWorkspaceId,
      kind: 'DECISION',
      status: 'RESOLVED',
      title: 'Meine Frage an das Team',
      raisedByKind: 'HUMAN',
      raisedById: personId,
      settledByKind: 'HUMAN',
      settledById: otherId,
      settledAt: new Date(),
      resolution: { note: 'Bernds Entscheidung' },
    },
  });
  await prisma.automationRule.create({
    data: {
      workspaceId: sharedWorkspaceId,
      name: 'Meine Regel',
      triggers: ['DOCUMENT_CREATED'],
      action: 'WEBHOOK',
      webhookUrl: `https://hooks.example.org/${SECRET}`,
      secretCiphertext: SECRET,
      secretIv: SECRET,
      secretAuthTag: SECRET,
      secretKeyVersion: 1,
      createdById: personId,
    },
  });
  await prisma.agentMessage.createMany({
    data: [
      {
        workspaceId: sharedWorkspaceId,
        senderId: otherId,
        recipientId: personId,
        subject: 'An dich',
        body: 'Nachricht an die Person',
        client: 'test',
        expiresAt: new Date(Date.now() + 1e9),
      },
      {
        workspaceId: sharedWorkspaceId,
        senderId: otherId,
        recipientId: otherId,
        subject: 'Bernd an Bernd',
        body: 'Bernds eigene Post',
        client: 'test',
        expiresAt: new Date(Date.now() + 1e9),
      },
    ],
  });
}

afterAll(async () => {
  await prisma.workspace.deleteMany({
    where: { id: { in: [sharedWorkspaceId, leftWorkspaceId, grantWorkspaceId] } },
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
    // A page written under a live share comes along; one beside it does not.
    expect(pagesAsked).toEqual([ownPageId, collectionId, grantedAuthoredId]);
    expect(pagesAsked).not.toContain(ungrantedAuthoredId);
    const pages = JSON.parse(files.get('pages.json') ?? '[]') as Record<string, unknown>[];
    expect(pages.find((entry) => entry.documentId === grantedAuthoredId)).toMatchObject({
      access: 'share',
      file: expect.stringMatching(/^pages\/shared\//u) as unknown,
    });
    expect(pagesAsked).not.toContain(otherPageId);
    expect([...files.keys()].some((name) => name.endsWith(`-${ownPageId}.md`))).toBe(true);
  });

  it('carries the further categories with an index, without anybody else’s words', async () => {
    const { files } = await runExport();
    const everything = [...files.values()].join('\n');
    const manifest = JSON.parse(files.get('manifest.json') ?? '{}') as {
      version: number;
      index: { file: string; records: number }[];
    };
    expect(manifest.version).toBe(2);
    const indexed = new Map(manifest.index.map((entry) => [entry.file, entry.records]));
    for (const name of ['favorites.json', 'work-items.json', 'automations.json']) {
      expect(indexed.get(name)).toBe(1);
      expect(files.has(name)).toBe(true);
    }
    expect(indexed.get('attention-items.json')).toBe(1);
    expect(JSON.parse(files.get('databases.json') ?? '[]')).toMatchObject([
      { documentId: collectionId, columns: [{ name: 'Notiz', type: 'text' }] },
    ]);
    expect(indexed.get('agent-messages.json')).toBe(1);
    expect(everything).toContain('Meine Auftragsnotiz');
    expect(everything).toContain('Meine Frage an das Team');
    expect(everything).toContain('Nachricht an die Person');
    expect(everything).not.toContain('Bernds Auftragsnotiz');
    expect(everything).not.toContain('Bernds Entscheidung');
    expect(everything).not.toContain('Bernds eigene Post');
    expect(everything).not.toContain('Nicht mehr freigegeben');
    expect(everything).not.toContain(SECRET);
    for (const [name, records] of indexed) {
      const parsed = JSON.parse(files.get(name) ?? 'null') as unknown;
      expect(Array.isArray(parsed) ? parsed.length : 1).toBe(records);
    }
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
