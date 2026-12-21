/**
 * A small reader for DER, the encoding of X.509 certificates and of the
 * Android key attestation extension (issue #438, ADR-140).
 *
 * Node's `X509Certificate` verifies signatures and names, but it does not
 * hand out an extension it does not know, and the attestation record is one
 * of those. This reads exactly as much DER as that needs: definite lengths,
 * tags of any number, and the handful of universal types the record uses.
 * No dependency, so no licence question (rule 14) and no advisory to track.
 *
 * Everything here refuses rather than guesses: an indefinite length, a length
 * past the end, a value that does not fill its parent exactly, or an integer
 * too large to be a count all throw `DerError`, which the verifier turns into
 * the refusal `format`.
 */

/** A value of the wrong shape: the input is not the DER it should be. */
export class DerError extends Error {}

export const DER_CLASS_UNIVERSAL = 0;
export const DER_CLASS_CONTEXT = 2;

export const DER_TAG_BOOLEAN = 1;
export const DER_TAG_INTEGER = 2;
export const DER_TAG_BIT_STRING = 3;
export const DER_TAG_OCTET_STRING = 4;
export const DER_TAG_NULL = 5;
export const DER_TAG_OID = 6;
export const DER_TAG_ENUMERATED = 10;
export const DER_TAG_SEQUENCE = 16;
export const DER_TAG_SET = 17;

/** One encoded value: its tag, and where its content lies in the input. */
export interface DerNode {
  readonly tagClass: number;
  readonly constructed: boolean;
  readonly tagNumber: number;
  /** The content octets, a view into the input. */
  readonly content: Uint8Array;
  /** The whole encoding, tag and length included, a view into the input. */
  readonly raw: Uint8Array;
}

/** No sane certificate nests deeper than this; a deeper input is refused. */
const MAX_TAG_NUMBER = 1 << 24;

/** Reads the value starting at `offset`; answers it and where the next one starts. */
export function readDerAt(bytes: Uint8Array, offset: number): { node: DerNode; next: number } {
  let position = offset;
  const first = byteAt(bytes, position);
  position += 1;
  const tagClass = first >> 6;
  const constructed = (first & 0x20) !== 0;
  let tagNumber = first & 0x1f;
  if (tagNumber === 0x1f) {
    // High tag number form (X.690 §8.1.2.4): base 128, high bit continues.
    tagNumber = 0;
    for (;;) {
      const part = byteAt(bytes, position);
      position += 1;
      tagNumber = tagNumber * 128 + (part & 0x7f);
      if (tagNumber > MAX_TAG_NUMBER) throw new DerError('Tag number too large');
      if ((part & 0x80) === 0) break;
    }
  }
  const lengthByte = byteAt(bytes, position);
  position += 1;
  let length: number;
  if (lengthByte < 0x80) {
    length = lengthByte;
  } else {
    const count = lengthByte & 0x7f;
    // 0x80 is the indefinite form, which DER never uses.
    if (count === 0 || count > 4) throw new DerError('Unsupported length form');
    length = 0;
    for (let index = 0; index < count; index += 1) {
      length = length * 256 + byteAt(bytes, position);
      position += 1;
    }
  }
  const end = position + length;
  if (end > bytes.length) throw new DerError('Value runs past the end of its input');
  return {
    node: {
      tagClass,
      constructed,
      tagNumber,
      content: bytes.subarray(position, end),
      raw: bytes.subarray(offset, end),
    },
    next: end,
  };
}

/** Reads exactly one value that fills `bytes`. */
export function readDer(bytes: Uint8Array): DerNode {
  const { node, next } = readDerAt(bytes, 0);
  if (next !== bytes.length) throw new DerError('Trailing bytes after the value');
  return node;
}

/** The values inside a constructed one, in order; they must fill it exactly. */
export function derChildren(node: DerNode): DerNode[] {
  if (!node.constructed) throw new DerError('Not a constructed value');
  const children: DerNode[] = [];
  let offset = 0;
  while (offset < node.content.length) {
    const { node: child, next } = readDerAt(node.content, offset);
    children.push(child);
    offset = next;
  }
  return children;
}

/** Asserts a universal tag and answers the node. */
export function expectUniversal(node: DerNode | undefined, tagNumber: number): DerNode {
  if (node?.tagClass !== DER_CLASS_UNIVERSAL || node.tagNumber !== tagNumber) {
    throw new DerError(`Expected universal tag ${tagNumber}`);
  }
  return node;
}

/** A non-negative INTEGER or ENUMERATED small enough to be a count or a code. */
export function derSmallInteger(node: DerNode): number {
  if (
    node.tagClass !== DER_CLASS_UNIVERSAL ||
    (node.tagNumber !== DER_TAG_INTEGER && node.tagNumber !== DER_TAG_ENUMERATED)
  ) {
    throw new DerError('Expected an integer');
  }
  const { content } = node;
  if (content.length === 0) throw new DerError('Empty integer');
  if ((byteAt(content, 0) & 0x80) !== 0) throw new DerError('Negative integer');
  let value = 0;
  for (const byte of content) {
    value = value * 256 + byte;
    if (value > Number.MAX_SAFE_INTEGER) throw new DerError('Integer too large');
  }
  return value;
}

/** A BOOLEAN. */
export function derBoolean(node: DerNode): boolean {
  expectUniversal(node, DER_TAG_BOOLEAN);
  if (node.content.length !== 1) throw new DerError('Malformed boolean');
  return byteAt(node.content, 0) !== 0;
}

/** The bytes of an OCTET STRING. */
export function derOctets(node: DerNode): Uint8Array {
  return expectUniversal(node, DER_TAG_OCTET_STRING).content;
}

/** Whether two byte sequences are the same. Not constant-time: for public values only. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function byteAt(bytes: Uint8Array, position: number): number {
  const value = bytes[position];
  if (value === undefined) throw new DerError('Unexpected end of input');
  return value;
}
