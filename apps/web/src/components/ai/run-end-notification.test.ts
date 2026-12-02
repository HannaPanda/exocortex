import { describe, expect, it } from 'vitest';

import { runEndTag, shouldAnnounceRunEnd } from './run-end-notification';

const LONG = { startedAtMs: 0, endedAtMs: 25_000 };
const BASE = { ...LONG, hidden: true, enabled: true, access: 'granted' as const };

describe('the notification for a finished chat answer (issue #320)', () => {
  it('announces a long answer that ended while the tab was out of sight', () => {
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'completed' })).toBe(true);
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'failed' })).toBe(true);
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'timed_out' })).toBe(true);
  });

  it('stays quiet for somebody who is looking, a short wait or a cancellation', () => {
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'completed', hidden: false })).toBe(false);
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'completed', endedAtMs: 19_999 })).toBe(false);
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'cancelled' })).toBe(false);
  });

  it('needs both the wish and the browser permission', () => {
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'completed', enabled: false })).toBe(false);
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'completed', access: 'default' })).toBe(false);
    expect(shouldAnnounceRunEnd({ ...BASE, status: 'completed', access: 'unsupported' })).toBe(
      false,
    );
  });

  it('tags by conversation, like the push for the same run', () => {
    expect(runEndTag('conv1', 'run1')).toBe('ai-run:conv1');
    expect(runEndTag(null, 'run1')).toBe('ai-run:run1');
  });
});
