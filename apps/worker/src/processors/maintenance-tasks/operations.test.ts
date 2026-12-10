import { describe, expect, it } from 'vitest';

import { digestNotices, modelsToTell } from './operations';

describe('modelsToTell (issue #385)', () => {
  it('tells each refused model once a day', () => {
    expect(modelsToTell(['b', 'a', 'b'], [])).toEqual(['a', 'b']);
    expect(modelsToTell(['a', 'b'], ['a'])).toEqual(['b']);
    expect(modelsToTell([], ['a'])).toEqual([]);
  });
});

describe('digestNotices (issue #385)', () => {
  it('says nothing about a quiet day', () => {
    expect(digestNotices({ fallbacks: 0, fallbackCostMicroUsd: null, memoryFailures: 0 })).toEqual(
      [],
    );
  });

  it('counts fallbacks with their cost and failed memory jobs as separate occasions', () => {
    const notices = digestNotices({
      fallbacks: 13,
      fallbackCostMicroUsd: 420_000,
      memoryFailures: 2,
    });
    expect(notices.map((notice) => [notice.kind, notice.count, notice.costMicroUsd])).toEqual([
      ['SUBSCRIPTION_FALLBACK', 13, 420_000],
      ['MEMORY_JOB', 2, null],
    ]);
  });
});
