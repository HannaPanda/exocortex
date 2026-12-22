'use client';

import { Maximize2Icon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  DATABASE_TITLE_COLUMN_KEY,
  type DatabaseProperty,
  type DatabaseRow,
  type DatabaseRowHeight,
  isEmptyCellValue,
} from '@exocortex/contracts';
import { Button, Checkbox, cn, TableCell, TableRow } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';

import { AiCellMark, type FillCallbacks } from './ai-cell-mark';
import { type CellValue, PropertyCell } from './cells';
import { COLUMN_KEY_ATTRIBUTE } from './column-fit';
import { RowHandle, type RowHandleActions } from './row-handle';
import { PEEK_TRIGGER_ATTRIBUTE } from './row-peek';
import { ROW_HEIGHT_LINE_CLAMP } from './table-columns';

/**
 * The grid line every cell draws on its right and bottom edge (issue #305).
 *
 * Real borders, never a 1px background box: a browser rounds a border's width
 * to whole device pixels, a background only its edges, so at 150 % zoom a
 * line drawn as a box came out twice as thick as the borders beside it. The
 * trailing column carries no right border, because nothing follows it.
 */
export const CELL_LINES = 'border-r border-b border-border';

/**
 * The row tint (`TableRow`: `muted/50` on hover, or while one of its cells has
 * a menu open) for the pinned title cell, made opaque. The pinned cell covers
 * the columns scrolling underneath it, so a translucent tint let their text
 * show through it, and it doubled the row's own tint where both overlapped.
 * Mixed in sRGB with the page colour, it is the colour the rest of the row
 * shows, pixel for pixel.
 */
const PINNED_ROW_TINT = cn(
  'group-hover:bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-background))]',
  'group-has-aria-expanded:bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-background))]',
  // A selected row is tinted all the way (issue #244); muted is opaque, so the
  // pinned cell shows exactly what the row behind it shows.
  'group-data-[state=selected]:bg-muted',
);

/**
 * A row's checkbox and handle wait for the pointer (issue #244): hidden
 * until the row is hovered or one of them has focus, shown on every row while
 * any row is selected, and always on a touch screen, where nothing hovers.
 */
export const ROW_CONTROL_REVEAL =
  'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100';

/** What a row asks its table to do; the same object for the table's lifetime. */
export interface TableRowHandlers {
  open: (rowId: string) => void;
  toggle: (rowId: string, range: boolean) => void;
  act: (row: DatabaseRow, run: (actions: RowHandleActions) => void) => void;
  fill: (rowId: string, property: DatabaseProperty, callbacks: FillCallbacks) => void;
  setValue: (rowId: string, propertyId: string, value: CellValue) => void;
}

/**
 * One row of a table view.
 *
 * Memoized, because a table holds every row it has loaded (issue #447): with
 * seven hundred of them, drawing each again for one tick or one edited cell
 * stopped the page for more than a second. So everything a row is given is
 * either what it shows or stays the same object, and what concerns every row
 * at once (that something is selected) is said on the table body instead.
 */
export const DatabaseTableRow = React.memo(function DatabaseTableRow({
  row,
  href,
  columns,
  rowHeight,
  showIcon,
  readOnly,
  selected,
  peeked,
  handlers,
}: {
  row: DatabaseRow;
  href: string;
  columns: readonly DatabaseProperty[];
  rowHeight: DatabaseRowHeight;
  showIcon: boolean;
  readOnly: boolean;
  selected: boolean;
  /** Whether this row is the one open in the side panel. */
  peeked: boolean;
  handlers: TableRowHandlers;
}) {
  const t = useTranslations('database.table');
  const actions = React.useMemo<RowHandleActions>(
    () => ({
      openPeek: () => handlers.act(row, (all) => all.openPeek()),
      openPage: () => handlers.act(row, (all) => all.openPage()),
      duplicate: () => handlers.act(row, (all) => all.duplicate()),
      copyLink: () => handlers.act(row, (all) => all.copyLink()),
      move: () => handlers.act(row, (all) => all.move()),
      trash: () => handlers.act(row, (all) => all.trash()),
    }),
    [handlers, row],
  );
  return (
    <TableRow
      className="group"
      data-testid={`database-row-${row.document.id}`}
      data-state={selected ? 'selected' : undefined}
    >
      <TableCell
        className={cn(
          'sticky left-0 z-10 bg-background p-0 align-top',
          CELL_LINES,
          PINNED_ROW_TINT,
        )}
        {...{ [COLUMN_KEY_ATTRIBUTE]: DATABASE_TITLE_COLUMN_KEY }}
      >
        <div className="flex min-h-8 items-start gap-1 px-1.5 py-1.5">
          <RowControls
            title={row.document.title}
            readOnly={readOnly}
            selected={selected}
            onToggle={(range) => handlers.toggle(row.document.id, range)}
            actions={actions}
          />
          {showIcon && row.document.icon !== null ? (
            // Same box height as one line of the title, so the icon
            // sits on the first line however many lines wrap below.
            <DocumentIcon
              icon={row.document.icon}
              iconColor={row.document.iconColor}
              type={row.document.type}
              className="h-5 text-muted-foreground"
            />
          ) : null}
          <Link
            href={href}
            title={row.document.title}
            // `whitespace-normal` undoes the `nowrap` the TableCell
            // primitive sets: white-space inherits, so without it a
            // wrapped row height would still render one line.
            className={cn(
              'min-w-0 flex-1 break-words whitespace-normal hover:underline',
              ROW_HEIGHT_LINE_CLAMP[rowHeight],
            )}
          >
            {row.document.title}
          </Link>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('openRow')}
            title={t('openRow')}
            data-testid="open-row-peek"
            aria-pressed={peeked}
            {...{ [PEEK_TRIGGER_ATTRIBUTE]: row.document.id }}
            className={cn('shrink-0', peeked ? null : ROW_CONTROL_REVEAL)}
            onClick={() => handlers.open(row.document.id)}
          >
            <Maximize2Icon />
          </Button>
        </div>
      </TableCell>
      {columns.map((property) => {
        const cellValue =
          row.values.find((entry) => entry.propertyId === property.id)?.value ?? null;
        return (
          <TableCell
            key={property.id}
            className={cn('group/cell relative p-0 align-top', CELL_LINES)}
            {...{ [COLUMN_KEY_ATTRIBUTE]: property.id }}
          >
            <AiCellMark
              row={row}
              property={property}
              empty={isEmptyCellValue(cellValue)}
              readOnly={readOnly}
              onFill={(callbacks) => handlers.fill(row.document.id, property, callbacks)}
            />
            <PropertyCell
              property={property}
              value={cellValue}
              readOnly={readOnly}
              rowHeight={rowHeight}
              row={row}
              onChange={(next) => handlers.setValue(row.document.id, property.id, next)}
            />
          </TableCell>
        );
      })}
      <TableCell className="border-b border-border" />
    </TableRow>
  );
});

/**
 * The start of a row (issue #244): its checkbox and its handle. The checkbox
 * selects; Shift with a click selects the range from the last row clicked.
 * A click into any other cell still edits that cell, never selects.
 */
function RowControls({
  title,
  readOnly,
  selected,
  onToggle,
  actions,
}: {
  title: string;
  readOnly: boolean;
  selected: boolean;
  onToggle: (range: boolean) => void;
  actions: RowHandleActions;
}) {
  const t = useTranslations('database.rowActions');
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {readOnly ? null : (
        <Checkbox
          checked={selected}
          aria-label={t('select', { title })}
          data-testid="row-select"
          className={cn(
            'mx-1 mt-1.5 pointer-coarse:size-5',
            ROW_CONTROL_REVEAL,
            'group-data-selecting/rows:opacity-100',
          )}
          onCheckedChange={(_checked, details) => {
            const event = details.event;
            onToggle('shiftKey' in event && event.shiftKey === true);
          }}
        />
      )}
      <RowHandle
        title={title}
        readOnly={readOnly}
        actions={actions}
        className={cn('size-7', ROW_CONTROL_REVEAL, 'aria-expanded:opacity-100')}
      />
    </div>
  );
}
