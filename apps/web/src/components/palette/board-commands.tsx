'use client';

import { KanbanSquareIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DatabaseBoardColumn,
  type DatabaseProperty,
  type DatabaseView,
} from '@exocortex/contracts';

import { NO_VALUE_COLUMN } from '@/components/database/board-cards';
import {
  boardSortColumns,
  COLUMN_LIMITS,
  optionBehind,
  withColumnSetting,
} from '@/components/database/board-layout';
import { sortableColumns } from '@/components/database/sort-rules';
import {
  useUpdateDatabaseBoardColumns,
  useUpdateDatabasePropertyOption,
} from '@/lib/api/database-queries';

import { useLatest } from './contributions';
import { keywordsOf, type PaletteCommand, type PaletteMenuCommand } from './palette-command';

const ICON = <KanbanSquareIcon className="size-4 text-muted-foreground" />;

/**
 * "Board-Spalte einstellen → Erledigt → Spalte ausblenden" (issue #453): what
 * the menu in a column's header offers, for the board that is the page. Null
 * where the open view is no grouped board.
 */
export function useBoardColumnCommand(
  documentId: string,
  view: DatabaseView | undefined,
  properties: readonly DatabaseProperty[],
): PaletteCommand | null {
  const t = useTranslations('shell.paletteCommands.database');
  const tBoard = useTranslations('database.board');
  const tSorts = useTranslations('database.sorts');
  const tTable = useTranslations('database.table');
  const updateColumns = useUpdateDatabaseBoardColumns(documentId, view?.id ?? '');
  const updateOption = useUpdateDatabasePropertyOption(documentId);
  const latest = useLatest({ updateColumns, updateOption });

  return React.useMemo(() => {
    const group = properties.find((property) => property.id === view?.groupByPropertyId);
    if (view?.type !== 'BOARD' || group === undefined) return null;
    const settings = view.config.boardColumns;
    const optionIds = group.options.map((option) => option.id);
    const shownIds = optionIds.filter((id) => settings[id]?.hidden !== true);

    const sortColumns = sortableColumns(tTable('nameColumn'), boardSortColumns(properties));
    const sortChoices = sortColumns.flatMap(({ key, name }) => [
      {
        propertyId: key,
        direction: 'asc' as const,
        label: `${name}: ${tSorts('ascending')}`,
      },
      {
        propertyId: key,
        direction: 'desc' as const,
        label: `${name}: ${tSorts('descending')}`,
      },
    ]);

    const settingsOf = (columnId: string): PaletteCommand[] => {
      const item = (key: string, label: string, run: () => void): PaletteCommand => ({
        id: `database-board-${columnId}-${key}`,
        group: 'page',
        label,
        icon: ICON,
        keywords: [],
        run,
      });
      const menu = (
        key: string,
        label: string,
        children: PaletteCommand[],
      ): PaletteMenuCommand => ({
        id: `database-board-${columnId}-${key}`,
        group: 'page',
        label,
        placeholder: label,
        icon: ICON,
        keywords: [],
        children: () => children,
      });
      const set = (change: {
        [Key in keyof DatabaseBoardColumn]: DatabaseBoardColumn[Key] | undefined;
      }): void =>
        latest.current.updateColumns((current) =>
          withColumnSetting(current, properties, columnId, change),
        );
      if (settings[columnId]?.hidden === true) {
        return [item('show', t('boardColumnShow'), () => set({ hidden: undefined }))];
      }
      const list = [
        item('hide', tBoard('columnHide'), () => set({ hidden: true })),
        menu('sort', tBoard('columnSort'), [
          item('sort-none', tBoard('columnSortNone'), () => set({ sort: undefined })),
          ...sortChoices.map(({ propertyId, direction, label }) =>
            item(`sort-${propertyId}-${direction}`, label, () =>
              set({ sort: { propertyId, direction } }),
            ),
          ),
        ]),
        menu('limit', tBoard('columnLimit'), [
          item('limit-none', tBoard('columnLimitNone'), () => set({ limit: undefined })),
          ...COLUMN_LIMITS.map((count) =>
            item(`limit-${count}`, tBoard('columnLimitCount', { count }), () =>
              set({ limit: count }),
            ),
          ),
        ]),
      ];
      for (const side of ['left', 'right'] as const) {
        const afterOptionId = optionBehind(optionIds, shownIds, columnId, side);
        if (afterOptionId === undefined) continue;
        list.push(
          item(side, tBoard(side === 'left' ? 'columnLeft' : 'columnRight'), () =>
            latest.current.updateOption.mutate({
              propertyId: group.id,
              optionId: columnId,
              request: { afterOptionId },
            }),
          ),
        );
      }
      return list;
    };

    return {
      id: 'database-board-column',
      group: 'page',
      label: t('boardColumn'),
      placeholder: t('boardColumnPlaceholder'),
      icon: ICON,
      keywords: keywordsOf(t('boardColumnKeywords')),
      children: () =>
        [...group.options, { id: NO_VALUE_COLUMN, label: tBoard('noValue') }].map((column) => ({
          id: `database-board-${column.id}`,
          group: 'page' as const,
          label: column.label,
          placeholder: t('boardColumnSettingPlaceholder'),
          icon: ICON,
          keywords: [],
          children: () => settingsOf(column.id),
        })),
    };
  }, [latest, properties, t, tBoard, tSorts, tTable, view]);
}
