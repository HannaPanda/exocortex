import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadWorkerEnv } from '@exocortex/config';
import { ACCOUNT_DELETION_STEPS, DELETED_ACCOUNT_USER_ID } from '@exocortex/contracts';
import { createPrismaClient, generateOrderKey, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { type ObjectStorage } from '@exocortex/storage';

import {
  type AccountDeletionDependencies,
  createAccountDeletionProcessor,
} from '../processors/account-deletion';

/**
 * An account deletion end to end against a real database (issue #150 stage 2,
 * ADR-131): a person with a workspace of their own and pages in a shared one.
 * Afterwards their own workspace is gone with its index, embeddings and
 * objects, the shared pages are still there under the placeholder, nothing
 * of the account can sign in, a second run changes nothing, a run stopped
 * halfway resumes where it stopped, and a third person's data is untouched.
 * The storage is a map; Redis is a recorded function.
 */
const logger: Logger = createLogger({ name: 'account-deletion-test', level: 'silent' });

let prisma: PrismaClient;
const stored = new Map<string, Buffer>();
const purged: { userId: string; email: string | null }[] = [];

const storage = {
  deleteObject: async (input: { key: string }) => {
    stored.delete(input.key);
  },
} as unknown as ObjectStorage;

const suffix = Date.now().toString(36);
let counter = 0;
const unique = (label: string): string => `${label}-${suffix}-${(counter += 1)}`;

function processor(overrides: Partial<AccountDeletionDependencies> = {}) {
  return createAccountDeletionProcessor({
    prisma,
    storage,
    purgeQueues: async (input) => {
      purged.push(input);
      return 0;
    },
    ...overrides,
  });
}

async function run(
  deletionId: string,
  overrides: Partial<AccountDeletionDependencies> = {},
): Promise<void> {
  const handler = processor(overrides);
  await handler({
    payload: { correlationId: 'test', deletionId },
    logger,
  } as unknown as Parameters<typeof handler>[0]);
}

async function user(label: string): Promise<string> {
  const row = await prisma.user.create({
    data: { email: `${unique(label)}@exocortex.test`, name: label, emailVerified: true },
  });
  return row.id;
}

async function workspace(
  label: string,
  members: { userId: string; role: 'OWNER' | 'MEMBER' }[],
): Promise<string> {
  const slug = unique(label).toLowerCase();
  const row = await prisma.workspace.create({
    data: { name: slug, slug, members: { create: members } },
  });
  return row.id;
}

async function page(workspaceId: string, authorId: string, title: string): Promise<string> {
  const document = await prisma.document.create({
    data: {
      workspaceId,
      type: 'PAGE',
      title,
      orderKey: generateOrderKey(null, null),
      createdById: authorId,
      updatedById: authorId,
    },
  });
  await prisma.documentSearchIndex.create({
    data: { documentId: document.id, workspaceId, title, plainText: `${title} text` },
  });
  await prisma.documentEmbedding.create({
    data: { documentId: document.id, model: 'test-model', chunkText: `${title} text` },
  });
  return document.id;
}

async function file(input: {
  workspaceId: string;
  documentId?: string;
  conversationId?: string;
  authorId: string;
  deleted?: boolean;
  restorable?: boolean;
}): Promise<{ id: string; key: string }> {
  const key = `test/${unique('object')}`;
  stored.set(key, Buffer.from('bytes'));
  const row = await prisma.attachment.create({
    data: {
      workspaceId: input.workspaceId,
      documentId: input.documentId ?? null,
      conversationId: input.conversationId ?? null,
      filename: 'datei.pdf',
      mimeType: 'application/pdf',
      byteSize: 5,
      storageKey: key,
      createdById: input.authorId,
      extractedText: 'what the file said',
      deletedAt: input.deleted === true ? new Date() : null,
      restorable: input.restorable ?? false,
    },
  });
  return { id: row.id, key };
}

async function scheduleDeletion(userId: string): Promise<string> {
  const row = await prisma.accountDeletion.create({
    data: {
      userId,
      origin: 'SELF',
      requestedById: userId,
      scheduledFor: new Date(Date.now() - 1000),
      correlationId: 'test',
    },
  });
  return row.id;
}

beforeAll(() => {
  prisma = createPrismaClient({ databaseUrl: loadWorkerEnv().DATABASE_URL });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('deleting an account with content in its own and a shared workspace', () => {
  let personId: string;
  let personEmail: string;
  let otherId: string;
  let strangerId: string;
  let ownWorkspaceId: string;
  let sharedWorkspaceId: string;
  let foreignWorkspaceId: string;
  let ownPageId: string;
  let sharedPageId: string;
  let otherPageId: string;
  let foreignPageId: string;
  let commentId: string;
  let sharedFile: { id: string; key: string };
  let deletedFile: { id: string; key: string };
  let trashedFile: { id: string; key: string };
  let ownFile: { id: string; key: string };
  let chatFile: { id: string; key: string };
  let foreignFile: { id: string; key: string };
  let shareId: string;
  let savedQueryId: string;
  let exportKey: string;
  let auditId: string;
  let deletionId: string;

  beforeAll(async () => {
    personId = await user('person');
    personEmail = (await prisma.user.findUniqueOrThrow({ where: { id: personId } })).email;
    otherId = await user('other');
    strangerId = await user('stranger');

    ownWorkspaceId = await workspace('own', [{ userId: personId, role: 'OWNER' }]);
    sharedWorkspaceId = await workspace('shared', [
      { userId: personId, role: 'MEMBER' },
      { userId: otherId, role: 'OWNER' },
    ]);
    foreignWorkspaceId = await workspace('foreign', [{ userId: strangerId, role: 'OWNER' }]);

    ownPageId = await page(ownWorkspaceId, personId, 'Eigene Seite');
    ownFile = await file({
      workspaceId: ownWorkspaceId,
      documentId: ownPageId,
      authorId: personId,
    });
    sharedPageId = await page(sharedWorkspaceId, personId, 'Geteilte Seite der Person');
    otherPageId = await page(sharedWorkspaceId, otherId, 'Seite der anderen');
    foreignPageId = await page(foreignWorkspaceId, strangerId, 'Fremde Seite');
    foreignFile = await file({
      workspaceId: foreignWorkspaceId,
      documentId: foreignPageId,
      authorId: strangerId,
    });

    commentId = (
      await prisma.comment.create({
        data: {
          workspaceId: sharedWorkspaceId,
          documentId: otherPageId,
          body: 'Kommentar der Person',
          createdById: personId,
        },
      })
    ).id;
    sharedFile = await file({
      workspaceId: sharedWorkspaceId,
      documentId: sharedPageId,
      authorId: personId,
    });
    deletedFile = await file({
      workspaceId: sharedWorkspaceId,
      documentId: sharedPageId,
      authorId: personId,
      deleted: true,
    });
    trashedFile = await file({
      workspaceId: sharedWorkspaceId,
      documentId: sharedPageId,
      authorId: personId,
      deleted: true,
      restorable: true,
    });
    shareId = (
      await prisma.documentShare.create({
        data: {
          workspaceId: sharedWorkspaceId,
          documentId: sharedPageId,
          kind: 'USER',
          granteeId: strangerId,
          createdById: personId,
        },
      })
    ).id;
    savedQueryId = (
      await prisma.savedQuery.create({
        data: {
          workspaceId: sharedWorkspaceId,
          name: 'Suche der Person',
          definition: {},
          display: {},
          orderKey: generateOrderKey(null, null),
          createdById: personId,
          updatedById: personId,
        },
      })
    ).id;

    const conversation = await prisma.aiConversation.create({
      data: { workspaceId: sharedWorkspaceId, createdById: personId },
    });
    chatFile = await file({
      workspaceId: sharedWorkspaceId,
      conversationId: conversation.id,
      authorId: personId,
    });

    await prisma.session.create({
      data: { userId: personId, token: unique('session'), expiresAt: new Date(Date.now() + 1e9) },
    });
    await prisma.apiToken.create({
      data: { userId: personId, name: 'token', tokenHash: unique('hash'), prefix: 'exo_test' },
    });
    exportKey = `account-exports/${personId}/test.zip`;
    stored.set(exportKey, Buffer.from('zip'));
    await prisma.accountExport.create({
      data: { userId: personId, status: 'READY', storageKey: exportKey, correlationId: 'test' },
    });
    auditId = (
      await prisma.auditLog.create({
        data: {
          workspaceId: sharedWorkspaceId,
          actorId: otherId,
          action: 'workspace.member_invited',
          targetType: 'invitation',
          targetId: 'invitation-test',
          correlationId: 'test',
          metadata: { email: personEmail.toUpperCase(), role: 'MEMBER' },
        },
      })
    ).id;

    deletionId = await scheduleDeletion(personId);
    await run(deletionId);
  });

  it('finishes every step and keeps a receipt without the address', async () => {
    const row = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    expect(row.status).toBe('DONE');
    expect(row.completedSteps).toEqual([...ACCOUNT_DELETION_STEPS]);
    expect(JSON.stringify(row)).not.toContain(personEmail);
    expect(row.counts).toMatchObject({ workspacesDeleted: 1, accountDeleted: 1, chats: 1 });
  });

  it('deletes the workspace the person was alone in, with index, embeddings and objects', async () => {
    expect(await prisma.workspace.count({ where: { id: ownWorkspaceId } })).toBe(0);
    expect(await prisma.document.count({ where: { id: ownPageId } })).toBe(0);
    expect(await prisma.documentSearchIndex.count({ where: { documentId: ownPageId } })).toBe(0);
    expect(await prisma.documentEmbedding.count({ where: { documentId: ownPageId } })).toBe(0);
    expect(await prisma.attachment.count({ where: { id: ownFile.id } })).toBe(0);
    expect(stored.has(ownFile.key)).toBe(false);
  });

  it('keeps the shared pages, comment, file, search and share under the placeholder', async () => {
    const shared = await prisma.document.findUniqueOrThrow({ where: { id: sharedPageId } });
    expect(shared.createdById).toBe(DELETED_ACCOUNT_USER_ID);
    expect(shared.updatedById).toBe(DELETED_ACCOUNT_USER_ID);
    expect(await prisma.documentSearchIndex.count({ where: { documentId: sharedPageId } })).toBe(1);
    const comment = await prisma.comment.findUniqueOrThrow({ where: { id: commentId } });
    expect(comment.createdById).toBe(DELETED_ACCOUNT_USER_ID);
    const kept = await prisma.attachment.findUniqueOrThrow({ where: { id: sharedFile.id } });
    expect(kept.createdById).toBe(DELETED_ACCOUNT_USER_ID);
    expect(kept.extractedText).toBe('what the file said');
    expect(stored.has(sharedFile.key)).toBe(true);
    const query = await prisma.savedQuery.findUniqueOrThrow({ where: { id: savedQueryId } });
    expect(query.createdById).toBe(DELETED_ACCOUNT_USER_ID);
    const share = await prisma.documentShare.findUniqueOrThrow({ where: { id: shareId } });
    expect(share.createdById).toBe(DELETED_ACCOUNT_USER_ID);

    const placeholder = await prisma.user.findUniqueOrThrow({
      where: { id: DELETED_ACCOUNT_USER_ID },
    });
    expect(placeholder.disabledAt).not.toBeNull();
    expect(await prisma.account.count({ where: { userId: DELETED_ACCOUNT_USER_ID } })).toBe(0);
  });

  it('empties the text of a file that was already deleted', async () => {
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: deletedFile.id } });
    expect(row.extractedText).toBeNull();
  });

  it('leaves a file in the trash of a shared workspace restorable', async () => {
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: trashedFile.id } });
    expect(row).toMatchObject({ restorable: true, extractedText: 'what the file said' });
    expect(stored.has(trashedFile.key)).toBe(true);
  });

  it('leaves the other members their own pages untouched', async () => {
    const other = await prisma.document.findUniqueOrThrow({ where: { id: otherPageId } });
    expect(other.createdById).toBe(otherId);
    expect(await prisma.workspaceMember.count({ where: { workspaceId: sharedWorkspaceId } })).toBe(
      1,
    );
  });

  it('leaves no account, session, token, export, chat or chat file behind', async () => {
    expect(await prisma.user.count({ where: { id: personId } })).toBe(0);
    expect(await prisma.session.count({ where: { userId: personId } })).toBe(0);
    expect(await prisma.apiToken.count({ where: { userId: personId } })).toBe(0);
    expect(await prisma.accountExport.count({ where: { userId: personId } })).toBe(0);
    expect(stored.has(exportKey)).toBe(false);
    expect(await prisma.aiConversation.count({ where: { createdById: personId } })).toBe(0);
    expect(await prisma.attachment.count({ where: { id: chatFile.id } })).toBe(0);
    expect(stored.has(chatFile.key)).toBe(false);
    expect(purged).toContainEqual({ userId: personId, email: personEmail });
  });

  it('takes the address out of the audit log', async () => {
    const entry = await prisma.auditLog.findUniqueOrThrow({ where: { id: auditId } });
    expect(JSON.stringify(entry.metadata)).not.toContain('@');
    expect(entry.metadata).toMatchObject({ role: 'MEMBER', emailRemoved: true });
  });

  it('leaves a third person and their workspace untouched', async () => {
    expect(await prisma.user.count({ where: { id: strangerId } })).toBe(1);
    expect(await prisma.document.count({ where: { id: foreignPageId } })).toBe(1);
    expect(await prisma.attachment.count({ where: { id: foreignFile.id } })).toBe(1);
    expect(stored.has(foreignFile.key)).toBe(true);
  });

  it('changes nothing when the job runs a second time', async () => {
    const before = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    const objects = stored.size;
    await run(deletionId);
    const after = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    expect(after).toEqual(before);
    expect(stored.size).toBe(objects);
    expect(await prisma.document.count({ where: { id: sharedPageId } })).toBe(1);
  });
});

describe('a deletion stopped halfway', () => {
  it('resumes at the next step instead of repeating the ones done', async () => {
    const personId = await user('resumed');
    const ownWorkspaceId = await workspace('resumed-own', [{ userId: personId, role: 'OWNER' }]);
    await page(ownWorkspaceId, personId, 'Seite');
    await prisma.aiConversation.create({
      data: { workspaceId: ownWorkspaceId, createdById: personId },
    });
    const deletionId = await scheduleDeletion(personId);

    // The worker dies right after the chats are gone.
    await run(deletionId, {
      afterStep: async (step) => {
        if (step === 'conversations') throw new Error('worker stopped');
      },
    });
    const stopped = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    expect(stopped.status).toBe('FAILED');
    expect(stopped.completedSteps).toEqual(['lock', 'exports', 'conversations']);
    expect(await prisma.workspace.count({ where: { id: ownWorkspaceId } })).toBe(1);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: personId } })).toMatchObject({
      disabledAt: expect.any(Date) as Date,
    });

    // The retry waits for its backoff; the test moves it into the past.
    await prisma.accountDeletion.update({
      where: { id: deletionId },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    });
    const seen: string[] = [];
    await run(deletionId, {
      afterStep: async (step) => {
        seen.push(step);
      },
    });

    const done = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    expect(done.status).toBe('DONE');
    expect(seen).toEqual(['sole_workspaces', 'queues', 'pseudonymise', 'audit', 'account']);
    expect(done.counts).toMatchObject({ chats: 1, workspacesDeleted: 1 });
    expect(done.attempts).toBe(2);
    expect(await prisma.workspace.count({ where: { id: ownWorkspaceId } })).toBe(0);
    expect(await prisma.user.count({ where: { id: personId } })).toBe(0);
  });
});

describe('a deletion of the only owner of a shared workspace', () => {
  it('waits as blocked and deletes nothing', async () => {
    const personId = await user('owner');
    const memberId = await user('member');
    const sharedWorkspaceId = await workspace('owned', [
      { userId: personId, role: 'OWNER' },
      { userId: memberId, role: 'MEMBER' },
    ]);
    const pageId = await page(sharedWorkspaceId, personId, 'Seite der Eigentümerin');
    const deletionId = await scheduleDeletion(personId);

    await run(deletionId);

    const row = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletionId } });
    expect(row.status).toBe('BLOCKED');
    expect(row.errorCode).toBe('account_deletion_sole_owner');
    expect(row.errorDetail).toMatchObject({ workspaces: [{ id: sharedWorkspaceId }] });
    expect(row.completedSteps).toEqual([]);
    expect(await prisma.document.findUniqueOrThrow({ where: { id: pageId } })).toMatchObject({
      createdById: personId,
    });
    expect(await prisma.user.count({ where: { id: personId } })).toBe(1);
  });
});

describe('a deletion that is not due yet', () => {
  it('is not claimed', async () => {
    const personId = await user('early');
    const row = await prisma.accountDeletion.create({
      data: {
        userId: personId,
        origin: 'ADMIN',
        requestedById: personId,
        scheduledFor: new Date(Date.now() + 60_000),
        correlationId: 'test',
      },
    });
    await run(row.id);
    const after = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.status).toBe('SCHEDULED');
    expect(after.attempts).toBe(0);
    expect(await prisma.user.count({ where: { id: personId } })).toBe(1);
  });
});
