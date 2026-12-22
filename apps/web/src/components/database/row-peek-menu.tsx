'use client';

import {
  CopyIcon,
  FolderInputIcon,
  LinkIcon,
  MoreHorizontalIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@exocortex/ui';

import { PagePropertiesDialog } from '@/components/document/page-properties-dialog';
import { useRowPeekRowCommands } from '@/components/palette/row-peek-commands';
import { CopyPageLinkStatus, useCopyPageLink } from '@/components/shell/copy-page-link';
import { useDuplicateDatabaseRows, useTrashDatabaseRows } from '@/lib/api/database-queries';
import { useDocument } from '@/lib/api/document-queries';

import { RowMoveDialog } from './row-move-dialog';
import { type RowPeek } from './row-peek';

/**
 * The open row's own menu, at the top right of the side panel (issue #330).
 *
 * The panel lies over the whole height of the page, the database's top bar
 * included, so the three dots a reader finds at the top right while a row is
 * open are this menu, and everything in it acts on the row: its link, its page
 * properties (issue #456), a copy of it, moving it out of the database and the
 * trash. The database's own
 * menu is back once the panel closes.
 *
 * A row that is no longer a row (moved out of its database meanwhile) keeps
 * only its link and its properties: the other three are the database's row routes.
 */
export function RowPeekMenu({ peek, rowId }: { peek: RowPeek; rowId: string }) {
  const t = useTranslations('database.peek');
  const tRow = useTranslations('database.rowActions');
  const tPage = useTranslations('shell.documentTopBar');
  const detail = useDocument(rowId).data;
  const databaseId = detail?.parentType === 'COLLECTION' ? detail.parentId : null;
  const writable =
    detail !== undefined &&
    databaseId !== null &&
    detail.archivedAt === null &&
    detail.access === 'write';
  const title =
    detail === undefined || detail.title.trim() === '' ? tRow('untitled') : detail.title;

  const link = useCopyPageLink({ workspaceId: peek.workspaceId, documentId: rowId, type: 'PAGE' });
  const duplicateRows = useDuplicateDatabaseRows(databaseId ?? '');
  const trashRows = useTrashDatabaseRows(databaseId ?? '');
  const [moving, setMoving] = React.useState(false);
  const [propertiesOpen, setPropertiesOpen] = React.useState(false);
  const { open, close } = peek;

  const duplicate = React.useCallback((): void => {
    // The copy opens where the original was, so the reader sees what they made.
    void duplicateRows.mutateAsync([rowId]).then((response) => {
      const copy = response.rows[0];
      if (copy !== undefined) open(copy.document.id);
    });
  }, [duplicateRows, open, rowId]);

  const trash = React.useCallback((): void => {
    void trashRows.mutateAsync([rowId]).then(() => close());
  }, [close, rowId, trashRows]);

  useRowPeekRowCommands({
    enabled: detail !== undefined,
    writable,
    handlers: {
      copyLink: link.copy,
      properties: () => setPropertiesOpen(true),
      duplicate,
      move: () => setMoving(true),
      trash,
    },
  });

  return (
    <>
      <CopyPageLinkStatus state={link.state} />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={tRow('menu', { title })}
              data-testid="row-peek-actions"
            >
              <MoreHorizontalIcon />
            </Button>
          }
        />
        <DropdownMenuContent align="end" data-testid="row-peek-menu">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="max-w-64 truncate">
              {t('menuLabel', { title })}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem data-testid="row-peek-copy-link" onClick={link.copy}>
            <LinkIcon /> {tRow('copyLink')}
          </DropdownMenuItem>
          {detail === undefined ? null : (
            <DropdownMenuItem
              data-testid="row-peek-properties"
              onClick={() => setPropertiesOpen(true)}
            >
              <SlidersHorizontalIcon /> {tPage('properties')}
            </DropdownMenuItem>
          )}
          {writable ? (
            <>
              <DropdownMenuItem data-testid="row-peek-duplicate" onClick={duplicate}>
                <CopyIcon /> {tRow('duplicate')}
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="row-peek-move" onClick={() => setMoving(true)}>
                <FolderInputIcon /> {tRow('move')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" data-testid="row-peek-trash" onClick={trash}>
                <Trash2Icon /> {t('trash')}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {detail === undefined ? null : (
        <PagePropertiesDialog
          key={rowId}
          workspaceId={peek.workspaceId}
          detail={detail}
          open={propertiesOpen}
          onOpenChange={setPropertiesOpen}
        />
      )}
      {databaseId === null ? null : (
        <RowMoveDialog
          workspaceId={peek.workspaceId}
          databaseId={databaseId}
          row={moving ? { id: rowId, title } : null}
          onClose={() => setMoving(false)}
        />
      )}
    </>
  );
}
