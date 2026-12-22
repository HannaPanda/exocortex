import * as React from 'react';

import { type DatabaseProperty, type DatabaseView } from '@exocortex/contracts';

import {
  useUpdateDatabaseBoardColumns,
  useUpdateDatabasePropertyOption,
} from '@/lib/api/database-queries';

import { type CardColumn, NO_VALUE_COLUMN } from './board-cards';
import { type BoardColumnActions } from './board-column-header';
import { layOutColumns, optionBehind, type ShownColumn, withColumnSetting } from './board-layout';

export interface BoardLayout {
  shown: ShownColumn[];
  hidden: ShownColumn[];
  settings: DatabaseView['config']['boardColumns'];
  actions: BoardColumnActions | null;
  expanded: ReadonlySet<string>;
  /** Shows every card of a limited column, or its first ones again; not stored. */
  toggleExpanded: (columnId: string) => void;
  /** Shows every card of a column, for one just put behind its limit. */
  reveal: (columnId: string) => void;
}

/** The board's columns as its view sets them, and what changes that (issue #453). */
export function useBoardLayout({
  documentId,
  view,
  properties,
  groupProperty,
  columns,
  readOnly,
}: {
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  groupProperty: DatabaseProperty;
  columns: readonly CardColumn[];
  readOnly: boolean;
}): BoardLayout {
  const updateColumns = useUpdateDatabaseBoardColumns(documentId, view.id);
  const updateOption = useUpdateDatabasePropertyOption(documentId);
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());
  const settings = view.config.boardColumns;
  const { shown, hidden } = React.useMemo(
    () => layOutColumns(columns, settings, properties, expanded),
    [columns, expanded, properties, settings],
  );
  const actions: BoardColumnActions | null = readOnly
    ? null
    : {
        set: (columnId, change) =>
          updateColumns((current) => withColumnSetting(current, properties, columnId, change)),
        move: (columnId, side) => {
          const behind = optionBehind(
            groupProperty.options.map((option) => option.id),
            shown.map((column) => column.id),
            columnId,
            side,
          );
          if (columnId === NO_VALUE_COLUMN || behind === undefined) return null;
          return () =>
            updateOption.mutate({
              propertyId: groupProperty.id,
              optionId: columnId,
              request: { afterOptionId: behind },
            });
        },
      };
  return {
    shown,
    hidden,
    settings,
    actions,
    expanded,
    reveal: (columnId) => setExpanded((current) => new Set(current).add(columnId)),
    toggleExpanded: (columnId) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(columnId)) next.add(columnId);
        return next;
      }),
  };
}
