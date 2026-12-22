'use client';

import { useQueries } from '@tanstack/react-query';
import { LayersIcon, SparklesIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type DocumentDetail,
  type DocumentTreeNode,
  type DocumentTreeResponse,
  type ParentSuggestion,
  type Workspace,
} from '@exocortex/contracts';
import { type CommandItem, CommandPalette } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { apiRequest } from '@/lib/api/client';
import { useSuggestParent } from '@/lib/api/placement-queries';
import { queryKeys } from '@/lib/api/query-keys';
import { useWorkspaces } from '@/lib/api/workspace-queries';

import { type MoveTarget } from './guarded-move';

/** How many pages one group shows; typing narrows the rest down. */
const PAGES_PER_GROUP = 40;
/** The suggestions shown above everything, like `exo_page_suggest_parent`'s first answers. */
const SUGGESTIONS = 3;

const ICON = 'size-4 text-muted-foreground';

/** A page a page can move under, with the way down to it. */
export interface MoveCandidate {
  node: DocumentTreeNode;
  path: string;
}

/**
 * Every page of a tree a page may move under, with its path.
 *
 * Left out: the moving page and everything under it, because a page cannot
 * hang below itself (the API refuses it as a cycle); databases and projects
 * with all they hold, because their children are rows and files, not places.
 */
export function moveCandidates(
  nodes: readonly DocumentTreeNode[],
  movingId: string,
  untitled: string,
  path: readonly string[] = [],
): MoveCandidate[] {
  const out: MoveCandidate[] = [];
  for (const node of nodes) {
    if (node.id === movingId || node.type !== 'PAGE') continue;
    out.push({ node, path: path.join(' › ') });
    const title = node.title.trim() === '' ? untitled : node.title;
    out.push(...moveCandidates(node.children, movingId, untitled, [...path, title]));
  }
  return out;
}

/** A case-insensitive match of every word against title and path. */
export function matchesQuery(query: string, ...texts: string[]): boolean {
  const words = query.toLocaleLowerCase('de').split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = texts.join(' ').toLocaleLowerCase('de');
  return words.every((word) => haystack.includes(word));
}

/** A workspace a page may be moved into: one the reader writes in and that is no agent memory. */
function isWritableTarget(workspace: Workspace): boolean {
  return workspace.role !== 'GUEST' && !workspace.isMemory;
}

/**
 * "Seite verschieben …" from the page's own menu (issue #337).
 *
 * One small search over every place the page can go: the suggestions the
 * filing question gives (`exo_page_suggest_parent`), the top level and the
 * pages of this workspace, and those of every other workspace the reader may
 * write in. Choosing one hands the target to `useGuardedMove`, which asks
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
  const workspaces = useWorkspaces();
  const suggestions = useSuggestParent(workspaceId, detail.id, open);

  const targets = React.useMemo(() => {
    const all = workspaces.data ?? [];
    const own = all.find((workspace) => workspace.id === workspaceId);
    const others = all.filter(
      (workspace) => workspace.id !== workspaceId && isWritableTarget(workspace),
    );
    return own === undefined ? others : [own, ...others];
  }, [workspaceId, workspaces.data]);

  // The sidebar's own query for this workspace, so it costs nothing extra; the
  // others are asked only while the picker is open.
  const trees = useQueries({
    queries: targets.map((workspace) => ({
      queryKey: queryKeys.documentTreeWithRowCounts(workspace.id),
      queryFn: () =>
        apiRequest<DocumentTreeResponse>(
          `/api/workspaces/${workspace.id}/documents/tree?rows=count`,
        ),
      enabled: open,
    })),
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

  targets.forEach((workspace, index) => {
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
    const tree = trees[index]?.data?.nodes ?? [];
    const pages = moveCandidates(tree, detail.id, t('untitled'))
      .filter((candidate) => matchesQuery(query, candidate.node.title, candidate.path))
      .slice(0, PAGES_PER_GROUP);
    for (const { node, path } of pages) {
      const title = node.title.trim() === '' ? t('untitled') : node.title;
      push(
        {
          id: `move-page-${node.id}`,
          group,
          label: title,
          icon: (
            <DocumentIcon
              icon={node.icon}
              iconColor={node.iconColor}
              type={node.type}
              className="text-muted-foreground"
            />
          ),
        },
        { parentId: node.id, title, ...foreign },
        path === '' ? t('topLevel') : path,
      );
    }
  });

  const loading = trees.some((tree) => tree.isPending) || workspaces.isPending;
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
    />
  );

  // Moving needs the right to write and a workspace to look around in, which
  // a page opened through a share does not offer.
  const canMove = !archived && detail.access === 'write' && !detail.viaShare;
  return { open: canMove ? () => setOpen(true) : undefined, element };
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
