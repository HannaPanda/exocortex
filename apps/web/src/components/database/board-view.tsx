'use client';

import {
  CopyIcon,
  KanbanIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseProperty, type DatabaseRow, type DatabaseView } from '@exocortex/contracts';
import {
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  ErrorState,
  LoadingState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

import {
  useCreateDatabaseRow,
  useDatabaseRows,
  useDuplicateDatabaseRows,
  useTrashDatabaseRows,
  useUpdateDatabaseRowValues,
  useUpdateDatabaseView,
} from '@/lib/api/database-queries';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { PropertyValueDisplay } from './cells';
import { OPTION_COLOR_BG_CLASS, OPTION_COLOR_TEXT_CLASS } from './property-types';
import { RowPeekLink, useRowPeek, useRowPeekOrder } from './row-peek';

interface BoardViewProps {
  workspaceId: string;
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  readOnly: boolean;
}

const NO_VALUE_COLUMN = '__no_value__';

/**
 * The cards in the order the board shows them: column by column, in the
 * order of the property's options and the column without a value last, and
 * top to bottom in each.
 */
function boardRowOrder(rows: readonly DatabaseRow[], groupProperty: DatabaseProperty): string[] {
  const valueOf = (row: DatabaseRow): string =>
    (row.values.find((entry) => entry.propertyId === groupProperty.id)?.value as
      string | null | undefined) ?? NO_VALUE_COLUMN;
  const columns = [...groupProperty.options.map((option) => option.id), NO_VALUE_COLUMN];
  return columns.flatMap((column) =>
    rows.filter((row) => valueOf(row) === column).map((row) => row.document.id),
  );
}

/**
 * Groups rows into columns by a SELECT property's value. Card reorder within
 * or across columns reuses `documents.move`/row-value updates rather than a
 * dedicated board endpoint — see ADR-011: a row is a `Document`, so it
 * already has an `orderKey` and the existing move/update-values routes cover
 * both "reorder in place" and "move to another column".
 */
export function BoardView({ workspaceId, documentId, view, properties, readOnly }: BoardViewProps) {
  const groupProperty = properties.find((property) => property.id === view.groupByPropertyId);
  const selectProperties = properties.filter((property) => property.type === 'SELECT');
  const updateView = useUpdateDatabaseView(documentId);
  const t = useTranslations('database.board');

  if (groupProperty === undefined) {
    return (
      <EmptyState
        className="flex-1"
        icon={KanbanIcon}
        title={t('notGroupedTitle')}
        description={
          selectProperties.length === 0 ? t('noSelectProperty') : t('chooseGroupProperty')
        }
      >
        {selectProperties.length === 0 ? null : (
          <Select
            value={null}
            onValueChange={(propertyId: string | null) => {
              if (propertyId === null) return;
              updateView.mutate({ viewId: view.id, request: { groupByPropertyId: propertyId } });
            }}
          >
            <SelectTrigger className="w-56" data-testid="board-group-by">
              <SelectValue>
                {(value: string | null) =>
                  value === null
                    ? t('choosePropertyPlaceholder')
                    : selectProperties.find((p) => p.id === value)?.name
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {selectProperties.map((property) => (
                <SelectItem key={property.id} value={property.id}>
                  {property.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </EmptyState>
    );
  }

  return (
    <BoardColumns
      workspaceId={workspaceId}
      documentId={documentId}
      view={view}
      properties={properties}
      groupProperty={groupProperty}
      readOnly={readOnly}
    />
  );
}

function BoardColumns({
  workspaceId,
  documentId,
  view,
  properties,
  groupProperty,
  readOnly,
}: {
  workspaceId: string;
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  groupProperty: DatabaseProperty;
  readOnly: boolean;
}) {
  const t = useTranslations('database.board');
  const tRows = useTranslations('database.rows');
  const rowsQuery = useDatabaseRows(documentId, { viewId: view.id, limit: 100 });
  const createRow = useCreateDatabaseRow(documentId);
  const peek = useRowPeek();
  // The panel steps through the cards column by column, top to bottom, the
  // way the board is read (issue #332).
  const rowOrder = React.useMemo(
    () => boardRowOrder(rowsQuery.data?.rows ?? [], groupProperty),
    [groupProperty, rowsQuery.data],
  );
  useRowPeekOrder(rowOrder);
  const updateValues = useUpdateDatabaseRowValues(documentId);
  // The card menu carries the row actions of the table's handle that fit a
  // card (issue #244); selecting several cards is the table's.
  const tRow = useTranslations('database.rowActions');
  const duplicateRows = useDuplicateDatabaseRows(documentId);
  const trashRows = useTrashDatabaseRows(documentId);
  const hrefs = useDocumentHrefs();
  const copyLink = (row: DatabaseRow): void => {
    void window.navigator.clipboard.writeText(
      `${window.location.origin}${hrefs.href(workspaceId, row.document.id, row.document.type)}`,
    );
  };

  if (rowsQuery.isPending) return <LoadingState variant="skeleton" rows={4} label={t('loading')} />;
  if (rowsQuery.isError)
    return <ErrorState title={t('loadFailed')} onRetry={() => void rowsQuery.refetch()} />;

  const otherProperties = properties
    .filter((property) => property.id !== groupProperty.id)
    .slice(0, 3);

  const propertyValue = (row: DatabaseRow, propertyId: string) =>
    row.values.find((entry) => entry.propertyId === propertyId)?.value ?? null;

  const columnValue = (row: DatabaseRow): string =>
    (propertyValue(row, groupProperty.id) as string | null) ?? NO_VALUE_COLUMN;

  const rowsByColumn = new Map<string, DatabaseRow[]>();
  for (const row of rowsQuery.data.rows) {
    const key = columnValue(row);
    const list = rowsByColumn.get(key);
    if (list === undefined) rowsByColumn.set(key, [row]);
    else list.push(row);
  }

  const columns = [
    ...groupProperty.options.map((option) => ({
      id: option.id,
      label: option.label,
      color: option.color,
    })),
    { id: NO_VALUE_COLUMN, label: t('noValue'), color: 'gray' as const },
  ];

  const moveRow = (row: DatabaseRow, targetOptionId: string) => {
    updateValues.mutate({
      rowId: row.document.id,
      request: {
        values: [
          {
            propertyId: groupProperty.id,
            value: targetOptionId === NO_VALUE_COLUMN ? null : targetOptionId,
          },
        ],
      },
    });
  };

  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3">
      {columns.map((column) => {
        const rows = rowsByColumn.get(column.id) ?? [];
        return (
          <div
            key={column.id}
            className="flex w-64 shrink-0 flex-col gap-2 rounded-lg bg-surface p-2"
          >
            <div className="flex items-center justify-between px-1">
              {column.id === NO_VALUE_COLUMN ? (
                <span className="text-xs font-medium text-muted-foreground">{column.label}</span>
              ) : (
                <Badge
                  variant="outline"
                  className={cn(
                    'border-transparent',
                    OPTION_COLOR_BG_CLASS[column.color],
                    OPTION_COLOR_TEXT_CLASS[column.color],
                  )}
                >
                  {column.label}
                </Badge>
              )}
              <span className="text-xs text-muted-foreground">{rows.length}</span>
            </div>

            <div className="flex flex-col gap-1.5">
              {rows.map((row) => (
                <div
                  key={row.document.id}
                  className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2"
                >
                  <div className="flex items-start justify-between gap-1">
                    <RowPeekLink
                      workspaceId={workspaceId}
                      rowId={row.document.id}
                      className="min-w-0 flex-1 truncate text-sm font-medium hover:underline"
                    >
                      {row.document.title}
                    </RowPeekLink>
                    {readOnly ? null : (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button variant="ghost" size="icon-sm" aria-label={t('moveCard')}>
                              <MoreHorizontalIcon className="size-3.5" />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="end">
                          {columns
                            .filter((target) => target.id !== column.id)
                            .map((target) => (
                              <DropdownMenuItem
                                key={target.id}
                                onClick={() => moveRow(row, target.id)}
                              >
                                {t('moveTo', { column: target.label })}
                              </DropdownMenuItem>
                            ))}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            data-testid="card-duplicate"
                            onClick={() => duplicateRows.mutate([row.document.id])}
                          >
                            <CopyIcon /> {tRow('duplicate')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            data-testid="card-copy-link"
                            onClick={() => copyLink(row)}
                          >
                            <LinkIcon /> {tRow('copyLink')}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            data-testid="card-trash"
                            onClick={() => trashRows.mutate([row.document.id])}
                          >
                            <Trash2Icon /> {tRow('trash')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                  {otherProperties.map((property) => (
                    <PropertyValueDisplay
                      key={property.id}
                      property={property}
                      value={propertyValue(row, property.id)}
                      row={row}
                    />
                  ))}
                </div>
              ))}

              {readOnly ? null : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start text-muted-foreground"
                  onClick={() =>
                    void createRow
                      .mutateAsync({
                        title: tRows('untitled'),
                        values:
                          column.id === NO_VALUE_COLUMN
                            ? []
                            : [{ propertyId: groupProperty.id, value: column.id }],
                      })
                      // A new card opens beside the board, its name selected
                      // (issue #239).
                      .then((created) => peek?.open(created.document.id, { selectTitle: true }))
                  }
                >
                  <PlusIcon /> {t('newCard')}
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
