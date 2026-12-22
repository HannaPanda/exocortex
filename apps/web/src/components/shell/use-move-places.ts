'use client';

import { useQueries } from '@tanstack/react-query';
import * as React from 'react';

import {
  type DocumentTreeResponse,
  type SearchResponse,
  type Workspace,
} from '@exocortex/contracts';

import { apiRequest } from '@/lib/api/client';
import { queryKeys } from '@/lib/api/query-keys';
import { useWorkspaces } from '@/lib/api/workspace-queries';

import {
  databaseIds,
  type MovePlace,
  type PlaceRules,
  rankPlaces,
  searchPlaces,
  treePlaces,
} from './move-places';

/** Typing has to rest this long before the search is asked. */
const SEARCH_REST_MS = 250;

/** A workspace a page may be moved into: one the reader writes in and that is no agent memory. */
function isWritableTarget(workspace: Workspace): boolean {
  return workspace.role !== 'GUEST' && !workspace.isMemory;
}

function useRested(text: string): string {
  const [rested, setRested] = React.useState(text);
  React.useEffect(() => {
    const timer = setTimeout(() => setRested(text), SEARCH_REST_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return rested;
}

export interface WorkspacePlaces {
  workspace: Workspace;
  places: MovePlace[];
}

/**
 * The places of every workspace the reader may move a page into, the page's
 * own workspace first, each list with the closest titles in front.
 *
 * Two sources: the page tree, and the search for the rows the tree leaves out
 * (issue #455). The tree is the sidebar's own query, so this workspace costs
 * nothing extra; everything else is asked only while the picker is open.
 */
export function useMovePlaces({
  workspaceId,
  query,
  open,
  rules,
}: {
  workspaceId: string;
  query: string;
  open: boolean;
  rules: PlaceRules;
}): { groups: WorkspacePlaces[]; loading: boolean } {
  const workspaces = useWorkspaces();
  const targets = React.useMemo(() => {
    const all = workspaces.data ?? [];
    const own = all.find((workspace) => workspace.id === workspaceId);
    const others = all.filter(
      (workspace) => workspace.id !== workspaceId && isWritableTarget(workspace),
    );
    return own === undefined ? others : [own, ...others];
  }, [workspaceId, workspaces.data]);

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

  const asked = useRested(query.trim());
  const searches = useQueries({
    queries: targets.map((workspace) => ({
      queryKey: queryKeys.search(workspace.id, asked),
      queryFn: () =>
        apiRequest<SearchResponse>(
          `/api/workspaces/${workspace.id}/search?q=${encodeURIComponent(asked)}`,
        ),
      enabled: open && asked.length > 1,
      staleTime: 5_000,
    })),
  });

  const groups = targets.map((workspace, index) => {
    const nodes = trees[index]?.data?.nodes ?? [];
    const fromTree = treePlaces(nodes, rules);
    const known = {
      ids: new Set(fromTree.map((place) => place.id)),
      databases: databaseIds(nodes),
    };
    const hits = query.trim() === '' ? [] : (searches[index]?.data?.results ?? []);
    return {
      workspace,
      places: rankPlaces([...fromTree, ...searchPlaces(hits, query, rules, known)], query),
    };
  });

  const searching = asked !== query.trim() || searches.some((search) => search.isFetching);
  return {
    groups,
    loading: workspaces.isPending || trees.some((tree) => tree.isPending) || searching,
  };
}
