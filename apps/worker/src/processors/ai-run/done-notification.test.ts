import { describe, expect, it } from 'vitest';

import { type DoneRun, shouldAnnounceRunEnd } from './done-notification';

const NOW = new Date('2026-12-02T12:00:30Z');
const RUN: DoneRun = {
  id: 'run1',
  kind: 'CHAT',
  createdAt: new Date('2026-12-02T12:00:00Z'),
  createdById: 'user1',
  conversationId: 'conv1',
  workItemId: null,
  evalAttemptId: null,
};

describe('the push for a finished chat answer (issue #320)', () => {
  it('announces a chat run that ended by itself after a long wait', () => {
    expect(shouldAnnounceRunEnd(RUN, 'COMPLETED', NOW)).toBe(true);
    expect(shouldAnnounceRunEnd(RUN, 'FAILED', NOW)).toBe(true);
    expect(shouldAnnounceRunEnd(RUN, 'TIMED_OUT', NOW)).toBe(true);
  });

  it('leaves out cancellations, short waits and runs nobody waits for in a chat', () => {
    expect(shouldAnnounceRunEnd(RUN, 'CANCELLED', NOW)).toBe(false);
    expect(shouldAnnounceRunEnd(RUN, 'COMPLETED', new Date('2026-12-02T12:00:10Z'))).toBe(false);
    expect(shouldAnnounceRunEnd({ ...RUN, conversationId: null }, 'COMPLETED', NOW)).toBe(false);
    expect(shouldAnnounceRunEnd({ ...RUN, workItemId: 'w1' }, 'COMPLETED', NOW)).toBe(false);
    expect(shouldAnnounceRunEnd({ ...RUN, evalAttemptId: 'e1' }, 'COMPLETED', NOW)).toBe(false);
    expect(shouldAnnounceRunEnd({ ...RUN, kind: 'IMAGE' }, 'COMPLETED', NOW)).toBe(false);
  });
});
