import { crc32, deflateRawSync } from 'node:zlib';

/**
 * A ZIP writer for the personal data export (issue #150, ADR-128).
 *
 * The same few headers as the project archive's writer in the API
 * (`apps/api/src/projects/zip.ts`), which this process cannot import: what is
 * written is a list of JSON and Markdown files whose names the caller built
 * itself, so there is no case a library exists for here. No encryption, no
 * ZIP64: an archive that would need it is refused before it is written
 * (`ZipTooLargeError`), because an export that size is a different feature.
 *
 * ZIP rather than a tarball because the reader is a person with a file
 * manager, on whatever operating system they use.
 */

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
/** Bit 11: the file name is UTF-8. */
const FLAG_UTF8_NAMES = 0x0800;
const MAX_ENTRIES = 0xffff;
/** Stays under the 32-bit offsets with room for the directory behind them. */
export const MAX_ZIP_BYTES = 0xffff_0000;

export interface ZipFile {
  /** Path inside the archive, forward slashes, built by the caller. */
  name: string;
  content: Buffer;
}

export class ZipTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipTooLargeError';
  }
}

/** A DOS date and time; the archive says when it was made, which is what a person expects. */
function dosDateTime(at: Date): { date: number; time: number } {
  const year = Math.max(1980, at.getUTCFullYear());
  return {
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
  };
}

interface Prepared {
  name: Buffer;
  method: number;
  crc: number;
  body: Buffer;
  size: number;
  offset: number;
}

export function createZip(files: readonly ZipFile[], at: Date = new Date()): Buffer {
  if (files.length > MAX_ENTRIES) {
    throw new ZipTooLargeError(`An archive of ${String(files.length)} files needs ZIP64`);
  }
  const { date, time } = dosDateTime(at);
  const parts: Buffer[] = [];
  const prepared: Prepared[] = [];
  let offset = 0;

  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const deflated = file.content.byteLength === 0 ? null : deflateRawSync(file.content);
    const useDeflate = deflated !== null && deflated.byteLength < file.content.byteLength;
    const entry: Prepared = {
      name,
      method: useDeflate ? METHOD_DEFLATED : METHOD_STORED,
      crc: crc32(file.content),
      body: useDeflate ? deflated : file.content,
      size: file.content.byteLength,
      offset,
    };
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAG_UTF8_NAMES, 6);
    header.writeUInt16LE(entry.method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(entry.body.byteLength, 18);
    header.writeUInt32LE(entry.size, 22);
    header.writeUInt16LE(name.byteLength, 26);
    header.writeUInt16LE(0, 28);
    parts.push(header, name, entry.body);
    offset += header.byteLength + name.byteLength + entry.body.byteLength;
    if (offset > MAX_ZIP_BYTES) {
      throw new ZipTooLargeError('The archive would need ZIP64');
    }
    prepared.push(entry);
  }

  const directoryOffset = offset;
  let directorySize = 0;
  for (const entry of prepared) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(FLAG_UTF8_NAMES, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(date, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.body.byteLength, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.name.byteLength, 28);
    header.writeUInt32LE(entry.offset, 42);
    parts.push(header, entry.name);
    directorySize += header.byteLength + entry.name.byteLength;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  end.writeUInt16LE(prepared.length, 8);
  end.writeUInt16LE(prepared.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(directoryOffset, 16);
  parts.push(end);
  return Buffer.concat(parts);
}
