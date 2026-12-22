import { type ChannelInboundJob, findRuleCommand } from '@exocortex/contracts';
import {
  type ChannelBinding,
  recordChannelEvent,
  resolveChannelWorkspace,
} from '@exocortex/database';

import { loadRuleCommands } from '../invoked-rules';

import { handleApprovalPress, redrawApprovalNotice, refusePress } from './inbound-approval';
import {
  answerStranger,
  cancelRun,
  pair,
  refuseKind,
  sendStatus,
  startOver,
} from './inbound-commands';
import {
  type ChannelInboundDependencies,
  type InboundContext,
  settle,
  settleAndReply,
  type UpdateRow,
} from './inbound-context';
import { postToConversation } from './inbound-post';
import { hearVoice } from './inbound-voice';
import { channelTranslator, localeOf } from './replies';
import { type ChannelCommand, parseChannelCommand } from './text';
import { typingBeat } from './typing';

export { type ChannelInboundDependencies } from './inbound-context';

/**
 * What happens to a message a person sent on a channel (issue #211, ADR-134).
 *
 * The webhook only stored it. Here it is matched to a link by the sender's
 * Telegram id, never by a name, and then it is a pairing, a command, a
 * refusal, or an ordinary message in the person's own conversation
 * (`inbound-post.ts`). There is no second agent loop: the run that answers
 * is an ordinary chat run with every policy of one.
 */

async function bindingOf(
  context: InboundContext,
  externalUserId: string,
): Promise<ChannelBinding | null> {
  return context.prisma.channelBinding.findUnique({
    where: { channel_externalUserId: { channel: 'TELEGRAM', externalUserId } },
  });
}

/** `/start CODE` from a chat that is linked already, or one that is not. */
async function handleStartWithCode(
  context: InboundContext,
  row: UpdateRow,
  argument: string,
): Promise<void> {
  const existing = await bindingOf(context, row.externalUserId);
  if (existing === null) {
    await pair(context, row, argument);
    return;
  }
  const t = channelTranslator(await localeOf(context.prisma, existing.userId));
  await settleAndReply(
    context,
    row,
    { status: 'IGNORED', outcome: 'already_linked', userId: existing.userId },
    { userId: existing.userId },
    t('telegram.alreadyLinked'),
  );
}

/** A sender without a link: recorded, and told only how linking works. */
async function refuseStranger(context: InboundContext, row: UpdateRow): Promise<void> {
  await recordChannelEvent(context.prisma, {
    channel: 'TELEGRAM',
    kind: 'sender_refused',
    externalUserId: row.externalUserId,
    detail: 'unknown_sender',
    now: context.now(),
  });
  await settle(context, [row.id], { status: 'IGNORED', outcome: 'unknown_sender' });
  await answerStranger(context, row);
}

async function handleCommand(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  command: ChannelCommand,
): Promise<void> {
  const t = channelTranslator(await localeOf(context.prisma, binding.userId));
  switch (command.name) {
    case 'status':
      await sendStatus(context, row, binding, t);
      return;
    case 'cancel':
      await cancelRun(context, row, binding, t);
      return;
    case 'new':
      await startOver(context, row, binding, t);
      return;
    case 'start':
    case 'help':
    case 'unknown':
      await settleAndReply(
        context,
        row,
        { status: 'DONE', outcome: 'help', userId: binding.userId },
        { userId: binding.userId },
        t('telegram.help'),
      );
      return;
  }
}

/**
 * `/rezept Linsensuppe` calls a rule page by its command (issue #458): an
 * ordinary message, which the run resolves the way it does in the browser.
 */
async function callsRule(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  command: ChannelCommand,
): Promise<boolean> {
  if (command.name !== 'unknown') return false;
  const workspace = await resolveChannelWorkspace(context.prisma, {
    userId: binding.userId,
    preferredWorkspaceId: binding.workspaceId,
  });
  if (workspace === null) return false;
  const commands = await loadRuleCommands(context.prisma, workspace.id);
  return findRuleCommand(row.text ?? '', commands) !== null;
}

/** A message from a linked chat whose account may still write. */
async function handleLinked(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
  command: ChannelCommand | null,
): Promise<void> {
  await context.prisma.channelBinding.update({
    where: { id: binding.id },
    data: { lastInboundAt: context.now(), externalChatId: row.externalChatId },
  });
  if (command !== null && !(await callsRule(context, row, binding, command))) {
    await handleCommand(context, row, binding, command);
    return;
  }
  const t = channelTranslator(await localeOf(context.prisma, binding.userId));
  if (await refuseKind(context, row, binding, t)) return;
  if (row.kind === 'voice') {
    // What the person said becomes the message's text (ADR-136), or the
    // message is refused here with one sentence.
    const heard = await hearVoice(context, row, binding, t);
    if (heard === null) return;
    await postToConversation(context, binding, heard);
    return;
  }
  await postToConversation(context, binding, row);
}

/**
 * A pressed button (ADR-137). A sender without a link and a locked account
 * hear "no longer valid" like any other refusal, and nothing about linking:
 * a press is not a message, and the button they pressed was the bot's own.
 */
async function handlePress(context: InboundContext, row: UpdateRow): Promise<void> {
  const binding = await bindingOf(context, row.externalUserId);
  if (binding === null) {
    await refusePress(context, row, 'unknown_sender', null);
    return;
  }
  const user = await context.prisma.user.findUnique({
    where: { id: binding.userId },
    select: { disabledAt: true },
  });
  if (user === null || user.disabledAt !== null) {
    await refusePress(context, row, 'account_locked', binding.userId);
    return;
  }
  await handleApprovalPress(context, row, binding);
}

async function handleUpdate(context: InboundContext, rowId: string): Promise<void> {
  const row = await context.prisma.channelInboundUpdate.findUnique({ where: { id: rowId } });
  if (row === null || row.status !== 'PENDING') return;

  // Only a person's private chat with the bot is a way in; a group, a
  // channel or a chat that is not the sender's own gets no answer at all.
  if (row.chatType !== 'private' || row.externalChatId !== row.externalUserId) {
    await settle(context, [row.id], { status: 'IGNORED', outcome: 'not_private' });
    return;
  }
  if (row.kind === 'callback') {
    await handlePress(context, row);
    return;
  }
  const command = row.kind === 'command' ? parseChannelCommand(row.text ?? '') : null;
  if (command?.name === 'start' && command.argument !== null) {
    await handleStartWithCode(context, row, command.argument);
    return;
  }
  const binding = await bindingOf(context, row.externalUserId);
  if (binding === null) {
    await refuseStranger(context, row);
    return;
  }
  const user = await context.prisma.user.findUnique({
    where: { id: binding.userId },
    select: { disabledAt: true },
  });
  if (user === null || user.disabledAt !== null) {
    await settle(context, [row.id], {
      status: 'IGNORED',
      outcome: 'account_locked',
      userId: binding.userId,
    });
    return;
  }
  await handleLinked(context, row, binding, command);
}

export function createChannelInboundProcessor(dependencies: ChannelInboundDependencies) {
  return async ({ payload }: { payload: ChannelInboundJob }): Promise<void> => {
    const context: InboundContext = {
      dependencies,
      prisma: dependencies.prisma,
      now: () => dependencies.now?.() ?? new Date(),
      correlationId: payload.correlationId,
    };
    if (payload.kind === 'update') {
      await handleUpdate(context, payload.updateRowId);
      return;
    }
    if (payload.kind === 'approval_notice') {
      await redrawApprovalNotice(context, {
        updateRowId: payload.updateRowId,
        attentionItemId: payload.attentionItemId,
      });
      return;
    }
    if (payload.kind === 'typing') {
      await typingBeat(
        {
          prisma: dependencies.prisma,
          queues: dependencies.queues,
          telegram: dependencies.telegram ?? null,
          logger: dependencies.logger,
        },
        {
          bindingId: payload.bindingId,
          runId: payload.runId,
          correlationId: payload.correlationId,
          now: context.now(),
        },
      );
      return;
    }
    const binding = await context.prisma.channelBinding.findUnique({
      where: { id: payload.bindingId },
    });
    if (binding !== null) await postToConversation(context, binding, null);
  };
}
