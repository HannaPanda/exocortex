import { type PrismaClient } from '@exocortex/database';
import { type ObjectStorage } from '@exocortex/storage';

import { type TelegramClient, type TelegramSendResult } from './telegram-api';

/** What Telegram shows as a photo; anything else, or anything larger, goes as a file. */
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png']);
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/**
 * Sends one drawn picture, read again now: still the run's, still in a chat
 * of the person this delivery is for, still stored. A JPEG or PNG goes as a
 * photo, anything else as a file, so Telegram never recompresses what it
 * cannot show.
 */
export async function sendPicture(
  dependencies: { prisma: PrismaClient; storage?: ObjectStorage | null },
  telegram: TelegramClient,
  input: { chatId: string; attachmentId: string; runId: string | null; userId: string | null },
): Promise<TelegramSendResult> {
  const storage = dependencies.storage ?? null;
  if (storage === null || input.runId === null || input.userId === null) {
    return { ok: false, retry: false, reason: 'picture_unavailable' };
  }
  const row = await dependencies.prisma.attachment.findFirst({
    where: {
      id: input.attachmentId,
      generatedByRunId: input.runId,
      createdById: input.userId,
      conversationId: { not: null },
      deletedAt: null,
    },
    select: { storageKey: true, byteSize: true, mimeType: true, filename: true },
  });
  if (row === null || row.storageKey.startsWith('pending:')) {
    return { ok: false, retry: false, reason: 'picture_gone' };
  }
  let bytes: Buffer;
  try {
    bytes = await storage.readObjectHead({ key: row.storageKey, byteCount: Number(row.byteSize) });
  } catch {
    return { ok: false, retry: true, retryAfterMs: null, reason: 'picture_unreadable' };
  }
  const asPhoto = PHOTO_TYPES.has(row.mimeType) && bytes.byteLength <= PHOTO_MAX_BYTES;
  return telegram.sendFile({
    chatId: input.chatId,
    as: asPhoto ? 'photo' : 'document',
    bytes,
    filename: row.filename,
    mimeType: row.mimeType,
  });
}
