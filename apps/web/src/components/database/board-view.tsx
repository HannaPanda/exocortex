'use client';

import { KanbanIcon, PlusIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { type DatabaseProperty, type DatabaseRow, type DatabaseView } from '@exocortex/contracts';
import {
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

import { useLatest } from '@/components/palette/contributions';
import {
  useAllDatabaseRows,
  useCreateDatabaseRow,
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
import { BoardColumnHeader, HiddenBoardColumns } from './board-column-header';
import { type ShownColumn } from './board-layout';
import { BoardMoreRows, useGrowingRows } from './more-rows';
import { useRowPeek, useRowPeekOrder } from './row-peek';
import { type BoardLayout, useBoardLayout } from './use-board-layout';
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
  const rowsQuery = useAllDatabaseRows(documentId, view.id);
  const loaded = useGrowingRows(rowsQuery.rows);
  const moves = useBoardMoves(documentId, loaded);
  const { rows } = moves;
  const allColumns = React.useMemo(() => cardColumns(rows, groupProperty), [groupProperty, rows]);
  const layout = useBoardLayout({
    documentId,
    view,
    properties,
    groupProperty,
    columns: allColumns,
    readOnly,
  });
  const columns = layout.shown;
  // The panel steps through the cards column by column, top to bottom, the
  // way the board is read (issue #332).
  const rowOrder = React.useMemo(
    () => columns.flatMap((column) => column.rows.map((row) => row.document.id)),
    [columns],
  );
  useRowPeekOrder(rowOrder);
  // A sorted view has no order of its own to drag into; cards only change
  // columns there.
  const viewSorted = view.sorts.length > 0;
  const isSorted = (columnId: string): boolean =>
    viewSorted || columns.some((column) => column.id === columnId && column.sorted);
  const [announcement, setAnnouncement] = React.useState('');
  const [sortNotice, setSortNotice] = React.useState(false);

  const titleOf = (rowId: string): string =>
    rows.find((row) => row.document.id === rowId)?.document.title ?? '';
  const labelOf = (columnId: string): string =>
    groupProperty.options.find((option) => option.id === columnId)?.label ?? t('noValue');
  const placeText = (rowId: string, slot: CardSlot): string =>
    isSorted(slot.columnId)
      ? t('placeSorted', { column: labelOf(slot.columnId) })
      : t('place', {
          column: labelOf(slot.columnId),
          position: slot.index + 1,
          count: placesIn(columns, slot.columnId, rowId),
        });

  const moveCard = (rowId: string, slot: CardSlot): void => {
    const from = slotOfCard(columns, rowId);
    const sorted = isSorted(slot.columnId);
    const move = moveToSlot(rows, groupProperty, rowId, slot, sorted);
    setSortNotice(
      sorted && move === null && from?.columnId === slot.columnId && from.index !== slot.index,
    );
    if (move !== null) moves.move(move);
    // Let go below the last card shown, it would vanish behind the limit.
    if (slot.index >= (layout.settings[slot.columnId]?.limit ?? Infinity)) {
      layout.reveal(slot.columnId);
    }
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
  // By the ids alone: a move makes new columns, and the same targets. The
  // hidden columns are among them, because a card can still be sent there.
  const columnIds = allColumns.map((column) => column.id).join(' ');
  const targets = React.useMemo(
    () =>
      columnIds.split(' ').map((id) => ({
        id,
        label: groupProperty.options.find((option) => option.id === id)?.label ?? t('noValue'),
      })),
    [columnIds, groupProperty, t],
  );
  const otherProperties = React.useMemo(
    () => properties.filter((property) => property.id !== groupProperty.id).slice(0, 3),
    [groupProperty.id, properties],
  );
  // One object for the board's lifetime, so that a card is drawn again only
  // when something it shows has changed (issue #447).
  const latest = useLatest({ moveCard, moves, actionsFor, cardProps, gripProps });
  const handlers = React.useMemo<BoardCardHandlers>(
    () => ({
      place: (rowId, slot) => latest.current.moveCard(rowId, slot),
      // Only the value, as before: the card keeps its place in the
      // database's order.
      moveTo: (rowId, columnId) =>
        latest.current.moves.move({ rowId, propertyId: groupProperty.id, columnId, place: null }),
      act: (row, run) => run(latest.current.actionsFor(row)),
      cardProps: (rowId) => latest.current.cardProps(rowId),
      gripProps: (rowId) => latest.current.gripProps(rowId),
    }),
    [groupProperty.id, latest],
  );

  if (rowsQuery.isPending) return <LoadingState variant="skeleton" rows={4} label={t('loading')} />;
  if (rowsQuery.isError) return <ErrorState title={t('loadFailed')} onRetry={rowsQuery.refetch} />;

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
      <BoardMoreRows query={rowsQuery} />
      <div
        ref={boardRef}
        data-testid="board"
        className={cn(
          // One grid row as tall as the board or as its longest column, whichever
          // is more, so every column reaches below its last card (issue #453).
          'grid min-h-0 flex-1 auto-cols-[16rem] grid-flow-col justify-start gap-3 overflow-x-auto p-3',
          carry?.by === 'pointer' && 'cursor-grabbing select-none',
        )}
      >
        {columns.map((column) => {
          const targeted = slot?.columnId === column.id;
          const others = column.rows.filter((row) => row.document.id !== carry?.rowId);
          // Between cards a line says where it lands; with no card to stand
          // beside, or no order to choose, the column itself is the answer.
          const sorted = viewSorted || column.sorted;
          const line = targeted && !sorted && others.length > 0 ? slot.index : null;
          return (
            <div
              key={column.id}
              {...{ [BOARD_COLUMN_ATTRIBUTE]: column.id }}
              data-testid={`board-column-${column.id}`}
              data-drop-target={targeted ? '' : undefined}
              className={cn(
                'flex flex-col gap-2 rounded-lg bg-surface p-2',
                targeted && line === null && 'bg-accent ring-1 ring-primary ring-inset',
              )}
            >
              <BoardColumnHeader
                column={column}
                option={groupProperty.options.find((option) => option.id === column.id)}
                settings={layout.settings[column.id] ?? {}}
                properties={properties}
                actions={layout.actions}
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
                    <BoardCardItem
                      key={rowId}
                      workspaceId={workspaceId}
                      row={row}
                      properties={otherProperties}
                      readOnly={readOnly}
                      columnId={column.id}
                      index={index}
                      last={index === column.rows.length - 1}
                      sorted={sorted}
                      targets={targets}
                      hintId={hintId}
                      carried={carry?.rowId === rowId ? carry.by : null}
                      edge={edge}
                      followEdge={edge !== null && carry?.by === 'keyboard'}
                      handlers={handlers}
                    />
                  );
                })}
                <MoreCardsButton column={column} layout={layout} />
                {readOnly ? null : (
                  <NewCardButton
                    documentId={documentId}
                    groupPropertyId={groupProperty.id}
                    columnId={column.id}
                    onCreated={() => layout.reveal(column.id)}
                  />
                )}
              </div>
            </div>
          );
        })}
        <HiddenBoardColumns
          columns={layout.hidden}
          options={groupProperty.options}
          actions={layout.actions}
        />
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

/** What a card asks its board to do; the same object for the board's lifetime. */
interface BoardCardHandlers {
  place: (rowId: string, slot: CardSlot) => void;
  moveTo: (rowId: string, columnId: string) => void;
  act: (
    row: DatabaseRow,
    run: (actions: Pick<BoardCardActions, 'duplicate' | 'copyLink' | 'trash'>) => void,
  ) => void;
  cardProps: ReturnType<typeof useCardDrag>['cardProps'];
  gripProps: ReturnType<typeof useCardDrag>['gripProps'];
}

/**
 * One card in its column, drawn again only when it changed: a board holds
 * every row of its view, and one step of a drag is one render of the board.
 */
const BoardCardItem = React.memo(function BoardCardItem({
  workspaceId,
  row,
  properties,
  readOnly,
  columnId,
  index,
  last,
  sorted,
  targets,
  hintId,
  carried,
  edge,
  followEdge,
  handlers,
}: {
  workspaceId: string;
  row: DatabaseRow;
  properties: readonly DatabaseProperty[];
  readOnly: boolean;
  columnId: string;
  index: number;
  last: boolean;
  sorted: boolean;
  /** Every column of the board; a card leaves out its own. */
  targets: BoardCardActions['targets'];
  hintId: string;
  carried: 'pointer' | 'keyboard' | null;
  edge: 'before' | 'after' | null;
  followEdge: boolean;
  handlers: BoardCardHandlers;
}) {
  const rowId = row.document.id;
  const actions: BoardCardActions = {
    targets: targets.filter((target) => target.id !== columnId),
    moveTo: (target) => handlers.moveTo(rowId, target),
    reorder: sorted
      ? null
      : {
          up: index === 0 ? null : () => handlers.place(rowId, { columnId, index: index - 1 }),
          down: last ? null : () => handlers.place(rowId, { columnId, index: index + 1 }),
        },
    duplicate: () => handlers.act(row, (all) => all.duplicate()),
    copyLink: () => handlers.act(row, (all) => all.copyLink()),
    trash: () => handlers.act(row, (all) => all.trash()),
  };
  return (
    <BoardCard
      workspaceId={workspaceId}
      row={row}
      properties={properties}
      drag={
        readOnly
          ? null
          : {
              carried,
              hintId,
              cardProps: handlers.cardProps(rowId),
              gripProps: handlers.gripProps(rowId),
            }
      }
      actions={readOnly ? null : actions}
      mark={edge === null ? null : <DropLine edge={edge} follow={followEdge} />}
    />
  );
});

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

/** The cards behind a column's limit, shown and put away again (issue #453). */
function MoreCardsButton({ column, layout }: { column: ShownColumn; layout: BoardLayout }) {
  const t = useTranslations('database.board');
  const expanded = layout.expanded.has(column.id);
  const limit = layout.settings[column.id]?.limit;
  if (limit === undefined || column.total <= limit) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="justify-start text-muted-foreground"
      aria-expanded={expanded}
      data-testid={`board-column-more-${column.id}`}
      onClick={() => layout.toggleExpanded(column.id)}
    >
      {expanded ? t('showFewer') : t('showAll', { total: column.total })}
    </Button>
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
  onCreated,
}: {
  documentId: string;
  groupPropertyId: string;
  columnId: string;
  onCreated: () => void;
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
          .then((created) => {
            onCreated();
            peek?.open(created.document.id, { selectTitle: true });
          })
      }
    >
      <PlusIcon /> {t('newCard')}
    </Button>
  );
}
