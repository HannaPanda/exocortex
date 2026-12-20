import { Inject, Injectable } from '@nestjs/common';

import { estimateMessageTokens } from '@exocortex/ai';
import {
  assertPolicy,
  canReadWorkspace,
  mayBeConversationPage,
  pinChatConnection,
  WorkspaceAccessService,
} from '@exocortex/auth';
import {
  type AiConversation,
  type AiConversationCompactResponse,
  type AiConversationDetailResponse,
  type AiConversationTitleSuggestionResponse,
  type CreateAiConversationRequest,
  MESSAGE_SELECTION_MAX_CHARS,
  type PostConversationMessageRequest,
  type PostConversationMessageResponse,
  QUEUE_NAMES,
  type UntrustedOrigin,
  type UpdateAiConversationRequest,
} from '@exocortex/contracts';
import {
  type AiReasoningLevel as AiReasoningLevelPrisma,
  type Prisma,
  type PrismaClient,
} from '@exocortex/database';
import { serverTranslator } from '@exocortex/i18n/catalog';
import { type Logger } from '@exocortex/logger';
import { QueueRegistry } from '@exocortex/queue';

import { supersedeChatQuestions } from '../attention/attention-sync';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { readerLocale, type ReaderLocaleHeaders } from '../common/reader-locale';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';
import { RealtimeService } from '../realtime/realtime.service';

import {
  AiModelResolverService,
  REASONING_LEVEL_TO_CONTRACT,
  REASONING_LEVEL_TO_PRISMA,
} from './ai-model-resolver.service';
import { loadMessageAttachments, loadRunPictures } from './chat-attachments';
import { ChatAttachmentsService } from './chat-attachments.service';
import { runChatCommand } from './chat-command-runner';
import { parseChatCommand, type ParsedChatCommand } from './chat-commands';
import { requestConversationCompaction } from './conversation-compaction';
import {
  compactionHolds,
  CONVERSATION_SELECT,
  conversationMessageToContract,
  type ConversationRow,
  conversationToContract,
  loadConversationPreviews,
  loadOwnedConversation,
  PREVIEW_MAX_CHARS,
} from './conversation-mapping';
import { suggestConversationTitle } from './conversation-title';
import { readRunWrites } from './run-changes';
import { runChecklists } from './run-checklists';
import { mapAiRunRow } from './run-mapper';

const TITLE_MAX_CHARS = 60;

/** The transcript line that records a page switch. Rendered as a muted system line in the panel. */
function formatContextSwitch(documentTitle: string | null): string {
  return documentTitle === null
    ? '↳ Kontextwechsel: es ist keine Seite mehr geöffnet.'
    : `↳ Kontextwechsel: geöffnet ist jetzt „${documentTitle}“.`;
}

/**
 * Hard cap on a handed-over selection. Beyond it the selection is cut and the
 * cut is stated in the text itself, so the model knows it is looking at an
 * excerpt -- the same rule the ALWAYS rule budget follows in
 * `buildSystemPrompt`. Shared with the chip row, which says so before sending.
 */
const MAX_SELECTION_CHARS = MESSAGE_SELECTION_MAX_CHARS;

/**
 * The transcript entry that carries a handed-over selection.
 *
 * It goes into the transcript rather than into one run's prompt on purpose: the
 * user can see exactly what was sent, later turns can still refer back to it,
 * and `/clear` and auto-compaction handle it like any other message.
 */
function formatSelection(input: {
  text: string;
  blockIds: readonly string[];
  documentTitle: string | null;
}): string {
  const cut = input.text.length > MAX_SELECTION_CHARS;
  const body = cut ? input.text.slice(0, MAX_SELECTION_CHARS) : input.text;

  const source = input.documentTitle === null ? '' : ` aus „${input.documentTitle}“`;
  const count =
    input.blockIds.length === 0
      ? ''
      : ` (${input.blockIds.length} ${input.blockIds.length === 1 ? 'Block' : 'Blöcke'}: ${input.blockIds.join(', ')})`;

  const lines = [`↳ Ausgewählter Abschnitt${source}${count}:`, body];
  if (cut) {
    lines.push(`_Die Auswahl wurde nach ${MAX_SELECTION_CHARS} Zeichen gekürzt._`);
  }
  return lines.join('\n');
}

/** An answer is the person's words, never a command, whatever it starts with (issue #275). */
function commandIn(input: {
  request: { content: string };
  answer?: unknown;
}): ParsedChatCommand | null {
  return input.answer === undefined ? parseChatCommand(input.request.content) : null;
}

/** The system line naming the questions an answer answers (issue #275). */
function answerPrelude(input: { answer?: { prelude: string } }): string[] {
  return input.answer === undefined ? [] : [input.answer.prelude];
}

/** The list preview of a first user line: collapsed and cut to `PREVIEW_MAX_CHARS`. */
function previewOf(content: string): string {
  const collapsed = content.replace(/\s+/g, ' ').trim();
  return collapsed.length > PREVIEW_MAX_CHARS
    ? `${collapsed.slice(0, PREVIEW_MAX_CHARS - 1)}\u2026`
    : collapsed;
}

/**
 * Derives a conversation title from the first user message: whitespace-collapsed,
 * capped at 60 characters. Null for a message without words (a picture alone),
 * which leaves the conversation untitled rather than naming it in one language.
 */
function deriveTitle(content: string): string | null {
  const collapsed = content.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return null;
  return collapsed.length > TITLE_MAX_CHARS ? collapsed.slice(0, TITLE_MAX_CHARS) : collapsed;
}

/**
 * While the history is being summarised on request, nothing else may touch
 * it: a run would read the messages the summary is about to retire, and
 * `/clear` would retire them under it (issue #287). `/compact` itself passes
 * and answers that it is already running.
 */
function assertNotCompacting(
  conversation: ConversationRow,
  command: ParsedChatCommand | null,
): void {
  if (command?.name === 'compact' || !compactionHolds(conversation.compactRequestedAt)) return;
  throw new AppError(
    'ai_conversation_compacting',
    "The conversation's history is being summarised",
  );
}

/**
 * Persistent AI conversations: CRUD, server-side slash commands, and posting a
 * message (which enqueues an `AiRun` bound to the conversation).
 *
 * A conversation is personal, not shared, even inside a shared workspace: every
 * route in this service -- reads included -- requires the caller to be the
 * conversation's own creator, not merely a member of its workspace. This is a
 * deliberate widening of "ownership required for writes": without it, a
 * workspace member could read another member's chat history by guessing or
 * observing a conversation id, which would contradict the whole point of a
 * personal conversation.
 */
@Injectable()
export class ConversationsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
    private readonly modelResolver: AiModelResolverService,
    private readonly settings: SettingsService,
    private readonly chatAttachments: ChatAttachmentsService,
    private readonly realtime: RealtimeService,
  ) {}

  /**
   * The person wrote on instead of answering what a run of this chat asked
   * (issue #275): those questions are settled as overtaken, so no card waits
   * under a conversation that moved on, and a late answer cannot post into it
   * a second time. An approval is only let go of (issue #211): a typed "yes"
   * is a message, never the person's consent.
   */
  private async overtakeQuestions(
    conversation: ConversationRow,
    input: { userId: string; correlationId: string; answer?: unknown; workItemId?: string },
  ): Promise<void> {
    // An answer and a work item's run are not the person writing on.
    if (input.answer !== undefined || input.workItemId !== undefined) return;
    const { userId, correlationId } = input;
    const { settled, released } = await supersedeChatQuestions(this.prisma, conversation.id, {
      kind: 'human',
      userId,
      agentLabel: null,
    });
    if (settled.length > 0) {
      await this.realtime.emit('attention.changed', conversation.workspaceId, correlationId, {
        attentionItemIds: settled,
        action: 'settled',
      });
    }
    // An approval stays open but no longer holds the chat (issues #400, #211).
    if (released.length > 0) {
      await this.realtime.emit('attention.changed', conversation.workspaceId, correlationId, {
        attentionItemIds: released,
        action: 'released',
      });
    }
  }

  async get(
    conversationId: string,
    userId: string,
    headers: ReaderLocaleHeaders = {},
  ): Promise<AiConversationDetailResponse> {
    const conversation = await this.loadOwned(conversationId, userId);
    const [messages, lastRun] = await Promise.all([
      this.prisma.aiConversationMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.aiRun.findFirst({
        where: { conversationId: conversation.id },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const runIds = [
      ...new Set(messages.flatMap((message) => (message.runId === null ? [] : [message.runId]))),
    ];
    const [runWrites, attachments, runPictures] = await Promise.all([
      readRunWrites(this.prisma, userId, runIds),
      loadMessageAttachments(
        this.prisma,
        messages.filter((message) => message.role === 'USER').map((message) => message.id),
      ),
      loadRunPictures(this.prisma, conversation.id, runIds),
    ]);

    const fallbackContextWindow = await this.resolveFallbackContextWindow();
    // The detail response already carries the transcript, so the preview costs
    // no query here: it is the first user line of what was just read.
    const firstUserMessage = messages.find((message) => message.role === 'USER') ?? null;
    return {
      conversation: conversationToContract(
        conversation,
        fallbackContextWindow,
        firstUserMessage === null ? '' : previewOf(firstUserMessage.content),
      ),
      messages: messages.map((message) =>
        conversationMessageToContract(message, attachments.get(message.id)),
      ),
      lastRun:
        lastRun === null
          ? null
          : mapAiRunRow(lastRun, await readerLocale(this.prisma, userId, headers)),
      runWrites,
      runChecklists: runChecklists(messages),
      runPictures,
    };
  }

  async create(input: {
    userId: string;
    request: CreateAiConversationRequest;
  }): Promise<{ conversation: AiConversation }> {
    const role = await this.access.findRole(input.request.workspaceId, input.userId);
    assertPolicy(canReadWorkspace(role));

    if (input.request.documentId !== null) {
      const context = await this.access.findDocumentContext(input.request.documentId, input.userId);
      // A page shared with the caller may stand in a conversation of their
      // own workspace (issue #234); a page of a workspace they merely belong
      // to may not, because that workspace is where its conversation lives.
      if (context === null || !mayBeConversationPage(context, input.request.workspaceId)) {
        throw new AppError('document_access_denied', 'The referenced document is not accessible');
      }
    }

    let modelId: string | null = null;
    let reasoningLevel: AiReasoningLevelPrisma = 'NONE';
    if (input.request.modelSlug !== undefined) {
      const resolved = await this.modelResolver.resolve({ slug: input.request.modelSlug });
      modelId = resolved.id;
      reasoningLevel =
        REASONING_LEVEL_TO_PRISMA[
          this.modelResolver.clampReasoningLevel(resolved, input.request.reasoningLevel ?? 'none')
        ];
    } else if (input.request.reasoningLevel !== undefined) {
      reasoningLevel = REASONING_LEVEL_TO_PRISMA[input.request.reasoningLevel];
    }

    const created = await this.prisma.aiConversation.create({
      data: {
        workspaceId: input.request.workspaceId,
        createdById: input.userId,
        // No stored placeholder (issue #360): every reader names an untitled
        // conversation in its own language.
        title: input.request.title ?? null,
        documentId: input.request.documentId,
        ...(input.request.pageContextEnabled === undefined
          ? {}
          : { pageContextEnabled: input.request.pageContextEnabled }),
        modelId,
        reasoningLevel,
      },
      select: CONVERSATION_SELECT,
    });

    const fallbackContextWindow = await this.resolveFallbackContextWindow();
    // A conversation nobody has written in yet has nothing to preview.
    return { conversation: conversationToContract(created, fallbackContextWindow, '') };
  }

  async update(input: {
    conversationId: string;
    userId: string;
    request: UpdateAiConversationRequest;
  }): Promise<{ conversation: AiConversation }> {
    const conversation = await this.loadOwned(input.conversationId, input.userId);

    const data: Prisma.AiConversationUpdateInput = {};
    if (input.request.title !== undefined) data.title = input.request.title;
    if (input.request.modelSlug !== undefined) {
      const resolved = await this.modelResolver.resolve({ slug: input.request.modelSlug });
      data.model = { connect: { id: resolved.id } };
    }
    if (input.request.reasoningLevel !== undefined) {
      data.reasoningLevel = REASONING_LEVEL_TO_PRISMA[input.request.reasoningLevel];
    }
    if (input.request.visionCompanionSlug !== undefined) {
      if (
        input.request.visionCompanionSlug !== null &&
        input.request.visionCompanionSlug !== 'off'
      ) {
        await this.modelResolver.resolve({ slug: input.request.visionCompanionSlug });
      }
      data.visionCompanionSlug = input.request.visionCompanionSlug;
    }
    if (input.request.pageContextEnabled !== undefined) {
      data.pageContextEnabled = input.request.pageContextEnabled;
    }
    if (input.request.archived !== undefined) {
      data.archivedAt = input.request.archived ? new Date() : null;
    }

    const updated = await this.prisma.aiConversation.update({
      where: { id: conversation.id },
      data,
      select: CONVERSATION_SELECT,
    });

    const fallbackContextWindow = await this.resolveFallbackContextWindow();
    const previews = await loadConversationPreviews(this.prisma, [updated.id]);
    return {
      conversation: conversationToContract(
        updated,
        fallbackContextWindow,
        previews.get(updated.id) ?? '',
      ),
    };
  }

  /** Soft-archives a conversation. It never deletes rows: the transcript stays around. */
  async archive(conversationId: string, userId: string): Promise<{ archived: true }> {
    const conversation = await this.loadOwned(conversationId, userId);
    await this.prisma.aiConversation.update({
      where: { id: conversation.id },
      data: { archivedAt: new Date() },
    });
    return { archived: true };
  }

  /**
   * Decides which page this turn runs against, and proves the caller may see it.
   *
   * The distinction between an absent `documentId` and an explicit `null` is the
   * whole point: a client that does not track pages (MCP, scripts) omits the
   * field and inherits whatever the conversation is bound to, while the panel
   * always sends the route's page and therefore sends `null` when the user is
   * somewhere without one. Treating both the same would make leaving a page
   * impossible.
   *
   * The check itself is not decoration: since the worker puts the page's title
   * and path into the system prompt, an unchecked id would hand a caller the
   * title of any document by guessing its id.
   *
   * A page shared with the caller from another workspace passes too (issue
   * #234): the run stays in the conversation's workspace and pays from it,
   * and the worker checks the grant again before it names the page, because a
   * grant can be withdrawn between this request and the run.
   */
  private async resolvePageContext(input: {
    conversation: ConversationRow;
    requested: string | null | undefined;
    userId: string;
  }): Promise<{ documentId: string | null; documentTitle: string | null }> {
    const { conversation, requested, userId } = input;
    const documentId = requested === undefined ? conversation.documentId : requested;
    if (documentId === null) return { documentId: null, documentTitle: null };

    const context = await this.access.findDocumentContext(documentId, userId);
    if (context !== null && mayBeConversationPage(context, conversation.workspaceId)) {
      return { documentId, documentTitle: context.document.title };
    }

    // A page the caller named explicitly must fail loudly. A page the
    // conversation was bound to earlier may simply have been deleted since, and
    // that must not lock the user out of their own transcript.
    if (requested !== undefined) {
      throw new AppError('document_access_denied', 'The referenced document is not accessible');
    }
    this.logger.info(
      'Conversation is bound to a document that is gone; continuing without page context',
      {
        conversationId: conversation.id,
        documentId,
      },
    );
    return { documentId: null, documentTitle: null };
  }

  async postMessage(input: {
    conversationId: string;
    userId: string;
    request: PostConversationMessageRequest;
    correlationId: string;
    /** The request's cookie and `Accept-Language`, for a command's answer. */
    headers?: ReaderLocaleHeaders;
    /**
     * The work item this turn is an attempt at (issue #138). Internal only:
     * set by `WorkItemsService`, never read from a request body, so a chat
     * message cannot attach its run to somebody's work.
     */
    workItemId?: string;
    /**
     * The eval attempt this turn is (issue #146). Internal like `workItemId`:
     * set by the eval runner only, and written onto the run in the same
     * statement that creates it, so the worker can never pick the run up
     * before it knows what holds it.
     */
    evalAttemptId?: string;
    /**
     * Internal, like `workItemId`: the answer to a question a run of this chat
     * asked (issue #275, ADR-103). `prelude` is the system line naming the
     * question; an answer leaves the chat's other questions as they are,
     * where a message the person typed overtakes them.
     */
    answer?: { prelude: string };
    /**
     * Internal, like `workItemId`: the message hands on words a run wrote
     * after reading foreign text (issue #397), a work item's report or a
     * part's result. The run that reads it starts as having read foreign text.
     */
    untrustedOrigin?: UntrustedOrigin | null;
    /**
     * Internal, like `workItemId`: the message came from a signed-in app
     * (issue #434, ADR-138), whose credential may not change pages. The run
     * it starts is held to proposing, written onto the run in the statement
     * that creates it; the worker takes it as the run's ceiling.
     */
    fromApp?: boolean;
  }): Promise<PostConversationMessageResponse> {
    const conversation = await this.loadOwned(input.conversationId, input.userId);

    await this.assertNoRunOpen(conversation.id);

    const parsedCommand = commandIn(input);
    assertNotCompacting(conversation, parsedCommand);
    if (parsedCommand !== null) {
      return this.executeCommand({
        conversation,
        command: parsedCommand,
        userId: input.userId,
        correlationId: input.correlationId,
        headers: input.headers ?? {},
      });
    }

    const { documentId: boundDocumentId, documentTitle } = await this.resolvePageContext({
      conversation,
      requested: input.request.documentId,
      userId: input.userId,
    });

    // Before anything is written, so a refused file leaves no message behind.
    const attachmentIds = input.request.attachmentIds ?? [];
    await this.chatAttachments.assertSendable({
      conversationId: conversation.id,
      workspaceId: conversation.workspaceId,
      userId: input.userId,
      attachmentIds,
    });

    // Two different questions, deliberately kept apart: `documentId` records
    // where the user is standing, `pageContextEnabled` decides whether that is
    // disclosed. Removing the context chip must not make the panel forget which
    // page it is on -- it must only stop telling the model.
    const disclosedDocumentId = conversation.pageContextEnabled ? boundDocumentId : null;

    const databaseViewId = await this.resolveDatabaseViewId(
      disclosedDocumentId,
      input.request.databaseViewId ?? null,
    );

    // A conversation outlives the page it started on: the panel keeps the active
    // conversation per workspace, so walking to another page keeps typing into
    // the same transcript. Without a marker in that transcript, everything above
    // the switch silently refers to a different page than everything below --
    // and "summarize this page" would resolve against the wrong one.
    //
    // The marker names the page, so it is itself a disclosure and is suppressed
    // along with everything else when the context is off.
    const contextSwitched = boundDocumentId !== conversation.documentId;
    const announceSwitch =
      contextSwitched && conversation._count.messages > 0 && conversation.pageContextEnabled;

    const content = input.request.content;

    // Prelude entries explain the message that follows them, so they have to
    // sort before it. Explicit timestamps rather than `now()` defaults: two
    // consecutive statements are not guaranteed to land on different
    // milliseconds, and `orderBy createdAt` would then be free to invert them.
    const preludeContents: string[] = [];
    if (announceSwitch) preludeContents.push(formatContextSwitch(documentTitle));
    preludeContents.push(...answerPrelude(input));

    const selection = input.request.selection ?? null;
    if (selection !== null) {
      preludeContents.push(
        formatSelection({
          text: selection.text,
          // Block ids address a page. Without a page this conversation may
          // name, they would point the model's tools at blocks it was never
          // shown where to find, so only the words travel (issue #249).
          blockIds: boundDocumentId === null ? [] : selection.blockIds,
          // Named from the bound page even when the page context is off: the
          // user picked this passage by hand and can see it in the chip row, so
          // saying where it came from discloses nothing they did not send.
          documentTitle,
        }),
      );
    }

    await this.overtakeQuestions(conversation, input);

    const startedAt = new Date();
    const preludeMessages = [];
    for (const [index, preludeContent] of preludeContents.entries()) {
      preludeMessages.push(
        await this.prisma.aiConversationMessage.create({
          data: {
            conversationId: conversation.id,
            role: 'SYSTEM',
            content: preludeContent,
            estimatedTokens: estimateMessageTokens({ role: 'system', content: preludeContent }),
            createdAt: new Date(startedAt.getTime() + index),
          },
        }),
      );
    }

    const userMessage = await this.prisma.aiConversationMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'USER',
        content,
        untrustedOrigin: input.untrustedOrigin,
        estimatedTokens: estimateMessageTokens({ role: 'user', content }),
        createdAt: new Date(startedAt.getTime() + preludeMessages.length),
      },
    });

    const attachments = await this.chatAttachments.bind({
      conversationId: conversation.id,
      messageId: userMessage.id,
      attachmentIds,
    });

    const preludeTokens = preludeMessages.reduce(
      (sum, message) => sum + message.estimatedTokens,
      0,
    );

    const resolvedModel =
      conversation.model === null
        ? await this.modelResolver.resolveDefault(conversation.workspaceId)
        : await this.modelResolver.resolve({ slug: conversation.model.slug, allowDisabled: true });

    const requestedReasoning =
      input.request.reasoningLevel ?? REASONING_LEVEL_TO_CONTRACT[conversation.reasoningLevel];
    const clampedReasoning = this.modelResolver.clampReasoningLevel(
      resolvedModel,
      requestedReasoning,
    );

    // `messages` stores only the just-submitted user message for traceability;
    // the worker reads the live transcript from `AiConversationMessage` instead
    // of trusting a copy that could drift from it.
    // The person's own connection this run is meant for (issue #406), kept
    // on the row: one switched off or deleted before the worker reaches the
    // run refuses it rather than moving on to somebody else's key.
    const connectionId = await pinChatConnection(this.prisma, {
      userId: input.userId,
      workspaceId: conversation.workspaceId,
      provider: resolvedModel.provider,
    });
    const run = await this.prisma.aiRun.create({
      data: {
        workspaceId: conversation.workspaceId,
        documentId: disclosedDocumentId,
        databaseViewId,
        createdById: input.userId,
        status: 'PENDING',
        provider: resolvedModel.provider,
        model: resolvedModel.slug,
        messages: [{ role: 'user', content }] as unknown as Prisma.InputJsonValue,
        conversationId: conversation.id,
        reasoningLevel: REASONING_LEVEL_TO_PRISMA[clampedReasoning],
        workItemId: input.workItemId ?? null,
        evalAttemptId: input.evalAttemptId ?? null,
        connectionId,
        ...appRunCeiling(input.fromApp),
      },
    });

    await this.queues.enqueue(QUEUE_NAMES.ai, {
      correlationId: input.correlationId,
      runId: run.id,
      workspaceId: run.workspaceId,
      userId: input.userId,
    });

    const isUntitled = conversation.title === null || conversation.title.trim().length === 0;
    await this.prisma.aiConversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: new Date(),
        estimatedTokens: { increment: userMessage.estimatedTokens + preludeTokens },
        ...(isUntitled ? { title: deriveTitle(content) } : {}),
        ...(contextSwitched ? { documentId: boundDocumentId } : {}),
      },
    });

    this.logger.info('AI run queued for conversation', {
      runId: run.id,
      conversationId: conversation.id,
      correlationId: input.correlationId,
    });

    return {
      run: mapAiRunRow(run),
      command: null,
      userMessage: conversationMessageToContract(userMessage, attachments),
    };
  }

  /**
   * Summarises the conversation's history now, because its owner asked
   * (issue #287): `POST /api/ai/conversations/:id/compact`, `exo_chat_compact`
   * and `/compact` all end here.
   */
  async compact(input: {
    conversationId: string;
    userId: string;
    correlationId: string;
  }): Promise<AiConversationCompactResponse> {
    const conversation = await this.loadOwned(input.conversationId, input.userId);
    await this.assertNoRunOpen(conversation.id);
    return this.requestCompaction(conversation, input.userId, input.correlationId);
  }

  /**
   * Suggests a title from the conversation itself (issue #233), for the
   * rename dialog and nothing else: it waits for the worker's answer and
   * stores nothing. Allowed while a run is open, because it reads the
   * messages and writes none of them.
   */
  async suggestTitle(input: {
    conversationId: string;
    userId: string;
    correlationId: string;
  }): Promise<AiConversationTitleSuggestionResponse> {
    const conversation = await this.loadOwned(input.conversationId, input.userId);
    return suggestConversationTitle(
      { queues: this.queues, logger: this.logger, modelResolver: this.modelResolver },
      { conversation, userId: input.userId, correlationId: input.correlationId },
    );
  }

  private async requestCompaction(
    conversation: ConversationRow,
    userId: string,
    correlationId: string,
  ): Promise<AiConversationCompactResponse> {
    const { contextUsagePercent } = conversationToContract(
      conversation,
      await this.resolveFallbackContextWindow(),
      '',
    );
    return requestConversationCompaction(
      {
        prisma: this.prisma,
        queues: this.queues,
        logger: this.logger,
        modelResolver: this.modelResolver,
        settings: this.settings,
      },
      { conversation, userId, correlationId, contextUsagePercent },
    );
  }

  /** A conversation takes one thing at a time: a new turn or a command waits for the open run. */
  private async assertNoRunOpen(conversationId: string): Promise<void> {
    const pendingRun = await this.prisma.aiRun.findFirst({
      where: { conversationId, status: { in: ['PENDING', 'RUNNING'] } },
      select: { id: true },
    });
    if (pendingRun !== null) {
      throw new AppError(
        'ai_conversation_locked',
        'A run for this conversation is still in progress',
      );
    }
  }

  private async executeCommand(input: {
    conversation: ConversationRow;
    command: ParsedChatCommand;
    userId: string;
    correlationId: string;
    headers: ReaderLocaleHeaders;
  }): Promise<PostConversationMessageResponse> {
    const { conversation, command } = input;
    // The answer is read by whoever typed the command, so it follows their
    // language (ADR-062). It is not stored: the panel shows it and forgets it.
    const locale = await readerLocale(this.prisma, input.userId, input.headers);

    // Only `/context` reads it, but it costs one lookup and keeps the answer
    // on the same check a message goes through (issue #234).
    const { documentTitle: openPageTitle } = await this.resolvePageContext({
      conversation,
      requested: undefined,
      userId: input.userId,
    });
    const result = await runChatCommand({
      prisma: this.prisma,
      t: serverTranslator(locale, 'commands'),
      modelResolver: this.modelResolver,
      settings: this.settings,
      conversation,
      command,
      openPageTitle,
      requestCompaction: () =>
        this.requestCompaction(conversation, input.userId, input.correlationId),
    });
    return { run: null, command: result, userMessage: null };
  }

  /**
   * Which view was open, verified against the disclosed page rather than
   * trusted: a view id belonging to some other database would otherwise put
   * that database's column names and rows into the prompt.
   */
  private async resolveDatabaseViewId(
    disclosedDocumentId: string | null,
    requestedViewId: string | null,
  ): Promise<string | null> {
    if (disclosedDocumentId === null || requestedViewId === null) return null;
    const view = await this.prisma.databaseView.findFirst({
      where: { id: requestedViewId, documentId: disclosedDocumentId },
      select: { id: true },
    });
    return view?.id ?? null;
  }

  private async displayNameOf(modelId: string): Promise<string> {
    const row = await this.prisma.aiModel.findUnique({
      where: { id: modelId },
      select: { displayName: true },
    });
    return row?.displayName ?? modelId;
  }

  private async resolveFallbackContextWindow(): Promise<number | null> {
    try {
      return (await this.modelResolver.resolveDefault()).contextWindowTokens;
    } catch {
      return null;
    }
  }

  private async loadOwned(conversationId: string, userId: string): Promise<ConversationRow> {
    return loadOwnedConversation(this.prisma, this.access, conversationId, userId);
  }
}

/**
 * The write mode a run starts under when a signed-in app sent its message
 * (issue #434, ADR-138): proposing, because the app may not change pages.
 * The worker keeps the column as a ceiling. Nothing for any other sender.
 */
function appRunCeiling(fromApp: boolean | undefined): { writeMode?: 'PROPOSE' } {
  return fromApp === true ? { writeMode: 'PROPOSE' } : {};
}
