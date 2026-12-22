'use client';

import { useRender } from '@base-ui/react/use-render';
import { ChevronRightIcon, SearchIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslations } from 'use-intl';

import { cn } from '../../lib/utils';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  /** Section heading this item belongs to. */
  group: string;
  /**
   * The anchor an item that merely navigates is wrapped in — pass
   * `<Link href="…" />`, the same `render` convention `Button` uses.
   *
   * A palette entry that goes somewhere has to *be* a link, not a row that
   * happens to call the router: middle click, Strg-/Cmd-click, "open in new
   * tab" from the context menu and copying the address are all things the
   * browser does for free with an anchor and cannot be re-earned with an
   * `onClick` (issue #29). `onSelect` stays for the keyboard path, which is
   * what the palette is really for; the anchor is the addition, not the
   * replacement.
   */
  link?: useRender.RenderProp<React.ComponentPropsWithRef<'a'>>;
  /** Choosing it opens a further list instead of acting; drawn with a chevron. */
  submenu?: boolean;
}

/** The row body: rendered plain, or inside whatever anchor `link` supplies. */
function CommandItemBody({
  link,
  children,
  ...props
}: {
  link?: useRender.RenderProp<React.ComponentPropsWithRef<'a'>>;
  children: React.ReactNode;
} & Omit<React.ComponentPropsWithoutRef<'div'>, 'children'>) {
  return useRender({
    render: link ?? <div />,
    props: {
      ...props,
      // The input keeps the focus, so the anchor must stay out of the tab order.
      tabIndex: -1,
      children,
    },
  });
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  items: CommandItem[];
  placeholder?: string;
  emptyLabel?: string;
  footer?: React.ReactNode;
  /** Controls at the end of the footer, such as a switch for `aside`. */
  footerEnd?: React.ReactNode;
  /** Something said about the whole question, between the field and the rows. */
  banner?: React.ReactNode;
  /**
   * A pane beside the rows showing what the active one stands for (issue
   * #460). It makes the palette wide, and it is drawn from `lg` up only.
   */
  aside?: (active: CommandItem | undefined) => React.ReactNode;
  /**
   * Called once the palette has finished closing and handed focus back. An
   * action that moves focus itself (a title field, a popover) has to wait for
   * this, or the dialog returns focus to where it was opened and undoes it.
   */
  onClosed?: () => void;
  /**
   * The menus entered so far, outermost first (issue #148). Shown in front of
   * the field, so a second question is never mistaken for the first.
   */
  trail?: readonly string[];
  /**
   * Goes up one menu, or to `depth` menus deep when given. Backspace in the
   * empty field calls it, and so does a click on an entry of the trail.
   */
  onBack?: (depth?: number) => void;
}

/**
 * Keyboard-first command menu.
 *
 * Built on the Base UI dialog plus a listbox implemented here, because the
 * combobox primitive assumes a single value while this palette dispatches
 * actions. Full keyboard support: arrows, Home/End, Enter, Escape.
 */
export function CommandPalette({
  open,
  onOpenChange,
  query,
  onQueryChange,
  items,
  placeholder,
  emptyLabel,
  footer,
  footerEnd,
  banner,
  aside,
  onClosed,
  trail = [],
  onBack,
}: CommandPaletteProps) {
  const t = useTranslations('ui.commandPalette');
  // The active item is tracked by id, not by index: when the result list changes
  // the id simply stops matching and the first item becomes active again. That
  // keeps the state derived instead of resetting it from an effect.
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const listId = React.useId();

  const groups = React.useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const item of items) {
      const existing = map.get(item.group);
      if (existing === undefined) map.set(item.group, [item]);
      else existing.push(item);
    }
    return [...map.entries()];
  }, [items]);

  // Where the focus was before the palette opened. It is mostly opened by a
  // shortcut rather than by a trigger, and without a trigger the dialog had
  // nowhere to return the focus to: Escape left it on the body and the next
  // Tab started at the top of the page again (issue #151). So the last focus
  // outside the palette is remembered while it is closed.
  const returnTo = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (open) return;
    const remember = (): void => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element === document.body) return;
      if (element.closest('[data-command-palette]') !== null) return;
      returnTo.current = element;
    };
    remember();
    document.addEventListener('focusin', remember);
    return () => document.removeEventListener('focusin', remember);
  }, [open]);
  const finalFocus = React.useCallback((): HTMLElement | true => {
    const element = returnTo.current;
    return element !== null && element.isConnected ? element : true;
  }, []);

  const flat = groups.flatMap(([, groupItems]) => groupItems);
  const knownIndex = flat.findIndex((item) => item.id === activeId);
  const activeIndex = knownIndex === -1 ? 0 : knownIndex;
  const activeItem = flat[activeIndex];

  const moveTo = (index: number): void => {
    const item = flat[index];
    if (item === undefined) return;
    setActiveId(item.id);
    // The focus stays in the field, so nothing else brings the row into view.
    document.getElementById(`${listId}-${item.id}`)?.scrollIntoView({ block: 'nearest' });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    // Before the empty-list return: a menu nothing matches is still left this way.
    if (event.key === 'Backspace' && query === '' && trail.length > 0) {
      event.preventDefault();
      onBack?.();
      return;
    }
    if (flat.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveTo((activeIndex + 1) % flat.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveTo((activeIndex - 1 + flat.length) % flat.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      moveTo(flat.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activeItem?.onSelect();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(nowOpen) => {
        if (!nowOpen) onClosed?.();
      }}
    >
      <DialogContent
        className={cn(
          'top-24 flex max-h-[calc(100dvh-7rem)] max-w-xl translate-y-0 flex-col gap-0 overflow-hidden p-0',
          aside !== undefined && 'lg:max-w-5xl',
        )}
        showCloseButton={false}
        finalFocus={finalFocus}
        data-command-palette=""
      >
        <DialogTitle className="exocortex-sr-only">{t('title')}</DialogTitle>
        <DialogDescription className="exocortex-sr-only">{t('description')}</DialogDescription>

        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {trail.length > 0 ? (
            <nav aria-label={t('trail')} className="flex max-w-[60%] shrink-0 items-center gap-1">
              {trail.map((entry, index) => (
                <React.Fragment key={`${index}-${entry}`}>
                  {index > 0 ? (
                    <ChevronRightIcon
                      className="size-3 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  ) : null}
                  <button
                    type="button"
                    tabIndex={-1}
                    // Back to this entry's own list: the one it was chosen in plus one.
                    onClick={() => onBack?.(index + 1)}
                    className="max-w-32 truncate rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground hover:bg-accent"
                    data-testid="command-palette-trail"
                  >
                    {entry}
                  </button>
                </React.Fragment>
              ))}
            </nav>
          ) : null}
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={
              activeItem !== undefined ? `${listId}-${activeItem.id}` : undefined
            }
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder ?? t('placeholder')}
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>

        {banner === undefined ? null : (
          <div className="max-h-[30dvh] shrink-0 overflow-y-auto border-b border-border p-2 empty:hidden">
            {banner}
          </div>
        )}

        <div
          className={cn(
            'flex min-h-0 flex-col',
            aside !== undefined &&
              'lg:grid lg:h-[min(60dvh,34rem)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:grid-rows-[minmax(0,1fr)]',
          )}
        >
          <ul
            id={listId}
            role="listbox"
            className={cn(
              'min-h-0 overflow-y-auto p-1',
              aside === undefined ? 'max-h-80' : 'max-h-80 lg:max-h-none',
            )}
          >
            {flat.length === 0 ? (
              <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                {emptyLabel ?? t('empty')}
              </li>
            ) : (
              groups.map(([group, groupItems]) => (
                <li key={group} role="presentation">
                  <p className="px-2 pt-2 pb-1 text-micro font-medium tracking-wide text-muted-foreground uppercase">
                    {group}
                  </p>
                  <ul role="presentation">
                    {groupItems.map((item) => {
                      const index = flat.indexOf(item);
                      const active = index === activeIndex;
                      return (
                        // The option is the row's own element, the anchor when
                        // it has one: an anchor inside an option is a control
                        // inside a control (issue #151), which a screen reader
                        // can land on apart from the option it belongs to.
                        <li key={item.id} role="presentation">
                          <CommandItemBody
                            link={item.link}
                            id={`${listId}-${item.id}`}
                            role="option"
                            aria-selected={active}
                            // Not `mouseenter`: rows scrolled under a resting
                            // pointer by the arrow keys must not take over.
                            onMouseMove={(event) => {
                              if (event.movementX !== 0 || event.movementY !== 0)
                                setActiveId(item.id);
                            }}
                            // An item with an anchor is navigated by the anchor
                            // itself; a second `onSelect` here would push the route
                            // a second time and undo the modifier the click carried.
                            onClick={item.link === undefined ? () => item.onSelect() : undefined}
                            className={cn(
                              'flex min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-sm no-underline',
                              item.link === undefined ? 'cursor-default' : 'cursor-pointer',
                              // The palette is driven by arrow keys, so the active row
                              // has to be findable at a glance, not merely tinted.
                              active
                                ? 'bg-accent-strong font-medium text-foreground'
                                : 'text-muted-foreground',
                            )}
                          >
                            {item.icon}
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            {item.hint !== undefined ? (
                              <span className="shrink-0 truncate text-xs text-muted-foreground">
                                {item.hint}
                              </span>
                            ) : null}
                            {item.submenu === true ? (
                              <ChevronRightIcon
                                className="size-4 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            ) : null}
                          </CommandItemBody>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))
            )}
          </ul>

          {aside === undefined ? null : (
            <aside
              aria-label={t('preview')}
              data-testid="command-palette-aside"
              className="hidden min-h-0 flex-col overflow-hidden border-l border-border lg:flex"
            >
              {aside(activeItem)}
            </aside>
          )}
        </div>

        {footer !== undefined ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {footer}
            {footerEnd}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
