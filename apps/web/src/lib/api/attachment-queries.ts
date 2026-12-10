'use client';

import { attachmentDownloadPath, type UploadAttachmentResponse } from '@exocortex/contracts';

import { apiRequest, uploadRequestWithProgress } from './client';
import { LARGE_UPLOAD_THRESHOLD_BYTES, uploadLargeFile } from './large-upload';

/**
 * Uploads a file and returns the **stable** URL to reference it from a document.
 *
 * Not the `downloadUrl` the endpoint also returns: that is a presigned storage URL
 * that expires after five minutes, and a document lives longer than that. The API
 * route below checks the session on every request, so an attachment stays as
 * private as the page it sits on.
 */
export async function uploadAttachment(input: {
  workspaceId: string;
  documentId: string;
  file: File;
  /** Share of the file sent so far, 0 to 1. */
  onProgress?: (share: number) => void;
  /** Cancels a large upload (issue #272); a small one is over too soon to need it. */
  signal?: AbortSignal;
}): Promise<{ id: string; src: string; name: string }> {
  let attachment: UploadAttachmentResponse['attachment'];
  // A large file goes into the storage in parts, past the API (issue #272).
  if (input.file.size > LARGE_UPLOAD_THRESHOLD_BYTES) {
    ({ attachment } = await uploadLargeFile(input));
  } else {
    const form = new FormData();
    form.append('documentId', input.documentId);
    form.append('file', input.file, input.file.name);
    ({ attachment } = await uploadRequestWithProgress<UploadAttachmentResponse>(
      `/api/workspaces/${input.workspaceId}/attachments`,
      form,
      input.onProgress ?? (() => undefined),
    ));
  }

  return {
    // The id as well as the URL: a project asset is bound to a path by id
    // (issue #43), where the editor only ever needs something to put in a src.
    id: attachment.id,
    src: attachmentDownloadPath(attachment.id),
    name: attachment.filename,
  };
}

/**
 * Takes a file from an address on the web onto a page (issue #212): the API
 * fetches it through its address check and stores it like an upload, and the
 * answer is the same stable address `uploadAttachment` gives. The browser
 * never loads the foreign address itself; the page's Content Security Policy
 * would not let it show anyway.
 */
export async function importAttachmentFromUrl(input: {
  workspaceId: string;
  documentId: string;
  url: string;
}): Promise<{ id: string; src: string; name: string }> {
  const { attachment } = await apiRequest<UploadAttachmentResponse>(
    `/api/workspaces/${input.workspaceId}/attachments/from-url`,
    { method: 'POST', body: { url: input.url, documentId: input.documentId } },
  );
  return {
    id: attachment.id,
    src: attachmentDownloadPath(attachment.id),
    name: attachment.filename,
  };
}
