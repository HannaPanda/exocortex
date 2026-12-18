import { aiRunSchema, normalizeChannelPairingCode } from '@exocortex/contracts';
import {
  type ChannelBinding,
  hashChannelPairingCode,
  recentRefusedCodes,
  recordChannelEvent,
  resolveChannelWorkspace,
} from '@exocortex/database';
import { ExocortexApiError } from '@exocortex/mcp-tools';

import {
  type InboundContext,
  openRunOf,
  reply,
  settleAndReply,
  type UpdateRow,
} from './inbound-context';
import { type ChannelTranslator, channelTranslator, conversationUrl, localeOf } from './replies';

/**
 * Pairing and the commands of a linked chat (issue #211, ADR-134).
 */

/** Wrong codes one sender may send within the hour before the pairing stops answering them. */
const MAX_REFUSED_CODES = 5;

/** How often one chat without a link is told how linking works. */
const UNKNOWN_SENDER_REPLY_EVERY_MS = 60 * 60 * 1000;

/** The neutral answer to a chat without a link: how linking works, at most hourly, nothing else. */
export async function answerStranger(context: InboundContext, row: UpdateRow): Promise<void> {
  const recent = await context.prisma.channelDelivery.count({
    where: {
      externalChatId: row.externalChatId,
      createdAt: { gte: new Date(context.now().getTime() - UNKNOWN_SENDER_REPLY_EVERY_MS) },
    },
  });
  if (recent > 0) return;
  const t = channelTranslator(await localeOf(context.prisma, null));
  await reply(context, row, { externalChatId: row.externalChatId }, t('telegram.unknownSender'));
}

async function refuseCode(context: InboundContext, row: UpdateRow): Promise<void> {
  await recordChannelEvent(context.prisma, {
    channel: 'TELEGRAM',
    kind: 'code_refused',
    externalUserId: row.externalUserId,
    now: context.now(),
  });
  const t = channelTranslator(await localeOf(context.prisma, null));
  await settleAndReply(
    context,
    row,
    { status: 'IGNORED', outcome: 'code_refused' },
    { externalChatId: row.externalChatId },
    t('telegram.codeRefused'),
  );
}

/**
 * Claims the code and links the chat, in one transaction. Deleting the code
 * by id is the claim: of two messages carrying it, only the one whose delete
 * removed the row links anything. Returns the account, or null.
 */
async function claimCode(
  context: InboundContext,
  row: UpdateRow,
  code: string,
): Promise<string | null> {
  const at = context.now();
  return context.prisma.$transaction(async (tx) => {
    const found = await tx.channelPairingCode.findUnique({
      where: { codeHash: hashChannelPairingCode(code) },
      select: { id: true, userId: true, channel: true, expiresAt: true },
    });
    if (found === null || found.channel !== 'TELEGRAM' || found.expiresAt <= at) return null;
    const claimed = await tx.channelPairingCode.deleteMany({ where: { id: found.id } });
    if (claimed.count !== 1) return null;
    const user = await tx.user.findUnique({
      where: { id: found.userId },
      select: { disabledAt: true },
    });
    if (user === null || user.disabledAt !== null) return null;
    // Linking again replaces the person's earlier chat.
    await tx.channelBinding.deleteMany({ where: { userId: found.userId, channel: 'TELEGRAM' } });
    await tx.channelBinding.create({
      data: {
        userId: found.userId,
        channel: 'TELEGRAM',
        externalUserId: row.externalUserId,
        externalChatId: row.externalChatId,
      },
    });
    await recordChannelEvent(tx, {
      channel: 'TELEGRAM',
      kind: 'linked',
      userId: found.userId,
      externalUserId: row.externalUserId,
      now: at,
    });
    return found.userId;
  });
}

/** `/start CODE` from a chat without a link. */
export async function pair(
  context: InboundContext,
  row: UpdateRow,
  argument: string,
): Promise<void> {
  const refused = await recentRefusedCodes(context.prisma, {
    channel: 'TELEGRAM',
    externalUserId: row.externalUserId,
    now: context.now(),
  });
  if (refused >= MAX_REFUSED_CODES) {
    const t = channelTranslator(await localeOf(context.prisma, null));
    await settleAndReply(
      context,
      row,
      { status: 'IGNORED', outcome: 'code_limit' },
      { externalChatId: row.externalChatId },
      t('telegram.tooManyAttempts'),
    );
    return;
  }
  const code = normalizeChannelPairingCode(argument);
  const linkedUserId = code === null ? null : await claimCode(context, row, code);
  if (linkedUserId === null) {
    await refuseCode(context, row);
    return;
  }
  context.dependencies.logger.info('Telegram chat linked', { userId: linkedUserId });
  const t = channelTranslator(await localeOf(context.prisma, linkedUserId));
  await settleAndReply(
    context,
    row,
    { status: 'DONE', outcome: 'linked', userId: linkedUserId },
    { userId: linkedUserId },
    t('telegram.linked'),
  );
}

export async function sendStatus(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  t: ChannelTranslator,
): Promise<void> {
  const workspace = await resolveChannelWorkspace(context.prisma, {
    userId: binding.userId,
    preferredWorkspaceId: binding.workspaceId,
  });
  const open = await openRunOf(context, binding.conversationId);
  const waiting = await context.prisma.channelInboundUpdate.count({
    where: { channel: 'TELEGRAM', externalUserId: binding.externalUserId, status: 'WAITING' },
  });
  const name = workspace?.name ?? t('telegram.noWorkspaceName');
  const minutes =
    open === null
      ? 0
      : Math.max(1, Math.round((context.now().getTime() - open.createdAt.getTime()) / 60_000));
  const lines = [
    open === null
      ? t('telegram.statusIdle', { workspace: name })
      : t('telegram.statusRunning', { workspace: name, minutes }),
  ];
  if (waiting > 0) lines.push(t('telegram.statusWaiting', { count: waiting }));
  lines.push(
    t('telegram.statusLink', {
      url: conversationUrl(context.dependencies.appUrl, binding.conversationId),
    }),
  );
  await settleAndReply(
    context,
    row,
    { status: 'DONE', outcome: 'status', userId: binding.userId },
    { userId: binding.userId },
    lines.join('\n'),
  );
}

/** `/cancel`: the open run of the link's conversation, and whatever waited behind it. */
export async function cancelRun(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  t: ChannelTranslator,
): Promise<void> {
  const open = await openRunOf(context, binding.conversationId);
  const dropped = await context.prisma.channelInboundUpdate.updateMany({
    where: { channel: 'TELEGRAM', externalUserId: binding.externalUserId, status: 'WAITING' },
    data: {
      status: 'IGNORED',
      outcome: 'cancelled',
      text: null,
      fileName: null,
      processedAt: context.now(),
    },
  });
  const apiClientFor = context.dependencies.apiClientFor;
  if (open !== null && apiClientFor !== null) {
    try {
      // The same route the browser's stop button calls, as the person.
      await apiClientFor(binding.userId).request({
        method: 'POST',
        path: `/api/ai/runs/${encodeURIComponent(open.id)}/cancel`,
        responseSchema: aiRunSchema,
      });
    } catch (error) {
      // The run ended between the lookup and the call: nothing to cancel.
      if (!(error instanceof ExocortexApiError)) throw error;
    }
  }
  const lines = [open === null ? t('telegram.nothingToCancel') : t('telegram.cancelled')];
  if (dropped.count > 0) lines.push(t('telegram.cancelledDropped', { count: dropped.count }));
  await settleAndReply(
    context,
    row,
    { status: 'DONE', outcome: 'cancel', userId: binding.userId },
    { userId: binding.userId },
    lines.join(' '),
  );
}

/** `/new`: the next message starts a conversation of its own. */
export async function startOver(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  t: ChannelTranslator,
): Promise<void> {
  await context.prisma.channelBinding.update({
    where: { id: binding.id },
    data: { conversationId: null },
  });
  await settleAndReply(
    context,
    row,
    { status: 'DONE', outcome: 'new', userId: binding.userId },
    { userId: binding.userId },
    t('telegram.newConversation'),
  );
}

/**
 * Messages the channel does not take: a forward is foreign text (ADR-030),
 * whatever it carries; a voice note or audio waits for the voice slice; a
 * video, a sticker and the rest are not read. Photos and documents go on.
 */
export async function refuseKind(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  t: ChannelTranslator,
): Promise<boolean> {
  const sentence =
    row.kind === 'forward'
      ? t('telegram.forwardRefused')
      : row.kind === 'voice'
        ? t('telegram.voiceSoon')
        : row.kind === 'media'
          ? t('telegram.mediaRefused')
          : null;
  if (sentence === null) return false;
  await settleAndReply(
    context,
    row,
    { status: 'IGNORED', outcome: row.kind, userId: binding.userId },
    { userId: binding.userId },
    sentence,
  );
  return true;
}
