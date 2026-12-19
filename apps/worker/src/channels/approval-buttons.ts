import { randomBytes } from 'node:crypto';

import {
  CATALOGUED_ATTENTION_OPTIONS,
  type CataloguedAttentionOption,
  CHANNEL_APPROVAL_BUTTON_TTL_MS,
  CHANNEL_APPROVAL_CALLBACK_PREFIX,
} from '@exocortex/contracts';
import { hashChannelApprovalToken, type PrismaClient } from '@exocortex/database';
import { type Locale } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

import { type TelegramInlineKeyboard } from './telegram-api';

/**
 * The buttons under a Telegram notice about an approval (issue #211, ADR-137).
 *
 * Each button carries a fresh random value and nothing else: no item id, no
 * option, no account. Only the value's SHA-256 is stored, with what it stands
 * for, the person, their link and an expiry; a press is redeemed by the API,
 * which claims the row by deleting it and then checks everything again. A
 * send that is tried again replaces the buttons of its earlier try, so a
 * notice that never arrived leaves no live button behind.
 */

/** Telegram cuts a button's words; a label stays readable well below that. */
const LABEL_MAX_CHARS = 40;

function isCatalogued(id: string): id is CataloguedAttentionOption {
  return (CATALOGUED_ATTENTION_OPTIONS as readonly string[]).includes(id);
}

/** A button's words: the asker's label, or the reader's own for a catalogued option. */
export function approvalButtonLabel(
  option: { id: string; label: string | null },
  locale: Locale,
): string {
  if (option.label !== null && option.label.trim().length > 0) {
    return option.label.trim().slice(0, LABEL_MAX_CHARS);
  }
  if (isCatalogued(option.id)) {
    return serverTranslator(locale, 'attention')(`option.${option.id}`);
  }
  return option.id.slice(0, LABEL_MAX_CHARS);
}

/** A new button value: the prefix and 32 random bytes, 45 characters in all. */
export function newApprovalButtonValue(): string {
  return `${CHANNEL_APPROVAL_CALLBACK_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/**
 * Stores the buttons for one notice and answers the keyboard to send with it.
 * Two options side by side, more one per row, so a long label stays whole.
 */
export async function issueApprovalButtons(
  prisma: Pick<PrismaClient, 'channelApprovalButton' | '$transaction'>,
  input: {
    deliveryId: string;
    bindingId: string;
    userId: string;
    attentionItemId: string;
    options: readonly { id: string; label: string | null }[];
    locale: Locale;
    now: Date;
    /** Shorter than a day only where the environment says so; never longer. */
    ttlMs?: number | undefined;
  },
): Promise<TelegramInlineKeyboard> {
  const buttons = input.options.map((option) => ({
    option,
    value: newApprovalButtonValue(),
  }));
  const ttl = Math.min(
    input.ttlMs ?? CHANNEL_APPROVAL_BUTTON_TTL_MS,
    CHANNEL_APPROVAL_BUTTON_TTL_MS,
  );
  const expiresAt = new Date(input.now.getTime() + ttl);
  await prisma.$transaction(async (tx) => {
    await tx.channelApprovalButton.deleteMany({ where: { deliveryId: input.deliveryId } });
    await tx.channelApprovalButton.createMany({
      data: buttons.map(({ option, value }) => ({
        tokenHash: hashChannelApprovalToken(value),
        bindingId: input.bindingId,
        userId: input.userId,
        attentionItemId: input.attentionItemId,
        optionId: option.id,
        deliveryId: input.deliveryId,
        expiresAt,
        createdAt: input.now,
      })),
    });
  });
  const keys = buttons.map(({ option, value }) => ({
    text: approvalButtonLabel(option, input.locale),
    callbackData: value,
  }));
  return keys.length <= 2 ? [keys] : keys.map((key) => [key]);
}
