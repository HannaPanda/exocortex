import { Readable } from 'node:stream';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';

/**
 * A ZIP reader that never holds the archive (issue #390, ADR-115).
 *
 * A Notion export runs to tens of gigabytes and the host's disk is small, so
 * the archive is read where it lies, in the object storage, by byte ranges:
 * the end record, the central directory, and then one entry at a time. The
 * reader keeps the directory (a few megabytes for sixty thousand files) and
 * the one entry it was asked for, nothing else.
 *
 * ZIP64 is read, because an export above 4 GiB or 65 535 files needs it.
 * Encryption, spanning and compression methods other than stored and deflate
 * are refused per entry.
 */

/** Where the bytes come from: the storage, or a buffer in a test. */
export interface ZipSource {
  readonly size: number;
  read(start: number, length: number): Promise<Buffer>;
}

export interface ZipEntry {
  /** The path inside the archive, `/`-separated; a directory ends with `/`. */
  name: string;
  isDirectory: boolean;
  /** 0 stored, 8 deflate; anything else is refused when read. */
  method: number;
  encrypted: boolean;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export type ZipErrorCode =
  'not_a_zip' | 'directory_too_large' | 'corrupt' | 'unsupported_compression' | 'too_large';

export class ZipError extends Error {
  constructor(
    readonly code: ZipErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ZipError';
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
const LOCAL_HEADER_SIZE = 30;
/** Extra bytes read beyond the local header's name, so most entries take one request. */
const LOCAL_EXTRA_SLACK = 256;

function u64(buffer: Buffer, offset: number): number {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipError('corrupt', 'A 64-bit field is larger than this reader can address');
  }
  return Number(value);
}

interface DirectoryLocation {
  entryCount: number;
  directorySize: number;
  directoryOffset: number;
}

/** Finds the end record (and the ZIP64 one behind it, when the values overflow). */
async function locateDirectory(source: ZipSource): Promise<DirectoryLocation> {
  if (source.size < EOCD_MIN) throw new ZipError('not_a_zip', 'The file is too small for a ZIP');
  const tailLength = Math.min(source.size, EOCD_MIN + MAX_COMMENT);
  const tail = await source.read(source.size - tailLength, tailLength);

  let eocd = -1;
  for (let index = tail.length - EOCD_MIN; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('not_a_zip', 'No end of central directory record');

  const location = {
    entryCount: tail.readUInt16LE(eocd + 10),
    directorySize: tail.readUInt32LE(eocd + 12),
    directoryOffset: tail.readUInt32LE(eocd + 16),
  };
  const overflows =
    location.entryCount === 0xffff ||
    location.directorySize === 0xffffffff ||
    location.directoryOffset === 0xffffffff;
  if (!overflows) return location;

  const locatorAt = eocd - 20;
  if (locatorAt < 0 || tail.readUInt32LE(locatorAt) !== ZIP64_LOCATOR_SIGNATURE) {
    throw new ZipError('corrupt', 'A ZIP64 archive without its locator');
  }
  const record = await source.read(u64(tail, locatorAt + 8), 56);
  if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
    throw new ZipError('corrupt', 'The ZIP64 end record is missing');
  }
  return {
    entryCount: u64(record, 32),
    directorySize: u64(record, 40),
    directoryOffset: u64(record, 48),
  };
}

/** Reads the central directory; the archive itself stays where it is. */
export async function readZipDirectory(
  source: ZipSource,
  options: { maxDirectoryBytes: number },
): Promise<ZipEntry[]> {
  const { entryCount, directorySize, directoryOffset } = await locateDirectory(source);
  if (directorySize > options.maxDirectoryBytes) {
    throw new ZipError('directory_too_large', 'The central directory is too large to hold');
  }
  if (directoryOffset + directorySize > source.size) {
    throw new ZipError('corrupt', 'The central directory lies outside the file');
  }

  const directory = await source.read(directoryOffset, directorySize);
  const entries: ZipEntry[] = [];
  let cursor = 0;
  for (let index = 0; index < entryCount; index += 1) {
    const { entry, next } = readCentralRecord(directory, cursor);
    entries.push(entry);
    cursor = next;
  }
  return entries;
}

/** One record of the central directory, and where the next one starts. */
function readCentralRecord(directory: Buffer, cursor: number): { entry: ZipEntry; next: number } {
  if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
    throw new ZipError('corrupt', 'A central directory record is broken');
  }
  const flags = directory.readUInt16LE(cursor + 8);
  const nameLength = directory.readUInt16LE(cursor + 28);
  const extraLength = directory.readUInt16LE(cursor + 30);
  const commentLength = directory.readUInt16LE(cursor + 32);
  const nameStart = cursor + 46;
  const extraStart = nameStart + nameLength;
  const next = extraStart + extraLength + commentLength;
  if (next > directory.length) throw new ZipError('corrupt', 'A record runs past the directory');

  const nameBytes = directory.subarray(nameStart, extraStart);
  // Bit 11 says UTF-8. Notion sets it; an archive repacked by an old tool
  // may not, and its names are then read as Latin-1 rather than garbled.
  const name = (flags & 0x0800) !== 0 ? nameBytes.toString('utf8') : decodeLegacyName(nameBytes);
  const sizes = readZip64Extra(directory, extraStart, extraStart + extraLength, {
    uncompressedSize: directory.readUInt32LE(cursor + 24),
    compressedSize: directory.readUInt32LE(cursor + 20),
    localHeaderOffset: directory.readUInt32LE(cursor + 42),
  });
  return {
    entry: {
      name,
      isDirectory: name.endsWith('/'),
      method: directory.readUInt16LE(cursor + 10),
      encrypted: (flags & 0x0001) !== 0,
      crc32: directory.readUInt32LE(cursor + 16),
      ...sizes,
    },
    next,
  };
}

interface EntrySizes {
  uncompressedSize: number;
  compressedSize: number;
  localHeaderOffset: number;
}

/**
 * The ZIP64 extra field carries, in this order, whichever of the three values
 * did not fit into 32 bits.
 */
function readZip64Extra(
  directory: Buffer,
  start: number,
  end: number,
  sizes: EntrySizes,
): EntrySizes {
  const result = { ...sizes };
  let extra = start;
  while (extra + 4 <= end) {
    const id = directory.readUInt16LE(extra);
    const size = directory.readUInt16LE(extra + 2);
    if (id === 0x0001) {
      let field = extra + 4;
      for (const key of ['uncompressedSize', 'compressedSize', 'localHeaderOffset'] as const) {
        if (result[key] !== 0xffffffff) continue;
        result[key] = u64(directory, field);
        field += 8;
      }
    }
    extra += 4 + size;
  }
  return result;
}

function decodeLegacyName(bytes: Buffer): string {
  const utf8 = bytes.toString('utf8');
  return utf8.includes('�') ? bytes.toString('latin1') : utf8;
}

/**
 * The uncompressed bytes of one entry. `maxBytes` bounds what is held: an
 * entry that declares more, or inflates to more, is refused with `too_large`.
 */
export async function readZipEntry(
  source: ZipSource,
  entry: ZipEntry,
  options: { maxBytes: number },
): Promise<Buffer> {
  if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
    throw new ZipError('unsupported_compression', `Compression method ${String(entry.method)}`);
  }
  if (entry.uncompressedSize > options.maxBytes) {
    throw new ZipError('too_large', 'The entry is larger than the limit');
  }
  const guess = LOCAL_HEADER_SIZE + Buffer.byteLength(entry.name) + LOCAL_EXTRA_SLACK;
  let chunk = await source.read(entry.localHeaderOffset, guess + entry.compressedSize);
  if (chunk.length < LOCAL_HEADER_SIZE || chunk.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new ZipError('corrupt', 'The local header is missing');
  }
  const dataStart = LOCAL_HEADER_SIZE + chunk.readUInt16LE(26) + chunk.readUInt16LE(28);
  if (dataStart + entry.compressedSize > chunk.length) {
    // A local extra field longer than the slack: read the data on its own.
    chunk = await source.read(entry.localHeaderOffset + dataStart, entry.compressedSize);
  } else {
    chunk = chunk.subarray(dataStart, dataStart + entry.compressedSize);
  }
  if (chunk.length < entry.compressedSize) throw new ZipError('corrupt', 'The entry is cut short');

  let data: Buffer;
  if (entry.method === 0) {
    data = chunk;
  } else {
    try {
      data = inflateRawSync(chunk, { maxOutputLength: Math.max(1, options.maxBytes) });
    } catch (error) {
      if (error instanceof RangeError)
        throw new ZipError('too_large', 'The entry inflates too far');
      throw new ZipError('corrupt', 'The entry does not inflate');
    }
  }
  if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc32) {
    throw new ZipError('corrupt', 'The entry does not match its checksum');
  }
  return data;
}

/** A `ZipSource` over a buffer, for tests and for an archive inside an archive. */
export function bufferZipSource(buffer: Buffer): ZipSource {
  return {
    size: buffer.length,
    read: (start, length) => Promise.resolve(buffer.subarray(start, start + length)),
  };
}

/** Where an entry's compressed bytes start: behind its local header. */
export async function entryDataStart(source: ZipSource, entry: ZipEntry): Promise<number> {
  const header = await source.read(entry.localHeaderOffset, LOCAL_HEADER_SIZE);
  if (header.length < LOCAL_HEADER_SIZE || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new ZipError('corrupt', 'The local header is missing');
  }
  return (
    entry.localHeaderOffset + LOCAL_HEADER_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28)
  );
}

/**
 * The uncompressed bytes of one entry as a stream of chunks, for a file too
 * large to hold (issue #390, stage 3): the compressed bytes are read by
 * ranges of `rangeBytes`, inflated as they arrive, and checked against the
 * entry's size and checksum at the end. What is held at any moment is one
 * range and what the inflater has not handed on yet.
 */
export async function* streamZipEntry(
  source: ZipSource,
  entry: ZipEntry,
  options: { rangeBytes: number },
): AsyncGenerator<Buffer> {
  if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
    throw new ZipError('unsupported_compression', `Compression method ${String(entry.method)}`);
  }
  const start = await entryDataStart(source, entry);
  if (start + entry.compressedSize > source.size) {
    throw new ZipError('corrupt', 'The entry runs past the archive');
  }
  async function* compressed(): AsyncGenerator<Buffer> {
    for (let offset = 0; offset < entry.compressedSize; offset += options.rangeBytes) {
      const length = Math.min(options.rangeBytes, entry.compressedSize - offset);
      const chunk = await source.read(start + offset, length);
      if (chunk.length < length) throw new ZipError('corrupt', 'The entry is cut short');
      yield chunk;
    }
  }
  const chunks: AsyncIterable<Buffer> =
    entry.method === 0 ? compressed() : Readable.from(compressed()).pipe(createInflateRaw());

  let checksum = 0;
  let size = 0;
  try {
    for await (const chunk of chunks) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > entry.uncompressedSize) {
        throw new ZipError('corrupt', 'The entry inflates beyond its size');
      }
      checksum = crc32(buffer, checksum);
      yield buffer;
    }
  } catch (error) {
    // zlib's own errors carry a `Z_…` code; a failed range read is the storage's and passes on.
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code.startsWith('Z_')) throw new ZipError('corrupt', 'The entry does not inflate');
    throw error;
  }
  if (size !== entry.uncompressedSize || checksum !== entry.crc32) {
    throw new ZipError('corrupt', 'The entry does not match its checksum');
  }
}
