'use client';

import { CheckIcon, ChevronRightIcon, TableIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentTreeNode } from '@exocortex/contracts';
import {
  cn,
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { type PathLevel, SEARCH_FROM } from './path-levels';

/**
 * The separator between two steps of the path, and the menu of the level it
 * leads into (issue #373).
 *
 * The separator is the trigger, not the step: a click on a step's name still
 * goes to that page, which is what a path has always done and what a reader
 * who has never seen the menu expects, and the arrow between two names is the
 * one place the next level visibly hangs off. That is the address bar of a
 * file manager, and the reason it reads as "what lies here" without a word.
 *
 * Up to `SEARCH_FROM` pages it is an ordinary menu (arrow keys, typing jumps
 * to a title); above that the level is searched, because an open Base UI menu
 * takes every character key for its typeahead, so a field inside it would
 * never receive one. Both lists scroll inside a bounded height.
 */
export function PathLevelMenu({
  workspaceId,
  level,
  label,
}: {
  workspaceId: string;
  level: PathLevel;
  /** "Seiten unter „Projekte“": the trigger has no text of its own. */
  label: string;
}) {
  const t = useTranslations('shell.pageBreadcrumb');
  const router = useRouter();
  const hrefs = useDocumentHrefs();
  const [open, setOpen] = React.useState(false);
  const searchRef = React.useRef<HTMLInputElement>(null);

  const titleOf = (page: DocumentTreeNode): string =>
    page.title.trim() === '' ? t('untitled') : page.title;
  const go = (page: { id: string; type: DocumentTreeNode['type'] }): void => {
    setOpen(false);
    router.push(hrefs.href(workspaceId, page.id, page.type));
  };
  const database = level.rowCount === null ? null : level.parent;

  const trigger = (
    <button
      type="button"
      aria-label={label}
      data-testid="breadcrumb-level-trigger"
      className={cn(
        'group flex shrink-0 items-center justify-center rounded-sm px-0.5 outline-none',
        'hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'data-[popup-open]:bg-accent data-[popup-open]:text-foreground',
        // Its own width on a touch screen, beside the 44 px steps (issue #354).
        'pointer-coarse:min-w-8 pointer-coarse:self-stretch',
      )}
    >
      <ChevronRightIcon
        className="size-3.5 transition-transform motion-reduce:transition-none group-data-[popup-open]:rotate-90"
        aria-hidden
      />
    </button>
  );

  const entry = (page: DocumentTreeNode, current: boolean): React.ReactNode => (
    <>
      <DocumentIcon
        icon={page.icon}
        iconColor={page.iconColor}
        type={page.type}
        className="size-4 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate">{titleOf(page)}</span>
      {current ? (
        <>
          <CheckIcon className="size-4" aria-hidden />
          <span className="sr-only">{t('current')}</span>
        </>
      ) : null}
    </>
  );

  const allRows =
    database === null || level.rowCount === null ? null : (
      <>
        <TableIcon className="size-4 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          {t('allRows', { count: level.rowCount, database: titleOf(database) })}
        </span>
      </>
    );

  if (level.pages.length <= SEARCH_FROM) {
    return (
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger render={trigger} />
        <DropdownMenuContent className="max-h-80 max-w-72" data-testid="breadcrumb-level-menu">
          {level.pages.map((page) => {
            const current = page.id === level.currentId;
            return (
              <DropdownMenuItem
                key={page.id}
                onClick={() => go(page)}
                aria-current={current ? 'true' : undefined}
                data-testid="breadcrumb-level-option"
              >
                {entry(page, current)}
              </DropdownMenuItem>
            );
          })}
          {database === null ? null : (
            <>
              {level.pages.length > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onClick={() => go(database)} data-testid="breadcrumb-level-rows">
                {allRows}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="start"
        className="w-72 p-0"
        initialFocus={searchRef}
        data-testid="breadcrumb-level-menu"
      >
        <Combobox
          inline
          open
          items={level.pages}
          itemToStringLabel={titleOf}
          onValueChange={(page: DocumentTreeNode | null) => {
            if (page !== null) go(page);
          }}
        >
          <ComboboxInput
            ref={searchRef}
            placeholder={t('search')}
            aria-label={t('searchLabel', { level: label })}
            autoComplete="off"
            spellCheck={false}
            // The field's own open/close button means nothing in a list that
            // is always open.
            className="border-b border-border p-1 [&_[data-slot=combobox-trigger]]:hidden [&_input]:pr-3"
            data-testid="breadcrumb-level-search"
          />
          <ComboboxEmpty>{t('noMatch')}</ComboboxEmpty>
          <ComboboxList className="max-h-72">
            {(page: DocumentTreeNode) => (
              <ComboboxItem
                key={page.id}
                value={page}
                className="pl-2"
                aria-current={page.id === level.currentId ? 'true' : undefined}
                data-testid="breadcrumb-level-option"
              >
                {entry(page, page.id === level.currentId)}
              </ComboboxItem>
            )}
          </ComboboxList>
        </Combobox>
        {database === null ? null : (
          <button
            type="button"
            onClick={() => go(database)}
            className="flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
            data-testid="breadcrumb-level-rows"
          >
            {allRows}
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
