import { describe, expect, it } from 'vitest';

import { EXTRACTION_FRONT_SLOTS, extractionPriority } from './extraction-priority';

describe('extractionPriority', () => {
  it('sends a person’s first few files to the front of the queue', () => {
    for (let waiting = 0; waiting < EXTRACTION_FRONT_SLOTS; waiting += 1) {
      expect(extractionPriority(waiting)).toBeUndefined();
    }
  });

  it('ranks the rest of a batch by the uploader’s own backlog', () => {
    expect(extractionPriority(EXTRACTION_FRONT_SLOTS)).toBe(EXTRACTION_FRONT_SLOTS);
    expect(extractionPriority(1000)).toBe(1000);
    // A second importer's tenth file outranks the first importer's thousandth.
    expect(extractionPriority(10)).toBeLessThan(extractionPriority(1000) ?? 0);
  });

  it('stays inside the range BullMQ accepts', () => {
    expect(extractionPriority(10_000_000)).toBe(2_097_152);
  });
});
