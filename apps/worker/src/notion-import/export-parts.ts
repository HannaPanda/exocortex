import { type NotionImportErrorCode } from '@exocortex/contracts';

import { type ExportFile } from './notion-export';
import {
  bufferZipSource,
  entryDataStart,
  readZipDirectory,
  readZipEntry,
  type ZipEntry,
  ZipError,
  type ZipSource,
} from './zip-reader';

/**
 * A Notion export as one set of files, however many ZIPs it came in (issue
 * #390, stage 4, ADR-115).
 *
 * Notion splits a large export into several ZIP files (`…-Part-1.zip`,
 * `…-Part-2.zip`) and sometimes wraps those parts in one more ZIP. Each part
 * holds some of the same tree, so the parts are read as one: their file names
 * are merged, and every file remembers which archive it lies in.
 *
 * An inner archive is opened where it lies, never unpacked:
 *
 * - stored (method 0), which is how a ZIP is usually put into a ZIP, it is a
 *   byte range of the outer one and is read by ranges like any archive;
 * - compressed, it can only be read by inflating it from the start, so it is
 *   opened only when it is small enough to hold in memory
 *   (`MAX_BUFFERED_ARCHIVE_BYTES`, together at most
 *   `MAX_BUFFERED_TOTAL_BYTES`). A larger one stays an `ARCHIVE` entry with
 *   `archive_compressed`: unpacked on a computer it can be uploaded as a
 *   further part.
 *
 * Which ZIP is a part and which is a file somebody attached in Notion is read
 * from where it lies: Notion puts an attachment into its page's directory,
 * whose name ends in the page's 32-digit id, while the parts lie at the top
 * of the export or in its `Export-<uuid>` wrapper. A ZIP below a directory
 * with a Notion id is therefore a file and is imported as one.
 */

/** An inner archive compressed and larger than this is not opened. */
export const MAX_BUFFERED_ARCHIVE_BYTES = 16 * 1024 * 1024;
/** What all opened compressed inner archives may hold together. */
export const MAX_BUFFERED_TOTAL_BYTES = 64 * 1024 * 1024;
/** Archives inside archives inside the export, at most. */
const MAX_DEPTH = 2;

/** A file of the export and the archive it lies in. */
export interface LocatedEntry {
  source: ZipSource;
  entry: ZipEntry;
}

export interface OpenedExport {
  /** Every file by its path in the merged tree. */
  byPath: Map<string, LocatedEntry>;
  /** The names and sizes the tree is built from, unopened archives included. */
  files: ExportFile[];
}

const NOTION_ID_SEGMENT = /[0-9a-f]{32}$/i;

/** Whether a `.zip` at this path is a part of the export rather than an attachment. */
export function isExportPart(path: string): boolean {
  if (!path.toLowerCase().endsWith('.zip')) return false;
  const directories = path.split('/').slice(0, -1);
  return !directories.some((segment) => NOTION_ID_SEGMENT.test(segment.trim()));
}

/** A range of another source, as a source of its own: a stored ZIP inside a ZIP. */
export function rangeZipSource(outer: ZipSource, start: number, size: number): ZipSource {
  return {
    size,
    read: (offset, length) => {
      const bounded = Math.max(0, Math.min(length, size - offset));
      return outer.read(start + offset, bounded);
    },
  };
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash + 1);
}

/**
 * Reads the directories of every part, and of the inner archives in them,
 * into one export. An outer part that is no readable ZIP throws `ZipError`,
 * which stops the import; an inner archive that cannot be opened becomes an
 * entry that says why.
 */
export async function openExport(
  parts: readonly ZipSource[],
  options: { maxDirectoryBytes: number },
): Promise<OpenedExport> {
  const byPath = new Map<string, LocatedEntry>();
  const files: ExportFile[] = [];
  let buffered = 0;

  const add = (path: string, located: LocatedEntry): void => {
    // The same file in two parts: the first one read wins.
    if (byPath.has(path)) return;
    byPath.set(path, located);
    files.push({ name: path, size: located.entry.uncompressedSize });
  };
  const unopened = (path: string, located: LocatedEntry, note: NotionImportErrorCode): void => {
    if (byPath.has(path)) return;
    byPath.set(path, located);
    files.push({ name: path, size: located.entry.uncompressedSize, archive: note });
  };

  const openInner = async (
    source: ZipSource,
    entry: ZipEntry,
  ): Promise<ZipSource | NotionImportErrorCode> => {
    if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
      return 'entry_unsupported_compression';
    }
    if (entry.method === 0) {
      const start = await entryDataStart(source, entry);
      if (start + entry.compressedSize > source.size) return 'archive_unreadable';
      return rangeZipSource(source, start, entry.compressedSize);
    }
    if (
      entry.uncompressedSize > MAX_BUFFERED_ARCHIVE_BYTES ||
      buffered + entry.uncompressedSize > MAX_BUFFERED_TOTAL_BYTES
    ) {
      return 'archive_compressed';
    }
    const bytes = await readZipEntry(source, entry, { maxBytes: MAX_BUFFERED_ARCHIVE_BYTES });
    buffered += bytes.length;
    return bufferZipSource(bytes);
  };

  const readArchive = async (source: ZipSource, prefix: string, depth: number): Promise<void> => {
    const entries = await readZipDirectory(source, options);
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const path = `${prefix}${entry.name}`;
      const located = { source, entry };
      if (!isExportPart(entry.name)) {
        add(path, located);
        continue;
      }
      if (depth >= MAX_DEPTH) {
        unopened(path, located, 'archive_unreadable');
        continue;
      }
      try {
        const inner = await openInner(source, entry);
        if (typeof inner === 'string') {
          unopened(path, located, inner);
          continue;
        }
        // Its files lie where it lay.
        await readArchive(inner, `${prefix}${directoryOf(entry.name)}`, depth + 1);
      } catch (error) {
        if (!(error instanceof ZipError)) throw error;
        unopened(path, located, 'archive_unreadable');
      }
    }
  };

  for (const part of parts) await readArchive(part, '', 0);
  return { byPath, files };
}
