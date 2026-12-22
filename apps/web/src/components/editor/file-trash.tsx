'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type Node as PmNode } from '@tiptap/pm/model';
import { type Editor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AttachmentTextInfoResponse } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@exocortex/ui';

import { ApiError, apiRequest } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { queryKeys } from '@/lib/api/query-keys';

import { type BlockTarget, currentRangeOf, deleteBlockRange } from './block-target';
import { attachmentIdOfImage } from './image-edit-dialog';

const FILE_BLOCKS: ReadonlySet<string> = new Set([
  'image',
  'fileAttachment',
  'video',
  'audio',
  'pdf',
]);

interface TrashableFile {
  attachmentId: string;
  name: string;
}

/** The stored file a block shows, or null for one that shows none of ours. */
export function trashableFileOf(node: PmNode): TrashableFile | null {
  if (!FILE_BLOCKS.has(node.type.name)) return null;
  const attachmentId = attachmentIdOfImage(node.attrs.src);
  if (attachmentId === null) return null;
  const name: unknown = node.attrs.name ?? node.attrs.alt;
  return { attachmentId, name: typeof name === 'string' ? name : '' };
}

type OpenFileTrash = (file: TrashableFile & { block: BlockTarget }) => void;

const FileTrashContext = React.createContext<OpenFileTrash | null>(null);

export const FileTrashProvider = FileTrashContext.Provider;

export function useOpenFileTrash(): OpenFileTrash | null {
  return React.useContext(FileTrashContext);
}

/**
 * Puts the file of a block into the trash and takes its block off the page
 * (issue #413).
 *
 * It asks, unlike deleting the block (#365): `Strg+Z` brings the block back
 * and not the file, and the file may stand on other pages too. The dialog
 * lives above the menus that open it, which unmount as they close.
 */
export function useFileTrashDialog(
  editor: Editor,
  workspaceId: string,
): { open: OpenFileTrash; element: React.ReactNode } {
  const t = useTranslations('editor.fileTrash');
  const client = useQueryClient();
  const [file, setFile] = React.useState<Parameters<OpenFileTrash>[0] | null>(null);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const open = React.useCallback<OpenFileTrash>((next) => {
    setError(null);
    setFile(next);
  }, []);

  // A block the slash menu made holds only an address, and shows the name it
  // asked the server for; the question has to name the same file.
  const { data: storedName } = useQuery({
    queryKey: ['attachment-name', file?.attachmentId],
    enabled: file !== null && file.name === '',
    queryFn: async () => {
      const info = await apiRequest<AttachmentTextInfoResponse>(
        `/api/attachments/${file?.attachmentId ?? ''}/text/info`,
      );
      return info.filename;
    },
  });
  const name = file?.name ? file.name : (storedName ?? t('unnamed'));

  const trash = async (): Promise<void> => {
    if (file === null) return;
    setPending(true);
    setError(null);
    try {
      await apiRequest(`/api/attachments/${file.attachmentId}`, { method: 'DELETE' });
    } catch (failure) {
      setError(failure instanceof ApiError ? messageForCode(failure.code) : t('failed'));
      return;
    } finally {
      setPending(false);
    }
    void client.invalidateQueries({ queryKey: queryKeys.deletedFiles(workspaceId) });
    const range = currentRangeOf(editor, file.block);
    if (range !== null) deleteBlockRange(editor, range);
    setFile(null);
  };

  const element = (
    <Dialog
      open={file !== null}
      onOpenChange={(next: boolean) => {
        if (!next && !pending) setFile(null);
      }}
    >
      <DialogContent data-testid="file-trash">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description', { name })}</DialogDescription>
        </DialogHeader>
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={() => setFile(null)}>
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            data-testid="file-trash-confirm"
            onClick={() => void trash()}
          >
            {t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { open, element };
}
