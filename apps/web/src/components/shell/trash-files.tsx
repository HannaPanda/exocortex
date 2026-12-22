'use client';

import { type UseQueryResult } from '@tanstack/react-query';
import { RotateCcwIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DeletedFile, type DeletedFilesResponse } from '@exocortex/contracts';
import { Alert, AlertDescription, Button, ErrorState } from '@exocortex/ui';

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { usePurgeFile, useRestoreFile } from '@/lib/api/trash-queries';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

/**
 * The files in the trash (issue #413), under the pages.
 *
 * The answer holds only files the reader may restore and delete, so every row
 * has both buttons. Restoring says where the file is now: it may have landed
 * at the end of a page whose block for it is gone.
 */
export function TrashFiles({
  workspaceId,
  files,
  onLeave,
}: {
  workspaceId: string;
  files: UseQueryResult<DeletedFilesResponse>;
  onLeave: () => void;
}) {
  const t = useTranslations('dialogs.trash.files');
  const tTrash = useTranslations('dialogs.trash');
  const format = useFormatter();
  const restore = useRestoreFile(workspaceId);
  const purge = usePurgeFile(workspaceId);
  const { confirm, element } = useDestructiveConfirmDialog();

  if (files.isError) return <ErrorState title={t('loadError')} />;
  const list = files.data?.files ?? [];
  const busy = restore.isPending || purge.isPending;
  const failure = restore.error ?? purge.error;

  const purgeFile = async (file: DeletedFile): Promise<void> => {
    const confirmed = await confirm({
      title: tTrash('confirmTitle'),
      description: t('confirmDescription', { name: file.filename }),
      confirmLabel: tTrash('deletePermanently'),
    });
    if (!confirmed) return;
    restore.reset();
    purge.mutate(file.id);
  };

  return (
    <section className="mb-3" data-testid="trash-files">
      {/* Outside the list: after the last file came back, this still has to say where to. */}
      {restore.data === undefined ? null : (
        <Alert className="mb-2" role="status">
          <AlertDescription>
            {t('restored', {
              name: restore.data.attachment.filename,
              place: restore.data.place,
            })}
          </AlertDescription>
        </Alert>
      )}
      {failure === null ? null : (
        <Alert variant="destructive" className="mb-2">
          <AlertDescription>
            {failure instanceof ApiError ? messageForCode(failure.code) : t('restoreFailed')}
          </AlertDescription>
        </Alert>
      )}
      {files.data === undefined || list.length === 0 ? null : (
        <>
          <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{t('title')}</h3>
          <p className="px-2 pb-1 text-xs text-muted-foreground">
            {t('summary', {
              count: list.length,
              size: formatBytes(files.data.totalBytes, format),
              days: files.data.retentionDays,
            })}
          </p>
          <ul>
            {list.map((file) => (
              <li
                key={file.id}
                className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60"
                data-testid="trash-file"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm" title={file.filename}>
                    {file.filename}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                    <span>{formatBytes(file.byteSize, format)}</span>
                    <span aria-hidden>·</span>
                    {file.documentId === null ? (
                      <span>{t('noPage')}</span>
                    ) : (
                      <Link
                        href={`/arbeitsbereich/${workspaceId}/seite/${file.documentId}`}
                        onClick={onLeave}
                        className="hover:underline"
                      >
                        {t('onPage', { title: file.documentTitle ?? '' })}
                      </Link>
                    )}
                    <span aria-hidden>·</span>
                    <span>
                      {t('deletedAt', {
                        date: format.dateTime(new Date(file.deletedAt), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }),
                      })}
                      {file.deletedBy === null
                        ? null
                        : ` ${t('deletedBy', { name: file.deletedBy.name })}`}
                    </span>
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('restore', { name: file.filename })}
                  disabled={busy}
                  onClick={() => {
                    purge.reset();
                    restore.mutate(file.id);
                  }}
                >
                  <RotateCcwIcon className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('purge', { name: file.filename })}
                  disabled={busy}
                  onClick={() => void purgeFile(file)}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
          {files.data.truncated ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{t('truncated')}</p>
          ) : null}
        </>
      )}
      {element}
    </section>
  );
}
