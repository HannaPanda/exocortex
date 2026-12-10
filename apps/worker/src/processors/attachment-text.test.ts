import { describe, expect, it } from 'vitest';

import { EXTRACTION_WAIT_MAX_MS, nextExtractionRetry } from './attachment-text';

const MINUTE = 60 * 1000;
const since = new Date('2026-12-09T08:00:00.000Z');
const after = (ms: number) => new Date(since.getTime() + ms);

describe('nextExtractionRetry (issue #384)', () => {
  it('tries again after two minutes at first', () => {
    expect(nextExtractionRetry(since, since)).toEqual(after(2 * MINUTE));
  });

  it('lets the gap grow with the wait, up to two hours', () => {
    expect(nextExtractionRetry(since, after(8 * MINUTE))).toEqual(after(16 * MINUTE));
    expect(nextExtractionRetry(since, after(5 * 60 * MINUTE))).toEqual(after(7 * 60 * MINUTE));
  });

  it('puts the last attempt on the 24th hour and gives up after it', () => {
    expect(nextExtractionRetry(since, after(23 * 60 * MINUTE))).toEqual(
      after(EXTRACTION_WAIT_MAX_MS),
    );
    expect(nextExtractionRetry(since, after(EXTRACTION_WAIT_MAX_MS))).toBeNull();
  });

  it('reaches the 24 hours in a bounded number of attempts', () => {
    let now = since;
    let attempts = 0;
    for (;;) {
      const next = nextExtractionRetry(since, now);
      if (next === null) break;
      now = next;
      attempts += 1;
    }
    expect(attempts).toBeGreaterThan(10);
    expect(attempts).toBeLessThan(25);
  });
});
