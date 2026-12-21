import {
  CALL_APPROVAL_WAIT_MS,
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
      // A press on "Ausführen" waits for the approved call it runs (issue
      // #427), up to `CALL_APPROVAL_WAIT_MS`; giving up before the API does
      // would tell the person it failed after it ran.
      timeoutMs: CALL_APPROVAL_WAIT_MS + 20_000,
    });
  } catch (error) {
    context.dependencies.logger.warn('Redeeming a Telegram approval button failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** The notice as it reads once answered: what was chosen, and no buttons. */
async function answeredNotice(
  context: InboundContext,
  binding: ChannelBinding,
  answer: ChannelApprovalAnswerResponse,
): Promise<string | null> {
  if (answer.attentionItemId === null) return null;
  const item = await context.prisma.attentionItem.findUnique({
    where: { id: answer.attentionItemId },
    select: { title: true, options: true },
  });
  if (item === null) return null;
  const locale = await localeOf(context.prisma, binding.userId);
  const t = channelTranslator(locale);
  const stored = Array.isArray(item.options) ? (item.options as unknown[]) : [];
  const option = stored
    .map((entry) => entry as { id?: unknown; label?: unknown })
    .find((entry) => entry.id === answer.optionId);
  const label = approvalButtonLabel(
    {
      id: answer.optionId ?? '',
      label: typeof option?.label === 'string' ? option.label : null,
    },
    locale,
  );
  const base = context.dependencies.appUrl.replace(/\/$/, '');
  return noticeHtml({
    title:
      answer.outcome === 'stale'
        ? t('telegram.approval.staleTitle')
        : t('telegram.approval.answeredTitle'),
    lines: [
      item.title.slice(0, 300),
      answer.outcome === 'stale'
        ? t('telegram.approval.staleLine')
        : t('telegram.approval.answeredLine', { option: label }),
    ],
    open: t('telegram.notice.open', { url: `${base}/wartet` }),
  });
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
  await answerPress(
    context,
    row,
    outcome === 'stale' ? t('telegram.approval.stale') : t('telegram.approval.answered'),
  );
  const telegram = context.dependencies.telegram ?? null;
  const text = await answeredNotice(context, binding, answer);
  if (telegram === null || row.externalMessageId === null) return;
  if (text === null) {
    await dropButtons(context, row);
    return;
  }
  const edited = await telegram.editMessageText({
    chatId: row.externalChatId,
    messageId: row.externalMessageId,
    text,
    html: true,
  });
  // Telegram may refuse to edit an old message; the buttons go either way.
  if (!edited.ok) await dropButtons(context, row);
}
