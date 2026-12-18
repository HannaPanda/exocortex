import {
  CHANNEL_ALBUM_GATHER_MS,
  TELEGRAM_FILE_MAX_BYTES,
  uploadChatAttachmentResponseSchema,
} from '@exocortex/contracts';
import { type ChannelBinding } from '@exocortex/database';
import { type ExocortexApiClient, ExocortexApiError } from '@exocortex/mcp-tools';

import { type InboundContext, type UpdateRow } from './inbound-context';
import { type ChannelTranslator } from './replies';

/**
 * Photos and documents a person sends on a channel (issue #211, phase C,
 * ADR-134 addendum).
 *
 * A file becomes exactly what it becomes in the browser: an attachment of the
 * conversation, uploaded as the person through the chat's own upload route
 * (`POST /api/ai/conversations/:id/attachments`) and named by the message
 * that carries it. So the type is read from the bytes, the limits are the
 * deployment's and the workspace's, and the description, the screening
 * (ADR-096) and the pixels for a model that sees (ADR-097) follow from the
 * ordinary run. Nothing here judges a file; it only fetches it from Telegram.
 */

/** Why a file did not go with its message; each has a sentence in the catalogue. */
export type FileRefusal =
  | 'too_large'
  | 'over_limit'
  | 'type'
  | 'storage_full'
  | 'too_many'
  | 'download_failed'
  | 'unavailable';

/** Whether a received message carries a file the channel takes. */
export function isFileRow(row: Pick<UpdateRow, 'kind' | 'fileId'>): boolean {
  return (row.kind === 'photo' || row.kind === 'document') && row.fileId !== null;
}

/**
 * The name a file is uploaded under. A photo has none of its own; a
 * document keeps the person's. The type is never taken from the name except
 * where there are no bytes to tell it (a text file), as in the browser.
 */
export function attachmentFilename(
  row: Pick<UpdateRow, 'kind' | 'fileName'>,
  index: number,
): string {
  if (row.kind === 'document' && row.fileName !== null && row.fileName.length > 0) {
    return row.fileName;
  }
  if (row.kind === 'document') return 'telegram-datei';
  return index === 0 ? 'telegram-foto.jpg' : `telegram-foto-${String(index + 1)}.jpg`;
}

/** The API's refusal of an upload, read as the sentence the person hears. */
export function refusalOfUploadError(code: string): FileRefusal | null {
  switch (code) {
    case 'payload_too_large':
      return 'over_limit';
    case 'unsupported_media_type':
    case 'validation_failed':
      return 'type';
    case 'storage_limit_reached':
      return 'storage_full';
    case 'ai_chat_attachments_limit':
      return 'too_many';
    default:
      return null;
  }
}

/**
 * Whether an album is still being gathered, and how long until it is quiet.
 * `rows` are the album rows of one sender that are not settled yet. While
 * one of them still waits for its own job, that job will carry the album on;
 * otherwise the newest decides, `CHANNEL_ALBUM_GATHER_MS` after it arrived.
 */
export function albumWait(
  rows: readonly Pick<UpdateRow, 'id' | 'status' | 'receivedAt'>[],
  leadId: string | null,
  now: Date,
): { hold: boolean; retryInMs: number | null } {
  if (rows.length === 0) return { hold: false, retryInMs: null };
  if (rows.some((row) => row.id !== leadId && row.status === 'PENDING')) {
    return { hold: true, retryInMs: null };
  }
  const newest = Math.max(...rows.map((row) => row.receivedAt.getTime()));
  const quietIn = newest + CHANNEL_ALBUM_GATHER_MS - now.getTime();
  return quietIn > 0 ? { hold: true, retryInMs: quietIn + 100 } : { hold: false, retryInMs: null };
}

/** The unsettled album rows of this sender, the lead included. */
export async function albumRows(
  context: InboundContext,
  binding: ChannelBinding,
): Promise<UpdateRow[]> {
  return context.prisma.channelInboundUpdate.findMany({
    where: {
      channel: 'TELEGRAM',
      externalUserId: binding.externalUserId,
      mediaGroupId: { not: null },
      status: { in: ['PENDING', 'WAITING'] },
    },
  });
}

/** A file uploaded for an earlier try that is still unsent in this conversation. */
async function reusable(
  context: InboundContext,
  row: UpdateRow,
  conversationId: string,
): Promise<string | null> {
  if (row.attachmentId === null) return null;
  const found = await context.prisma.attachment.findFirst({
    where: {
      id: row.attachmentId,
      conversationId,
      conversationMessageId: null,
      deletedAt: null,
    },
    select: { id: true },
  });
  return found?.id ?? null;
}

async function fetchAndUpload(
  context: InboundContext,
  api: ExocortexApiClient,
  input: { row: UpdateRow; conversationId: string; index: number },
): Promise<{ attachmentId: string } | { refused: FileRefusal; limit?: number }> {
  const { row } = input;
  if (row.fileSize !== null && row.fileSize > TELEGRAM_FILE_MAX_BYTES) {
    return { refused: 'too_large' };
  }
  const telegram = context.dependencies.telegram ?? null;
  if (telegram === null || row.fileId === null) return { refused: 'unavailable' };

  const downloaded = await telegram.downloadFile({
    fileId: row.fileId,
    maxBytes: TELEGRAM_FILE_MAX_BYTES,
  });
  if (!downloaded.ok) {
    // The detail is a code (`telegram_404`, `network`, `streamed_size`),
    // never an address: the client keeps the token to itself.
    context.dependencies.logger.warn('Could not fetch a file from Telegram', {
      updateRowId: row.id,
      reason: downloaded.reason,
      detail: downloaded.detail,
    });
    return { refused: downloaded.reason === 'too_large' ? 'too_large' : 'download_failed' };
  }

  try {
    const uploaded = await api.upload({
      path: `/api/ai/conversations/${encodeURIComponent(input.conversationId)}/attachments`,
      filename: attachmentFilename(row, input.index),
      // Not what Telegram said: the upload reads the bytes, and a text file
      // by its name, exactly as for a file the browser could not type.
      contentType: 'application/octet-stream',
      bytes: downloaded.bytes,
      responseSchema: uploadChatAttachmentResponseSchema,
    });
    await context.prisma.channelInboundUpdate.update({
      where: { id: row.id },
      data: { attachmentId: uploaded.attachment.id },
    });
    return { attachmentId: uploaded.attachment.id };
  } catch (error) {
    if (!(error instanceof ExocortexApiError)) throw error;
    const refused = refusalOfUploadError(error.code);
    if (refused === null) throw error;
    const limit =
      typeof error.details === 'object' && error.details !== null
        ? (error.details as { limit?: unknown }).limit
        : undefined;
    return typeof limit === 'number' ? { refused, limit } : { refused };
  }
}

export interface AttachedFiles {
  attachmentIds: string[];
  refused: { reason: FileRefusal; limit?: number }[];
}

/**
 * Fetches the files of `rows` from Telegram and uploads them into the
 * conversation as the person, in the order they were sent. A file uploaded
 * by an earlier try that never reached its message is used again, so a
 * worker that stopped half way does not leave a second copy. Once the
 * conversation says no more fit, the rest are not fetched at all.
 */
export async function attachFiles(
  context: InboundContext,
  api: ExocortexApiClient,
  input: { rows: readonly UpdateRow[]; conversationId: string },
): Promise<AttachedFiles> {
  const result: AttachedFiles = { attachmentIds: [], refused: [] };
  let photoIndex = 0;
  let full = false;
  for (const row of input.rows) {
    if (!isFileRow(row)) continue;
    const index = row.kind === 'photo' ? photoIndex++ : 0;
    if (full) {
      result.refused.push({ reason: 'too_many' });
      continue;
    }
    const again = await reusable(context, row, input.conversationId);
    if (again !== null) {
      result.attachmentIds.push(again);
      continue;
    }
    const outcome = await fetchAndUpload(context, api, {
      row,
      conversationId: input.conversationId,
      index,
    });
    if ('attachmentId' in outcome) {
      result.attachmentIds.push(outcome.attachmentId);
      continue;
    }
    if (outcome.refused === 'too_many') full = true;
    result.refused.push(
      outcome.limit === undefined
        ? { reason: outcome.refused }
        : { reason: outcome.refused, limit: outcome.limit },
    );
  }
  return result;
}

/**
 * What the person hears about files that did not go: one sentence per
 * reason, in the order they first came up. `url` points at the browser,
 * which takes what Telegram does not hand over.
 */
export function refusalText(
  refused: AttachedFiles['refused'],
  t: ChannelTranslator,
  url: string,
): string | null {
  if (refused.length === 0) return null;
  const seen = new Map<FileRefusal, number | undefined>();
  for (const entry of refused) {
    if (!seen.has(entry.reason)) seen.set(entry.reason, entry.limit);
  }
  const lines = [...seen].map(([reason, limit]) => {
    switch (reason) {
      case 'too_large':
        return t('telegram.file.tooLarge', { url });
      case 'over_limit':
        return t('telegram.file.overLimit', { url });
      case 'type':
        return t('telegram.file.type');
      case 'storage_full':
        return t('telegram.file.storageFull', { url });
      case 'too_many':
        return limit === undefined
          ? t('telegram.file.tooManyUnknown')
          : t('telegram.file.tooMany', { limit });
      case 'download_failed':
        return t('telegram.file.downloadFailed');
      case 'unavailable':
        return t('telegram.file.unavailable');
    }
  });
  return [t('telegram.file.skipped', { count: refused.length }), ...lines].join('\n');
}
