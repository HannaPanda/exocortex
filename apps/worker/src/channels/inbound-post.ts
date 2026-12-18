import {
  createAiConversationResponseSchema,
  postConversationMessageResponseSchema,
} from '@exocortex/contracts';
import { type ChannelBinding, resolveChannelWorkspace } from '@exocortex/database';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';

import { type InboundContext, openRunOf, reply, settle, type UpdateRow } from './inbound-context';
import { type ChannelTranslator, channelTranslator, conversationUrl, localeOf } from './replies';
import { startTyping } from './typing';

/**
 * Posting a link's messages into the person's conversation (issue #211,
 * ADR-134): through the REST route the browser uses, as the person, so the
 * run that answers is an ordinary chat run with every policy of one.
 *
 * One conversation takes one thing at a time, as in the browser: a message
 * that arrives while a run of it is open waits (`WAITING`), and everything
 * that waited is posted as one message once the run is over.
 */

/** The longest message a conversation takes (`postConversationMessageRequestSchema`). */
const MAX_CONTENT_CHARS = 20_000;

function byUpdateId(left: UpdateRow, right: UpdateRow): number {
  if (left.updateId === right.updateId) return 0;
  return left.updateId < right.updateId ? -1 : 1;
}

/** The messages to post now: everything that waited, plus `lead`, in the order they were sent. */
async function collect(
  context: InboundContext,
  binding: ChannelBinding,
  lead: UpdateRow | null,
): Promise<{ rows: UpdateRow[]; waited: number }> {
  const waiting = await context.prisma.channelInboundUpdate.findMany({
    where: {
      channel: 'TELEGRAM',
      externalUserId: binding.externalUserId,
      status: 'WAITING',
      ...(lead === null ? {} : { id: { not: lead.id } }),
    },
    orderBy: { updateId: 'asc' },
  });
  const rows = [...waiting, ...(lead === null ? [] : [lead])].sort(byUpdateId);
  return { rows, waited: waiting.length };
}

/** The conversation this link continues, if it still may: the person's own, unarchived, in `workspaceId`. */
async function usableConversation(
  context: InboundContext,
  binding: ChannelBinding,
  workspaceId: string,
): Promise<string | null> {
  if (binding.conversationId === null) return null;
  const conversation = await context.prisma.aiConversation.findFirst({
    where: {
      id: binding.conversationId,
      createdById: binding.userId,
      workspaceId,
      archivedAt: null,
    },
    select: { id: true },
  });
  return conversation?.id ?? null;
}

/** A new conversation in the workspace, created as the person, and remembered on the link. */
async function newConversation(
  context: InboundContext,
  api: ExocortexApiClient,
  binding: ChannelBinding,
  workspaceId: string,
): Promise<string> {
  const created = await api.request({
    method: 'POST',
    path: '/api/ai/conversations',
    body: { workspaceId, documentId: null },
    responseSchema: createAiConversationResponseSchema,
  });
  await context.prisma.channelBinding.update({
    where: { id: binding.id },
    data: { conversationId: created.conversation.id },
  });
  return created.conversation.id;
}

/** `lead` waits behind the open run; the person is told once per wait. */
async function holdBehindRun(
  context: InboundContext,
  binding: ChannelBinding,
  lead: UpdateRow | null,
  input: { conversationId: string; waited: number; t: ChannelTranslator },
): Promise<void> {
  if (lead === null) return;
  await settle(context, [lead.id], {
    status: 'WAITING',
    outcome: 'run_open',
    userId: binding.userId,
    conversationId: input.conversationId,
  });
  if (input.waited === 0) {
    await reply(context, lead, { userId: binding.userId }, input.t('telegram.queued'));
  }
}

/** Hands the joined messages to the conversation and records the run they started. */
async function hand(
  context: InboundContext,
  api: ExocortexApiClient,
  binding: ChannelBinding,
  input: { rows: UpdateRow[]; conversationId: string; replyRow: UpdateRow; t: ChannelTranslator },
): Promise<void> {
  const { rows, conversationId } = input;
  const rowIds = rows.map((row) => row.id);
  const content = rows
    .map((row) => row.text ?? '')
    .filter((text) => text.length > 0)
    .join('\n\n')
    .slice(0, MAX_CONTENT_CHARS);
  if (content.length === 0) {
    await settle(context, rowIds, { status: 'IGNORED', outcome: 'empty', userId: binding.userId });
    return;
  }
  // Marked before the call, so a worker that stops inside it leaves rows
  // `sweep-channels` can settle by looking at the conversation, instead of
  // rows it would post a second time.
  await context.prisma.channelInboundUpdate.updateMany({
    where: { id: { in: rowIds } },
    data: {
      status: 'PROCESSING',
      conversationId,
      userId: binding.userId,
      processedAt: context.now(),
    },
  });
  try {
    const response = await api.request({
      method: 'POST',
      path: `/api/ai/conversations/${encodeURIComponent(conversationId)}/messages`,
      // No page: a messenger has none open, and an explicit null says so.
      body: { content, documentId: null },
      responseSchema: postConversationMessageResponseSchema,
    });
    const runId = response.run?.id ?? null;
    await settle(context, rowIds, {
      status: 'DONE',
      outcome: 'posted',
      userId: binding.userId,
      conversationId,
      runId,
    });
    // "typing..." in the chat at once and while the run works (ADR-135).
    if (runId !== null && (context.dependencies.telegram ?? null) !== null) {
      await startTyping(context.dependencies, {
        bindingId: binding.id,
        runId,
        correlationId: context.correlationId,
      });
    }
    context.dependencies.logger.info('Channel message posted to its conversation', {
      conversationId,
      runId,
      messages: rowIds.length,
    });
  } catch (error) {
    // Not an answer from the API: whether the message arrived is unknown,
    // and the rows stay PROCESSING for the sweep to find out.
    if (!(error instanceof ExocortexApiError)) throw error;
    if (error.code === 'ai_conversation_locked' || error.code === 'ai_conversation_compacting') {
      // Somebody started a run in the browser in the meantime; wait for it.
      await settle(context, rowIds, { status: 'WAITING', outcome: error.code, conversationId });
      return;
    }
    await settle(context, rowIds, {
      status: 'FAILED',
      outcome: error.code,
      userId: binding.userId,
      conversationId,
    });
    const url = conversationUrl(context.dependencies.appUrl, conversationId);
    await reply(
      context,
      input.replyRow,
      { userId: binding.userId },
      input.t('telegram.postFailed', { url }),
      'failed',
    );
  }
}

/**
 * Posts this link's waiting messages, `lead` among them when given, as one
 * message in the person's conversation, or holds `lead` back while a run of
 * that conversation is open.
 */
export async function postToConversation(
  context: InboundContext,
  binding: ChannelBinding,
  lead: UpdateRow | null,
): Promise<void> {
  const t = channelTranslator(await localeOf(context.prisma, binding.userId));
  const { rows, waited } = await collect(context, binding, lead);
  const replyRow = lead ?? rows.at(-1);
  if (replyRow === undefined) return;
  const rowIds = rows.map((row) => row.id);

  const workspace = await resolveChannelWorkspace(context.prisma, {
    userId: binding.userId,
    preferredWorkspaceId: binding.workspaceId,
  });
  if (workspace === null) {
    await settle(context, rowIds, {
      status: 'IGNORED',
      outcome: 'no_workspace',
      userId: binding.userId,
    });
    await reply(context, replyRow, { userId: binding.userId }, t('telegram.noWorkspace'));
    return;
  }
  const api = context.dependencies.apiClientFor?.(binding.userId) ?? null;
  if (api === null) {
    await settle(context, rowIds, {
      status: 'FAILED',
      outcome: 'no_service_token',
      userId: binding.userId,
    });
    const url = conversationUrl(context.dependencies.appUrl, null);
    await reply(context, replyRow, { userId: binding.userId }, t('telegram.postFailed', { url }));
    return;
  }

  const existing = await usableConversation(context, binding, workspace.id);
  if (existing !== null && (await openRunOf(context, existing)) !== null) {
    await holdBehindRun(context, binding, lead, { conversationId: existing, waited, t });
    return;
  }
  const conversationId = existing ?? (await newConversation(context, api, binding, workspace.id));
  await hand(context, api, binding, { rows, conversationId, replyRow, t });
}
