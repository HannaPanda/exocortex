'use client';

import { FileTextIcon, MessagesSquareIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Toggle, ToggleGroup } from '@exocortex/ui';

export type SearchScope = 'pages' | 'chats';

/**
 * Pages or chats (issue #298): the one switch between the two searches that
 * already exist, the search area for pages and `/chats` for old
 * conversations. It carries the words across, so switching is asking the same
 * question of the other half rather than starting over; neither search is
 * built twice.
 */
export function SearchScopeSwitch({
  current,
  pagesHref,
  chatsHref,
}: {
  current: SearchScope;
  /** `null` when there is no workspace to search pages in. */
  pagesHref: string | null;
  chatsHref: string;
}) {
  const t = useTranslations('search.scope');
  const router = useRouter();
  return (
    <ToggleGroup
      aria-label={t('label')}
      value={[current]}
      onValueChange={(next) => {
        const scope = next[0] as SearchScope | undefined;
        if (scope === undefined || scope === current) return;
        const href = scope === 'chats' ? chatsHref : pagesHref;
        if (href !== null) router.push(href);
      }}
      data-testid="search-scope"
    >
      <Toggle
        value="pages"
        variant="outline"
        size="sm"
        disabled={pagesHref === null}
        data-testid="search-scope-pages"
      >
        <FileTextIcon aria-hidden /> {t('pages')}
      </Toggle>
      <Toggle value="chats" variant="outline" size="sm" data-testid="search-scope-chats">
        <MessagesSquareIcon aria-hidden /> {t('chats')}
      </Toggle>
    </ToggleGroup>
  );
}

/** The search area of a workspace, holding these words. */
export function pagesSearchHref(workspaceId: string, query: string): string {
  const words = query.trim();
  const base = `/arbeitsbereich/${workspaceId}/suche`;
  return words.length === 0 ? base : `${base}?q=${encodeURIComponent(words)}`;
}

/** The chat search, holding these words. */
export function chatsSearchHref(query: string): string {
  const words = query.trim();
  return words.length === 0 ? '/chats' : `/chats?q=${encodeURIComponent(words)}`;
}
