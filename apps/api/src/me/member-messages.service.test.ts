import { describe, expect, it } from 'vitest';

import {
  MEMBER_MESSAGE_BODY_MAX,
  MEMBER_MESSAGE_LIMITS,
  MEMBER_MESSAGE_TITLE_MAX,
  sendMemberMessageRequestSchema,
} from '@exocortex/contracts';

import { memberMessageLimitExceeded } from './member-messages.service';

/** The limits of issue #394, without a database. */
describe('member message limits', () => {
  const under = { pair: 0, fromSender: 0, toRecipient: 0 };

  it('lets a message through below every limit', () => {
    expect(memberMessageLimitExceeded(under)).toBeNull();
    expect(
      memberMessageLimitExceeded({
        pair: MEMBER_MESSAGE_LIMITS.perPairPerHour - 1,
        fromSender: MEMBER_MESSAGE_LIMITS.perSenderPerHour - 1,
        toRecipient: MEMBER_MESSAGE_LIMITS.perRecipientPerHour - 1,
      }),
    ).toBeNull();
  });

  it('names the limit a message would cross', () => {
    expect(
      memberMessageLimitExceeded({ ...under, pair: MEMBER_MESSAGE_LIMITS.perPairPerHour }),
    ).toBe('perPairPerHour');
    expect(
      memberMessageLimitExceeded({ ...under, fromSender: MEMBER_MESSAGE_LIMITS.perSenderPerHour }),
    ).toBe('perSenderPerHour');
    expect(
      memberMessageLimitExceeded({
        ...under,
        toRecipient: MEMBER_MESSAGE_LIMITS.perRecipientPerHour,
      }),
    ).toBe('perRecipientPerHour');
  });
});

describe('member message length', () => {
  const valid = { recipientId: 'user-123456789', title: 'Hallo', body: 'Kurz.' };

  it('takes a title and a body up to their limits', () => {
    expect(
      sendMemberMessageRequestSchema.safeParse({
        ...valid,
        title: 'a'.repeat(MEMBER_MESSAGE_TITLE_MAX),
        body: 'b'.repeat(MEMBER_MESSAGE_BODY_MAX),
      }).success,
    ).toBe(true);
  });

  it('refuses one character more, and an empty message', () => {
    expect(
      sendMemberMessageRequestSchema.safeParse({
        ...valid,
        title: 'a'.repeat(MEMBER_MESSAGE_TITLE_MAX + 1),
      }).success,
    ).toBe(false);
    expect(
      sendMemberMessageRequestSchema.safeParse({
        ...valid,
        body: 'b'.repeat(MEMBER_MESSAGE_BODY_MAX + 1),
      }).success,
    ).toBe(false);
    expect(sendMemberMessageRequestSchema.safeParse({ ...valid, body: '   ' }).success).toBe(false);
  });
});
