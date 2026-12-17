import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthorizationError, WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv, loadDotEnv } from '@exocortex/config';
import { createPrismaClient, type PrismaClient } from '@exocortex/database';
import { createLogger, type Logger } from '@exocortex/logger';
import { QueueRegistry, testQueuePrefix } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { AppError } from '../common/app-error';
import { OutboxService } from '../common/outbox.service';
import { type CollaborationBridgeService } from '../documents/collaboration-bridge.service';
import { DocumentContentService } from '../documents/document-content.service';
import { DocumentMoveService } from '../documents/document-move.service';
import { DocumentTrashService } from '../documents/document-trash.service';
import { DocumentWriteCommitService } from '../documents/document-write-commit.service';
import { DocumentsService } from '../documents/documents.service';
import { PageLinkIdentityService } from '../documents/page-link-identity.service';
import { SettingsService } from '../platform/settings.service';
import { settingsStub } from '../platform/settings.test-support';
import { type RealtimeService } from '../realtime/realtime.service';

import { AiModelResolverService } from './ai-model-resolver.service';
import { ChatAttachmentsService } from './chat-attachments.service';
import { ConversationArchiveService } from './conversation-archive.service';
import { ConversationSearchService } from './conversation-search';
import { ConversationsService } from './conversations.service';

/** `DocumentContentService` reads one value from the environment: the origin
 * an image's address is judged against (issue #117). */
const CONTENT_TEST_ENV = { APP_URL: 'https://exocortex.test' } as unknown as ApiEnv;

/**
 * Conversation domain tests against the real database and Redis.
 *
 * Services are constructed directly rather than through the Nest container
 * (same approach as `documents.integration.test.ts`), so the tests stay free
 * of HTTP and DI concerns.
 */
loadDotEnv();

const logger: Logger = createLogger({ name: 'api-test', level: 'silent' });

let prisma: PrismaClient;
let queues: QueueRegistry;
let service: ConversationsService;
let chatAttachments: ChatAttachmentsService;
let workspaceId: string;
/** A workspace `ownerId` is deliberately not a member of, for the access tests. */
let foreignWorkspaceId: string;
let ownerId: string;
let otherMemberId: string;
let outsiderId: string;
let noThinkingModelSlug: string;

beforeAll(async () => {
  prisma = createPrismaClient({ databaseUrl: process.env.DATABASE_URL });
  queues = new QueueRegistry({
    redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
    logger,
    prefix: testQueuePrefix('api-conversations'),
  });
  const access = new WorkspaceAccessService(prisma);
  const outbox = new OutboxService(prisma, logger);
  const settings = new SettingsService(prisma, logger, outbox);
  const envDefaultModel = process.env.OPENROUTER_DEFAULT_MODEL ?? 'anthropic/claude-sonnet-4.5';
  const modelResolver = new AiModelResolverService(prisma, envDefaultModel, settings);
  chatAttachments = new ChatAttachmentsService(
    prisma,
    // Nothing in this suite uploads a chat file or holds one in storage.
    {} as unknown as ConstructorParameters<typeof ChatAttachmentsService>[1],
    logger,
    access,
    {} as unknown as ConstructorParameters<typeof ChatAttachmentsService>[4],
    settings,
    {} as unknown as ConstructorParameters<typeof ChatAttachmentsService>[6],
  );
  service = new ConversationsService(
    prisma,
    queues,
    logger,
    access,
    modelResolver,
    settings,
    chatAttachments,
    { emit: async () => undefined } as unknown as RealtimeService,
  );

  const noThinkingModel = await prisma.aiModel.findFirst({
    where: { enabled: true, reasoningLevels: { equals: ['NONE'] } },
    select: { slug: true },
  });
  if (noThinkingModel === null) {
    throw new Error('Expected the seeded registry to contain a NONE-only model for this test');
  }
  noThinkingModelSlug = noThinkingModel.slug;

  const suffix = Date.now().toString(36);
  const [owner, otherMember, outsider] = await Promise.all([
    prisma.user.create({
      data: { email: `conv-owner-${suffix}@exocortex.test`, name: 'Owner', emailVerified: true },
    }),
    prisma.user.create({
      data: { email: `conv-other-${suffix}@exocortex.test`, name: 'Other', emailVerified: true },
    }),
    prisma.user.create({
      data: {
        email: `conv-outsider-${suffix}@exocortex.test`,
        name: 'Outsider',
        emailVerified: true,
      },
    }),
  ]);
  ownerId = owner.id;
  otherMemberId = otherMember.id;
  outsiderId = outsider.id;

  const [workspace, foreignWorkspace] = await Promise.all([
    prisma.workspace.create({
      data: {
        name: `Conversations ${suffix}`,
        slug: `conversations-${suffix}`,
        members: {
          create: [
            { userId: ownerId, role: 'OWNER' },
            { userId: otherMemberId, role: 'MEMBER' },
          ],
        },
      },
    }),
    prisma.workspace.create({
      data: {
        name: `Conversations foreign ${suffix}`,
        slug: `conversations-foreign-${suffix}`,
        members: { create: [{ userId: outsiderId, role: 'OWNER' }] },
      },
    }),
  ]);
  workspaceId = workspace.id;
  foreignWorkspaceId = foreignWorkspace.id;
}, 60_000);

afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, foreignWorkspaceId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherMemberId, outsiderId] } } });
  await queues.obliterateAll();
  await queues.close();
  await prisma.$disconnect();
});

async function createConversation(userId: string = ownerId): Promise<string> {
  const { conversation } = await service.create({
    userId,
    request: { workspaceId, documentId: null },
  });
  return conversation.id;
}

let documentCounter = 0;

/** A page in the test workspace. Created directly: the document service is not what is under test here. */
async function createDocument(title: string): Promise<string> {
  documentCounter += 1;
  const document = await prisma.document.create({
    data: {
      workspaceId,
      title,
      type: 'PAGE',
      orderKey: `a${documentCounter.toString().padStart(4, '0')}`,
      createdById: ownerId,
      updatedById: ownerId,
    },
  });
  return document.id;
}

/** A page in a workspace the conversation owner is not a member of. */
async function createForeignDocument(): Promise<string> {
  documentCounter += 1;
  const document = await prisma.document.create({
    data: {
      workspaceId: foreignWorkspaceId,
      title: 'Fremde Seite',
      type: 'PAGE',
      orderKey: `b${documentCounter.toString().padStart(4, '0')}`,
      createdById: outsiderId,
      updatedById: outsiderId,
    },
  });
  return document.id;
}

describe('ConversationsService.create / get / list', () => {
  it('creates a conversation without a title rather than a German placeholder (#360)', async () => {
    const { conversation } = await service.create({
      userId: ownerId,
      request: { workspaceId, documentId: null },
    });
    expect(conversation.title).toBeNull();
    expect(conversation.workspaceId).toBe(workspaceId);
    expect(conversation.messageCount).toBe(0);
  });

  it("answers another workspace member's lookup like a conversation that does not exist", async () => {
    const conversationId = await createConversation(ownerId);
    const refusal = (promise: Promise<unknown>): Promise<AppError> =>
      promise.then(
        () => {
          throw new Error('Expected a refusal');
        },
        (error: unknown) => {
          if (error instanceof AppError) return error;
          throw error;
        },
      );
    const missing = await refusal(service.get('no-such-conversation', otherMemberId));
    const foreign = await refusal(service.get(conversationId, otherMemberId));
    expect(missing.code).toBe('not_found');
    expect({ code: foreign.code, message: foreign.message }).toEqual({
      code: missing.code,
      message: missing.message,
    });
  });

  it('answers someone outside the workspace entirely with not_found, before membership', async () => {
    const conversationId = await createConversation(ownerId);
    await expect(service.get(conversationId, 'not-a-member-id')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('still asks the creator for their membership', async () => {
    const conversationId = await createConversation(ownerId);
    await expect(service.get(conversationId, ownerId)).resolves.toBeDefined();
    await prisma.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId, userId: ownerId } },
    });
    try {
      await expect(service.get(conversationId, ownerId)).rejects.toBeInstanceOf(AuthorizationError);
    } finally {
      await prisma.workspaceMember.create({
        data: { workspaceId, userId: ownerId, role: 'OWNER' },
      });
    }
  });
});

describe('ConversationsService.postMessage', () => {
  it('persists the user message, creates a pending run and enqueues it', async () => {
    const conversationId = await createConversation();
    const response = await service.postMessage({
      conversationId,
      userId: ownerId,
      request: { content: 'Was ist eXocortex?' },
      correlationId: 'test-post-1',
    });

    expect(response.command).toBeNull();
    expect(response.userMessage?.role).toBe('user');
    expect(response.userMessage?.content).toBe('Was ist eXocortex?');
    // Asserted on the value `postMessage` returns synchronously at creation
    // time, not on a fresh re-read: the live worker on this shared host also
    // consumes this queue and may have already started or finished the run by
    // the time a second query would run.
    expect(response.run?.status).toBe('pending');
    expect(response.run?.conversationId).toBe(conversationId);

    const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
    expect(run.conversationId).toBe(conversationId);
    expect(run.model.length).toBeGreaterThan(0);
  });

  it('derives the conversation title from the first message', async () => {
    const conversationId = await createConversation();
    await service.postMessage({
      conversationId,
      userId: ownerId,
      request: {
        content: 'Wie funktioniert die Auftragsschlüssel-Sortierung im Dokumentbaum genau?',
      },
      correlationId: 'test-post-2',
    });
    const conversation = await prisma.aiConversation.findUniqueOrThrow({
      where: { id: conversationId },
    });
    expect(conversation.title).toBe(
      'Wie funktioniert die Auftragsschlüssel-Sortierung im Dokumentbaum genau'.slice(0, 60),
    );
  });

  it('refuses a new message while a run is still pending or running', async () => {
    const conversationId = await createConversation();
    // Inserted directly rather than through `postMessage`: the live worker on
    // this shared host also consumes the `ai` queue and would otherwise race
    // to complete a real run before the lock could be observed.
    await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: ownerId,
        status: 'RUNNING',
        provider: 'test-lock-provider',
        model: 'test-lock-model',
        messages: [],
        conversationId,
      },
    });

    await expect(
      service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Zweite Frage' },
        correlationId: 'test-lock-2',
      }),
    ).rejects.toMatchObject({ code: 'ai_conversation_locked' });
  });

  it('settles the chat question its run asked when the person writes on instead (issue #275)', async () => {
    const conversationId = await createConversation();
    const asking = await prisma.aiRun.create({
      data: {
        workspaceId,
        createdById: ownerId,
        status: 'COMPLETED',
        provider: 'test-question-provider',
        model: 'test-question-model',
        messages: [],
        conversationId,
      },
    });
    const question = await prisma.attentionItem.create({
      data: {
        workspaceId,
        kind: 'DECISION',
        title: 'Kurz oder lang?',
        raisedByKind: 'ASSISTANT',
        raisedById: ownerId,
        recipientId: ownerId,
        aiRunId: asking.id,
        options: [{ id: '1', label: 'Kurz' }],
      },
    });

    await service.postMessage({
      conversationId,
      userId: ownerId,
      request: { content: 'Mach es mittellang.' },
      correlationId: 'test-question-1',
    });
    const after = await prisma.attentionItem.findUniqueOrThrow({ where: { id: question.id } });
    expect(after.status).toBe('OBSOLETE');
    expect(after.resolution).toMatchObject({ reason: 'chat_moved_on' });
  });

  it('posts an answer under its system line and never reads it as a command (issue #275)', async () => {
    const conversationId = await createConversation();
    const response = await service.postMessage({
      conversationId,
      userId: ownerId,
      request: { content: '/clear' },
      correlationId: 'test-answer-1',
      answer: { prelude: '↳ Antwort auf die Rückfrage „Was jetzt?“' },
    });
    expect(response.command).toBeNull();
    expect(response.run).not.toBeNull();
    const messages = await prisma.aiConversationMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      select: { role: true, content: true },
    });
    expect(messages).toEqual([
      { role: 'SYSTEM', content: '↳ Antwort auf die Rückfrage „Was jetzt?“' },
      { role: 'USER', content: '/clear' },
    ]);
  });

  it('rejects postMessage from a user who does not own the conversation', async () => {
    const conversationId = await createConversation(ownerId);
    await expect(
      service.postMessage({
        conversationId,
        userId: otherMemberId,
        request: { content: 'Darf ich das lesen?' },
        correlationId: 'test-owner-1',
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  describe('page context', () => {
    it('binds the run to the page the caller is on and remembers it on the conversation', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Steuern 2026');

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Fasse das mal zusammen', documentId },
        correlationId: 'test-context-1',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBe(documentId);
      const conversation = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: conversationId },
      });
      expect(conversation.documentId).toBe(documentId);
    });

    it('records a switch in the transcript, before the message that caused it', async () => {
      const conversationId = await createConversation();
      const first = await createDocument('Erste Seite');
      const second = await createDocument('Zweite Seite');

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Frage auf der ersten Seite', documentId: first },
        correlationId: 'test-context-2a',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Frage auf der zweiten Seite', documentId: second },
        correlationId: 'test-context-2b',
      });

      const messages = await prisma.aiConversationMessage.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
      });
      const switchIndex = messages.findIndex((message) =>
        message.content.startsWith('↳ Kontextwechsel'),
      );
      expect(switchIndex).toBeGreaterThanOrEqual(0);
      expect(messages[switchIndex]?.role).toBe('SYSTEM');
      expect(messages[switchIndex]?.content).toContain('Zweite Seite');
      expect(messages[switchIndex + 1]?.content).toBe('Frage auf der zweiten Seite');
    });

    it('stays quiet when the page does not change', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Dieselbe Seite');

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Erste Frage', documentId },
        correlationId: 'test-context-3a',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Zweite Frage', documentId },
        correlationId: 'test-context-3b',
      });

      const systemMessages = await prisma.aiConversationMessage.count({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(systemMessages).toBe(0);
    });

    it('says so when the user leaves the page, and does not silently keep the old one', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Verlassene Seite');

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Frage mit Seite', documentId },
        correlationId: 'test-context-4a',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Frage ohne Seite', documentId: null },
        correlationId: 'test-context-4b',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBeNull();
      const marker = await prisma.aiConversationMessage.findFirst({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(marker?.content).toContain('keine Seite mehr geöffnet');
    });

    it('inherits the conversation page when the client omits the field entirely', async () => {
      const documentId = await createDocument('Von Anfang an gebunden');
      const { conversation } = await service.create({
        userId: ownerId,
        request: { workspaceId, documentId },
      });

      const response = await service.postMessage({
        conversationId: conversation.id,
        userId: ownerId,
        request: { content: 'Frage ohne documentId im Request' },
        correlationId: 'test-context-5',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBe(documentId);
      const systemMessages = await prisma.aiConversationMessage.count({
        where: { conversationId: conversation.id, role: 'SYSTEM' },
      });
      expect(systemMessages).toBe(0);
    });

    it('/context reports the open page and that it is disclosed', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Gemeldete Seite');
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Erste Frage', documentId },
        correlationId: 'test-context-7a',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context', documentId },
        correlationId: 'test-context-7b',
      });

      expect(response.run).toBeNull();
      expect(response.command?.message).toContain('Gemeldete Seite');
      expect(response.command?.message).toContain('/context off');
    });

    it('/context off keeps tracking the page but stops disclosing it', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Nicht mehr mitschicken');
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Erste Frage', documentId },
        correlationId: 'test-context-8a',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context off', documentId },
        correlationId: 'test-context-8b',
      });
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Frage ohne Seitenkontext', documentId },
        correlationId: 'test-context-8c',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBeNull();
      // The binding survives, otherwise `/context on` would have nothing to
      // turn back on and the panel would have forgotten where it is.
      const conversation = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: conversationId },
      });
      expect(conversation.documentId).toBe(documentId);
      expect(conversation.pageContextEnabled).toBe(false);
    });

    it('/context on discloses the page again', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Wieder mitschicken');
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context off', documentId },
        correlationId: 'test-context-9a',
      });
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context on', documentId },
        correlationId: 'test-context-9b',
      });

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Und jetzt?', documentId },
        correlationId: 'test-context-9c',
      });
      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBe(documentId);
    });

    it('does not announce a page switch while the context is off', async () => {
      const conversationId = await createConversation();
      const first = await createDocument('Stille erste Seite');
      const second = await createDocument('Stille zweite Seite');
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Erste Frage', documentId: first },
        correlationId: 'test-context-10a',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context off', documentId: first },
        correlationId: 'test-context-10b',
      });
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Frage auf der zweiten Seite', documentId: second },
        correlationId: 'test-context-10c',
      });

      // The marker names the page, so it is a disclosure like any other.
      const markers = await prisma.aiConversationMessage.count({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(markers).toBe(0);
    });

    it('refuses a documentId the caller cannot see, instead of putting its title in the prompt', async () => {
      const conversationId = await createConversation();
      const foreignDocumentId = await createForeignDocument();

      await expect(
        service.postMessage({
          conversationId,
          userId: ownerId,
          request: { content: 'Was steht da drin?', documentId: foreignDocumentId },
          correlationId: 'test-context-6',
        }),
      ).rejects.toMatchObject({ code: 'document_access_denied' });
    });
  });

  describe('open database view', () => {
    async function createCollectionWithView(
      title: string,
    ): Promise<{ documentId: string; viewId: string }> {
      documentCounter += 1;
      const collection = await prisma.document.create({
        data: {
          workspaceId,
          title,
          type: 'COLLECTION',
          orderKey: `c${documentCounter.toString().padStart(4, '0')}`,
          createdById: ownerId,
          updatedById: ownerId,
        },
      });
      const view = await prisma.databaseView.create({
        data: { documentId: collection.id, type: 'TABLE', name: 'Tabelle', orderKey: 'a0' },
      });
      return { documentId: collection.id, viewId: view.id };
    }

    it('records the view that was open', async () => {
      const conversationId = await createConversation();
      const { documentId, viewId } = await createCollectionWithView('Datenbank mit Ansicht');

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Wie viele sind offen?', documentId, databaseViewId: viewId },
        correlationId: 'test-view-1',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.databaseViewId).toBe(viewId);
    });

    it('drops a view that belongs to a different database', async () => {
      const conversationId = await createConversation();
      const own = await createCollectionWithView('Eigene Datenbank');
      const other = await createCollectionWithView('Andere Datenbank');

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Und hier?', documentId: own.documentId, databaseViewId: other.viewId },
        correlationId: 'test-view-2',
      });

      // Silently dropped rather than rejected: the worker falls back to the
      // first view, which is what the UI shows anyway. Keeping it would have put
      // another database's columns and rows into the prompt.
      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.databaseViewId).toBeNull();
    });

    it('drops the view when the page context is off', async () => {
      const conversationId = await createConversation();
      const { documentId, viewId } = await createCollectionWithView('Datenbank ohne Kontext');
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context off', documentId },
        correlationId: 'test-view-3a',
      });

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Und?', documentId, databaseViewId: viewId },
        correlationId: 'test-view-3b',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBeNull();
      expect(run.databaseViewId).toBeNull();
    });
  });

  describe('handed-over selection', () => {
    it('lands in the transcript before the question, with its source and block ids', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Seite mit Auswahl');

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: {
          content: 'Erklär mir das hier',
          documentId,
          selection: {
            blockIds: ['abcdefgh1234', 'ijklmnop5678'],
            text: 'Der ausgewählte Absatz.',
          },
        },
        correlationId: 'test-selection-1',
      });

      const messages = await prisma.aiConversationMessage.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
      });
      const index = messages.findIndex((message) =>
        message.content.startsWith('↳ Ausgewählter Abschnitt'),
      );
      expect(index).toBeGreaterThanOrEqual(0);
      expect(messages[index]?.role).toBe('SYSTEM');
      expect(messages[index]?.content).toContain('Seite mit Auswahl');
      expect(messages[index]?.content).toContain('2 Blöcke');
      expect(messages[index]?.content).toContain('abcdefgh1234');
      expect(messages[index]?.content).toContain('Der ausgewählte Absatz.');
      expect(messages[index + 1]?.content).toBe('Erklär mir das hier');
    });

    it('cuts an oversized selection and says in the text that it was cut', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Sehr lange Seite');

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: {
          content: 'Fasse das zusammen',
          documentId,
          selection: { blockIds: ['abcdefgh1234'], text: 'x'.repeat(9_000) },
        },
        correlationId: 'test-selection-2',
      });

      const marker = await prisma.aiConversationMessage.findFirstOrThrow({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(marker.content).toContain('gekürzt');
      // The model must be able to tell an excerpt from the whole thing.
      expect(marker.content.length).toBeLessThan(5_000);
    });

    it('goes along even when the page context is switched off, because the user picked it', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Seite ohne Kontext');
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/context off', documentId },
        correlationId: 'test-selection-3a',
      });

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: {
          content: 'Und das hier?',
          documentId,
          selection: { blockIds: ['abcdefgh1234'], text: 'Nur dieser Satz.' },
        },
        correlationId: 'test-selection-3b',
      });

      const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: response.run?.id } });
      expect(run.documentId).toBeNull();
      const marker = await prisma.aiConversationMessage.findFirstOrThrow({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(marker.content).toContain('Nur dieser Satz.');
    });

    it('keeps the words but not the block ids when the turn names no page (#249)', async () => {
      const conversationId = await createConversation();

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: {
          content: 'Was heißt das?',
          documentId: null,
          selection: { blockIds: ['abcdefgh1234'], text: 'Ein Satz ohne Seite.' },
        },
        correlationId: 'test-selection-5',
      });

      const marker = await prisma.aiConversationMessage.findFirstOrThrow({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(marker.content).toContain('Ein Satz ohne Seite.');
      expect(marker.content).not.toContain('abcdefgh1234');
    });

    it('adds nothing to the transcript when no selection was handed over', async () => {
      const conversationId = await createConversation();
      const documentId = await createDocument('Seite ohne Auswahl');

      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Einfach nur eine Frage', documentId },
        correlationId: 'test-selection-4',
      });

      const systemMessages = await prisma.aiConversationMessage.count({
        where: { conversationId, role: 'SYSTEM' },
      });
      expect(systemMessages).toBe(0);
    });
  });

  describe('/clear', () => {
    it('supersedes active messages and resets estimatedTokens without deleting rows', async () => {
      const conversationId = await createConversation();
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: 'Eine Frage, die einen Lauf erzeugt' },
        correlationId: 'test-clear-1',
      });
      await prisma.aiRun.updateMany({
        where: { conversationId },
        data: { status: 'COMPLETED', finishedAt: new Date() },
      });
      // What the worker would have recorded for the run's last turn.
      await prisma.aiConversation.update({
        where: { id: conversationId },
        data: { measuredInputTokens: 180_000 },
      });

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/clear' },
        correlationId: 'test-clear-2',
      });

      expect(response.run).toBeNull();
      expect(response.command).toMatchObject({ command: 'clear', conversationChanged: false });

      const messages = await prisma.aiConversationMessage.findMany({ where: { conversationId } });
      expect(messages.length).toBeGreaterThan(0);
      expect(messages.every((message) => message.supersededAt !== null)).toBe(true);
      const conversation = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: conversationId },
      });
      expect(conversation.estimatedTokens).toBe(0);
      expect(conversation.measuredInputTokens).toBeNull();
    });
  });

  describe('/new', () => {
    it('creates a fresh conversation and reports conversationChanged', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/new Mein zweiter Chat' },
        correlationId: 'test-new-1',
      });
      expect(response.command?.conversationChanged).toBe(true);
      const newConversationId = response.command?.conversationId;
      expect(newConversationId).toBeTypeOf('string');
      expect(newConversationId).not.toBe(conversationId);

      const created = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: newConversationId! },
      });
      expect(created.title).toBe('Mein zweiter Chat');
    });

    it('leaves an unnamed conversation untitled and answers in the reader language (#360)', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/new' },
        correlationId: 'test-new-untitled',
        headers: { 'accept-language': 'en' },
      });
      expect(response.command?.message).toBe('Started a new conversation.');
      const created = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: response.command!.conversationId! },
      });
      expect(created.title).toBeNull();
    });
  });

  describe('/model', () => {
    it('switches the model and reports its display name', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: `/model ${noThinkingModelSlug}` },
        correlationId: 'test-model-1',
      });
      expect(response.command?.command).toBe('model');
      expect(response.command?.message).toContain('Modell gewechselt zu');

      const conversation = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: conversationId },
        include: { model: { select: { slug: true } } },
      });
      expect(conversation.model?.slug).toBe(noThinkingModelSlug);
    });

    it('rejects an unknown model slug', async () => {
      const conversationId = await createConversation();
      await expect(
        service.postMessage({
          conversationId,
          userId: ownerId,
          request: { content: '/model does-not-exist/nope' },
          correlationId: 'test-model-2',
        }),
      ).rejects.toMatchObject({ code: 'ai_model_unknown' });
    });
  });

  describe('/think', () => {
    it('clamps a reasoning level the current model does not support', async () => {
      const conversationId = await createConversation();
      await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: `/model ${noThinkingModelSlug}` },
        correlationId: 'test-think-setup',
      });

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/think high' },
        correlationId: 'test-think-1',
      });
      expect(response.command?.message).toContain('unterstützt diese Stufe nicht');

      const conversation = await prisma.aiConversation.findUniqueOrThrow({
        where: { id: conversationId },
      });
      expect(conversation.reasoningLevel).toBe('NONE');
    });
  });

  describe('/help and /tools and /rules', () => {
    it('renders a non-empty help list', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/help' },
        correlationId: 'test-help-1',
      });
      expect(response.command?.message).toContain('/clear');
      expect(response.command?.message).toContain('/model');
    });

    it('renders the tool catalogue', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/tools' },
        correlationId: 'test-tools-1',
      });
      expect(response.command?.message.length ?? 0).toBeGreaterThan(0);
    });

    it('reports no active rule pages for a fresh workspace', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/rules' },
        correlationId: 'test-rules-1',
      });
      expect(response.command?.message).toContain('Keine aktiven KI-Regelseiten');
    });
  });

  describe('/compact', () => {
    /** Two turns written straight into the transcript, so no run is started. */
    async function seedTurns(conversationId: string): Promise<void> {
      const now = Date.now();
      for (const [index, role] of (['USER', 'ASSISTANT', 'USER', 'ASSISTANT'] as const).entries()) {
        await prisma.aiConversationMessage.create({
          data: {
            conversationId,
            role,
            content: `Nachricht ${index}`,
            estimatedTokens: 5,
            createdAt: new Date(now + index),
          },
        });
      }
    }

    it('says there is nothing to summarise in an empty conversation and queues nothing', async () => {
      const conversationId = await createConversation();
      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/compact' },
        correlationId: 'test-compact-1',
      });
      expect(response.run).toBeNull();
      expect(response.command?.message).toContain('nichts zusammenzufassen');
      const row = await prisma.aiConversation.findUniqueOrThrow({ where: { id: conversationId } });
      expect(row.compactRequestedAt).toBeNull();
    });

    it('queues a summary on request although the window is nearly empty, and says so (issue #287)', async () => {
      const conversationId = await createConversation();
      await seedTurns(conversationId);

      const response = await service.postMessage({
        conversationId,
        userId: ownerId,
        request: { content: '/compact' },
        correlationId: 'test-compact-2',
      });
      expect(response.run).toBeNull();
      expect(response.command?.message).toContain('4 Nachrichten');
      expect(response.command?.message).toContain('Nötig gewesen wäre das noch nicht');

      const detail = await service.get(conversationId, ownerId);
      expect(detail.conversation.compactRequestedAt).not.toBeNull();
      expect(detail.conversation.compactionError).toBeNull();

      // The history is held until the worker is done: no new turn races it ...
      await expect(
        service.postMessage({
          conversationId,
          userId: ownerId,
          request: { content: 'Noch eine Frage' },
          correlationId: 'test-compact-3',
        }),
      ).rejects.toMatchObject({ code: 'ai_conversation_compacting' });
      // ... and asking again queues nothing twice.
      const again = await service.compact({
        conversationId,
        userId: ownerId,
        correlationId: 'test-compact-4',
      });
      expect(again.status).toBe('already_queued');
    });

    it('gives a request back once it outlived its lease, and reports it as abandoned', async () => {
      const conversationId = await createConversation();
      await seedTurns(conversationId);
      await prisma.aiConversation.update({
        where: { id: conversationId },
        data: { compactRequestedAt: new Date(Date.now() - 10 * 60_000) },
      });

      const detail = await service.get(conversationId, ownerId);
      expect(detail.conversation.compactRequestedAt).toBeNull();
      expect(detail.conversation.compactionError).toBe('abandoned');

      const response = await service.compact({
        conversationId,
        userId: ownerId,
        correlationId: 'test-compact-5',
      });
      expect(response).toMatchObject({ status: 'queued', messagesToSummarize: 4 });
      expect(response.wouldCompactAutomatically).toBe(false);
    });

    it('refuses while a run is open on the conversation, and for anybody but its owner', async () => {
      const conversationId = await createConversation();
      await seedTurns(conversationId);
      await expect(
        service.compact({ conversationId, userId: otherMemberId, correlationId: 'test-compact-6' }),
      ).rejects.toBeDefined();

      await prisma.aiRun.create({
        data: {
          workspaceId,
          createdById: ownerId,
          status: 'RUNNING',
          provider: 'test-lock-provider',
          model: 'test-lock-model',
          messages: [],
          conversationId,
        },
      });
      await expect(
        service.compact({ conversationId, userId: ownerId, correlationId: 'test-compact-7' }),
      ).rejects.toMatchObject({ code: 'ai_conversation_locked' });
    });
  });
});

describe('ConversationsService.archive', () => {
  it('soft-archives instead of deleting the row', async () => {
    const conversationId = await createConversation();
    const result = await service.archive(conversationId, ownerId);
    expect(result).toEqual({ archived: true });

    const conversation = await prisma.aiConversation.findUniqueOrThrow({
      where: { id: conversationId },
    });
    expect(conversation.archivedAt).not.toBeNull();
  });
});

/**
 * The archive half (issue #69): listing across workspaces, searching the
 * transcript, deleting for good, and saving a chat as a page.
 *
 * Against the real database because every one of those is a question about
 * rows -- which conversations a cursor page contains, whether a retired message
 * is still findable, what survives a permanent delete -- and none of it is
 * visible in the shape of a single response.
 */
describe('ConversationArchiveService', () => {
  let archive: ConversationArchiveService;
  let archiveWorkspaceId: string;
  let secondWorkspaceId: string;

  /** A conversation with messages written straight in: the posting path is tested above. */
  async function seedConversation(input: {
    workspaceIdOverride?: string;
    title: string | null;
    contents: readonly string[];
    archived?: boolean;
    lastMessageAt?: Date;
  }): Promise<string> {
    const conversation = await prisma.aiConversation.create({
      data: {
        workspaceId: input.workspaceIdOverride ?? archiveWorkspaceId,
        createdById: ownerId,
        title: input.title,
        archivedAt: input.archived === true ? new Date() : null,
        ...(input.lastMessageAt === undefined ? {} : { lastMessageAt: input.lastMessageAt }),
      },
    });
    for (const [index, content] of input.contents.entries()) {
      await prisma.aiConversationMessage.create({
        data: {
          conversationId: conversation.id,
          role: index % 2 === 0 ? 'USER' : 'ASSISTANT',
          content,
          createdAt: new Date(Date.now() + index),
        },
      });
    }
    return conversation.id;
  }

  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    const [first, second] = await Promise.all([
      prisma.workspace.create({
        data: {
          name: `Archive A ${suffix}`,
          slug: `archive-a-${suffix}`,
          members: {
            create: [
              { userId: ownerId, role: 'OWNER' },
              // A second member, so "sees nothing" can mean "is allowed in the
              // workspace and still sees none of this" rather than "was turned
              // away at the door".
              { userId: otherMemberId, role: 'MEMBER' },
            ],
          },
        },
      }),
      prisma.workspace.create({
        data: {
          name: `Archive B ${suffix}`,
          slug: `archive-b-${suffix}`,
          members: { create: { userId: ownerId, role: 'OWNER' } },
        },
      }),
    ]);
    archiveWorkspaceId = first.id;
    secondWorkspaceId = second.id;

    const access = new WorkspaceAccessService(prisma);
    const outbox = new OutboxService(prisma, logger);
    const settings = new SettingsService(prisma, logger, outbox);
    const modelResolver = new AiModelResolverService(
      prisma,
      process.env.OPENROUTER_DEFAULT_MODEL ?? 'anthropic/claude-sonnet-4.5',
      settings,
    );
    const realtime = { emit: async () => {} } as unknown as RealtimeService;
    const collaboration = {
      applyToLiveSession: async () => ({
        applied: false,
        clientsCount: 0,
        yjsUpdatedAt: null,
        reachable: true,
      }),
    } as unknown as CollaborationBridgeService;
    const noopStorage = {} as unknown as ObjectStorage;

    const documents = new DocumentsService(
      prisma,
      queues,
      logger,
      noopStorage,
      access,
      outbox,
      realtime,
      new DocumentTrashService(prisma, queues, logger, noopStorage, access, outbox, realtime),
      new DocumentMoveService(prisma, queues, logger, access, outbox, realtime),
    );
    const content = new DocumentContentService(
      prisma,
      logger,
      CONTENT_TEST_ENV,
      access,
      new DocumentWriteCommitService(prisma, queues, logger, outbox, realtime, collaboration),
      new PageLinkIdentityService(prisma),
      settingsStub(),
    );

    archive = new ConversationArchiveService(
      prisma,
      logger,
      { APP_URL: 'https://exocortex.test' } as never,
      access,
      modelResolver,
      new ConversationSearchService(prisma),
      documents,
      content,
      chatAttachments,
    );
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({
      where: { id: { in: [archiveWorkspaceId, secondWorkspaceId] } },
    });
  });

  describe('list', () => {
    it('spans every workspace the caller is a member of when none is named', async () => {
      await seedConversation({ title: 'In A', contents: ['Frage A'] });
      await seedConversation({
        workspaceIdOverride: secondWorkspaceId,
        title: 'In B',
        contents: ['Frage B'],
      });

      const result = await archive.list({
        userId: ownerId,
        workspaceId: null,
        documentId: null,
        archived: 'open',
        limit: 50,
        cursor: null,
      });
      const titles = result.conversations.map((conversation) => conversation.title);
      expect(titles).toContain('In A');
      expect(titles).toContain('In B');
    });

    it('narrows to one workspace when it is named', async () => {
      const result = await archive.list({
        userId: ownerId,
        workspaceId: secondWorkspaceId,
        documentId: null,
        archived: 'open',
        limit: 50,
        cursor: null,
      });
      expect(
        result.conversations.every(
          (conversation) => conversation.workspaceId === secondWorkspaceId,
        ),
      ).toBe(true);
    });

    it('finds by a part of the title, ignoring case, and pages the matches (issue #377)', async () => {
      await seedConversation({ title: 'Gießplan Balkon', contents: ['Eins'] });
      await seedConversation({ title: 'Der gießplan im Winter', contents: ['Zwei'] });
      await seedConversation({ title: 'Mietvertrag', contents: ['Gießplan steht nur im Text'] });

      const page = (cursor: string | null) =>
        archive.list({
          userId: ownerId,
          workspaceId: archiveWorkspaceId,
          documentId: null,
          archived: 'open',
          limit: 1,
          cursor,
          title: 'GIEßPLAN',
        });
      const first = await page(null);
      expect(first.conversations).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const second = await page(first.nextCursor);
      expect(second.nextCursor).toBeNull();

      const titles = [...first.conversations, ...second.conversations].map(
        (conversation) => conversation.title,
      );
      expect(titles).toHaveLength(2);
      expect(titles).toContain('Der gießplan im Winter');
      expect(titles).toContain('Gießplan Balkon');
    });

    it('separates the two halves of the archive, and `all` holds both', async () => {
      await seedConversation({ title: 'Weggelegt', contents: ['Alt'], archived: true });

      const open = await archive.list({
        userId: ownerId,
        workspaceId: archiveWorkspaceId,
        documentId: null,
        archived: 'open',
        limit: 50,
        cursor: null,
      });
      const archived = await archive.list({
        userId: ownerId,
        workspaceId: archiveWorkspaceId,
        documentId: null,
        archived: 'archived',
        limit: 50,
        cursor: null,
      });
      const all = await archive.list({
        userId: ownerId,
        workspaceId: archiveWorkspaceId,
        documentId: null,
        archived: 'all',
        limit: 50,
        cursor: null,
      });

      expect(open.conversations.every((entry) => entry.archivedAt === null)).toBe(true);
      expect(archived.conversations.every((entry) => entry.archivedAt !== null)).toBe(true);
      expect(all.conversations.length).toBe(
        open.conversations.length + archived.conversations.length,
      );
    });

    it('walks the cursor without repeating or skipping a row', async () => {
      const workspace = await prisma.workspace.create({
        data: {
          name: `Paging ${Date.now().toString(36)}`,
          slug: `paging-${Date.now().toString(36)}`,
          members: { create: { userId: ownerId, role: 'OWNER' } },
        },
      });
      // Deliberately the same timestamp on two of them: `lastMessageAt` alone
      // is not a stable sort key, which is why the cursor carries the id too.
      const shared = new Date('2026-09-10T12:00:00.000Z');
      for (const [index, title] of ['Eins', 'Zwei', 'Drei', 'Vier'].entries()) {
        await seedConversation({
          workspaceIdOverride: workspace.id,
          title,
          contents: [title],
          lastMessageAt: index < 2 ? shared : new Date(shared.getTime() - index * 1000),
        });
      }

      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const result: Awaited<ReturnType<typeof archive.list>> = await archive.list({
          userId: ownerId,
          workspaceId: workspace.id,
          documentId: null,
          archived: 'all',
          limit: 2,
          cursor,
        });
        seen.push(...result.conversations.map((conversation) => conversation.id));
        cursor = result.nextCursor;
        if (cursor === null) break;
      }

      expect(seen.length).toBe(4);
      expect(new Set(seen).size).toBe(4);

      await prisma.workspace.delete({ where: { id: workspace.id } });
    });

    it('puts the most recently touched conversation first', async () => {
      const older = await seedConversation({
        title: 'Älter',
        contents: ['Alt'],
        lastMessageAt: new Date('2026-09-01T10:00:00.000Z'),
      });
      const newer = await seedConversation({
        title: 'Neuer',
        contents: ['Neu'],
        lastMessageAt: new Date('2026-09-02T10:00:00.000Z'),
      });
      const result = await archive.list({
        userId: ownerId,
        workspaceId: archiveWorkspaceId,
        documentId: null,
        archived: 'all',
        limit: 50,
        cursor: null,
      });
      const ids = result.conversations.map((conversation) => conversation.id);
      expect(ids.indexOf(newer)).toBeLessThan(ids.indexOf(older));
      expect(result.conversations.every((entry) => entry.createdById === ownerId)).toBe(true);
    });

    it('carries the first user line as the preview', async () => {
      const id = await seedConversation({
        title: 'Vorschau',
        contents: ['  Wie   stelle ich nginx um?  ', 'Antwort'],
      });
      const result = await archive.list({
        userId: ownerId,
        workspaceId: archiveWorkspaceId,
        documentId: null,
        archived: 'all',
        limit: 50,
        cursor: null,
      });
      const found = result.conversations.find((conversation) => conversation.id === id);
      expect(found?.preview).toBe('Wie stelle ich nginx um?');
    });

    it('shows a member nothing of the conversations another member started', async () => {
      const result = await archive.list({
        userId: otherMemberId,
        workspaceId: archiveWorkspaceId,
        documentId: null,
        archived: 'all',
        limit: 50,
        cursor: null,
      });
      expect(result.conversations).toEqual([]);
    });
  });

  describe('searchMessages', () => {
    it('finds a conversation by a word from its transcript, not from its title', async () => {
      const id = await seedConversation({
        title: 'Unauffällig',
        contents: ['Wie stelle ich den Reverseproxy um?', 'Dazu brauchst du nginx.'],
      });
      const result = await archive.searchMessages({
        userId: ownerId,
        query: 'nginx',
        workspaceId: archiveWorkspaceId,
        archived: 'all',
        limit: 20,
      });
      const hit = result.hits.find((entry) => entry.conversation.id === id);
      expect(hit).toBeDefined();
      expect(hit?.snippet).toContain('<mark>nginx</mark>');
    });

    it('still finds a message a compaction has retired', async () => {
      const conversationId = await seedConversation({
        title: 'Verdichtet',
        contents: ['Die Zauberformel lautet Kupferstich.'],
      });
      await prisma.aiConversationMessage.updateMany({
        where: { conversationId },
        data: { supersededAt: new Date() },
      });

      const result = await archive.searchMessages({
        userId: ownerId,
        query: 'Kupferstich',
        workspaceId: archiveWorkspaceId,
        archived: 'all',
        limit: 20,
      });
      const hit = result.hits.find((entry) => entry.conversation.id === conversationId);
      expect(hit?.messageSuperseded).toBe(true);
    });

    it('answers nothing rather than erroring on a query with no searchable token', async () => {
      const result = await archive.searchMessages({
        userId: ownerId,
        query: '???',
        workspaceId: archiveWorkspaceId,
        archived: 'all',
        limit: 20,
      });
      expect(result.hits).toEqual([]);
    });

    it('does not reach the transcript of another member', async () => {
      await seedConversation({ title: 'Privat', contents: ['Schibboleth'] });
      const result = await archive.searchMessages({
        userId: otherMemberId,
        query: 'Schibboleth',
        workspaceId: archiveWorkspaceId,
        archived: 'all',
        limit: 20,
      });
      expect(result.hits).toEqual([]);
    });
  });

  describe('deletePermanently', () => {
    it('removes the transcript and keeps the run as a metric row', async () => {
      const conversationId = await seedConversation({ title: 'Weg damit', contents: ['Geheim'] });
      const run = await prisma.aiRun.create({
        data: {
          workspaceId: archiveWorkspaceId,
          createdById: ownerId,
          status: 'COMPLETED',
          provider: 'openrouter',
          model: 'test/model',
          messages: [{ role: 'user', content: 'Geheim' }],
          resultText: 'Antwort',
          conversationId,
          inputTokens: 10,
          outputTokens: 20,
        },
      });

      const result = await archive.deletePermanently(conversationId, ownerId);
      expect(result.deleted).toBe(true);
      expect(result.messagesDeleted).toBe(1);
      expect(result.runsPruned).toBe(1);

      expect(await prisma.aiConversation.findUnique({ where: { id: conversationId } })).toBeNull();
      expect(await prisma.aiConversationMessage.count({ where: { conversationId } })).toBe(0);

      const pruned = await prisma.aiRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(pruned.resultText).toBeNull();
      expect(pruned.conversationId).toBeNull();
      expect(pruned.payloadsPrunedAt).not.toBeNull();
      // The ledger survives: this is what an administrator is accountable for.
      expect(pruned.inputTokens).toBe(10);

      await prisma.aiRun.delete({ where: { id: run.id } });
    });

    it('refuses a conversation the caller did not start', async () => {
      const conversationId = await seedConversation({ title: 'Fremd', contents: ['Hallo'] });
      await expect(archive.deletePermanently(conversationId, otherMemberId)).rejects.toMatchObject({
        code: 'not_found',
      });
    });
  });

  describe('toPage', () => {
    it('writes the transcript into a new page and answers with its id', async () => {
      const conversationId = await seedConversation({
        title: 'Zum Sichern',
        contents: ['Was ist ein Reverseproxy?', 'Ein Dienst davor.'],
      });

      const result = await archive.toPage({
        conversationId,
        userId: ownerId,
        request: { parentId: null },
        correlationId: 'test-to-page',
        headers: {},
      });
      expect(result.workspaceId).toBe(archiveWorkspaceId);
      expect(result.title).toBe('Zum Sichern');

      const content = await prisma.documentContent.findUniqueOrThrow({
        where: { documentId: result.documentId },
      });
      expect(content.markdown).toContain('Was ist ein Reverseproxy?');
      expect(content.markdown).toContain('Ein Dienst davor.');
      expect(content.markdown).toContain('Gesicherter Verlauf');

      await prisma.document.delete({ where: { id: result.documentId } });
    });

    it('names the page of an untitled conversation in the reader language (#360)', async () => {
      const conversationId = await seedConversation({
        title: null,
        contents: ['What is a reverse proxy?'],
      });

      const result = await archive.toPage({
        conversationId,
        userId: ownerId,
        request: { parentId: null },
        correlationId: 'test-to-page-untitled',
        headers: { 'accept-language': 'en' },
      });
      expect(result.title).toBe('New chat');

      await prisma.document.delete({ where: { id: result.documentId } });
    });
  });
});
