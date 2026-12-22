'use client';

import { LayersIcon, SparklesIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentDetail, type ParentSuggestion } from '@exocortex/contracts';
import { type CommandItem, CommandPalette } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { useSuggestParent } from '@/lib/api/placement-queries';

import { type MoveTarget } from './guarded-move';
import { matchesQuery, type MovePlace } from './move-places';
import { useMovePlaces } from './use-move-places';

/** How many pages one group shows; typing narrows the rest down. */
const PAGES_PER_GROUP = 40;
/** The suggestions shown above everything, like `exo_page_suggest_parent`'s first answers. */
const SUGGESTIONS = 3;

const ICON = 'size-4 text-muted-foreground';

/**
 * "Seite verschieben …" from the page's own menu (issue #337).
 *
 * One small search over every place the page can go: the suggestions the
 * filing question gives (`exo_page_suggest_parent`), the top level, the pages
 * and the databases of this workspace, and those of every other workspace the
 * reader may write in. A typed title comes first in its group, and what a group
 * has no room for is counted under the list (issue #455). Choosing one hands the target to `useGuardedMove`, which asks
 * before a page lands in a shared branch or another workspace and keeps the
 * page open. The palette's tree walk stays the other way in (issue #148).
 */
export function useMovePagePicker({
  workspaceId,
  detail,
  archived,
  onMove,
}: {
  workspaceId: string;
  detail: DocumentDetail;
  archived: boolean;
  onMove: (target: MoveTarget) => void;
}): {
  /** Absent where the page cannot move: read only, archived, or reached through a share. */
  open: (() => void) | undefined;
  element: React.ReactNode;
} {
  const t = useTranslations('dialogs.movePage');
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const suggestions = useSuggestParent(workspaceId, detail.id, open);
  const { groups, loading } = useMovePlaces({
    workspaceId,
    query,
    open,
    rules: {
      movingId: detail.id,
      untitled: t('untitled'),
      databases: detail.type === 'PAGE',
    },
  });

  const close = (): void => {
    setOpen(false);
    setQuery('');
  };
  const choose = (target: MoveTarget): void => {
    close();
    onMove(target);
  };

  const items: CommandItem[] = [];
  const isCurrent = (target: MoveTarget): boolean =>
    (target.workspaceId ?? workspaceId) === workspaceId && target.parentId === detail.parentId;
  const push = (item: Omit<CommandItem, 'onSelect' | 'hint'>, target: MoveTarget, hint: string) => {
    const current = isCurrent(target);
    items.push({
      ...item,
      hint: current ? t('current') : hint,
      onSelect: () => (current ? close() : choose(target)),
    });
  };

  if (query.trim() === '') {
    // Where the page already is answers nothing; it stays findable below.
    const useful = (suggestions.data?.suggestions ?? [])
      .filter((suggestion) => suggestion.parentId !== detail.parentId)
      .slice(0, SUGGESTIONS);
    for (const suggestion of useful) {
      push(
        {
          id: `move-suggestion-${suggestion.parentId ?? 'root'}`,
          group: t('groupSuggestions'),
          label: suggestion.parentId === null ? t('topLevel') : suggestion.title,
          icon: <SparklesIcon className={ICON} />,
        },
        {
          parentId: suggestion.parentId,
          title: suggestion.title,
          becomesRow: suggestion.parentType === 'COLLECTION',
        },
        suggestionHint(suggestion, t),
      );
    }
  }

  let hidden = 0;
  for (const { workspace, places } of groups) {
    const group =
      workspace.id === workspaceId ? t('groupHere', { name: workspace.name }) : workspace.name;
    const foreign = workspace.id === workspaceId ? {} : { workspaceId: workspace.id };
    if (matchesQuery(query, workspace.name, t('topLevel'))) {
      push(
        {
          id: `move-root-${workspace.id}`,
          group,
          label: t('topLevel'),
          icon: <LayersIcon className={ICON} />,
        },
        { parentId: null, title: workspace.name, ...foreign },
        workspace.name,
      );
    }
    hidden += Math.max(0, places.length - PAGES_PER_GROUP);
    for (const place of places.slice(0, PAGES_PER_GROUP)) {
      push(
        {
          id: `move-page-${place.id}`,
          group,
          label: place.title,
          icon: (
            <DocumentIcon
              icon={place.icon}
              iconColor={place.iconColor}
              type={place.type}
              className="text-muted-foreground"
            />
          ),
        },
        {
          parentId: place.id,
          title: place.title,
          becomesRow: place.type === 'COLLECTION',
          ...foreign,
        },
        placeHint(place, t),
      );
    }
  }

  const element = (
    <CommandPalette
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      query={query}
      onQueryChange={setQuery}
      items={items}
      placeholder={t('placeholder', {
        title: detail.title.trim() === '' ? t('untitled') : detail.title,
      })}
      emptyLabel={loading ? t('loading') : t('empty')}
      trail={[t('trail')]}
      footer={hidden === 0 ? undefined : t('more', { count: hidden })}
    />
  );

  // Moving needs the right to write and a workspace to look around in, which
  // a page opened through a share does not offer.
  const canMove = !archived && detail.access === 'write' && !detail.viaShare;
  return { open: canMove ? () => setOpen(true) : undefined, element };
}

function placeHint(
  place: MovePlace,
  t: ReturnType<typeof useTranslations<'dialogs.movePage'>>,
): string {
  const path = place.path === '' ? t('topLevel') : place.path;
  if (place.isRow) return t('rowHint', { place: path });
  return place.type === 'COLLECTION' ? t('databaseHint', { place: path }) : path;
}

function suggestionHint(
  suggestion: ParentSuggestion,
  t: ReturnType<typeof useTranslations<'dialogs.movePage'>>,
): string {
  const place =
    suggestion.path.length === 0
      ? t('topLevel')
      : suggestion.path.map((entry) => entry.title).join(' › ');
  return suggestion.parentType === 'COLLECTION' ? t('databaseHint', { place }) : place;
}
