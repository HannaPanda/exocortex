'use client';

import {
  BellIcon,
  BellOffIcon,
  EyeIcon,
  EyeOffIcon,
  LayoutListIcon,
  MoveHorizontalIcon,
  PaletteIcon,
  PlusIcon,
  TextIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DatabaseProperty,
  type DatabaseView,
  type DatabaseViewType,
} from '@exocortex/contracts';

import { isCalendarColorType } from '@/components/database/calendar/entries';
import { findViewTable, fitAllColumnWidths } from '@/components/database/column-fit';
import { showRowIconsOf } from '@/components/database/table-columns';
import { type PageDescriptionState } from '@/components/document/page-description';
import {
  useCreateDatabaseRow,
  useCreateDatabaseView,
  useUpdateDatabaseView,
  useUpdateDatabaseViewColumnWidths,
} from '@/lib/api/database-queries';
import {
  useDatabaseDateReminders,
  useRemoveDatabaseDateReminder,
  useSetDatabaseDateReminder,
} from '@/lib/api/date-reminder-queries';

import { useBoardColumnCommand } from './board-commands';
import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';
const VIEW_TYPES: readonly DatabaseViewType[] = ['TABLE', 'BOARD', 'GALLERY', 'CALENDAR'];
const NONE: readonly PaletteCommand[] = [];

/**
 * What the palette offers on an open database (issue #148): a new row,
 * "Neue Ansicht → Board", "Ansicht wechseln → <name>", and on a table view
 * "Spaltenbreiten an Inhalt anpassen" (issue #333) and the row icons in the
 * name column switched on or off (issue #348), on a calendar the column it
 * is coloured by (issue #408), on a board what each column is set to
 * (issue #453).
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
  properties = [],
}: {
  documentId: string;
  views: readonly DatabaseView[] | undefined;
  activeViewId: string | null;
  onSelectView: (viewId: string) => void;
  readOnly: boolean;
  enabled: boolean;
  /** The database's description (issue #341): edit it, fold it away or back. */
  description: PageDescriptionState;
  /** The database's columns: a DATE one can remind (issue #372). */
  properties?: readonly DatabaseProperty[];
}): void {
  const t = useTranslations('shell.paletteCommands.database');
  const tViewTypes = useTranslations('database.viewTypes');
  const tRows = useTranslations('database.rows');
  const createRow = useCreateDatabaseRow(documentId);
  const createView = useCreateDatabaseView(documentId);
  const updateColumnWidths = useUpdateDatabaseViewColumnWidths(documentId, activeViewId ?? '');
  const updateView = useUpdateDatabaseView(documentId);
  const dateColumns = React.useMemo(
    () => properties.filter((property) => property.type === 'DATE'),
    [properties],
  );
  const reminders = useDatabaseDateReminders(
    documentId,
    enabled && !readOnly && dateColumns.length > 0,
  );
  const setReminder = useSetDatabaseDateReminder(documentId);
  const removeReminder = useRemoveDatabaseDateReminder(documentId);
  const latest = useLatest({
    setReminder,
    removeReminder,
    createRow,
    createView,
    onSelectView,
    updateColumnWidths,
    updateView,
    description,
  });
  const boardColumn = useBoardColumnCommand(
    documentId,
    views?.find((view) => view.id === activeViewId),
    properties,
  );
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
    // "An Datum erinnern → Abgabe" switches the reader's own reminder on a
    // date column (issue #372); the column's menu is where it is tuned.
    if (!readOnly && reminders.data !== undefined && dateColumns.length > 0) {
      const reminded = new Set(reminders.data.map((reminder) => reminder.propertyId));
      list.push({
        id: 'database-date-reminder',
        group: 'page',
        label: t('dateReminder'),
        placeholder: t('dateReminderPlaceholder'),
        icon: <BellIcon className={ICON} />,
        keywords: keywordsOf(t('dateReminderKeywords')),
        searchable: true,
        children: () =>
          dateColumns.map((property) => {
            const on = reminded.has(property.id);
            return {
              id: `database-date-reminder-${property.id}`,
              group: 'page',
              label: on
                ? t('dateReminderOff', { name: property.name })
                : t('dateReminderOn', { name: property.name }),
              icon: on ? <BellOffIcon className={ICON} /> : <BellIcon className={ICON} />,
              keywords: [],
              run: () => {
                if (on) latest.current.removeReminder.mutate(property.id);
                else latest.current.setReminder.mutate({ propertyId: property.id, request: {} });
              },
            };
          }),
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
    if (boardColumn !== null) list.push(boardColumn);
    // "Kalender färben nach → Art" (issue #408): the calendar's colour column,
    // the second setting of its view menu besides the date column.
    const colorColumns = properties.filter((property) => isCalendarColorType(property.type));
    if (active?.type === 'CALENDAR' && colorColumns.length > 0) {
      const choose = (colorPropertyId: string | null) =>
        latest.current.updateView.mutate({
          viewId: active.id,
          request: { config: { colorPropertyId } },
        });
      list.push({
        id: 'database-calendar-color',
        group: 'page',
        label: t('calendarColor'),
        placeholder: t('calendarColorPlaceholder'),
        icon: <PaletteIcon className={ICON} />,
        keywords: keywordsOf(t('calendarColorKeywords')),
        searchable: true,
        children: () => [
          {
            id: 'database-calendar-color-none',
            group: 'page',
            label: t('calendarColorNone'),
            icon: <PaletteIcon className={ICON} />,
            keywords: [],
            run: () => choose(null),
          },
          ...colorColumns.map((property) => ({
            id: `database-calendar-color-${property.id}`,
            group: 'page' as const,
            label: property.name,
            icon: <PaletteIcon className={ICON} />,
            keywords: [],
            run: () => choose(property.id),
          })),
        ],
      });
    }
    return list;
  }, [
    activeViewId,
    boardColumn,
    dateColumns,
    reminders.data,
    descriptionHidden,
    descriptionWritten,
    enabled,
    latest,
    properties,
    readOnly,
    t,
    tRows,
    tViewTypes,
    views,
  ]);

  usePaletteContribution('database', commands);
}
