import { Inject, Injectable } from '@nestjs/common';

import { type ChannelApprovalAnswerResponse } from '@exocortex/contracts';
import { type PrismaClient, recordChannelEvent } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { AttentionService } from '../attention/attention.service';
import { AppError } from '../common/app-error';
import { LOGGER } from '../common/logger.provider';
import { PRISMA } from '../platform/platform.module';

/** One answer for every refusal: the chat learns "no longer valid" and nothing else. */
const INVALID: ChannelApprovalAnswerResponse = {
  outcome: 'invalid',
  attentionItemId: null,
  optionId: null,
};

/** A button, as the claim took it out of the table. */
interface ClaimedButton {
  id: string;
  bindingId: string;
  userId: string;
  attentionItemId: string;
  optionId: string;
  expiresAt: Date;
}

/**
 * A button pressed under a Telegram notice about an approval (issue #211,
 * ADR-137).
 *
 * The webhook stored the press: who pressed, in which chat, and the hash of
 * the button's value. The worker asks this service to redeem it, with a
 * service token of the purpose `channel-approval` that no session and no run
 * ever holds. Everything is decided here, from the database: the button is
 * claimed by deleting it, so a press answers once and a replayed press finds
 * nothing; then the sender, the chat, the link, the account, the person's
 * switch and the expiry are read again. Only then is the item answered, by
 * `AttentionService.resolve` as the person, the same call a click on its card
 * in the browser makes: membership, recipient, open status, the option and the
 * binding to page revisions (ADR-068) are its checks, unchanged. A button
 * cannot do more than that click.
 */
@Injectable()
export class ChannelApprovalsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly attention: AttentionService,
  ) {}

  async answer(input: {
    updateRowId: string;
    /** The account the worker's token names: the link of the chat that pressed. */
    tokenUserId: string;
    correlationId: string;
  }): Promise<ChannelApprovalAnswerResponse> {
    const now = new Date();
    const row = await this.prisma.channelInboundUpdate.findUnique({
      where: { id: input.updateRowId },
      select: {
        channel: true,
        kind: true,
        externalUserId: true,
        externalChatId: true,
        chatType: true,
        callbackDataHash: true,
      },
    });
    if (row === null || row.kind !== 'callback' || row.callbackDataHash === null) {
      return INVALID;
    }
    const refuse = async (reason: string): Promise<ChannelApprovalAnswerResponse> => {
      await recordChannelEvent(this.prisma, {
        channel: row.channel,
        kind: 'approval_refused',
        externalUserId: row.externalUserId,
        detail: reason,
        now,
      });
      return INVALID;
    };

    // Claimed first, before anything else is asked: whatever follows, this
    // value never answers again.
    const button = await this.claim(row.callbackDataHash);
    if (button === null) return refuse('unknown_or_used');
    if (button.expiresAt.getTime() <= now.getTime()) return refuse('expired');
    if (button.userId !== input.tokenUserId) return refuse('other_account');

    const binding = await this.prisma.channelBinding.findUnique({
      where: { id: button.bindingId },
      select: {
        userId: true,
        externalUserId: true,
        externalChatId: true,
        approvalButtons: true,
        user: { select: { disabledAt: true } },
      },
    });
    if (binding === null) return refuse('not_linked');
    if (binding.userId !== button.userId) return refuse('other_account');
    if (binding.externalUserId !== row.externalUserId) return refuse('other_sender');
    if (
      row.chatType !== 'private' ||
      row.externalChatId !== row.externalUserId ||
      row.externalChatId !== binding.externalChatId
    ) {
      return refuse('not_private');
    }
    if (binding.user.disabledAt !== null) return refuse('account_locked');
    if (!binding.approvalButtons) return refuse('switched_off');

    let status: string;
    let reason: string | undefined;
    try {
      const answered = await this.attention.resolve({
        attentionItemId: button.attentionItemId,
        // A person, the one whose link this is: the press was theirs, in
        // their own private chat, on a button made for them alone.
        actor: { kind: 'human', userId: button.userId, agentLabel: null },
        // Said as what it is (issue #425): an approval takes the person's own
        // presence, and this press is one, checked above. Never a token.
        via: 'approval_button',
        request: { optionId: button.optionId },
        correlationId: input.correlationId,
        // An approved call is not waited for (issue #441): the press is
        // answered at once, and this notice is drawn again when it ends.
        channelUpdateRowId: input.updateRowId,
      });
      status = answered.attentionItem.status;
      reason = answered.attentionItem.resolution?.reason;
    } catch (error) {
      if (error instanceof AppError) return refuse(error.code);
      throw error;
    }

    // The other buttons for this item, the other option's included, answer
    // nothing any more; deleting them keeps the table to live buttons.
    await this.prisma.channelApprovalButton.deleteMany({
      where: { attentionItemId: button.attentionItemId },
    });
    const outcome = status === 'obsolete' && reason === 'subject_changed' ? 'stale' : 'answered';
    await recordChannelEvent(this.prisma, {
      channel: row.channel,
      kind: 'approval_answered',
      userId: button.userId,
      externalUserId: row.externalUserId,
      detail: outcome,
      now,
    });
    this.logger.info('Approval answered from a messenger button', {
      attentionItemId: button.attentionItemId,
      outcome,
    });
    return { outcome, attentionItemId: button.attentionItemId, optionId: button.optionId };
  }

  /**
   * Takes the button out of the table, or answers null when it is not there
   * or another press took it first. The delete is the claim: of two presses
   * of the same value, exactly one deletes a row.
   */
  private async claim(tokenHash: string): Promise<ClaimedButton | null> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.channelApprovalButton.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          bindingId: true,
          userId: true,
          attentionItemId: true,
          optionId: true,
          expiresAt: true,
        },
      });
      if (found === null) return null;
      const deleted = await tx.channelApprovalButton.deleteMany({ where: { id: found.id } });
      return deleted.count === 1 ? found : null;
    });
  }
}
