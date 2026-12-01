'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type FavoriteListResponse,
  type FavoriteResponse,
  type RemoveFavoriteResponse,
  type ReorderFavoriteRequest,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/** The person's favourite pages (issue #309): one list for every workspace. */
export const favoriteKeys = {
  list: () => ['favorites'] as const,
};

export function useFavorites(): UseQueryResult<FavoriteListResponse> {
  return useQuery({
    queryKey: favoriteKeys.list(),
    queryFn: () => apiRequest<FavoriteListResponse>('/api/me/favorites'),
    staleTime: 30_000,
    // A grant that ran out or a page an agent marked arrives with no notice;
    // coming back to the tab is when somebody looks at the list again.
    refetchOnWindowFocus: true,
  });
}

/** Whether a page is among the favourites, from the list already loaded. */
export function useIsFavorite(documentId: string | null): boolean {
  const favorites = useFavorites();
  if (documentId === null) return false;
  return (favorites.data?.favorites ?? []).some((entry) => entry.document.id === documentId);
}

/** Adds or removes, so a menu item and a palette command are one call. */
export function useToggleFavorite() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      documentId: string;
      favorite: boolean;
    }): Promise<FavoriteResponse | RemoveFavoriteResponse> =>
      input.favorite
        ? apiRequest<FavoriteResponse>(
            `/api/me/favorites/${encodeURIComponent(input.documentId)}`,
            { method: 'POST' },
          )
        : apiRequest<RemoveFavoriteResponse>(
            `/api/me/favorites/${encodeURIComponent(input.documentId)}`,
            { method: 'DELETE' },
          ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: favoriteKeys.list() });
    },
  });
}

export function useReorderFavorite() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { documentId: string; request: ReorderFavoriteRequest }) =>
      apiRequest<FavoriteResponse>(
        `/api/me/favorites/${encodeURIComponent(input.documentId)}/reorder`,
        { method: 'POST', body: input.request },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: favoriteKeys.list() });
    },
  });
}
