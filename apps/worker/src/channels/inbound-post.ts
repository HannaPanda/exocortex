import {
  createAiConversationResponseSchema,
  isPastChannelPause,
  postConversationMessageResponseSchema,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type ChannelBinding, resolveChannelWorkspace } from '@exocortex/database';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';

import { type InboundContext, openRunOf, reply, settle, type UpdateRow } from './inbound-context';
import { albumRows, albumWait, attachFiles, isFileRow, refusalText } from './inbound-media';
import { type ChannelTranslator, channelTranslator, conversationUrl, localeOf } from './replies';
import { startTyping } from './typing';

/**
 * Posting a link's messages into the person's conversation (issue #211,
 * ADR-134): through the REST route the browser uses, as the person, so the
 * run that answers is an ordinary chat run with every policy of one.
 *
 * One conversation takes one thing at a time, as in the browser: a message
 * that arrives while a run of it is open waits (`WAITING`), and everything
 * that waited is posted as one message once the run is over. The photos of
 * an album wait for each other the same way, for a moment, so an album is
 * one message and one run (phase C).
 *
 * A conversation ends by itself after a pause (issue #426): once the person
 * has written nothing in it for the link's `newConversationAfterMinutes`
 * (two hours unless they chose otherwise, `0` never), the next message
 * starts a new one, and the answer says so in one line. A conversation the
 * person carried on in the browser, or whose run ended only a moment ago,
 * has had no pause.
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
): Promise<{ id: string; lastActivityAt: Date } | null> {
  if (binding.conversationId === null) return null;
  const conversation = await context.prisma.aiConversation.findFirst({
    where: {
      id: binding.conversationId,
      createdById: binding.userId,
      workspaceId,
      archivedAt: null,
    },
    select: {
      id: true,
      lastMessageAt: true,
      runs: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { finishedAt: true, cancelledAt: true },
      },
    },
  });
  if (conversation === null) return null;
  return { id: conversation.id, lastActivityAt: lastActivityOf(conversation) };
}

/**
 * When a conversation last moved (issue #426): its newest message, or the end
 * of its newest run when that came later. Only a completed run moves
 * `lastMessageAt`; a run that failed, timed out or was cancelled ends without
 * a message, and a person who kept writing while it worked has had no pause.
 */
export function lastActivityOf(conversation: {
  lastMessageAt: Date;
  runs?: readonly { finishedAt: Date | null; cancelledAt: Date | null }[];
}): Date {
  let latest = conversation.lastMessageAt;
  for (const run of conversation.runs ?? []) {
    for (const at of [run.finishedAt, run.cancelledAt]) {
      if (at !== null && at > latest) latest = at;
    }
  }
  return latest;
}

/**
 * Whether the messages to post come after the link's pause (issue #426),
 * measured from the conversation's last activity to when the earliest of
 * them was received, so a worker that was busy or down does not make a pause
 * out of its own delay. Returns the pause in minutes, or null when there was
 * none.
 */
export function pauseBefore(
  binding: Pick<ChannelBinding, 'newConversationAfterMinutes'>,
  conversation: { lastActivityAt: Date },
  rows: readonly Pick<UpdateRow, 'receivedAt'>[],
): number | null {
  const first = rows.reduce<Date | null>(
    (earliest, row) => (earliest === null || row.receivedAt < earliest ? row.receivedAt : earliest),
    null,
  );
  if (first === null) return null;
  const past = isPastChannelPause({
    afterMinutes: binding.newConversationAfterMinutes,
    lastMessageAt: conversation.lastActivityAt,
    receivedAt: first,
  });
  return past ? binding.newConversationAfterMinutes : null;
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

/**
 * While the photos of an album are still arriving, `lead` waits with them
 * and nothing is posted; a drain is queued for when the album is quiet. A
 * photo whose job has not run yet carries the album on itself.
 */
async function holdForAlbum(
  context: InboundContext,
  binding: ChannelBinding,
  lead: UpdateRow | null,
): Promise<boolean> {
  const wait = albumWait(await albumRows(context, binding), lead?.id ?? null, context.now());
  if (!wait.hold) return false;
  if (lead !== null) {
    await settle(context, [lead.id], {
      status: 'WAITING',
      outcome: 'album',
      userId: binding.userId,
    });
  }
  if (wait.retryInMs !== null) {
    await context.dependencies.queues.enqueue(
      QUEUE_NAMES.channelInbound,
      { correlationId: context.correlationId, kind: 'drain', bindingId: binding.id },
      { delay: wait.retryInMs },
    );
  }
  return true;
}

/** Hands the joined messages to the conversation and records the run they started. */
async function hand(
  context: InboundContext,
  api: ExocortexApiClient,
  binding: ChannelBinding,
  input: {
    rows: UpdateRow[];
    conversationId: string;
    replyRow: UpdateRow;
    t: ChannelTranslator;
    /** The pause that made this a new conversation (issue #426), or null. */
    afterPauseMinutes: number | null;
  },
): Promise<void> {
  const { rows, conversationId } = input;
  const rowIds = rows.map((row) => row.id);
  const content = rows
    .map((row) => row.text ?? '')
    .filter((text) => text.length > 0)
    .join('\n\n')
    .slice(0, MAX_CONTENT_CHARS);
  // Files first, before anything is marked: an upload that fails leaves the
  // rows as they were, and one that worked is remembered on its row.
  const files = await attachFiles(context, api, { rows, conversationId });
  const url = conversationUrl(context.dependencies.appUrl, conversationId);
  const refusal = refusalText(files.refused, input.t, url);
  // A caption alone is no question when its file did not come: it asks about
  // something the assistant cannot see.
  const words = rows.some((row) => !isFileRow(row) && (row.text ?? '').length > 0);
  if (files.attachmentIds.length === 0 && !words) {
    await settle(context, rowIds, {
      status: 'IGNORED',
      outcome: files.refused.length > 0 ? 'file_refused' : 'empty',
      userId: binding.userId,
    });
    if (refusal !== null) {
      await reply(context, input.replyRow, { userId: binding.userId }, refusal, 'files');
    }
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
      // What the run's answer reads to say that a new conversation began.
      // Written only when it began here: a message that went back to
      // waiting after a refused post keeps the mark of its first try.
      ...(input.afterPauseMinutes === null
        ? {}
        : { startedAfterPauseMinutes: input.afterPauseMinutes }),
    },
  });
  try {
    const response = await api.request({
      method: 'POST',
      path: `/api/ai/conversations/${encodeURIComponent(conversationId)}/messages`,
      // No page: a messenger has none open, and an explicit null says so.
      body: {
        content,
        documentId: null,
        ...(files.attachmentIds.length > 0 ? { attachmentIds: files.attachmentIds } : {}),
      },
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
    if (refusal !== null) {
      await reply(context, input.replyRow, { userId: binding.userId }, refusal, 'files');
    }
    context.dependencies.logger.info('Channel message posted to its conversation', {
      conversationId,
      runId,
      messages: rowIds.length,
      files: files.attachmentIds.length,
      filesRefused: files.refused.length,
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
  if (await holdForAlbum(context, binding, lead)) return;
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
  if (existing !== null && (await openRunOf(context, existing.id)) !== null) {
    await holdBehindRun(context, binding, lead, { conversationId: existing.id, waited, t });
    return;
  }
  const afterPauseMinutes = existing === null ? null : pauseBefore(binding, existing, rows);
  const conversationId =
    existing !== null && afterPauseMinutes === null
      ? existing.id
      : await newConversation(context, api, binding, workspace.id);
  if (afterPauseMinutes !== null) {
    context.dependencies.logger.info('Channel pause passed, new conversation started', {
      previousConversationId: existing?.id ?? null,
      conversationId,
      afterMinutes: afterPauseMinutes,
    });
  }
  await hand(context, api, binding, { rows, conversationId, replyRow, t, afterPauseMinutes });
}
