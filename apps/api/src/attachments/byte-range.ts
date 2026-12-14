import { type ObjectByteRange } from '@exocortex/storage';

/**
 * What a `Range` header asks of a file of `size` bytes (issue #272, ADR-126).
 *
 * A video player asks for the part it is about to play and, after a seek, for
 * the part after the new position; without an answer to that it can only play
 * from the start, and an MP4 whose index sits at the end cannot start at all
 * before the whole file arrived.
 *
 * - `whole`: no header, or one this server chooses to ignore: another unit,
 *   a syntax it does not read, several ranges at once, or an `If-Range`
 *   (no file response carries a validator, so no `If-Range` can match one).
 *   RFC 9110 allows ignoring any of these and answering with the whole file.
 * - `partial`: one satisfiable range, clamped to the file, inclusive.
 * - `unsatisfiable`: one range that starts past the end (416).
 */
export type ByteRangeAnswer =
  { kind: 'whole' } | { kind: 'partial'; range: ObjectByteRange } | { kind: 'unsatisfiable' };

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

export function resolveByteRange(
  header: string | undefined,
  size: number,
  ifRange?: string,
): ByteRangeAnswer {
  if (header === undefined || ifRange !== undefined) return { kind: 'whole' };
  const match = SINGLE_RANGE.exec(header.trim().replace(/^bytes\s*=\s*/i, 'bytes='));
  if (match === null) return { kind: 'whole' };
  const [, first = '', last = ''] = match;

  if (first.length === 0) {
    // `bytes=-n`: the last n bytes.
    if (last.length === 0) return { kind: 'whole' };
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix)) return { kind: 'whole' };
    if (suffix === 0 || size === 0) return { kind: 'unsatisfiable' };
    return { kind: 'partial', range: { start: Math.max(0, size - suffix), end: size - 1 } };
  }

  const start = Number(first);
  if (!Number.isSafeInteger(start)) return { kind: 'whole' };
  const requestedEnd = last.length === 0 ? Number.POSITIVE_INFINITY : Number(last);
  if (last.length > 0 && !Number.isSafeInteger(requestedEnd)) return { kind: 'whole' };
  // `bytes=5-2` is not a range at all, and an invalid one is ignored.
  if (requestedEnd < start) return { kind: 'whole' };
  if (start >= size) return { kind: 'unsatisfiable' };
  return { kind: 'partial', range: { start, end: Math.min(requestedEnd, size - 1) } };
}
