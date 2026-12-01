'use client';

import { ChevronDownIcon, ChevronUpIcon, StarOffIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type Favorite } from '@exocortex/contracts';
import { Button, cn, SectionRule, TruncatedText } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { useFavorites, useReorderFavorite, useToggleFavorite } from '@/lib/api/favorite-queries';
import { documentHref } from '@/lib/document-href';

/** Where a favourite opens: a shared page has no place in a workspace of the reader's. */
export function favoriteHref(favorite: Favorite): string {
  return favorite.access === 'share'
    ? `/geteilt/${favorite.document.id}`
    : documentHref(favorite.document.workspaceId, favorite.document.id, favorite.document.type);
}

/**
 * The person's favourite pages, at the top of the navigation (issue #309).
 *
 * One list for every workspace, so an entry from somewhere else names where it
 * lives. Drawn only when there is something in it, and silent while it loads
 * or fails: it is a shortcut, and an empty heading above every tree would
 * teach nothing the page menu does not.
 *
 * Order is changed with two buttons rather than by dragging, like the smart
 * views and for the same reason: the column below already drags pages, and a
 * second drag with other rules is how a drop lands where nobody meant. The
 * buttons work from the keyboard as well.
 */
export function FavoritesSection({ className }: { className?: string }) {
  const t = useTranslations('shell.favorites');
  const params = useParams<{ workspaceId?: string; documentId?: string }>();
  const favorites = useFavorites();
  const reorder = useReorderFavorite();
  const toggle = useToggleFavorite();
  const entries = favorites.data?.favorites ?? [];
  if (entries.length === 0) return null;

  const move = (favorite: Favorite, direction: -1 | 1): void => {
    const index = entries.findIndex((entry) => entry.id === favorite.id);
    const neighbour = entries[index + direction];
    if (neighbour === undefined) return;
    void reorder.mutateAsync({
      documentId: favorite.document.id,
      request:
        direction === -1
          ? { beforeDocumentId: neighbour.document.id }
          : { afterDocumentId: neighbour.document.id },
    });
  };

  return (
    <section
      className={cn('border-b border-border px-1 pb-2', className)}
      data-testid="favorites-nav"
      aria-label={t('title')}
    >
      <SectionRule as="h2" className="px-2 py-1.5" trailing={entries.length}>
        {t('title')}
      </SectionRule>
      <ul aria-label={t('listLabel')} className="flex max-h-60 flex-col overflow-y-auto">
        {entries.map((favorite, index) => {
          const document = favorite.document;
          const active = params.documentId === document.id;
          const elsewhere =
            favorite.access === 'share'
              ? t('shared', { workspace: favorite.workspaceName })
              : document.workspaceId === params.workspaceId
                ? undefined
                : favorite.workspaceName;
          return (
            <li
              key={favorite.id}
              className="group/favorite flex items-center gap-0.5"
              data-testid={`favorite-${document.id}`}
            >
              <Link
                href={favoriteHref(favorite)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-w-0 flex-1 items-start gap-1 rounded-md py-1 pr-1 pl-1 text-sm transition-colors',
                  active
                    ? 'bg-accent-strong font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                <span className="grid size-5 shrink-0 place-items-center">
                  <DocumentIcon
                    icon={document.icon}
                    iconColor={document.iconColor}
                    type={document.type}
                    className={cn(
                      'size-3.5 text-xs',
                      active ? 'text-primary-text' : 'text-muted-foreground',
                    )}
                  />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <TruncatedText text={document.title} side="right" />
                  {elsewhere === undefined ? null : (
                    <span className="truncate text-xs font-normal text-muted-foreground">
                      {elsewhere}
                    </span>
                  )}
                </span>
              </Link>

              {/* Hidden until the row is hovered or something in it has focus,
                  like the smart views; on a touch screen they always show. */}
              <span className="flex opacity-0 transition-opacity group-hover/favorite:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('moveUp', { title: document.title })}
                  data-testid={`favorite-up-${document.id}`}
                  disabled={index === 0 || reorder.isPending}
                  onClick={() => move(favorite, -1)}
                >
                  <ChevronUpIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('moveDown', { title: document.title })}
                  data-testid={`favorite-down-${document.id}`}
                  disabled={index === entries.length - 1 || reorder.isPending}
                  onClick={() => move(favorite, 1)}
                >
                  <ChevronDownIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('remove', { title: document.title })}
                  data-testid={`favorite-remove-${document.id}`}
                  disabled={toggle.isPending}
                  onClick={() =>
                    void toggle.mutateAsync({ documentId: document.id, favorite: false })
                  }
                >
                  <StarOffIcon />
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
