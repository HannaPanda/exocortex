'use client';

import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import {
  type ForeignContentEntry,
  type ForeignContentKind,
  type ForeignContentState,
  type ListForeignContentResponse,
  type MarkForeignContentRequest,
  type RevokeForeignMarkResponse,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/** Stored foreign text and one's own marks on it (issue #430). */
export const foreignContentKeys = {
  all: ['me', 'foreign-content'] as const,
  list: (filters: ForeignContentFilters) => [...foreignContentKeys.all, filters] as const,
};

export interface ForeignContentFilters {
  kind: ForeignContentKind | null;
  state: ForeignContentState;
  q: string;
}

/** One page at a time, newest first; the next page is asked for by the list's button. */
export function useForeignContent(filters: ForeignContentFilters) {
  const q = filters.q.trim();
  return useInfiniteQuery({
    queryKey: foreignContentKeys.list({ ...filters, q }),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ state: filters.state });
      if (filters.kind !== null) params.set('kind', filters.kind);
      if (q.length > 0) params.set('q', q);
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiRequest<ListForeignContentResponse>(`/api/me/foreign-content?${params.toString()}`);
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    placeholderData: (previous) => previous,
  });
}

/** "Ist sicher" for the content exactly as the list showed it. */
export function useMarkForeignContent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (entry: ForeignContentEntry) =>
      apiRequest<ForeignContentEntry>('/api/me/foreign-content/marks', {
        method: 'POST',
        body: {
          kind: entry.kind,
          subjectId: entry.subjectId,
          propertyId: entry.propertyId,
          fingerprint: entry.fingerprint,
        } satisfies MarkForeignContentRequest,
      }),
    onSettled: () => client.invalidateQueries({ queryKey: foreignContentKeys.all }),
  });
}

export function useRevokeForeignMark() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (markId: string) =>
      apiRequest<RevokeForeignMarkResponse>(`/api/me/foreign-content/marks/${markId}`, {
        method: 'DELETE',
      }),
    onSettled: () => client.invalidateQueries({ queryKey: foreignContentKeys.all }),
  });
}
