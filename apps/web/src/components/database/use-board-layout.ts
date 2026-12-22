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
  /** Shows every card of a limited column, or its first ones again; not stored. */
  toggleExpanded: (columnId: string) => void;
  /** Keeps a card just moved or made in sight, whatever its column's limit. */
  follow: (rowId: string) => void;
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
  const [followed, setFollowed] = React.useState<ReadonlySet<string>>(new Set());
  const settings = view.config.boardColumns;
  // A limit or an order just chosen, here or in the palette, applies at once:
  // what was kept in sight before it does not hold it off.
  const [appliedSettings, setAppliedSettings] = React.useState(settings);
  if (appliedSettings !== settings) {
    setAppliedSettings(settings);
    setFollowed(new Set());
    setExpanded(new Set([...expanded].filter((id) => settings[id] === appliedSettings[id])));
  }
  const { shown, hidden } = React.useMemo(
    () => layOutColumns(columns, settings, properties, expanded, followed),
    [columns, expanded, followed, properties, settings],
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
    follow: (rowId) => setFollowed((current) => new Set(current).add(rowId)),
    toggleExpanded: (columnId) => {
      const column = shown.find((entry) => entry.id === columnId);
      if (column === undefined) return;
      const next = new Set(expanded);
      if (column.rows.length < column.total) {
        next.add(columnId);
      } else {
        next.delete(columnId);
        const here = new Set(column.rows.map((row) => row.document.id));
        setFollowed((current) => new Set([...current].filter((id) => !here.has(id))));
      }
      setExpanded(next);
    },
  };
}
