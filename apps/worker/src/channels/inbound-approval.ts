import {
  attentionResolutionSchema,
  callApprovalEnded,
  type CallApprovalOutcome,
  type ChannelApprovalAnswerResponse,
  channelApprovalAnswerResponseSchema,
} from '@exocortex/contracts';
import { type ChannelBinding, recordChannelEvent } from '@exocortex/database';

import { approvalButtonLabel } from './approval-buttons';
import { type InboundContext, settle, type UpdateRow } from './inbound-context';
import { noticeHtml } from './notices';
import { channelTranslator, localeOf } from './replies';

/**
 * A button pressed under a notice about an approval (issue #211, ADR-137).
 *
 * The worker only carries the press to the API and the outcome back to the
 * chat. The API decides everything from what the webhook stored: it claims
 * the button by deleting it, checks the sender, the chat, the link, the
 * account, the switch and the expiry, and answers the item as the person
 * through the browser's own service. A press that answers nothing is told
 * "no longer valid", the same sentence for every reason, and its buttons go.
 *
 * "Ausführen" on a refused call (ADR-141) does not wait for the call (issue
 * #441): the API answers as soon as the decision is recorded, the press is
 * answered at once ("läuft"), and the notice is drawn again from the item when
 * the call ends (`approval_notice` on this queue, queued by the worker that ran
 * it). Each drawing reads the item as it is then, and this queue runs one job
 * after another, so the last edit says the newest state.
 */

/** What became of a press, for the chat. `failed`: the API could not be asked. */
type Outcome = ChannelApprovalAnswerResponse['outcome'] | 'failed';

async function answerPress(context: InboundContext, row: UpdateRow, text: string): Promise<void> {
  const telegram = context.dependencies.telegram ?? null;
  if (telegram === null || row.callbackQueryId === null) return;
  const answered = await telegram.answerCallbackQuery({
    callbackQueryId: row.callbackQueryId,
    text,
  });
  if (!answered.ok) {
    context.dependencies.logger.info('Telegram button press not acknowledged', {
      reason: answered.reason,
    });
  }
}

/** Takes the buttons away from the message that was pressed, in the sender's own private chat. */
async function dropButtons(context: InboundContext, row: UpdateRow): Promise<void> {
  const telegram = context.dependencies.telegram ?? null;
  if (telegram === null || row.externalMessageId === null) return;
  await telegram.removeKeyboard({ chatId: row.externalChatId, messageId: row.externalMessageId });
}

/** Ends a press: the row settled, its hash dropped, the button answered. */
async function finish(
  context: InboundContext,
  row: UpdateRow,
  input: { status: 'DONE' | 'IGNORED' | 'FAILED'; outcome: string; userId: string | null },
): Promise<void> {
  await settle(context, [row.id], {
    status: input.status,
    outcome: input.outcome,
    userId: input.userId,
  });
  await context.prisma.channelInboundUpdate.update({
    where: { id: row.id },
    data: { callbackDataHash: null },
  });
}

/** A press nobody may answer through: a stranger, a locked account, a deployment without the route. */
export async function refusePress(
  context: InboundContext,
  row: UpdateRow,
  reason: string,
  userId: string | null,
): Promise<void> {
  await recordChannelEvent(context.prisma, {
    channel: 'TELEGRAM',
    kind: 'approval_refused',
    externalUserId: row.externalUserId,
    detail: reason,
    now: context.now(),
  });
  await finish(context, row, { status: 'IGNORED', outcome: reason, userId });
  const t = channelTranslator(await localeOf(context.prisma, userId));
  await answerPress(context, row, t('telegram.approval.invalid'));
  await dropButtons(context, row);
}

async function redeem(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
): Promise<ChannelApprovalAnswerResponse | null> {
  const clientFor = context.dependencies.approvalClientFor ?? null;
  if (clientFor === null) return null;
  try {
    return await clientFor(binding.userId).request({
      method: 'POST',
      path: `/api/channels/telegram/approvals/${encodeURIComponent(row.id)}`,
      body: {},
      responseSchema: channelApprovalAnswerResponseSchema,
    });
  } catch (error) {
    context.dependencies.logger.warn('Redeeming a Telegram approval button failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** As much of an answered item as its notice says, read now. */
interface AnsweredItem {
  title: string;
  optionLabel: string | null;
  /** What became of an approved call; null for every other item or answer. */
  callOutcome: CallApprovalOutcome | null;
  callCode: string | null;
}

async function answeredItem(
  context: InboundContext,
  attentionItemId: string,
  optionId: string | null,
): Promise<AnsweredItem | null> {
  const item = await context.prisma.attentionItem.findUnique({
    where: { id: attentionItemId },
    select: { title: true, options: true, resolution: true, subject: true },
  });
  if (item === null) return null;
  const stored = Array.isArray(item.options) ? (item.options as unknown[]) : [];
  const option = stored
    .map((entry) => entry as { id?: unknown; label?: unknown })
    .find((entry) => entry.id === optionId);
  const resolution = attentionResolutionSchema.safeParse(item.resolution);
  const subjectKind =
    item.subject !== null && typeof item.subject === 'object' && !Array.isArray(item.subject)
      ? (item.subject as { kind?: unknown }).kind
      : null;
  const runsCall = subjectKind === 'call' && optionId === 'execute' && resolution.success;
  return {
    title: item.title,
    optionLabel: typeof option?.label === 'string' ? option.label : null,
    callOutcome: runsCall ? (resolution.data.callOutcome ?? null) : null,
    callCode: runsCall ? (resolution.data.callCode ?? null) : null,
  };
}

/**
 * The notice as it reads once answered: what was chosen, for an approved
 * call what became of it, and no buttons. Never the call's answer: a notice
 * names, it does not carry content (ADR-135).
 */
async function answeredNotice(
  context: InboundContext,
  input: {
    userId: string;
    item: AnsweredItem;
    optionId: string | null;
    outcome: 'answered' | 'stale';
  },
): Promise<string> {
  const locale = await localeOf(context.prisma, input.userId);
  const t = channelTranslator(locale);
  const label = approvalButtonLabel(
    { id: input.optionId ?? '', label: input.item.optionLabel },
    locale,
  );
  const base = context.dependencies.appUrl.replace(/\/$/, '');
  const call = input.item.callOutcome;
  return noticeHtml({
    title:
      input.outcome === 'stale'
        ? t('telegram.approval.staleTitle')
        : t('telegram.approval.answeredTitle'),
    lines: [
      input.item.title.slice(0, 300),
      input.outcome === 'stale'
        ? t('telegram.approval.staleLine')
        : t('telegram.approval.answeredLine', { option: label }),
      ...(call === null
        ? []
        : [t(`telegram.approval.callOutcome.${call}`, { code: input.item.callCode ?? '' })]),
    ],
    open: t('telegram.notice.open', { url: `${base}/wartet` }),
  });
}

/** Edits the pressed notice; Telegram may refuse to edit an old message, and the buttons go either way. */
async function drawNotice(context: InboundContext, row: UpdateRow, text: string): Promise<void> {
  const telegram = context.dependencies.telegram ?? null;
  if (telegram === null || row.externalMessageId === null) return;
  const edited = await telegram.editMessageText({
    chatId: row.externalChatId,
    messageId: row.externalMessageId,
    text,
    html: true,
  });
  if (!edited.ok) await dropButtons(context, row);
}

/**
 * Draws an answered notice again from the item as it is now (issue #441):
 * queued when an approved call it was pressed under ends. Only the person's
 * own pressed notice, in the chat of their link as it stands, about the item
 * they answered: anything else is left as it is.
 */
export async function redrawApprovalNotice(
  context: InboundContext,
  input: { updateRowId: string; attentionItemId: string },
): Promise<void> {
  const row = await context.prisma.channelInboundUpdate.findUnique({
    where: { id: input.updateRowId },
  });
  if (row?.kind !== 'callback' || row.outcome !== 'approval_answered' || row.userId === null) {
    return;
  }
  const binding = await context.prisma.channelBinding.findUnique({
    where: { userId_channel: { userId: row.userId, channel: 'TELEGRAM' } },
    select: { externalChatId: true, user: { select: { disabledAt: true } } },
  });
  if (binding === null || binding.user.disabledAt !== null) return;
  if (binding.externalChatId !== row.externalChatId) return;
  const settled = await context.prisma.attentionItem.findUnique({
    where: { id: input.attentionItemId },
    select: { settledById: true, resolution: true },
  });
  if (settled === null || settled.settledById !== row.userId) return;
  const resolution = attentionResolutionSchema.safeParse(settled.resolution);
  const optionId = resolution.success ? (resolution.data.optionId ?? null) : null;
  const item = await answeredItem(context, input.attentionItemId, optionId);
  if (item === null) return;
  await drawNotice(
    context,
    row,
    await answeredNotice(context, { userId: row.userId, item, optionId, outcome: 'answered' }),
  );
}

/** A press from a linked, unlocked account's own private chat. */
export async function handleApprovalPress(
  context: InboundContext,
  row: UpdateRow,
  binding: ChannelBinding,
): Promise<void> {
  const t = channelTranslator(await localeOf(context.prisma, binding.userId));
  const answer = row.callbackDataHash === null ? null : await redeem(context, row, binding);
  const outcome: Outcome =
    row.callbackDataHash === null ? 'invalid' : (answer?.outcome ?? 'failed');

  if (outcome === 'failed') {
    // The API could not be asked, or did not answer. Whether the button was
    // used is the API's to know; the chat is pointed at the browser.
    await finish(context, row, {
      status: 'FAILED',
      outcome: 'approval_failed',
      userId: binding.userId,
    });
    await answerPress(context, row, t('telegram.approval.failed'));
    return;
  }
  if (outcome === 'invalid' || answer === null) {
    await finish(context, row, {
      status: 'IGNORED',
      outcome: 'approval_invalid',
      userId: binding.userId,
    });
    await answerPress(context, row, t('telegram.approval.invalid'));
    await dropButtons(context, row);
    return;
  }

  await finish(context, row, {
    status: 'DONE',
    outcome: outcome === 'stale' ? 'approval_stale' : 'approval_answered',
    userId: binding.userId,
  });
  const item =
    answer.attentionItemId === null
      ? null
      : await answeredItem(context, answer.attentionItemId, answer.optionId);
  // An approved call still on its way (issue #441): said at once, and the
  // notice is drawn again with its outcome when it ends.
  const callOnItsWay = item?.callOutcome != null && !callApprovalEnded(item.callOutcome);
  await answerPress(
    context,
    row,
    outcome === 'stale'
      ? t('telegram.approval.stale')
      : callOnItsWay
        ? t('telegram.approval.callStarted')
        : t('telegram.approval.answered'),
  );
  if (item === null) {
    await dropButtons(context, row);
    return;
  }
  await drawNotice(
    context,
    row,
    await answeredNotice(context, {
      userId: binding.userId,
      item,
      optionId: answer.optionId,
      outcome: outcome === 'stale' ? 'stale' : 'answered',
    }),
  );
}
