'use client';

import {
  ArrowDownIcon,
  ArrowDownUpIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  ListEndIcon,
  MoreHorizontalIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';

import {
  type DATABASE_TITLE_COLUMN_KEY,
  type DatabaseBoardColumn,
  type DatabaseProperty,
} from '@exocortex/contracts';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@exocortex/ui';

import { boardSortColumns, COLUMN_LIMITS, type ShownColumn } from './board-layout';
import { optionBadgeClass } from './property-types';
import { sortableColumns } from './sort-rules';

type Option = DatabaseProperty['options'][number];

/** What a column's menu can change; absent for a reader. */
export interface BoardColumnActions {
  set: (
    columnId: string,
    change: { [Key in keyof DatabaseBoardColumn]: DatabaseBoardColumn[Key] | undefined },
  ) => void;
  /** Moves the column past its neighbour, or `null` where there is none. */
  move: (columnId: string, side: 'left' | 'right') => (() => void) | null;
}

function ColumnName({ option }: { option: Option | undefined }) {
  const t = useTranslations('database.board');
  return option === undefined ? (
    <span className="text-xs font-medium text-muted-foreground">{t('noValue')}</span>
  ) : (
    <Badge variant="outline" className={optionBadgeClass(option.color)}>
      {option.label}
    </Badge>
  );
}

/** A column's name, how many cards it holds and what it is set to (issue #453). */
export function BoardColumnHeader({
  column,
  option,
  settings,
  properties,
  actions,
}: {
  column: ShownColumn;
  option: Option | undefined;
  settings: DatabaseBoardColumn;
  properties: readonly DatabaseProperty[];
  actions: BoardColumnActions | null;
}) {
  const t = useTranslations('database.board');
  const SortIcon = settings.sort?.direction === 'desc' ? ArrowDownIcon : ArrowUpIcon;
  return (
    <div className="flex items-center gap-1 px-1">
      <span className="min-w-0 flex-1 truncate">
        <ColumnName option={option} />
      </span>
      {column.sorted ? (
        <SortIcon className="size-3 text-muted-foreground" aria-label={t('columnSorted')} />
      ) : null}
      <span className="exocortex-numeric text-xs text-muted-foreground">
        {column.rows.length < column.total
          ? t('shownOf', { shown: column.rows.length, total: column.total })
          : column.total}
      </span>
      {actions === null ? null : (
        <BoardColumnMenu
          columnId={column.id}
          name={option?.label ?? t('noValue')}
          settings={settings}
          properties={properties}
          actions={actions}
        />
      )}
    </div>
  );
}

function BoardColumnMenu({
  columnId,
  name,
  settings,
  properties,
  actions,
}: {
  columnId: string;
  name: string;
  settings: DatabaseBoardColumn;
  properties: readonly DatabaseProperty[];
  actions: BoardColumnActions;
}) {
  const t = useTranslations('database.board');
  const tSorts = useTranslations('database.sorts');
  const tTable = useTranslations('database.table');
  const { sort, limit } = settings;
  const left = actions.move(columnId, 'left');
  const right = actions.move(columnId, 'right');
  const choices = sortableColumns(tTable('nameColumn'), boardSortColumns(properties));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('columnMenu', { column: name })}
            data-testid={`board-column-menu-${columnId}`}
          >
            <MoreHorizontalIcon />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-testid="board-column-sort">
            <ArrowDownUpIcon className="size-4" /> {t('columnSort')}
            <ChevronRightIcon className="ml-auto size-3.5 text-muted-foreground" />
          </DropdownMenuSubTrigger>
          <DropdownMenuContent className="max-h-80 overflow-y-auto">
            <DropdownMenuCheckboxItem
              checked={sort === undefined}
              onCheckedChange={() => actions.set(columnId, { sort: undefined })}
            >
              {t('columnSortNone')}
            </DropdownMenuCheckboxItem>
            {choices.map((choice) => (
              <DropdownMenuCheckboxItem
                key={choice.key}
                checked={sort?.propertyId === choice.key}
                onCheckedChange={() =>
                  actions.set(columnId, {
                    sort: {
                      propertyId: choice.key as typeof DATABASE_TITLE_COLUMN_KEY,
                      direction: sort?.direction ?? 'asc',
                    },
                  })
                }
              >
                {choice.name}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            {(['asc', 'desc'] as const).map((direction) => (
              <DropdownMenuCheckboxItem
                key={direction}
                disabled={sort === undefined}
                checked={sort?.direction === direction}
                onCheckedChange={() => {
                  if (sort !== undefined) actions.set(columnId, { sort: { ...sort, direction } });
                }}
              >
                {tSorts(direction === 'asc' ? 'ascending' : 'descending')}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-testid="board-column-limit">
            <ListEndIcon className="size-4" /> {t('columnLimit')}
            <ChevronRightIcon className="ml-auto size-3.5 text-muted-foreground" />
          </DropdownMenuSubTrigger>
          <DropdownMenuContent>
            {[undefined, ...limitsWith(limit)].map((count) => (
              <DropdownMenuCheckboxItem
                key={count ?? 'all'}
                checked={limit === count}
                onCheckedChange={() => actions.set(columnId, { limit: count })}
              >
                {count === undefined ? t('columnLimitNone') : t('columnLimitCount', { count })}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={left === null} onClick={() => left?.()}>
          <ArrowLeftIcon /> {t('columnLeft')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={right === null} onClick={() => right?.()}>
          <ArrowRightIcon /> {t('columnRight')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => actions.set(columnId, { hidden: true })}>
          <EyeOffIcon /> {t('columnHide')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The usual numbers, and the one an agent set if it is none of them. */
function limitsWith(limit: number | undefined): number[] {
  const all = new Set<number>(COLUMN_LIMITS);
  if (limit !== undefined) all.add(limit);
  return [...all].sort((a, b) => a - b);
}

/** The columns the board leaves out, at its end, with the way back. */
export function HiddenBoardColumns({
  columns,
  options,
  actions,
}: {
  columns: readonly ShownColumn[];
  options: readonly Option[];
  actions: BoardColumnActions | null;
}) {
  const t = useTranslations('database.board');
  if (columns.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 p-2" data-testid="board-hidden-columns">
      <p className="px-1 text-xs font-medium text-muted-foreground">{t('hiddenColumns')}</p>
      {columns.map((column) => {
        const option = options.find((entry) => entry.id === column.id);
        return (
          <div key={column.id} className="flex min-h-7 items-center gap-1 px-1">
            <span className="min-w-0 flex-1 truncate">
              <ColumnName option={option} />
            </span>
            <span className="exocortex-numeric text-xs text-muted-foreground">{column.total}</span>
            {actions === null ? null : (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('columnShow', { column: option?.label ?? t('noValue') })}
                data-testid={`board-column-show-${column.id}`}
                onClick={() => actions.set(column.id, { hidden: undefined })}
              >
                <EyeIcon />
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
