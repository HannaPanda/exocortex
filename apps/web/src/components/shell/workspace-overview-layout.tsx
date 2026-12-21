'use client';

import {
  ArrowDownIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeOffIcon,
  GripVerticalIcon,
  PinIcon,
  PinOffIcon,
  RotateCcwIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DocumentLayout,
  OVERVIEW_BLOCK_SIZES,
  type OverviewBlockSize,
  type StartPageEntry,
  type StartPageEntryKey,
} from '@exocortex/contracts';
import {
  Button,
  cn,
  Toggle,
  ToggleGroup,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@exocortex/ui';

import { type WorkspaceOverviewArrangement } from '@/lib/api/overview-pin-queries';

/**
 * The start page as a person arranged it (issue #375): its blocks in their
 * order, each taking a third, a half, two thirds or all of a row on a wide
 * screen, and the page's width. A block that ends up alone in its row grows
 * to fill it, so a hidden or empty neighbour never leaves a hole; below `lg`
 * every block is one column, whatever its size.
 *
 * Arranging is a mode of the page itself rather than a dialog: the reader
 * moves the real blocks and sees the result where it will stay. Every change
 * is saved at once, so there is nothing to lose and "Fertig" only leaves the
 * mode.
 *
 * Boxes a person pinned to this workspace (issue #432) sit in the same row
 * and are arranged the same way; their frame adds a way to take them off.
 */

/** The column each width step gives the page; `narrow` is the page as it always was. */
export const OVERVIEW_WIDTH_CLASS: Record<DocumentLayout, string> = {
  narrow: 'max-w-4xl',
  wide: 'max-w-6xl',
  full: 'max-w-none',
};

const WIDTHS: readonly DocumentLayout[] = ['narrow', 'wide', 'full'];

/**
 * A third, a half and two thirds of a row with its 2.5rem gaps taken out,
 * so two blocks whose sizes add up to a row sit side by side exactly.
 */
const SIZE_CLASS: Record<OverviewBlockSize, string> = {
  small: 'lg:basis-[calc((100%-5rem)/3)]',
  medium: 'lg:basis-[calc((100%-2.5rem)/2)]',
  large: 'lg:basis-[calc((100%-5rem)/3*2+2.5rem)]',
  full: 'lg:basis-full',
};

/** The order with `block` moved to `index`. */
function moved(
  entries: readonly StartPageEntry[],
  block: StartPageEntryKey,
  index: number,
): StartPageEntryKey[] {
  const order = entries.map((entry) => entry.block).filter((entry) => entry !== block);
  order.splice(Math.max(0, Math.min(index, order.length)), 0, block);
  return order;
}

/** The bar over the blocks while arranging: width, a new box, back to the default, done. */
export function OverviewArrangeBar({
  arrangement,
  onPin,
  onDone,
}: {
  arrangement: WorkspaceOverviewArrangement;
  onPin: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('shell.workspaceOverview');
  const tLayouts = useTranslations('document.propertiesDialog.layouts');
  return (
    <div
      className="mb-8 flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4"
      data-testid="overview-arrange-bar"
    >
      <p className="text-sm text-muted-foreground">{t('arrangeHint')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium" id="overview-width-label">
          {t('arrangeWidth')}
        </span>
        <ToggleGroup
          aria-labelledby="overview-width-label"
          value={[arrangement.layout?.width ?? 'narrow']}
          onValueChange={(next: string[]) => {
            const chosen = WIDTHS.find((width) => width === next[0]);
            if (chosen !== undefined) arrangement.change({ width: chosen });
          }}
        >
          {WIDTHS.map((width) => (
            <Toggle
              key={width}
              value={width}
              variant="outline"
              size="sm"
              data-testid={`overview-width-${width}`}
            >
              {tLayouts(`${width}.label`)}
            </Toggle>
          ))}
        </ToggleGroup>
        <span className="flex-1" />
        <Button variant="outline" size="sm" onClick={onPin} data-testid="overview-pin-add">
          <PinIcon /> {t('pinAdd')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!arrangement.custom}
          onClick={arrangement.reset}
          data-testid="overview-arrange-reset"
        >
          <RotateCcwIcon /> {t('arrangeReset')}
        </Button>
        <Button size="sm" onClick={onDone} data-testid="overview-arrange-done">
          {t('arrangeDone')}
        </Button>
      </div>
    </div>
  );
}

/**
 * The blocks, flowing in rows. `contentOf` says what each block draws, which
 * may be nothing (no chats yet, nothing due): outside the arranging mode the
 * slot is then `:empty` and takes no room at all.
 */
export function OverviewBlocks({
  arrangement,
  entries,
  arranging,
  labelOf,
  contentOf,
  onRemove,
}: {
  arrangement: WorkspaceOverviewArrangement;
  entries: readonly StartPageEntry[];
  arranging: boolean;
  labelOf: (block: StartPageEntryKey) => string;
  contentOf: (block: StartPageEntryKey) => React.ReactNode;
  /** Takes a pinned box off the start page; fixed boxes are only hidden. */
  onRemove: (block: StartPageEntryKey) => void;
}) {
  const t = useTranslations('shell.workspaceOverview');
  const [dragged, setDragged] = React.useState<StartPageEntryKey | null>(null);
  const [announcement, setAnnouncement] = React.useState('');

  const moveTo = (block: StartPageEntryKey, index: number) => {
    const order = moved(entries, block, index);
    arrangement.change({ order });
    setAnnouncement(
      t('arrangeMoved', {
        block: labelOf(block),
        position: order.indexOf(block) + 1,
        count: order.length,
      }),
    );
  };

  return (
    <>
      <div className="flex flex-wrap gap-10" data-testid="overview-blocks">
        {entries.map((entry, index) => {
          if (entry.hidden && !arranging) return null;
          return (
            <div
              key={entry.block}
              data-testid={`overview-block-${entry.block}`}
              data-size={entry.size}
              className={cn(
                'min-w-0 grow basis-full @container',
                SIZE_CLASS[entry.size],
                !arranging && 'empty:hidden',
              )}
              onDragOver={
                arranging && dragged !== null
                  ? (event) => {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                    }
                  : undefined
              }
              onDrop={
                arranging && dragged !== null
                  ? (event) => {
                      event.preventDefault();
                      if (dragged !== entry.block) moveTo(dragged, index);
                      setDragged(null);
                    }
                  : undefined
              }
            >
              {arranging ? (
                <BlockFrame
                  entry={entry}
                  label={labelOf(entry.block)}
                  first={index === 0}
                  last={index === entries.length - 1}
                  dragging={dragged === entry.block}
                  onDragStart={() => setDragged(entry.block)}
                  onDragEnd={() => setDragged(null)}
                  onMove={(step) => moveTo(entry.block, index + step)}
                  onChange={(change) =>
                    arrangement.change({ blocks: [{ block: entry.block, ...change }] })
                  }
                  onRemove={
                    entry.block.startsWith('pin:') ? () => onRemove(entry.block) : undefined
                  }
                >
                  {contentOf(entry.block)}
                </BlockFrame>
              ) : (
                contentOf(entry.block)
              )}
            </div>
          );
        })}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}

const SIZE_KEYS = {
  small: 'sizeSmall',
  medium: 'sizeMedium',
  large: 'sizeLarge',
  full: 'sizeFull',
} as const satisfies Record<OverviewBlockSize, string>;

/**
 * One block while arranging: a handle to drag it by, the arrows that do the
 * same from the keyboard, its size in four steps and a switch to hide it.
 * The block itself stays visible underneath but inert, so a click meant for
 * the frame never opens a page.
 */
function BlockFrame({
  entry,
  label,
  first,
  last,
  dragging,
  onDragStart,
  onDragEnd,
  onMove,
  onChange,
  onRemove,
  children,
}: {
  entry: StartPageEntry;
  label: string;
  first: boolean;
  last: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (step: -1 | 1) => void;
  onChange: (change: { size?: OverviewBlockSize; hidden?: boolean }) => void;
  onRemove: (() => void) | undefined;
  children: React.ReactNode;
}) {
  const t = useTranslations('shell.workspaceOverview');
  return (
    <section
      aria-label={label}
      className={cn(
        'flex h-full flex-col gap-3 rounded-lg border border-dashed border-border-strong p-3',
        dragging && 'opacity-50',
      )}
    >
      <div className="flex flex-wrap items-center gap-1">
        <span
          draggable
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', entry.block);
            onDragStart();
          }}
          onDragEnd={onDragEnd}
          className="flex min-w-0 flex-1 cursor-grab items-center gap-1 active:cursor-grabbing"
          title={t('arrangeDrag')}
        >
          <GripVerticalIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-sm font-medium">{label}</span>
        </span>
        <IconAction
          label={t('arrangeEarlier', { block: label })}
          hint={t('arrangeEarlierHint')}
          disabled={first}
          onClick={() => onMove(-1)}
          testId={`overview-block-${entry.block}-earlier`}
        >
          <ArrowUpIcon />
        </IconAction>
        <IconAction
          label={t('arrangeLater', { block: label })}
          hint={t('arrangeLaterHint')}
          disabled={last}
          onClick={() => onMove(1)}
          testId={`overview-block-${entry.block}-later`}
        >
          <ArrowDownIcon />
        </IconAction>
        <IconAction
          label={
            entry.hidden ? t('arrangeShow', { block: label }) : t('arrangeHide', { block: label })
          }
          hint={entry.hidden ? t('arrangeShowHint') : t('arrangeHideHint')}
          pressed={entry.hidden}
          onClick={() => onChange({ hidden: !entry.hidden })}
          testId={`overview-block-${entry.block}-hide`}
        >
          {entry.hidden ? <EyeOffIcon /> : <EyeIcon />}
        </IconAction>
        {onRemove === undefined ? null : (
          <IconAction
            label={t('pinRemove', { block: label })}
            hint={t('pinRemoveHint')}
            onClick={onRemove}
            testId={`overview-block-${entry.block}-remove`}
          >
            <PinOffIcon />
          </IconAction>
        )}
      </div>
      <ToggleGroup
        aria-label={t('arrangeSize', { block: label })}
        value={[entry.size]}
        onValueChange={(next: string[]) => {
          const chosen = OVERVIEW_BLOCK_SIZES.find((size) => size === next[0]);
          if (chosen !== undefined) onChange({ size: chosen });
        }}
      >
        {OVERVIEW_BLOCK_SIZES.map((size) => (
          <Toggle
            key={size}
            value={size}
            variant="outline"
            size="sm"
            aria-label={t(`${SIZE_KEYS[size]}Label`)}
            data-testid={`overview-block-${entry.block}-size-${size}`}
          >
            {t(SIZE_KEYS[size])}
          </Toggle>
        ))}
      </ToggleGroup>
      {entry.hidden ? (
        <p className="text-xs text-muted-foreground">{t('arrangeHidden')}</p>
      ) : (
        <>
          <div inert className="peer empty:hidden">
            {children}
          </div>
          <p className="hidden text-xs text-muted-foreground peer-empty:block">
            {t('arrangeEmpty')}
          </p>
        </>
      )}
    </section>
  );
}

function IconAction({
  label,
  hint,
  disabled,
  pressed,
  onClick,
  testId,
  children,
}: {
  label: string;
  hint: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
            data-testid={testId}
          >
            {children}
          </Button>
        }
      />
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}
