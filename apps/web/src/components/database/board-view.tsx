'use client';

import { KanbanIcon, PlusIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { type DatabaseProperty, type DatabaseRow, type DatabaseView } from '@exocortex/contracts';
import {
  Badge,
  Button,
  cn,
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
  useUpdateDatabaseView,
} from '@/lib/api/database-queries';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { BoardCard, type BoardCardActions } from './board-card';
import {
  cardColumns,
  type CardSlot,
  moveToSlot,
  NO_VALUE_COLUMN,
  placesIn,
  slotOfCard,
} from './board-cards';
import { optionBadgeClass } from './property-types';
import { useRowPeek, useRowPeekOrder } from './row-peek';
import { useBoardMoves } from './use-board-moves';
import { BOARD_COLUMN_ATTRIBUTE, type CarryChange, useCardDrag } from './use-card-drag';

interface BoardViewProps {
  workspaceId: string;
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  readOnly: boolean;
}

/**
 * Groups rows into columns by a SELECT property's value. A card moves
 * by the two routes a row already has, its values and the page move, rather
 * than by a board endpoint of its own: a row is a `Document` (ADR-011), so its
 * place in a column is its `orderKey` among its siblings.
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

/** Stable, so the moves laid over the rows are not rebuilt while they load. */
const NO_ROWS: DatabaseRow[] = [];

function BoardColumns({
  workspaceId,
  documentId,
  view,
  properties,
  groupProperty,
  readOnly,
}: BoardViewProps & { groupProperty: DatabaseProperty }) {
  const t = useTranslations('database.board');
  const hintId = React.useId();
  const rowsQuery = useDatabaseRows(documentId, { viewId: view.id, limit: 100 });
  const moves = useBoardMoves(documentId, rowsQuery.data?.rows ?? NO_ROWS);
  const { rows } = moves;
  const columns = React.useMemo(() => cardColumns(rows, groupProperty), [groupProperty, rows]);
  // The panel steps through the cards column by column, top to bottom, the
  // way the board is read (issue #332).
  const rowOrder = React.useMemo(
    () => columns.flatMap((column) => column.rows.map((row) => row.document.id)),
    [columns],
  );
  useRowPeekOrder(rowOrder);
  // A sorted view has no order of its own to drag into; cards only change
  // columns there.
  const sorted = view.sorts.length > 0;
  const [announcement, setAnnouncement] = React.useState('');
  const [sortNotice, setSortNotice] = React.useState(false);

  const titleOf = (rowId: string): string =>
    rows.find((row) => row.document.id === rowId)?.document.title ?? '';
  const labelOf = (columnId: string): string =>
    groupProperty.options.find((option) => option.id === columnId)?.label ?? t('noValue');
  const placeText = (rowId: string, slot: CardSlot): string =>
    sorted
      ? t('placeSorted', { column: labelOf(slot.columnId) })
      : t('place', {
          column: labelOf(slot.columnId),
          position: slot.index + 1,
          count: placesIn(columns, slot.columnId, rowId),
        });

  const moveCard = (rowId: string, slot: CardSlot): void => {
    const from = slotOfCard(columns, rowId);
    const move = moveToSlot(rows, groupProperty, rowId, slot, sorted);
    setSortNotice(
      sorted && move === null && from?.columnId === slot.columnId && from.index !== slot.index,
    );
    if (move !== null) moves.move(move);
    setAnnouncement(t('dropped', { title: titleOf(rowId), place: placeText(rowId, slot) }));
  };
  const announceStep = (change: CarryChange, rowId: string, slot: CardSlot): void => {
    const place = placeText(rowId, slot);
    if (change === 'over') setAnnouncement(place);
    else setAnnouncement(t(change, { title: titleOf(rowId), place }));
  };
  const { boardRef, ghostRef, carry, cardProps, gripProps } = useCardDrag({
    columns,
    onDrop: moveCard,
    onKeyboard: announceStep,
  });
  const actionsFor = useCardActions({ workspaceId, documentId });

  if (rowsQuery.isPending) return <LoadingState variant="skeleton" rows={4} label={t('loading')} />;
  if (rowsQuery.isError)
    return <ErrorState title={t('loadFailed')} onRetry={() => void rowsQuery.refetch()} />;

  const otherProperties = properties
    .filter((property) => property.id !== groupProperty.id)
    .slice(0, 3);
  const slot = carry?.slot ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <BoardNotice
        failure={
          moves.failure === null
            ? null
            : t(moves.failure.inNewColumn ? 'placeFailed' : 'moveFailed', {
                title: titleOf(moves.failure.rowId),
                reason: moves.failure.reason,
              })
        }
        hint={sortNotice ? t('sortedHint') : null}
        onDismiss={() => {
          moves.dismissFailure();
          setSortNotice(false);
        }}
      />
      <div
        ref={boardRef}
        data-testid="board"
        className={cn(
          'flex min-h-0 flex-1 gap-3 overflow-x-auto p-3',
          carry?.by === 'pointer' && 'cursor-grabbing select-none',
        )}
      >
        {columns.map((column) => {
          const targeted = slot?.columnId === column.id;
          const others = column.rows.filter((row) => row.document.id !== carry?.rowId);
          // Between cards a line says where it lands; with no card to stand
          // beside, or no order to choose, the column itself is the answer.
          const line = targeted && !sorted && others.length > 0 ? slot.index : null;
          return (
            <div
              key={column.id}
              {...{ [BOARD_COLUMN_ATTRIBUTE]: column.id }}
              data-testid={`board-column-${column.id}`}
              data-drop-target={targeted ? '' : undefined}
              className={cn(
                'flex w-64 shrink-0 flex-col gap-2 rounded-lg bg-surface p-2',
                targeted && line === null && 'bg-accent ring-1 ring-primary ring-inset',
              )}
            >
              <ColumnHeader
                option={groupProperty.options.find((option) => option.id === column.id)}
                count={column.rows.length}
              />
              <div className="flex flex-col gap-1.5">
                {column.rows.map((row, index) => {
                  const rowId = row.document.id;
                  const place = others.indexOf(row);
                  const edge =
                    line === null || place === -1
                      ? null
                      : line === place
                        ? 'before'
                        : line === others.length && place === line - 1
                          ? 'after'
                          : null;
                  return (
                    <BoardCard
                      key={rowId}
                      workspaceId={workspaceId}
                      row={row}
                      properties={otherProperties}
                      drag={
                        readOnly
                          ? null
                          : {
                              carried: carry?.rowId === rowId ? carry.by : null,
                              hintId,
                              cardProps: cardProps(rowId),
                              gripProps: gripProps(rowId),
                            }
                      }
                      actions={
                        readOnly
                          ? null
                          : {
                              ...actionsFor(row),
                              targets: columns
                                .filter((target) => target.id !== column.id)
                                .map(({ id }) => ({ id, label: labelOf(id) })),
                              // Only the value, as before: the card keeps its
                              // place in the database's order.
                              moveTo: (columnId) =>
                                moves.move({
                                  rowId,
                                  propertyId: groupProperty.id,
                                  columnId,
                                  place: null,
                                }),
                              reorder: sorted
                                ? null
                                : {
                                    up:
                                      index === 0
                                        ? null
                                        : () =>
                                            moveCard(rowId, {
                                              columnId: column.id,
                                              index: index - 1,
                                            }),
                                    down:
                                      index === column.rows.length - 1
                                        ? null
                                        : () =>
                                            moveCard(rowId, {
                                              columnId: column.id,
                                              index: index + 1,
                                            }),
                                  },
                            }
                      }
                      mark={
                        edge === null ? null : (
                          <DropLine edge={edge} follow={carry?.by === 'keyboard'} />
                        )
                      }
                    />
                  );
                })}
                {readOnly ? null : (
                  <NewCardButton
                    documentId={documentId}
                    groupPropertyId={groupProperty.id}
                    columnId={column.id}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {readOnly ? null : (
        <p id={hintId} hidden>
          {t('gripHint')}
        </p>
      )}
      <p className="sr-only" aria-live="assertive" data-testid="board-announcement">
        {announcement}
      </p>
      {carry?.by === 'pointer'
        ? createPortal(
            <div
              ref={ghostRef}
              aria-hidden
              data-testid="board-card-ghost"
              className="pointer-events-none fixed top-0 left-0 z-50 truncate rounded-md border border-border bg-card p-2 text-sm font-medium text-card-foreground shadow-md"
              style={{ width: carry.width }}
            >
              {titleOf(carry.rowId)}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** The row actions of the table's handle that fit a card (issue #244). */
function useCardActions({
  workspaceId,
  documentId,
}: {
  workspaceId: string;
  documentId: string;
}): (row: DatabaseRow) => Pick<BoardCardActions, 'duplicate' | 'copyLink' | 'trash'> {
  const duplicateRows = useDuplicateDatabaseRows(documentId);
  const trashRows = useTrashDatabaseRows(documentId);
  const hrefs = useDocumentHrefs();
  return ({ document: { id, type } }) => ({
    duplicate: () => duplicateRows.mutate([id]),
    copyLink: () =>
      void window.navigator.clipboard.writeText(
        `${window.location.origin}${hrefs.href(workspaceId, id, type)}`,
      ),
    trash: () => trashRows.mutate([id]),
  });
}

function ColumnHeader({
  option,
  count,
}: {
  option: DatabaseProperty['options'][number] | undefined;
  count: number;
}) {
  const t = useTranslations('database.board');
  return (
    <div className="flex items-center justify-between px-1">
      {option === undefined ? (
        <span className="text-xs font-medium text-muted-foreground">{t('noValue')}</span>
      ) : (
        <Badge variant="outline" className={optionBadgeClass(option.color)}>
          {option.label}
        </Badge>
      )}
      <span className="text-xs text-muted-foreground">{count}</span>
    </div>
  );
}

/**
 * The page tree's amber drop line, in the gap above or below a card. Moved by
 * the keyboard it brings itself into view; under a pointer the board scrolls.
 */
function DropLine({ edge, follow }: { edge: 'before' | 'after'; follow: boolean }) {
  const line = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    if (follow) line.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [follow]);
  return (
    <span
      ref={line}
      aria-hidden
      data-testid="board-drop-line"
      className={cn(
        'pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-primary',
        edge === 'before' ? '-top-1.25' : '-bottom-1.25',
      )}
    />
  );
}

/** Why a card went back, or why it did not move: said above the board. */
function BoardNotice({
  failure,
  hint,
  onDismiss,
}: {
  failure: string | null;
  hint: string | null;
  onDismiss: () => void;
}) {
  const t = useTranslations('database.board');
  const text = failure ?? hint;
  if (text === null) return null;
  return (
    <div
      role={failure === null ? 'status' : 'alert'}
      data-testid="board-notice"
      className={cn(
        'flex items-center gap-1 px-3 pt-2 text-sm',
        failure === null ? 'text-muted-foreground' : 'text-destructive-text',
      )}
    >
      <span className="min-w-0 flex-1">{text}</span>
      <Button variant="ghost" size="icon-sm" aria-label={t('dismiss')} onClick={onDismiss}>
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function NewCardButton({
  documentId,
  groupPropertyId,
  columnId,
}: {
  documentId: string;
  groupPropertyId: string;
  columnId: string;
}) {
  const t = useTranslations('database.board');
  const tRows = useTranslations('database.rows');
  const createRow = useCreateDatabaseRow(documentId);
  const peek = useRowPeek();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="justify-start text-muted-foreground"
      onClick={() =>
        void createRow
          .mutateAsync({
            title: tRows('untitled'),
            values:
              columnId === NO_VALUE_COLUMN
                ? []
                : [{ propertyId: groupPropertyId, value: columnId }],
          })
          // A new card opens beside the board, its name selected (issue #239).
          .then((created) => peek?.open(created.document.id, { selectTitle: true }))
      }
    >
      <PlusIcon /> {t('newCard')}
    </Button>
  );
}
