import { describe, expect, it } from 'vitest';

import {
  LARGE_UPLOAD_MAX_PARTS,
  LARGE_UPLOAD_MIN_PART_BYTES,
  largeUploadPartSize,
} from './large-uploads';

const MIB = 1_024 * 1_024;

describe('largeUploadPartSize', () => {
  it('cuts an ordinary large file into the smallest parts the storage takes', () => {
    expect(largeUploadPartSize(30 * MIB)).toBe(LARGE_UPLOAD_MIN_PART_BYTES);
    expect(largeUploadPartSize(10 * 1_024 * MIB)).toBe(LARGE_UPLOAD_MIN_PART_BYTES);
  });

  it('grows the parts in whole MiB so no file needs more parts than allowed', () => {
    for (const size of [200 * 1_024 * MIB, 100 * 1_024 * MIB + 17, 1_024 * 1_024 * MIB]) {
      const part = largeUploadPartSize(size);
      expect(part % MIB).toBe(0);
      expect(Math.ceil(size / part)).toBeLessThanOrEqual(LARGE_UPLOAD_MAX_PARTS);
    }
  });
});
