import { describe, expect, it } from 'vitest';

import { resolveByteRange } from './byte-range';

describe('resolveByteRange', () => {
  it('answers with the whole file when nothing is asked', () => {
    expect(resolveByteRange(undefined, 100)).toEqual({ kind: 'whole' });
  });

  it('reads an open, a closed and a suffix range', () => {
    expect(resolveByteRange('bytes=0-', 100)).toEqual({
      kind: 'partial',
      range: { start: 0, end: 99 },
    });
    expect(resolveByteRange('bytes=10-19', 100)).toEqual({
      kind: 'partial',
      range: { start: 10, end: 19 },
    });
    expect(resolveByteRange('bytes=-30', 100)).toEqual({
      kind: 'partial',
      range: { start: 70, end: 99 },
    });
  });

  it('clamps a range that runs past the end, and a suffix longer than the file', () => {
    expect(resolveByteRange('bytes=90-500', 100)).toEqual({
      kind: 'partial',
      range: { start: 90, end: 99 },
    });
    expect(resolveByteRange('bytes=-500', 100)).toEqual({
      kind: 'partial',
      range: { start: 0, end: 99 },
    });
  });

  it('refuses a range that starts past the end', () => {
    expect(resolveByteRange('bytes=100-', 100)).toEqual({ kind: 'unsatisfiable' });
    expect(resolveByteRange('bytes=-0', 100)).toEqual({ kind: 'unsatisfiable' });
    expect(resolveByteRange('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
  });

  it('ignores what it does not read, and answers with the whole file', () => {
    for (const header of [
      'items=0-5',
      'bytes=0-5,10-15',
      'bytes=abc',
      'bytes=-',
      'bytes=5-2',
      'bytes=99999999999999999999-',
    ]) {
      expect(resolveByteRange(header, 100)).toEqual({ kind: 'whole' });
    }
  });

  it('ignores a range behind an If-Range, because no answer carries a validator', () => {
    expect(resolveByteRange('bytes=0-5', 100, '"etag"')).toEqual({ kind: 'whole' });
  });

  it('serves the far end of a file above 4 GiB', () => {
    const size = 5 * 1024 ** 3;
    expect(resolveByteRange(`bytes=${String(size - 10)}-`, size)).toEqual({
      kind: 'partial',
      range: { start: size - 10, end: size - 1 },
    });
  });
});
