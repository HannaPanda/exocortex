'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentType } from '@exocortex/contracts';

import { useDestructiveConfirmDialog } from '@/components/editor/destructive-confirm';

/** What the question needs to know about the page going into the trash. */
export interface ArchiveTarget {
  type: DocumentType;
  title: string;
  /** Active rows of a database, when known. */
  rowCount?: number | null;
}

/**
 * Asks before a database goes into the trash (issue #330).
 *
 * A database takes every one of its rows with it, and the menu that does it
 * sits a few pixels from the one that trashes a single row. So the question
 * names the database and how many rows go along, which is the one fact that
 * tells somebody they picked the wrong menu. Any other page goes without a
 * question, as it always has: it is one click back from the trash.
 */
export function useArchiveConfirm(): {
  confirmArchive: (target: ArchiveTarget) => Promise<boolean>;
  element: React.ReactNode;
} {
  const t = useTranslations('shell.archiveConfirm');
  const dialog = useDestructiveConfirmDialog();
  const { confirm } = dialog;

  const confirmArchive = React.useCallback(
    async (target: ArchiveTarget): Promise<boolean> => {
      if (target.type !== 'COLLECTION') return true;
      const title = target.title.trim() === '' ? t('untitled') : target.title;
      const rowCount = target.rowCount;
      return confirm({
        title: t('databaseTitle', { title }),
        description:
          rowCount === undefined || rowCount === null
            ? t('databaseDescriptionUnknown')
            : t('databaseDescription', { count: rowCount }),
        confirmLabel: t('databaseConfirm'),
      });
    },
    [confirm, t],
  );

  return { confirmArchive, element: dialog.element };
}
