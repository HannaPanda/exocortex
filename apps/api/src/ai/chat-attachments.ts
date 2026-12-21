import {
  type AiChatAttachment,
  type AiRunPictures,
  chatAttachmentTextStateOf,
  screeningFromColumn,
} from '@exocortex/contracts';
import { type PrismaClient, validFileMarks } from '@exocortex/database';

/**
 * Files on chat messages (issue #223): how a row is read and how it becomes
 * a contract, shared by the services that answer with messages.
 */

export const CHAT_ATTACHMENT_SELECT = {
  id: true,
  filename: true,
  mimeType: true,
  byteSize: true,
  imageDescription: true,
  textStatus: true,
  screening: true,
  createdAt: true,
  conversationMessageId: true,
} as const;

export interface ChatAttachmentRow {
  id: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  imageDescription: string | null;
  textStatus: 'NOT_APPLICABLE' | 'PENDING' | 'READY' | 'FAILED';
  screening: 'CLEAN' | 'FLAGGED' | 'FAILED' | null;
  createdAt: Date;
  conversationMessageId: string | null;
}

export function chatAttachmentToContract(
  row: ChatAttachmentRow,
  markedSafe = false,
): AiChatAttachment {
  return {
    id: row.id,
    filename: row.filename,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    description: row.imageDescription,
    textState: chatAttachmentTextStateOf(row.textStatus),
    screening: screeningFromColumn(row.screening),
    markedSafe,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The files each of these messages carried, in the order they were added.
 *
 * A file somebody removed after sending is left out rather than shown as
 * broken: its row is marked deleted and its bytes are gone.
 */
export async function loadMessageAttachments(
  prisma: PrismaClient,
  messageIds: readonly string[],
  /** Whose marks say whether a file is safe for them (issue #430). */
  readerId: string,
): Promise<Map<string, AiChatAttachment[]>> {
  const byMessage = new Map<string, AiChatAttachment[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await prisma.attachment.findMany({
    where: { conversationMessageId: { in: [...messageIds] }, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: CHAT_ATTACHMENT_SELECT,
  });
  const marked = await validFileMarks(
    prisma,
    readerId,
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    if (row.conversationMessageId === null) continue;
    const list = byMessage.get(row.conversationMessageId) ?? [];
    list.push(chatAttachmentToContract(row, marked.has(row.id)));
    byMessage.set(row.conversationMessageId, list);
  }
  return byMessage;
}

/**
 * The pictures each of these runs drew into its chat (issue #350, ADR-106),
 * oldest first, runs in the order given. Runs that drew none are left out.
 */
export async function loadRunPictures(
  prisma: PrismaClient,
  conversationId: string,
  runIds: readonly string[],
): Promise<AiRunPictures[]> {
  if (runIds.length === 0) return [];
  const rows = await prisma.attachment.findMany({
    where: { conversationId, generatedByRunId: { in: [...runIds] }, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { ...CHAT_ATTACHMENT_SELECT, generatedByRunId: true },
  });
  const byRun = new Map<string, AiChatAttachment[]>();
  for (const row of rows) {
    if (row.generatedByRunId === null) continue;
    const list = byRun.get(row.generatedByRunId) ?? [];
    list.push(chatAttachmentToContract(row));
    byRun.set(row.generatedByRunId, list);
  }
  return runIds.flatMap((runId) => {
    const pictures = byRun.get(runId);
    return pictures === undefined ? [] : [{ runId, pictures }];
  });
}
