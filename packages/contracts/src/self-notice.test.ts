import { describe, expect, it } from 'vitest';

import {
  deriveSelfNoticeState,
  selfNoticeErrorCode,
  selfNoticeStatusResponseSchema,
} from './self-notice';

/** Whether a message to oneself arrived, as a whole (issue #211). */
describe('deriveSelfNoticeState', () => {
  const sent = { status: 'sent' as const, error: null };
  const pending = { status: 'pending' as const, error: null };
  const failed = { status: 'failed' as const, error: 'push_failed' };
  const dropped = { status: 'dropped' as const, error: 'not_linked' };

  it('is sent as soon as one target has it, whatever the others do', () => {
    expect(deriveSelfNoticeState([failed, sent, pending])).toEqual({
      status: 'sent',
      settled: false,
      error: null,
      counts: { pending: 1, sent: 1, failed: 1, dropped: 0 },
    });
    expect(deriveSelfNoticeState([sent, dropped])).toMatchObject({
      status: 'sent',
      settled: true,
    });
  });

  it('stays pending while nothing arrived and something may still', () => {
    expect(deriveSelfNoticeState([pending, failed])).toMatchObject({
      status: 'pending',
      settled: false,
      error: null,
    });
  });

  it('fails when nothing arrived and nothing is on its way, naming the first reason', () => {
    expect(deriveSelfNoticeState([dropped, failed])).toMatchObject({
      status: 'failed',
      settled: true,
      error: 'not_linked',
    });
    expect(deriveSelfNoticeState([{ status: 'failed', error: null }])).toMatchObject({
      error: 'undelivered',
    });
  });

  it('fails with no_channel when nobody listened at all', () => {
    expect(deriveSelfNoticeState([])).toEqual({
      status: 'failed',
      settled: true,
      error: 'no_channel',
      counts: { pending: 0, sent: 0, failed: 0, dropped: 0 },
    });
  });
});

describe('selfNoticeErrorCode', () => {
  it('passes a code on and replaces anything else', () => {
    expect(selfNoticeErrorCode(null)).toBeNull();
    expect(selfNoticeErrorCode('')).toBeNull();
    expect(selfNoticeErrorCode('telegram_403')).toBe('telegram_403');
    expect(selfNoticeErrorCode('Push service answered 500: <html>')).toBe('error');
  });

  it('is what the answer schema accepts', () => {
    const answer = {
      id: 'notice-12345',
      sentAt: '2026-12-18T20:00:00.000Z',
      status: 'failed',
      settled: true,
      error: selfNoticeErrorCode('Some sentence.'),
      counts: { pending: 0, sent: 0, failed: 1, dropped: 0 },
      targets: [],
    };
    expect(selfNoticeStatusResponseSchema.safeParse(answer).success).toBe(true);
  });
});
