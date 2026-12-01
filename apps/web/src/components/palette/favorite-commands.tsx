'use client';

import { StarIcon, StarOffIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type Favorite } from '@exocortex/contracts';

import { DocumentIcon } from '@/components/document/document-icon';
import { favoriteHref } from '@/components/shell/favorites-nav';
import { useFavorites, useIsFavorite, useToggleFavorite } from '@/lib/api/favorite-queries';

import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';

const ICON = 'size-4 text-muted-foreground';

type FavoritesT = ReturnType<typeof useTranslations<'shell.paletteCommands.favorites'>>;

/**
 * "Favorit öffnen → <Seite>" (issue #309).
 *
 * The same pages as the section at the top of the navigation, from any
 * screen. A menu rather than one command per page, like the shared pages: a
 * handful of entries that are all the same choice, searched by title. Absent
 * while there is no favourite, because a menu that can only say "nothing
 * here" is a command that does nothing.
 */
export function favoriteCommands(favorites: readonly Favorite[], t: FavoritesT): PaletteCommand[] {
  if (favorites.length === 0) return [];
  const keywords = keywordsOf(t('keywords'));
  return [
    {
      id: 'favorites',
      group: 'navigation',
      label: t('menu'),
      placeholder: t('placeholder'),
      empty: t('empty'),
      icon: <StarIcon className={ICON} />,
      keywords,
      searchable: true,
      children: () =>
        favorites.map((favorite) => ({
          id: `favorite-${favorite.document.id}`,
          group: 'navigation',
          label: favorite.document.title,
          hint: favorite.workspaceName,
          icon: (
            <DocumentIcon
              icon={favorite.document.icon}
              iconColor={favorite.document.iconColor}
              type={favorite.document.type}
              className={ICON}
            />
          ),
          keywords,
          href: favoriteHref(favorite),
        })),
    },
  ];
}

/** The commands above, loaded only while the palette is showing. */
export function useFavoriteCommands(open: boolean): PaletteCommand[] {
  const t = useTranslations('shell.paletteCommands.favorites');
  const favorites = useFavorites();
  const list = open ? favorites.data?.favorites : undefined;
  return React.useMemo(() => favoriteCommands(list ?? [], t), [list, t]);
}

/**
 * "Zu Favoriten hinzufügen" or "Aus Favoriten entfernen" for the open page,
 * offered while its top bar is mounted. A page in the trash gets neither: it
 * would not be shown in the list anyway.
 */
export function useFavoriteToggleCommand(documentId: string, archived: boolean): void {
  const t = useTranslations('shell.paletteCommands.favorites');
  const favorite = useIsFavorite(documentId);
  const toggle = useToggleFavorite();
  const run = useLatest(() => {
    void toggle.mutateAsync({ documentId, favorite: !favorite });
  });
  const commands = React.useMemo<PaletteCommand[]>(
    () =>
      archived
        ? []
        : [
            {
              id: 'page-favorite',
              group: 'page',
              label: favorite ? t('remove') : t('add'),
              icon: favorite ? <StarOffIcon className={ICON} /> : <StarIcon className={ICON} />,
              keywords: keywordsOf(t('toggleKeywords')),
              run: () => run.current(),
            },
          ],
    [archived, favorite, run, t],
  );
  usePaletteContribution('page-favorite', commands);
}
