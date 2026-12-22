'use client';

import { PlusIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  DATABASE_COLUMN_MAX_WIDTH,
  DATABASE_COLUMN_MIN_WIDTH,
  DATABASE_TITLE_COLUMN_KEY,
  type DatabaseProperty,
  type DatabaseView,
} from '@exocortex/contracts';
import {
  Button,
  Checkbox,
  cn,
  EmptyState,
  ErrorState,
  LoadingState,
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import { useLatest } from '@/components/palette/contributions';
import {
  useCreateDatabaseRow,
  useDatabaseRows,
  useUpdateDatabaseRowValues,
  useUpdateDatabaseViewColumnWidths,
  useUpdateDatabaseViewSorts,
} from '@/lib/api/database-queries';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { AddPropertyButton } from './add-property-button';
import { useAiFillControls } from './ai-fill';
import { AiFillProgress } from './ai-fill-progress';
import {
  COLUMN_KEY_ATTRIBUTE,
  fittedColumnWidth,
  measureColumnCells,
  TABLE_VIEW_ATTRIBUTE,
} from './column-fit';
import { type ColumnSortControls, TitleColumnHeader } from './column-sort';
import { MoreRows, useGrowingRows } from './more-rows';
import { PropertyMenu } from './property-menu';
import { useRowPeek, useRowPeekOrder } from './row-peek';
import {
  clampColumnWidth,
  columnWidthOf,
  rowHeightOf,
  showRowIconsOf,
  visibleTableProperties,
} from './table-columns';
import {
  CELL_LINES,
  DatabaseTableRow,
  ROW_CONTROL_REVEAL,
  type TableRowHandlers,
} from './table-row';
import { useRowActions } from './use-row-actions';

interface TableViewProps {
  workspaceId: string;
  documentId: string;
  view: DatabaseView;
  properties: DatabaseProperty[];
  readOnly: boolean;
  /**
   * Whether this table is the page, so its selection is offered in the
   * palette. An embedded table is a block in somebody's text (issue #148).
   */
  paletteEnabled?: boolean;
}

/**
 * Minimum width of the trailing column. It carries "+ Eigenschaft" and, being
 * the only column without a fixed width, absorbs the space left over when the
 * table is narrower than the page.
 */
const TRAILING_COLUMN_WIDTH = 44;

export function TableView({
  workspaceId,
  documentId,
  view,
  properties,
  readOnly,
  paletteEnabled = false,
}: TableViewProps) {
  const t = useTranslations('database.table');
  const tRows = useTranslations('database.rows');
  const rowsQuery = useDatabaseRows(documentId, view.id);
  const createRow = useCreateDatabaseRow(documentId);
  const updateValues = useUpdateDatabaseRowValues(documentId);

  const router = useRouter();
  const hrefs = useDocumentHrefs();
  // A row opens beside the table, as its page (issue #239); outside a
  // document view there is no panel, and it opens as the whole page instead.
  const peek = useRowPeek();
  // The panel steps through the rows as this table lists them (issue #332).
  const rowOrder = React.useMemo(
    () => rowsQuery.rows.map((row) => row.document.id),
    [rowsQuery.rows],
  );
  useRowPeekOrder(rowOrder);
  const openRow = React.useCallback(
    (rowId: string, options?: { selectTitle?: boolean }): void => {
      if (peek !== null) peek.open(rowId, options);
      else router.push(hrefs.href(workspaceId, rowId));
    },
    [hrefs, peek, router, workspaceId],
  );
  const ai = useAiFillControls(documentId);
  const updateSorts = useUpdateDatabaseViewSorts(documentId, view.id);
  const sort: ColumnSortControls = { sorts: view.sorts, onChange: updateSorts };
  const rowActions = useRowActions({
    workspaceId,
    documentId,
    viewId: view.id,
    rows: rowsQuery.rows,
    properties,
    readOnly,
    paletteEnabled,
    onOpenPeek: openRow,
    ai: readOnly ? undefined : ai,
  });

  const rowHeight = rowHeightOf(view);
  const showRowIcons = showRowIconsOf(view);
  const columns = React.useMemo(() => visibleTableProperties(view, properties), [properties, view]);
  const propertyNames = React.useMemo(
    () => properties.map((property) => property.name),
    [properties],
  );

  const { widthOf, dragWidth, commitWidth } = useColumnWidths(documentId, view);

  // One object for the table's lifetime, so that a row is drawn again only
  // when something it shows has changed (issue #447).
  const latest = useLatest({ openRow, rowActions, ai, updateValues });
  const handlers = React.useMemo<TableRowHandlers>(
    () => ({
      open: (rowId) => latest.current.openRow(rowId),
      toggle: (rowId, range) => latest.current.rowActions.toggleRow(rowId, range),
      act: (row, action) => latest.current.rowActions.actionsFor(row)[action](),
      fill: (rowId, property, callbacks) =>
        latest.current.ai.fillCells(property, [rowId], callbacks),
      setValue: (rowId, propertyId, value) =>
        latest.current.updateValues.mutate({
          rowId,
          request: { values: [{ propertyId, value }] },
        }),
    }),
    [latest],
  );
  const rows = useGrowingRows(rowsQuery.rows);

  /**
   * A column as wide as its widest content (issue #277), stored like a
   * dragged width. Reached by a double-click on the column's divider, Enter on
   * the focused divider, and the column menu. Unlike a panel's divider, whose
   * double-click goes back to the default width, a column's follows the
   * spreadsheet convention: it fits.
   */
  const tableRef = React.useRef<HTMLTableElement>(null);
  const fitWidth = (key: string): void => {
    const table = tableRef.current;
    if (table === null) return;
    commitWidth(key, fittedColumnWidth(measureColumnCells(table, key)));
  };

  if (rowsQuery.isPending) return <LoadingState variant="skeleton" rows={4} label={t('loading')} />;
  if (rowsQuery.isError) {
    return <ErrorState title={t('loadFailed')} onRetry={rowsQuery.refetch} />;
  }

  const totalWidth =
    widthOf(DATABASE_TITLE_COLUMN_KEY) +
    columns.reduce((sum, property) => sum + widthOf(property.id), 0) +
    TRAILING_COLUMN_WIDTH;

  return (
    <>
      {rowActions.bar}
      <AiFillProgress
        documentId={documentId}
        enabled={properties.some((property) => property.ai !== null && property.ai !== undefined)}
      />
      {/* This element is the scrollport: the table's own container is switched
          to `overflow-visible` so the sticky header sticks against a box that
          really scrolls, and the sticky title column stays put while scrolling
          sideways. */}
      <div className="min-h-0 flex-1 overflow-auto" data-testid="table-scroll">
        <Table
          ref={tableRef}
          {...{ [TABLE_VIEW_ATTRIBUTE]: view.id }}
          containerClassName="overflow-visible"
          // `border-separate` so the sticky header and title column paint their
          // own borders: with `border-collapse` a shared border belongs to the
          // scrolled-away cell and disappears mid-scroll.
          className="w-full table-fixed border-separate border-spacing-0"
          style={{ minWidth: totalWidth }}
        >
          <colgroup>
            <col style={{ width: widthOf(DATABASE_TITLE_COLUMN_KEY) }} />
            {columns.map((property) => (
              <col key={property.id} style={{ width: widthOf(property.id) }} />
            ))}
            <col />
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead
                className={headClass('left-0 z-30', readOnly)}
                {...{ [COLUMN_KEY_ATTRIBUTE]: DATABASE_TITLE_COLUMN_KEY }}
              >
                <div className="flex items-center justify-between gap-1">
                  {readOnly ? null : (
                    <Checkbox
                      checked={rowActions.allSelected}
                      aria-label={t(rowsQuery.hasMore ? 'selectAllLoaded' : 'selectAll')}
                      data-testid="select-all-rows"
                      className={cn(
                        'shrink-0',
                        rowActions.selecting ? null : ROW_CONTROL_REVEAL,
                        'group-hover/head:opacity-100',
                      )}
                      onCheckedChange={() => rowActions.toggleAll()}
                    />
                  )}
                  <TitleColumnHeader
                    label={t('nameColumn')}
                    columnKey={DATABASE_TITLE_COLUMN_KEY}
                    controls={sort}
                    readOnly={readOnly}
                    onFitWidth={() => fitWidth(DATABASE_TITLE_COLUMN_KEY)}
                  />
                  {readOnly ? null : (
                    <ColumnResizeHandle
                      width={widthOf(DATABASE_TITLE_COLUMN_KEY)}
                      label={t('resizeColumn', { name: t('nameColumn') })}
                      hint={t('resizeHint')}
                      onDrag={(width) => dragWidth(DATABASE_TITLE_COLUMN_KEY, width)}
                      onCommit={(width) => commitWidth(DATABASE_TITLE_COLUMN_KEY, width)}
                      onFit={() => fitWidth(DATABASE_TITLE_COLUMN_KEY)}
                    />
                  )}
                </div>
              </TableHead>
              {columns.map((property) => (
                <TableHead
                  key={property.id}
                  className={headClass('z-20', readOnly)}
                  {...{ [COLUMN_KEY_ATTRIBUTE]: property.id }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <PropertyMenu
                      documentId={documentId}
                      workspaceId={workspaceId}
                      property={property}
                      view={view}
                      columns={columns}
                      readOnly={readOnly}
                      ai={ai}
                      sort={sort}
                      onFitWidth={() => fitWidth(property.id)}
                    />
                    {readOnly ? null : (
                      <ColumnResizeHandle
                        width={widthOf(property.id)}
                        label={t('resizeColumn', { name: property.name })}
                        hint={t('resizeHint')}
                        onDrag={(width) => dragWidth(property.id, width)}
                        onCommit={(width) => commitWidth(property.id, width)}
                        onFit={() => fitWidth(property.id)}
                      />
                    )}
                  </div>
                </TableHead>
              ))}
              <TableHead className="sticky top-0 z-20 border-b border-border bg-background">
                {readOnly ? null : (
                  <AddPropertyButton
                    documentId={documentId}
                    workspaceId={workspaceId}
                    existingNames={propertyNames}
                  />
                )}
              </TableHead>
            </TableRow>
          </TableHeader>
          {/* Every checkbox shows while one row is selected. Said once here, not
              to each row, or the first tick would draw them all again. */}
          <TableBody className="group/rows" data-selecting={rowActions.selecting ? '' : undefined}>
            {rows.map((row) => (
              <DatabaseTableRow
                key={row.document.id}
                row={row}
                href={hrefs.href(workspaceId, row.document.id, row.document.type)}
                columns={columns}
                rowHeight={rowHeight}
                showIcon={showRowIcons}
                readOnly={readOnly}
                selected={rowActions.isSelected(row.document.id)}
                peeked={peek?.peekId === row.document.id}
                handlers={handlers}
              />
            ))}
          </TableBody>
        </Table>
        <MoreRows query={rowsQuery} />

        {readOnly ? null : (
          <Button
            variant="ghost"
            size="sm"
            className="ml-1 mt-1 text-muted-foreground"
            data-testid="add-row"
            // A new row opens beside the table with its name selected, so it
            // is named and written in one go (issue #239).
            onClick={() =>
              void createRow
                .mutateAsync({ title: tRows('untitled'), values: [] })
                .then((created) => openRow(created.document.id, { selectTitle: true }))
            }
          >
            <PlusIcon /> {t('newRow')}
          </Button>
        )}

        {rows.length === 0 ? (
          <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : null}

        {rowActions.dialogs}
        {ai.dialogs}
      </div>
    </>
  );
}

/**
 * The widths of a table's columns while one is dragged and after.
 *
 * The dragged width is kept here rather than in the handle so the `<col>`
 * follows the pointer without a round-trip to the server; the commit happens
 * once, on pointer release. It remembers the width map it was dragged over
 * (`basis`) and only counts while the view still has that map. Letting go
 * writes the new map into the cache before the request leaves (issue #333),
 * so the dragged width hands over to the stored one in the same frame;
 * clearing it on release instead drew the old stored width for a moment, and
 * the column jumped.
 */
function useColumnWidths(documentId: string, view: DatabaseView) {
  const updateColumnWidths = useUpdateDatabaseViewColumnWidths(documentId, view.id);
  const [draggedWidth, setDraggedWidth] = React.useState<{
    key: string;
    width: number;
    basis: DatabaseView['config']['columnWidths'];
  } | null>(null);

  const widthOf = (key: string): number =>
    draggedWidth !== null &&
    draggedWidth.key === key &&
    draggedWidth.basis === view.config.columnWidths
      ? draggedWidth.width
      : columnWidthOf(view, key);
  const dragWidth = (key: string, width: number): void =>
    setDraggedWidth({ key, width, basis: view.config.columnWidths });

  const commitWidth = (key: string, width: number): void => {
    if (width === columnWidthOf(view, key)) {
      setDraggedWidth(null);
      return;
    }
    updateColumnWidths({ ...view.config.columnWidths, [key]: width });
  };
  return { widthOf, dragWidth, commitWidth };
}

interface ColumnResizeHandleProps {
  width: number;
  /** The whole accessible name, naming the column and what dragging does. */
  label: string;
  /** Hover hint and description: what a double-click and Enter do. */
  hint: string;
  onDrag: (width: number) => void;
  onCommit: (width: number) => void;
  /** Double-click or Enter: as wide as the column's content (issue #277). */
  onFit: () => void;
}

/**
 * Drag handle on the right edge of a header cell.
 *
 * Uses pointer capture so the drag survives the pointer leaving the 6px
 * handle, and keeps the keyboard working for anyone who cannot drag: the
 * handle is a real button, not a bare `div`. The keys are the shared
 * `ResizeHandle`'s (arrows, Shift for a bigger step, Home and End for the
 * limits); Enter, the key a button answers to, fits the column, as a
 * double-click does.
 */
/**
 * On a touch screen a column header keeps the 44 px before its edge free for
 * the width handle's finger box, so a tap there resizes and a tap on the
 * name, ⋮ included, still opens the column menu (issue #354).
 */
const HEAD_TOUCH_ROOM =
  // Twice, because the title column's header holds a checkbox and
  // `TableHead` takes its right padding away for that with a selector that
  // would outrank the plain utility.
  'pointer-coarse:pr-11 pointer-coarse:[&:has([role=checkbox])]:pr-11';

function headClass(layer: string, readOnly: boolean): string {
  return cn(
    'group/head sticky top-0 bg-background',
    layer,
    CELL_LINES,
    readOnly ? null : HEAD_TOUCH_ROOM,
  );
}

function ColumnResizeHandle({
  width,
  label,
  hint,
  onDrag,
  onCommit,
  onFit,
}: ColumnResizeHandleProps) {
  const dragRef = React.useRef<{ startX: number; startWidth: number } | null>(null);

  return (
    <button
      type="button"
      aria-label={label}
      aria-description={hint}
      title={hint}
      data-testid="column-resize"
      className={cn(
        'absolute inset-y-0 -right-px z-10 w-1.5 cursor-col-resize touch-none rounded-full',
        'opacity-0 transition-opacity hover:bg-primary focus-visible:opacity-100 group-hover/head:opacity-100',
        'hover:opacity-100 pointer-coarse:w-3 pointer-coarse:bg-border pointer-coarse:opacity-100',
        // A finger needs 44 px (the Finger Rule, issue #354). The box reaches
        // only to the left, into the strip `HEAD_TOUCH_ROOM` keeps free: the
        // next column's header is sticky too and is painted over anything
        // reaching across the line, so a box centred on it would answer half.
        'pointer-coarse:after:absolute pointer-coarse:after:inset-y-0 pointer-coarse:after:-left-8 pointer-coarse:after:right-0',
      )}
      onPointerDown={(event) => {
        event.preventDefault();
        dragRef.current = { startX: event.clientX, startWidth: width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (drag === null) return;
        onDrag(clampColumnWidth(drag.startWidth + (event.clientX - drag.startX)));
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current;
        if (drag === null) return;
        dragRef.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onCommit(clampColumnWidth(drag.startWidth + (event.clientX - drag.startX)));
      }}
      onDoubleClick={onFit}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 40 : 8;
        const set = (next: number): void => {
          // The table scrolls sideways, and an arrow key would scroll it too.
          event.preventDefault();
          onCommit(clampColumnWidth(next));
        };
        if (event.key === 'ArrowLeft') set(width - step);
        if (event.key === 'ArrowRight') set(width + step);
        if (event.key === 'Home') set(DATABASE_COLUMN_MIN_WIDTH);
        if (event.key === 'End') set(DATABASE_COLUMN_MAX_WIDTH);
        if (event.key === 'Enter') {
          event.preventDefault();
          onFit();
        }
      }}
    />
  );
}
