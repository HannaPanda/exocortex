import { describe, expect, it } from 'vitest';

import { adminNoticeWords } from './admin-notice';

describe('adminNoticeWords (issue #385)', () => {
  it('names the count and the estimated cost, never more', () => {
    const words = adminNoticeWords(
      { message: 'ops.fallbackDigest', model: null, count: 13, costMicroUsd: 420_000 },
      'de',
    );
    expect(words.title).toBe('Abo-Antworten über OpenRouter');
    expect(words.body).toContain('13 Antworten');
    expect(words.body).toContain('0,42');
  });

  it('leaves the cost out when OpenRouter did not say', () => {
    const words = adminNoticeWords(
      { message: 'ops.fallbackDigest', model: null, count: 1, costMicroUsd: null },
      'de',
    );
    expect(words.body).not.toContain('geschätzt');
  });

  it('names the model', () => {
    const words = adminNoticeWords(
      { message: 'ops.modelUnavailable', model: 'vendor/model', count: 0, costMicroUsd: null },
      'en',
    );
    expect(words.body).toContain('vendor/model');
  });
});
