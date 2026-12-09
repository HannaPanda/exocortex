import { type Node as PmNode } from '@tiptap/pm/model';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DestructiveConfirmRequest } from './destructive-confirm';

/**
 * What is about to be lost with a table, without the words for it.
 *
 * The sentence is written by `useTableRemovalWarning` in the reader's language;
 * this stays a pure description, so it can be tested without a translator.
 */
export interface TableRemoval {
  rows: number;
  columns: number;
}

/**
 * The size of the table the table toolbar's "Tabelle löschen" would remove.
 *
 * That button is the one deletion that still asks (issue #91): it sits a few
 * pixels from "Spalte löschen", so the click that loses a table is easily one
 * that meant something smaller. A block deleted on purpose (the handle's menu,
 * its `Entf`, the selection toolbar) goes straight away since issue #365, and
 * `Strg+Z` brings it back.
 */
export function describeTableRemoval(table: PmNode): TableRemoval {
  const rows = table.childCount;
  const columns = rows === 0 ? 0 : table.child(0).childCount;
  return { rows, columns };
}

/**
 * The question to ask before a table is deleted, in the reader's language.
 *
 * The description says what disappears (the table's size) and then how to get
 * it back.
 */
export function useTableRemovalWarning(): (removal: TableRemoval) => DestructiveConfirmRequest {
  const t = useTranslations('editor.blockRemoval');
  return React.useCallback(
    (removal: TableRemoval): DestructiveConfirmRequest => ({
      title: t('title.table'),
      description: `${t('table', { rows: removal.rows, columns: removal.columns })} ${t('undoHint')}`,
    }),
    [t],
  );
}
