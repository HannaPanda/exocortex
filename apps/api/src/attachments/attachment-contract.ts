import { type Attachment } from '@exocortex/contracts';

/** The columns of an attachment row an upload answers with. */
export interface StoredAttachmentRow {
  id: string;
  workspaceId: string;
  documentId: string | null;
  filename: string;
  mimeType: string;
  byteSize: number;
  storageKey: string;
  createdById: string;
  createdAt: Date;
}

/** An attachment row as the API answers with it. */
export function toAttachmentContract(row: StoredAttachmentRow): Attachment {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    documentId: row.documentId,
    filename: row.filename,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
  };
}
