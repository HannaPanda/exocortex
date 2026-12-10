'use client';

import {
  type ApiErrorResponse,
  type CreateLargeUploadResponse,
  LARGE_UPLOAD_THRESHOLD_BYTES,
  type LargeUploadResponse,
  type UploadAttachmentResponse,
} from '@exocortex/contracts';

import { ApiError, apiRequest } from './client';

/**
 * Large uploads straight into the storage (issue #272).
 *
 * A file above `LARGE_UPLOAD_THRESHOLD_BYTES` is not sent to the API. The API
 * starts an upload and hands back an address that signs one part at a time;
 * the browser PUTs each slice of the file to the storage itself, three at a
 * time, and asks the API to join them at the end. The API never holds a byte.
 *
 * A part that fails is tried again with a fresh address. A tab that was
 * closed half way remembers its upload in this browser, so dropping the same
 * file onto the same place again sends only the parts that are missing.
 */

export { LARGE_UPLOAD_THRESHOLD_BYTES };

const PARALLEL_PARTS = 3;
const PART_ATTEMPTS = 4;

/** Where an unfinished upload is remembered in this browser. */
const RESUME_PREFIX = 'exocortex.largeUpload.';

interface Remembered {
  uploadId: string;
  partsUrl: string;
}

function resumeKey(input: { documentId: string; propertyId: string | null; file: File }): string {
  const { file } = input;
  return `${RESUME_PREFIX}${input.documentId}:${input.propertyId ?? ''}:${file.name}:${String(file.size)}:${String(file.lastModified)}`;
}

function recall(key: string): Remembered | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<Remembered>;
    return typeof parsed.uploadId === 'string' && typeof parsed.partsUrl === 'string'
      ? { uploadId: parsed.uploadId, partsUrl: parsed.partsUrl }
      : null;
  } catch {
    return null;
  }
}

function remember(key: string, value: Remembered | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage an upload simply cannot be resumed after a reload.
  }
}

function aborted(): ApiError {
  return new ApiError(0, { code: 'large_upload_ended' });
}

/** PUTs one slice to a signed address, reporting the bytes sent so far. */
function putPart(
  url: string,
  body: Blob,
  onLoaded: (loaded: number) => void,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    request.upload.addEventListener('progress', (event) => onLoaded(event.loaded));
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new ApiError(request.status, null));
    });
    request.addEventListener('error', () => reject(new ApiError(0, null)));
    request.addEventListener('abort', () => reject(aborted()));
    signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(body);
  });
}

async function signPart(partsUrl: string, partNumber: number): Promise<string> {
  const response = await fetch(`${partsUrl}${String(partNumber)}`, {
    credentials: 'omit',
    cache: 'no-store',
  });
  const text = await response.text();
  if (!response.ok) {
    let body: Partial<ApiErrorResponse> | null = null;
    try {
      body = JSON.parse(text) as Partial<ApiErrorResponse>;
    } catch {
      body = null;
    }
    throw new ApiError(response.status, body);
  }
  return text.trim();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What an upload needs to go on, whether it was just started or resumed. */
interface UploadSession {
  uploadId: string;
  partsUrl: string;
  partSize: number;
  partCount: number;
  /** Parts the storage already holds whole. */
  done: Set<number>;
}

/** The upload this browser remembers for the same file and place, if it is still open. */
async function resume(key: string, file: File): Promise<UploadSession | null> {
  const remembered = recall(key);
  if (remembered === null) return null;
  let state: LargeUploadResponse | null = null;
  try {
    state = await apiRequest<LargeUploadResponse>(`/api/large-uploads/${remembered.uploadId}`);
  } catch {
    // Gone or no longer ours: start afresh.
  }
  if (state?.upload.state !== 'open') {
    remember(key, null);
    return null;
  }
  const { partSize, partCount } = state.upload;
  const done = new Set<number>();
  for (const part of state.uploadedParts) {
    const expected =
      part.partNumber < partCount ? partSize : file.size - partSize * (partCount - 1);
    if (part.byteSize === expected) done.add(part.partNumber);
  }
  return { uploadId: state.upload.id, partsUrl: remembered.partsUrl, partSize, partCount, done };
}

async function begin(
  input: { workspaceId: string; documentId: string; propertyId: string | null; file: File },
  key: string,
): Promise<UploadSession> {
  const { file } = input;
  const started = await apiRequest<CreateLargeUploadResponse>(
    `/api/workspaces/${input.workspaceId}/large-uploads`,
    {
      method: 'POST',
      body: {
        documentId: input.documentId,
        propertyId: input.propertyId,
        filename: file.name,
        byteSize: file.size,
        mimeType: file.type.length > 0 ? file.type : null,
      },
    },
  );
  remember(key, { uploadId: started.upload.id, partsUrl: started.partsUrl });
  return {
    uploadId: started.upload.id,
    partsUrl: started.partsUrl,
    partSize: started.upload.partSize,
    partCount: started.upload.partCount,
    done: new Set(),
  };
}

export async function uploadLargeFile(input: {
  workspaceId: string;
  documentId: string;
  propertyId?: string | null;
  file: File;
  /** Share of the file that has arrived, 0 to 1. */
  onProgress?: (share: number) => void;
  signal?: AbortSignal;
}): Promise<UploadAttachmentResponse> {
  const { file, signal } = input;
  const propertyId = input.propertyId ?? null;
  const key = resumeKey({ documentId: input.documentId, propertyId, file });

  const session = (await resume(key, file)) ?? (await begin({ ...input, propertyId }, key));
  const { uploadId, partsUrl, partSize, partCount, done } = session;

  const sizeOf = (partNumber: number): number =>
    partNumber < partCount ? partSize : file.size - partSize * (partCount - 1);
  let settledBytes = [...done].reduce((sum, partNumber) => sum + sizeOf(partNumber), 0);
  const inFlight = new Map<number, number>();
  const report = (): void => {
    let loaded = settledBytes;
    for (const bytes of inFlight.values()) loaded += bytes;
    input.onProgress?.(Math.min(1, loaded / file.size));
  };
  report();

  const queue: number[] = [];
  for (let number = 1; number <= partCount; number += 1) {
    if (!done.has(number)) queue.push(number);
  }

  // A function rather than the property, which the compiler would otherwise
  // keep narrowed across the awaits below.
  const isAborted = (): boolean => signal?.aborted === true;

  const sendPart = async (partNumber: number): Promise<void> => {
    const start = (partNumber - 1) * partSize;
    const slice = file.slice(start, start + sizeOf(partNumber));
    for (let attempt = 1; ; attempt += 1) {
      if (isAborted()) throw aborted();
      try {
        const url = await signPart(partsUrl, partNumber);
        await putPart(
          url,
          slice,
          (loaded) => {
            inFlight.set(partNumber, loaded);
            report();
          },
          signal,
        );
        inFlight.delete(partNumber);
        settledBytes += sizeOf(partNumber);
        report();
        return;
      } catch (error) {
        inFlight.delete(partNumber);
        report();
        const final =
          isAborted() ||
          attempt >= PART_ATTEMPTS ||
          (error instanceof ApiError && error.code === 'large_upload_invalid');
        if (final) throw error;
        await wait(1_000 * 2 ** (attempt - 1));
      }
    }
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      const next = queue.shift();
      if (next === undefined) return;
      try {
        await sendPart(next);
      } catch (error) {
        // One part that cannot be sent ends the others' turn too.
        queue.length = 0;
        throw error;
      }
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL_PARTS, Math.max(1, queue.length)) }, worker),
    );
  } catch (error) {
    if (isAborted()) {
      remember(key, null);
      await apiRequest(`/api/large-uploads/${uploadId}`, { method: 'DELETE' }).catch(
        () => undefined,
      );
    }
    throw error;
  }

  const result = await apiRequest<UploadAttachmentResponse>(
    `/api/large-uploads/${uploadId}/complete`,
    {
      method: 'POST',
    },
  );
  remember(key, null);
  return result;
}
