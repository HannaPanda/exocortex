'use client';

import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  GripVerticalIcon,
  LinkIcon,
  MoreHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DatabaseProperty, type DatabaseRow } from '@exocortex/contracts';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@exocortex/ui';

import { PropertyValueDisplay } from './cells';
import { RowPeekLink } from './row-peek';

/** What the menu of one card can ask its board to do. */
export interface BoardCardActions {
  /** The other columns, by name. */
  targets: { id: string; label: string }[];
  moveTo: (columnId: string) => void;
  /**
   * One place up or down, or `null` in a sorted view, where the order is the
   * sort's. The way to reorder without dragging and without a keyboard.
   */
  reorder: { up: (() => void) | null; down: (() => void) | null } | null;
  duplicate: () => void;
  copyLink: () => void;
  trash: () => void;
}

/**
 * One card of a board. The whole card is dragged with a mouse, the grip with
 * a finger, and the grip is also the button the keyboard takes it by (issue
 * #433); without `drag` the reader may not write and gets neither.
 */
export function BoardCard({
  workspaceId,
  row,
  properties,
  actions,
  drag,
  mark,
}: {
  workspaceId: string;
  row: DatabaseRow;
  properties: readonly DatabaseProperty[];
  actions: BoardCardActions | null;
  drag: {
    /** In the hand: by the pointer, or by the keyboard. */
    carried: 'pointer' | 'keyboard' | null;
    hintId: string;
    cardProps: React.HTMLAttributes<HTMLDivElement>;
    gripProps: React.HTMLAttributes<HTMLButtonElement>;
  } | null;
  /** The line that says "it lands here", on the edge it would land on. */
  mark: React.ReactNode;
}) {
  const t = useTranslations('database.board');
  const { title } = row.document;
  return (
    <div
      {...drag?.cardProps}
      data-testid={`board-card-${row.document.id}`}
      className={cn(
        'group/card relative rounded-md border border-border bg-card p-2',
        drag !== null && 'cursor-grab',
        // Nothing covers for it as the copy under a pointer does, so it stays
        // readable and wears the ring instead of fading.
        drag?.carried === 'keyboard' && 'ring-1 ring-primary',
      )}
    >
      {mark}
      <div className={cn('flex flex-col gap-1.5', drag?.carried === 'pointer' && 'opacity-40')}>
        <div className="flex items-start justify-between gap-1">
          <RowPeekLink
            workspaceId={workspaceId}
            rowId={row.document.id}
            className="min-w-0 flex-1 truncate text-sm font-medium hover:underline"
          >
            {title}
          </RowPeekLink>
          {drag === null ? null : (
            <Button
              {...drag.gripProps}
              variant="ghost"
              size="icon-sm"
              aria-label={t('grip', { title })}
              aria-describedby={drag.hintId}
              aria-pressed={drag.carried === 'keyboard'}
              data-testid="board-card-grip"
              className={cn(
                'cursor-grab touch-none text-muted-foreground opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
                drag.carried === 'keyboard' && 'opacity-100',
              )}
            >
              <GripVerticalIcon className="size-3.5" />
            </Button>
          )}
          {actions === null ? null : <CardMenu actions={actions} />}
        </div>
        {properties.map((property) => (
          <PropertyValueDisplay
            key={property.id}
            property={property}
            value={row.values.find((entry) => entry.propertyId === property.id)?.value ?? null}
            row={row}
          />
        ))}
      </div>
    </div>
  );
}

function CardMenu({ actions }: { actions: BoardCardActions }) {
  const t = useTranslations('database.board');
  const tRow = useTranslations('database.rowActions');
  const { reorder } = actions;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={t('moveCard')}>
            <MoreHorizontalIcon className="size-3.5" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {actions.targets.map((target) => (
          <DropdownMenuItem key={target.id} onClick={() => actions.moveTo(target.id)}>
            {t('moveTo', { column: target.label })}
          </DropdownMenuItem>
        ))}
        {reorder === null ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="card-up"
              disabled={reorder.up === null}
              onClick={() => reorder.up?.()}
            >
              <ArrowUpIcon /> {t('moveUp')}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="card-down"
              disabled={reorder.down === null}
              onClick={() => reorder.down?.()}
            >
              <ArrowDownIcon /> {t('moveDown')}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="card-duplicate" onClick={actions.duplicate}>
          <CopyIcon /> {tRow('duplicate')}
        </DropdownMenuItem>
        <DropdownMenuItem data-testid="card-copy-link" onClick={actions.copyLink}>
          <LinkIcon /> {tRow('copyLink')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" data-testid="card-trash" onClick={actions.trash}>
          <Trash2Icon /> {tRow('trash')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
