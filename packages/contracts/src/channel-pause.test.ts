import { describe, expect, it } from 'vitest';

import {
  CHANNEL_NEW_CONVERSATION_AFTER_DEFAULT_MINUTES,
  CHANNEL_NEW_CONVERSATION_AFTER_MAX_MINUTES,
  isPastChannelPause,
  updateTelegramChannelRequestSchema,
} from './channels';

/** The pause after which a Telegram message starts a new conversation (issue #426). */

const lastMessageAt = new Date('2026-12-20T08:00:00.000Z');
const after = (ms: number) => new Date(lastMessageAt.getTime() + ms);
const HOUR = 60 * 60 * 1000;

describe('isPastChannelPause', () => {
  it('is two hours by default, and reaching the limit exactly is past it', () => {
    expect(CHANNEL_NEW_CONVERSATION_AFTER_DEFAULT_MINUTES).toBe(120);
    const afterMinutes = CHANNEL_NEW_CONVERSATION_AFTER_DEFAULT_MINUTES;
    expect(
      isPastChannelPause({ afterMinutes, lastMessageAt, receivedAt: after(2 * HOUR - 1) }),
    ).toBe(false);
    expect(isPastChannelPause({ afterMinutes, lastMessageAt, receivedAt: after(2 * HOUR) })).toBe(
      true,
    );
  });

  it('never passes with 0, however long the silence', () => {
    expect(
      isPastChannelPause({ afterMinutes: 0, lastMessageAt, receivedAt: after(365 * 24 * HOUR) }),
    ).toBe(false);
  });

  it('does not pass for a message older than the conversation’s newest one', () => {
    expect(isPastChannelPause({ afterMinutes: 1, lastMessageAt, receivedAt: after(-HOUR) })).toBe(
      false,
    );
  });
});

describe('updateTelegramChannelRequestSchema', () => {
  it('takes either field alone, and refuses a request naming none', () => {
    expect(updateTelegramChannelRequestSchema.safeParse({ workspaceId: null }).success).toBe(true);
    expect(
      updateTelegramChannelRequestSchema.safeParse({ newConversationAfterMinutes: 90 }).success,
    ).toBe(true);
    expect(updateTelegramChannelRequestSchema.safeParse({}).success).toBe(false);
  });

  it('bounds the pause to whole minutes between 0 and a week', () => {
    const parse = (minutes: number) =>
      updateTelegramChannelRequestSchema.safeParse({ newConversationAfterMinutes: minutes })
        .success;
    expect(parse(0)).toBe(true);
    expect(parse(CHANNEL_NEW_CONVERSATION_AFTER_MAX_MINUTES)).toBe(true);
    expect(parse(CHANNEL_NEW_CONVERSATION_AFTER_MAX_MINUTES + 1)).toBe(false);
    expect(parse(-1)).toBe(false);
    expect(parse(1.5)).toBe(false);
  });
});
