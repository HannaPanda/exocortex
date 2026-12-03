'use client';

import {
  EyeIcon,
  EyeOffIcon,
  LayoutListIcon,
  MoveHorizontalIcon,
  PlusIcon,
  TextIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseView, type DatabaseViewType } from '@exocortex/contracts';

import { findViewTable, fitAllColumnWidths } from '@/components/database/column-fit';
import { type DatabaseDescriptionState } from '@/components/database/database-description';
import { showRowIconsOf } from '@/components/database/table-columns';
import {
  useCreateDatabaseRow,
  useCreateDatabaseView,
  useUpdateDatabaseView,
  useUpdateDatabaseViewColumnWidths,
} from '@/lib/api/database-queries';

import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';
const VIEW_TYPES: readonly DatabaseViewType[] = ['TABLE', 'BOARD', 'GALLERY', 'CALENDAR'];
const NONE: readonly PaletteCommand[] = [];

/**
 * What the palette offers on an open database (issue #148): a new row,
 * "Neue Ansicht → Board", "Ansicht wechseln → <name>", and on a table view
 * "Spaltenbreiten an Inhalt anpassen" (issue #333) and the row icons in the
 * name column switched on or off (issue #348).
 *
 * Only for the database that is the page. An embedded one is a block inside
 * somebody's text, and a page with three of them would offer three "Neue
 * Zeile" nobody could tell apart.
 */
export function useDatabaseCommands({
  documentId,
  views,
  activeViewId,
  onSelectView,
  readOnly,
  enabled,
  description,
}: {
  documentId: string;
  views: readonly DatabaseView[] | undefined;
  activeViewId: string | null;
  onSelectView: (viewId: string) => void;
  readOnly: boolean;
  enabled: boolean;
  /** The database's description (issue #341): edit it, fold it away or back. */
  description: DatabaseDescriptionState;
}): void {
  const t = useTranslations('shell.paletteCommands.database');
  const tViewTypes = useTranslations('database.viewTypes');
  const tRows = useTranslations('database.rows');
  const createRow = useCreateDatabaseRow(documentId);
  const createView = useCreateDatabaseView(documentId);
  const updateColumnWidths = useUpdateDatabaseViewColumnWidths(documentId, activeViewId ?? '');
  const updateView = useUpdateDatabaseView(documentId);
  const latest = useLatest({
    createRow,
    createView,
    onSelectView,
    updateColumnWidths,
    updateView,
    description,
  });
  const descriptionWritten = description.description !== null;
  const descriptionHidden = description.hidden;

  const commands = React.useMemo(() => {
    if (!enabled || views === undefined) return NONE;
    const list: PaletteCommand[] = [];
    // Two questions, each with its answers: which view, and which kind of new
    // one. Both searchable, so a view's name alone finds it.
    const others: PaletteCommand[] = views
      .filter((view) => view.id !== activeViewId)
      .map((view) => ({
        id: `database-view-${view.id}`,
        group: 'page',
        label: view.name,
        icon: <EyeIcon className={ICON} />,
        keywords: keywordsOf(t('showViewKeywords')),
        run: () => latest.current.onSelectView(view.id),
      }));
    if (others.length > 0) {
      list.push({
        id: 'database-view',
        group: 'page',
        label: t('showView'),
        placeholder: t('showViewPlaceholder'),
        icon: <EyeIcon className={ICON} />,
        keywords: keywordsOf(t('showViewKeywords')),
        searchable: true,
        children: () => others,
      });
    }
    if (readOnly) return list;

    const kinds: PaletteCommand[] = VIEW_TYPES.map((type) => ({
      id: `database-new-view-${type}`,
      group: 'create',
      label: tViewTypes(type),
      icon: <LayoutListIcon className={ICON} />,
      keywords: keywordsOf(t('newViewKeywords')),
      run: () => {
        void latest.current.createView
          .mutateAsync({ type, name: tViewTypes(type) })
          .then((view) => latest.current.onSelectView(view.id));
      },
    }));
    list.push(
      {
        id: 'database-new-row',
        group: 'create',
        label: t('newRow'),
        icon: <PlusIcon className={ICON} />,
        keywords: keywordsOf(t('newRowKeywords')),
        run: () => latest.current.createRow.mutate({ title: tRows('untitled'), values: [] }),
      },
      {
        id: 'database-new-view',
        group: 'create',
        label: t('newView'),
        placeholder: t('newViewPlaceholder'),
        icon: <LayoutListIcon className={ICON} />,
        keywords: keywordsOf(t('newViewKeywords')),
        searchable: true,
        children: () => kinds,
      },
    );
    list.push({
      id: 'database-edit-description',
      group: 'page',
      label: t('editDescription'),
      icon: <TextIcon className={ICON} />,
      keywords: keywordsOf(t('editDescriptionKeywords')),
      run: () => latest.current.description.startEditing(),
    });
    if (descriptionWritten) {
      list.push({
        id: 'database-toggle-description',
        group: 'page',
        label: descriptionHidden ? t('showDescription') : t('hideDescription'),
        icon: descriptionHidden ? <EyeIcon className={ICON} /> : <EyeOffIcon className={ICON} />,
        keywords: keywordsOf(t('toggleDescriptionKeywords')),
        run: () => latest.current.description.toggleHidden(),
      });
    }
    const active = views.find((view) => view.id === activeViewId);
    if (active?.type === 'TABLE') {
      list.push({
        id: 'database-fit-column-widths',
        group: 'page',
        label: t('fitColumnWidths'),
        icon: <MoveHorizontalIcon className={ICON} />,
        keywords: keywordsOf(t('fitColumnWidthsKeywords')),
        run: () => {
          // Only the database that is the page offers commands, so its table
          // is the one in the document.
          const table = findViewTable(document, active.id);
          if (table === null) return;
          latest.current.updateColumnWidths(
            fitAllColumnWidths(table, active.config.columnWidths ?? {}),
          );
        },
      });
      const iconsShown = showRowIconsOf(active);
      list.push({
        id: 'database-toggle-row-icons',
        group: 'page',
        label: iconsShown ? t('hideRowIcons') : t('showRowIcons'),
        icon: iconsShown ? <EyeOffIcon className={ICON} /> : <EyeIcon className={ICON} />,
        keywords: keywordsOf(t('toggleRowIconsKeywords')),
        run: () =>
          latest.current.updateView.mutate({
            viewId: active.id,
            request: { config: { showRowIcons: !iconsShown } },
          }),
      });
    }
    return list;
  }, [
    activeViewId,
    descriptionHidden,
    descriptionWritten,
    enabled,
    latest,
    readOnly,
    t,
    tRows,
    tViewTypes,
    views,
  ]);

  usePaletteContribution('database', commands);
}
