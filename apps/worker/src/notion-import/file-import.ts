import {
  createLargeUploadResponseSchema,
  LARGE_UPLOAD_THRESHOLD_BYTES,
  largeUploadResponseSchema,
  uploadAttachmentResponseSchema,
} from '@exocortex/contracts';
import { type ExocortexApiClient } from '@exocortex/mcp-tools';

import { readZipEntry, streamZipEntry, type ZipEntry, type ZipSource } from './zip-reader';

/**
 * A file of a Notion export becomes an attachment of its page (issue #390,
 * stage 3), through the same two ways a browser uploads one, as the person
 * who started the import: below 20 MB the ordinary upload, above it the
 * large upload in parts straight into the storage (ADR-113). So the storage
 * limit of the workspace, `attachments.maxUploadBytes`, the type check and
 * the throttled text extraction (ADR-114) all apply unchanged, and a file
 * they refuse is that entry's failure, not the import's.
 *
 * Nothing is unpacked to a disk. A small file is held once, up to the
 * threshold; a large one is streamed out of the archive and held one part at
 * a time.
 */

export interface FileImportIo {
  api: ExocortexApiClient;
  /** One paced API write (ADR-115). */
  write: <T>(call: () => Promise<T>) => Promise<T>;
  workspaceId: string;
  /** The API on loopback: the part addresses are asked of it, not of the public origin. */
  apiBaseUrl: string;
  fetch?: typeof fetch;
}

export interface ImportedFile {
  attachmentId: string;
}

/** How much of the archive one range read of a large file takes. */
const RANGE_BYTES = 8 * 1024 * 1024;
const PART_TIMEOUT_MS = 10 * 60 * 1000;

/** The type a file's name suggests: only a hint, the API reads the type from the bytes. */
const TEXT_TYPES: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
};

function typeHint(filename: string): string | null {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return null;
  return TEXT_TYPES[filename.slice(dot + 1).toLowerCase()] ?? null;
}

export class FileUploadFailed extends Error {}

export async function importFile(
  io: FileImportIo,
  input: { source: ZipSource; zipEntry: ZipEntry; filename: string; documentId: string },
): Promise<ImportedFile> {
  const filename = input.filename.slice(0, 255) || 'Datei';
  if (input.zipEntry.uncompressedSize <= LARGE_UPLOAD_THRESHOLD_BYTES) {
    const bytes = await readZipEntry(input.source, input.zipEntry, {
      maxBytes: LARGE_UPLOAD_THRESHOLD_BYTES,
    });
    const uploaded = await io.write(() =>
      io.api.upload({
        path: `/api/workspaces/${io.workspaceId}/attachments`,
        filename,
        contentType: typeHint(filename) ?? 'application/octet-stream',
        bytes,
        fields: { documentId: input.documentId },
        responseSchema: uploadAttachmentResponseSchema,
      }),
    );
    return { attachmentId: uploaded.attachment.id };
  }
  return importLargeFile(io, { ...input, filename });
}

/**
 * Above the threshold: start a large upload, stream the entry out of the
 * archive into parts of the size the API chose, PUT each to the address it
 * signs, and complete. A failure on the way cancels the upload, so no parts
 * are left lying in the storage.
 */
async function importLargeFile(
  io: FileImportIo,
  input: { source: ZipSource; zipEntry: ZipEntry; filename: string; documentId: string },
): Promise<ImportedFile> {
  const doFetch = io.fetch ?? fetch;
  const started = await io.write(() =>
    io.api.request({
      method: 'POST',
      path: `/api/workspaces/${io.workspaceId}/large-uploads`,
      body: {
        documentId: input.documentId,
        filename: input.filename,
        byteSize: input.zipEntry.uncompressedSize,
        mimeType: typeHint(input.filename),
      },
      responseSchema: createLargeUploadResponseSchema,
    }),
  );
  const { upload } = started;
  const partsPath = new URL(started.partsUrl).pathname;
  const base = io.apiBaseUrl.replace(/\/+$/, '');

  const sendPart = async (partNumber: number, bytes: Buffer): Promise<void> => {
    const signed = await doFetch(`${base}${partsPath}${String(partNumber)}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!signed.ok) throw new FileUploadFailed(`part address ${String(signed.status)}`);
    const address = (await signed.text()).trim();
    const put = await doFetch(address, {
      method: 'PUT',
      body: bytes,
      signal: AbortSignal.timeout(PART_TIMEOUT_MS),
    });
    if (!put.ok) throw new FileUploadFailed(`part ${String(partNumber)}: ${String(put.status)}`);
  };

  try {
    let partNumber = 1;
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    for await (const chunk of streamZipEntry(input.source, input.zipEntry, {
      rangeBytes: RANGE_BYTES,
    })) {
      let rest = chunk;
      while (rest.length > 0) {
        const take = Math.min(rest.length, upload.partSize - pendingBytes);
        pending.push(rest.subarray(0, take));
        pendingBytes += take;
        rest = rest.subarray(take);
        if (pendingBytes === upload.partSize) {
          await sendPart(partNumber, Buffer.concat(pending));
          partNumber += 1;
          pending = [];
          pendingBytes = 0;
        }
      }
    }
    if (pendingBytes > 0) await sendPart(partNumber, Buffer.concat(pending));

    const completed = await io.write(() =>
      io.api.request({
        method: 'POST',
        path: `/api/large-uploads/${upload.id}/complete`,
        responseSchema: uploadAttachmentResponseSchema,
      }),
    );
    return { attachmentId: completed.attachment.id };
  } catch (error) {
    await io.api
      .request({
        method: 'DELETE',
        path: `/api/large-uploads/${upload.id}`,
        responseSchema: largeUploadResponseSchema,
      })
      .catch(() => undefined);
    throw error;
  }
}
