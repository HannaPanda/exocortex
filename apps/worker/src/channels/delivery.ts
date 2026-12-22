import {
  channelApprovalButtonOptions,
  type ChannelDeliveryJob,
  isApprovalAttention,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type ChannelDelivery, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type QueueRegistry } from '@exocortex/queue';
import { type ObjectStorage } from '@exocortex/storage';

import { issueApprovalButtons } from './approval-buttons';
import { type CallNotice, callNotice } from './call-notice';
import { noticeHtml } from './notices';
import { sendPicture } from './picture-part';
import { type ChannelTranslator, channelTranslator, conversationUrl, localeOf } from './replies';
import {
  type TelegramClient,
  type TelegramInlineKeyboard,
  type TelegramSendResult,
} from './telegram-api';
import {
  escapeTelegramHtml,
  italicTelegramHtml,
  markdownToTelegramHtml,
  telegramHtmlToPlainText,
} from './telegram-html';
import { htmlPartsForDelivery, partsForDelivery } from './text';
import { sendVoiceAnswer, type VoiceAnswerDependencies, wantsVoiceAnswer } from './voice-answer';

/**
 * Sends one message on a channel (issue #211, ADR-134, ADR-135).
 *
 * Who receives it is decided now, not when it was queued: a delivery to a
 * person is sent to the chat of their link as it stands, so an unlinked chat
 * or a locked account receives nothing (`DROPPED`). A run's answer and a
 * notice about a run or a question are read from their subject now as well,
 * and only while it is still the person's.
 *
 * A run's answer travels as Telegram HTML built from the model's Markdown
 * (`telegram-html.ts`); a part Telegram cannot read goes again once as plain
 * text. The bot's own sentences stay plain text. A picture the run drew into
 * its chat (ADR-106) follows the words as a photo, read from the storage when
 * it is sent and only while it is still that run's picture in that chat. For
 * a person who chose it, the answer comes last as a voice message too
 * (`voice-answer.ts`, ADR-143).
 *
 * Retries are the row's: Telegram's `retry_after` or a growing backoff, at
 * most `MAX_ATTEMPTS` tries, and a long answer continues from the first part
 * that is not out yet, so a retry never repeats what arrived.
 */

export const MAX_ATTEMPTS = 6;

/** A reminder this late is a reminder for the wrong minute; it is dropped instead. */
export const NOTICE_STALE_MS = 30 * 60 * 1000;

/**
 * A message somebody's own token or agent sent them (`notice_self`) stays
 * news longer than a reminder: the CI turning red is still worth hearing
 * after a worker restart. A day bounds a queue that was stuck.
 */
export const SELF_NOTICE_STALE_MS = 24 * 60 * 60 * 1000;

/** The wait before attempt `attempt + 1` when Telegram named none: 2 s, 4 s, ... capped at 5 min. */
export function backoffMs(attempt: number): number {
  return Math.min(300_000, 2_000 * 2 ** Math.max(0, attempt - 1));
}

export interface ChannelDeliveryDependencies {
  prisma: PrismaClient;
  queues: QueueRegistry;
  /** Null without a bot token: nothing is sent, and every delivery says so. */
  telegram: TelegramClient | null;
  appUrl: string;
  logger: Logger;
  /** Where a drawn picture's bytes are read from; without it pictures stay in the browser. */
  storage?: ObjectStorage | null;
  /** Reads answers out (ADR-143); without it an answer is words only. */
  voice?: VoiceAnswerDependencies | null;
  /** How long an approval button answers (ADR-137); a day unless the environment shortens it. */
  approvalButtonTtlMs?: number;
  now?: () => Date;
}

type Part =
  /** `keyboard`: buttons under the words, for a notice about an approval (ADR-137). */
  | { text: string; html: boolean; keyboard?: TelegramInlineKeyboard }
  /** A picture the run drew into its chat, by attachment id (phase C). */
  | { picture: string }
  /** The answer read out, after everything else (ADR-143). */
  | { voiceOf: string };

/** The most pictures one answer sends; a run that drew more has them in the browser. */
export const MAX_ANSWER_PICTURES = 4;

/** What a drawn picture can be (`generatedImageFilename`). */
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** What a delivery says, or why it says nothing. */
type Built = { parts: Part[] } | { drop: string };

const ENDED = new Set(['COMPLETED', 'FAILED', 'TIMED_OUT']);

/** What the person reads for a run they asked over the channel, built from the run as it stands. */
async function runAnswer(
  { prisma, appUrl, voice: voiceDependencies }: ChannelDeliveryDependencies,
  delivery: ChannelDelivery,
  userId: string,
): Promise<Built> {
  if (delivery.runId === null) return { drop: 'run_unreadable' };
  const run = await prisma.aiRun.findUnique({
    where: { id: delivery.runId },
    select: { createdById: true, conversationId: true, status: true, resultText: true },
  });
  // A run of somebody else is never read out to this chat.
  if (run === null || run.createdById !== userId) return { drop: 'run_unreadable' };
  const t = channelTranslator(await localeOf(prisma, userId));
  const url = conversationUrl(appUrl, run.conversationId);
  const overflow = escapeTelegramHtml(t('telegram.overflow', { url }));
  const blocks: string[] = [];
  const pause = await pauseLine(prisma, delivery.runId, t);
  if (pause !== null) blocks.push(italicTelegramHtml(pause));
  if (delivery.kind === 'run_failed' || run.status === 'FAILED' || run.status === 'TIMED_OUT') {
    blocks.push(
      escapeTelegramHtml(
        run.status === 'TIMED_OUT'
          ? t('telegram.runTimedOut', { url })
          : t('telegram.runFailed', { url }),
      ),
    );
  } else {
    const answer = run.resultText?.trim() ?? '';
    blocks.push(
      answer.length > 0
        ? markdownToTelegramHtml(answer, appUrl)
        : escapeTelegramHtml(t('telegram.emptyAnswer', { url })),
    );
  }
  // A question or an approval waits in the browser (ADR-103, ADR-119); the
  // messenger only points at it.
  const open = await prisma.attentionItem.count({
    where: { aiRunId: delivery.runId, status: 'OPEN' },
  });
  if (open > 0) blocks.push(escapeTelegramHtml(t('telegram.questionOpen', { url })));
  const pictures = await drawnPictures(prisma, {
    runId: delivery.runId,
    conversationId: run.conversationId,
    userId,
  });
  const voice =
    (voiceDependencies ?? null) !== null &&
    run.status === 'COMPLETED' &&
    (await wantsVoiceAnswer(prisma, { userId, runId: delivery.runId }));
  return {
    parts: [
      ...htmlPartsForDelivery(blocks.join('\n\n'), overflow).map((text) => ({
        text,
        html: true,
      })),
      ...pictures.map((picture) => ({ picture })),
      ...(voice ? [{ voiceOf: delivery.runId }] : []),
    ],
  };
}

/**
 * One line above the answer when the message that started the run began a
 * new conversation because the link's pause had passed (issue #426), so the
 * person is not surprised that the assistant no longer knows what came
 * before. Null for every other run.
 */
async function pauseLine(
  prisma: PrismaClient,
  runId: string,
  t: ChannelTranslator,
): Promise<string | null> {
  const origin = await prisma.channelInboundUpdate.findFirst({
    where: { runId, startedAfterPauseMinutes: { not: null } },
    select: { startedAfterPauseMinutes: true },
  });
  const minutes = origin?.startedAfterPauseMinutes ?? null;
  if (minutes === null || minutes <= 0) return null;
  return minutes % 60 === 0
    ? t('telegram.newConversationAfterPauseHours', { hours: minutes / 60 })
    : t('telegram.newConversationAfterPauseMinutes', { minutes });
}

/**
 * The pictures a run drew into its own chat (ADR-106): marked with the run,
 * in the run's conversation, uploaded as the person the answer goes to.
 * Nothing else a chat holds is ever sent this way.
 */
async function drawnPictures(
  prisma: PrismaClient,
  input: { runId: string; conversationId: string | null; userId: string },
): Promise<string[]> {
  if (input.conversationId === null) return [];
  const rows = await prisma.attachment.findMany({
    where: {
      generatedByRunId: input.runId,
      conversationId: input.conversationId,
      createdById: input.userId,
      deletedAt: null,
      mimeType: { in: PICTURE_TYPES },
    },
    orderBy: { createdAt: 'asc' },
    take: MAX_ANSWER_PICTURES,
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** "A chat answer is ready": the chat's name and a link, never the answer (ADR-135). */
async function runNotice(
  prisma: PrismaClient,
  appUrl: string,
  delivery: ChannelDelivery,
  userId: string,
): Promise<Built> {
  if (delivery.runId === null) return { drop: 'run_unreadable' };
  const run = await prisma.aiRun.findUnique({
    where: { id: delivery.runId },
    select: {
      createdById: true,
      conversationId: true,
      status: true,
      conversation: { select: { title: true, document: { select: { title: true } } } },
    },
  });
  if (run === null || run.createdById !== userId || !ENDED.has(run.status)) {
    return { drop: 'run_unreadable' };
  }
  const t = channelTranslator(await localeOf(prisma, userId));
  const chat =
    run.conversation?.title?.trim() ||
    run.conversation?.document?.title.trim() ||
    t('telegram.notice.untitled');
  return {
    parts: [
      {
        html: true,
        text: noticeHtml({
          title:
            run.status === 'COMPLETED'
              ? t('telegram.notice.runDone')
              : t('telegram.notice.runFailed'),
          lines: [chat.slice(0, 300)],
          open: t('telegram.notice.open', {
            url: conversationUrl(appUrl, run.conversationId),
          }),
        }),
      },
    ],
  };
}

/**
 * "Something waits for you": the item's title and where it is answered, only
 * while it is open, still addressed to this person, and in a workspace they
 * are still a member of (ADR-067, ADR-135).
 */
/** What an item is bound to, read from its stored subject (ADR-068, ADR-070). */
function subjectKindOf(subject: unknown): 'pages' | 'changeset' | 'call' | null {
  if (subject === null || typeof subject !== 'object') return null;
  const kind = (subject as { kind?: unknown }).kind;
  // A refused call laid before the person (issue #427) takes buttons like an
  // approval of pages. Anything else bound that is not plainly a page list is
  // treated like a changeset: it gets no buttons, only the link.
  if (kind === 'pages' || kind === 'call') return kind;
  return 'changeset';
}

/** The stored options of an item, read leniently: a malformed entry is left out. */
function optionsOf(value: unknown): { id: string; label: string | null }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (entry === null || typeof entry !== 'object') return [];
    const { id, label } = entry as { id?: unknown; label?: unknown };
    if (typeof id !== 'string' || id.length === 0) return [];
    return [{ id, label: typeof label === 'string' ? label : null }];
  });
}

/** The recipient's link as the delivery read it, for the approval buttons. */
interface RecipientLink {
  bindingId: string;
  approvalButtons: boolean;
}

/**
 * The buttons under a notice about an approval (ADR-137), and the call it is
 * about when it is one (issue #427): an approval of a refused call shows its
 * values with its buttons, and gets none when they do not fit whole.
 */
async function noticeButtons(
  dependencies: ChannelDeliveryDependencies,
  input: {
    deliveryId: string;
    attentionItemId: string;
    item: {
      status: string;
      kind: string;
      action: string | null;
      subject: unknown;
      workflowExecutionId: string | null;
      options: unknown;
      noteMode: string;
    };
    link: RecipientLink | null;
    userId: string;
    locale: Parameters<typeof channelTranslator>[0];
    t: ChannelTranslator;
    now: Date;
  },
): Promise<{ call: CallNotice | null; keyboard: TelegramInlineKeyboard | undefined }> {
  const { item, link } = input;
  if (link?.approvalButtons !== true) return { call: null, keyboard: undefined };
  const call = callNotice(item.subject, input.t);
  // A call whose values cannot be shown whole, or whose subject does not
  // even parse, takes no button: nothing may be decided unseen.
  if (call?.complete === false) return { call, keyboard: undefined };
  if (call === null && subjectKindOf(item.subject) === 'call') {
    return { call: null, keyboard: undefined };
  }
  const offered = channelApprovalButtonOptions({
    status: item.status,
    kind: item.kind,
    action: item.action,
    subjectKind: subjectKindOf(item.subject),
    workflow: item.workflowExecutionId !== null,
    options: optionsOf(item.options),
    noteMode: item.noteMode,
  });
  if (offered.length === 0) return { call, keyboard: undefined };
  const keyboard = await issueApprovalButtons(dependencies.prisma, {
    deliveryId: input.deliveryId,
    bindingId: link.bindingId,
    userId: input.userId,
    attentionItemId: input.attentionItemId,
    options: offered,
    locale: input.locale,
    now: input.now,
    ttlMs: dependencies.approvalButtonTtlMs,
  });
  return { call, keyboard };
}

async function attentionNotice(
  dependencies: ChannelDeliveryDependencies,
  delivery: ChannelDelivery,
  userId: string,
  link: RecipientLink | null,
  now: Date,
): Promise<Built> {
  const { prisma, appUrl } = dependencies;
  if (delivery.subjectId === null) return { drop: 'subject_gone' };
  const item = await prisma.attentionItem.findUnique({
    where: { id: delivery.subjectId },
    select: {
      status: true,
      recipientId: true,
      workspaceId: true,
      title: true,
      action: true,
      kind: true,
      subject: true,
      options: true,
      noteMode: true,
      workflowExecutionId: true,
      aiRun: { select: { conversationId: true, createdById: true } },
    },
  });
  if (item === null || item.status !== 'OPEN') return { drop: 'subject_settled' };
  if (item.recipientId !== userId) return { drop: 'not_addressed' };
  const member = await prisma.workspaceMember.findFirst({
    where: { userId, workspaceId: item.workspaceId },
    select: { userId: true },
  });
  if (member === null) return { drop: 'not_a_member' };
  const locale = await localeOf(prisma, userId);
  const t = channelTranslator(locale);
  const base = appUrl.replace(/\/$/, '');
  // A chat's question is answered in that chat (ADR-103); anything else in
  // the list of what waits.
  const url =
    item.aiRun?.conversationId !== null &&
    item.aiRun?.conversationId !== undefined &&
    item.aiRun.createdById === userId
      ? conversationUrl(appUrl, item.aiRun.conversationId)
      : `${base}/wartet`;
  // An approval is answered by a person (issue #211): in the browser, or,
  // where the person switched it on at the browser, by a button under this
  // notice that answers as the same click would (ADR-137). Everything else
  // keeps the link alone.
  const approval = isApprovalAttention({
    kind: item.kind,
    action: item.action,
    bound: item.subject !== null,
    workflow: item.workflowExecutionId !== null,
  });
  const { call, keyboard } = await noticeButtons(dependencies, {
    deliveryId: delivery.id,
    attentionItemId: delivery.subjectId,
    item,
    link,
    userId,
    locale,
    t,
    now,
  });
  return {
    parts: [
      {
        html: true,
        text: noticeHtml({
          title: approval ? t('telegram.notice.approval') : t('telegram.notice.question'),
          lines: [
            item.title.slice(0, 300),
            ...(call?.lines ?? []),
            keyboard === undefined || call !== null ? null : t('telegram.notice.approvalButtons'),
          ],
          open: t('telegram.notice.answerIn', { url }),
        }),
        ...(keyboard === undefined ? {} : { keyboard }),
      },
    ],
  };
}

/**
 * "A message to yourself" (`POST /api/me/notify`, issue #211): the words a
 * script or an agent sent, escaped here and never read as markup, so a
 * stray `<` or `*` is a character and nothing the sender wrote becomes a link
 * or formatting. The link is the one the API already held to this
 * installation.
 */
function selfNotice(
  delivery: ChannelDelivery,
  locale: Parameters<typeof channelTranslator>[0],
): Built {
  let words: { title?: unknown; body?: unknown; url?: unknown };
  try {
    words = JSON.parse(delivery.text ?? '') as typeof words;
  } catch {
    return { drop: 'unreadable' };
  }
  if (typeof words.title !== 'string' || typeof words.body !== 'string') {
    return { drop: 'unreadable' };
  }
  const t = channelTranslator(locale);
  const url = typeof words.url === 'string' && words.url.length > 0 ? words.url : null;
  const html = noticeHtml({
    title: words.title,
    lines: [words.body],
    open: url === null ? null : t('telegram.notice.open', { url }),
  });
  return {
    parts: htmlPartsForDelivery(html, '').map((text) => ({ text, html: true })),
  };
}

async function build(
  dependencies: ChannelDeliveryDependencies,
  delivery: ChannelDelivery,
  recipient: { userId: string | null; role: string | null; link: RecipientLink | null },
  now: Date,
): Promise<Built> {
  const { prisma, appUrl } = dependencies;
  switch (delivery.kind) {
    case 'reply':
      return {
        parts: partsForDelivery(delivery.text ?? '', '').map((text) => ({ text, html: false })),
      };
    case 'run_answer':
    case 'run_failed':
      return recipient.userId === null
        ? { drop: 'run_unreadable' }
        : runAnswer(dependencies, delivery, recipient.userId);
    case 'notice_run':
      return recipient.userId === null
        ? { drop: 'run_unreadable' }
        : runNotice(prisma, appUrl, delivery, recipient.userId);
    case 'notice_attention':
      return recipient.userId === null
        ? { drop: 'not_addressed' }
        : attentionNotice(dependencies, delivery, recipient.userId, recipient.link, now);
    case 'notice':
      if (now.getTime() - delivery.createdAt.getTime() > NOTICE_STALE_MS) return { drop: 'stale' };
      return { parts: [{ text: delivery.text ?? '', html: true }] };
    case 'notice_admin':
      // An alert for the admins reaches somebody who is still one.
      if (recipient.role !== 'ADMIN') return { drop: 'not_admin' };
      return { parts: [{ text: delivery.text ?? '', html: true }] };
    case 'notice_self':
      if (recipient.userId === null) return { drop: 'not_addressed' };
      if (now.getTime() - delivery.createdAt.getTime() > SELF_NOTICE_STALE_MS) {
        return { drop: 'stale' };
      }
      return selfNotice(delivery, await localeOf(prisma, recipient.userId));
    default:
      return { drop: 'unknown_kind' };
  }
}

/**
 * Where a delivery goes, read now: the chat of the person's link while it
 * stands and the account is not locked, or, only for the neutral answer to
 * a sender without a link, the chat that wrote.
 */
async function recipientOf(
  prisma: PrismaClient,
  delivery: ChannelDelivery,
): Promise<{ chatId: string; role: string | null; link: RecipientLink | null } | { drop: string }> {
  if (delivery.userId === null) {
    return delivery.externalChatId === null
      ? { drop: 'no_target' }
      : { chatId: delivery.externalChatId, role: null, link: null };
  }
  const binding = await prisma.channelBinding.findUnique({
    where: { userId_channel: { userId: delivery.userId, channel: delivery.channel } },
    select: {
      id: true,
      externalChatId: true,
      approvalButtons: true,
      user: { select: { disabledAt: true, role: true } },
    },
  });
  if (binding === null) return { drop: 'not_linked' };
  if (binding.user.disabledAt !== null) return { drop: 'account_locked' };
  return {
    chatId: binding.externalChatId,
    role: binding.user.role ?? null,
    link: { bindingId: binding.id, approvalButtons: binding.approvalButtons },
  };
}

export function createChannelDeliveryProcessor(dependencies: ChannelDeliveryDependencies) {
  const { prisma, queues, logger } = dependencies;
  const now = (): Date => dependencies.now?.() ?? new Date();

  async function end(
    id: string,
    status: 'SENT' | 'FAILED' | 'DROPPED',
    lastError: string | null,
  ): Promise<void> {
    await prisma.channelDelivery.update({
      where: { id },
      data: {
        status,
        lastError,
        // The bot's own sentence is not kept once it is out or given up.
        text: null,
        ...(status === 'SENT' ? { sentAt: now() } : {}),
      },
    });
  }

  /** A failed try: another one later, by Telegram's word or the backoff, or the end. */
  async function deferOrGiveUp(
    delivery: ChannelDelivery,
    result: Extract<TelegramSendResult, { ok: false }>,
    correlationId: string,
  ): Promise<void> {
    const attempts = delivery.attempts + 1;
    if (!result.retry || attempts >= MAX_ATTEMPTS) {
      await prisma.channelDelivery.update({
        where: { id: delivery.id },
        data: { attempts },
      });
      await end(delivery.id, 'FAILED', result.reason);
      logger.warn('Channel delivery given up', {
        deliveryId: delivery.id,
        reason: result.reason,
        attempts,
      });
      return;
    }
    const delay = result.retryAfterMs ?? backoffMs(attempts);
    await prisma.channelDelivery.update({
      where: { id: delivery.id },
      data: { attempts, lastError: result.reason },
    });
    await queues.enqueue(
      QUEUE_NAMES.channelDelivery,
      { correlationId, deliveryId: delivery.id },
      { delay },
    );
    logger.info('Channel delivery deferred', {
      deliveryId: delivery.id,
      reason: result.reason,
      attempts,
      delayMs: delay,
    });
  }

  /** What follows the words: a picture the run drew, or the answer read out. */
  async function sendExtra(
    part: { picture: string } | { voiceOf: string },
    telegram: TelegramClient,
    delivery: ChannelDelivery,
    chatId: string,
    correlationId: string,
  ): Promise<TelegramSendResult> {
    const { runId, userId } = delivery;
    if ('picture' in part) {
      return sendPicture(dependencies, telegram, {
        chatId,
        attachmentId: part.picture,
        runId,
        userId,
      });
    }
    const voice = dependencies.voice ?? null;
    const skipped =
      voice === null || userId === null
        ? 'unavailable'
        : await sendVoiceAnswer({ prisma, logger, ...voice }, telegram, {
            chatId,
            runId: part.voiceOf,
            userId,
            correlationId,
          });
    return skipped === null ? { ok: true } : { ok: false, retry: false, reason: skipped };
  }

  return async ({ payload }: { payload: ChannelDeliveryJob }): Promise<void> => {
    const delivery = await prisma.channelDelivery.findUnique({ where: { id: payload.deliveryId } });
    if (delivery === null || delivery.status !== 'PENDING') return;

    if (dependencies.telegram === null) {
      await end(delivery.id, 'FAILED', 'channel_unconfigured');
      return;
    }
    const telegram = dependencies.telegram;

    const target = await recipientOf(prisma, delivery);
    if ('drop' in target) {
      await end(delivery.id, 'DROPPED', target.drop);
      return;
    }
    const { chatId, role, link } = target;

    const built = await build(
      dependencies,
      delivery,
      { userId: delivery.userId, role, link },
      now(),
    );
    if ('drop' in built) {
      await end(delivery.id, 'DROPPED', built.drop);
      return;
    }
    const parts = built.parts.filter((part) => !('text' in part) || part.text.trim().length > 0);
    if (parts.length === 0) {
      await end(delivery.id, 'DROPPED', 'empty');
      return;
    }

    let sent = delivery.partsSent;
    while (sent < parts.length) {
      const part = parts[sent]!;
      if (!('text' in part)) {
        // Counted before it is made: a job that stops in between leaves the
        // voice message out rather than paying for it and sending it twice.
        if ('voiceOf' in part) {
          await prisma.channelDelivery.update({
            where: { id: delivery.id },
            data: { partsSent: sent + 1 },
          });
        }
        const result = await sendExtra(part, telegram, delivery, chatId, payload.correlationId);
        if (!result.ok && result.retry) {
          await deferOrGiveUp(delivery, result, payload.correlationId);
          return;
        }
        // A picture or a voice message that cannot go is left out: the words
        // already arrived, and a retry would not change Telegram's mind.
        if (!result.ok) {
          logger.warn('Channel delivery part skipped', {
            deliveryId: delivery.id,
            part: 'picture' in part ? 'picture' : 'voice',
            reason: result.reason,
          });
        }
        sent += 1;
        await prisma.channelDelivery.update({
          where: { id: delivery.id },
          data: { partsSent: sent },
        });
        continue;
      }
      let result = await telegram.sendMessage({
        chatId,
        text: part.text,
        html: part.html,
        ...(part.keyboard === undefined ? {} : { keyboard: part.keyboard }),
      });
      if (!result.ok && result.reason === 'telegram_parse' && part.html) {
        // Telegram could not read the markup: the same part once more, as
        // the plain text it says. Counted, never retried as HTML.
        logger.info('Channel delivery part resent as plain text', { deliveryId: delivery.id });
        result = await telegram.sendMessage({
          chatId,
          text: telegramHtmlToPlainText(part.text),
          html: false,
          ...(part.keyboard === undefined ? {} : { keyboard: part.keyboard }),
        });
      }
      if (result.ok) {
        sent += 1;
        await prisma.channelDelivery.update({
          where: { id: delivery.id },
          data: { partsSent: sent },
        });
        continue;
      }
      await deferOrGiveUp(delivery, result, payload.correlationId);
      return;
    }
    await end(delivery.id, 'SENT', null);
  };
}
