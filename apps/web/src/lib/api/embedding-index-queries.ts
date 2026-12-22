import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type EmbeddingIndexDeleteResponse,
  type EmbeddingIndexListResponse,
} from '@exocortex/contracts';

import { apiRequest } from './client';

const PATH = '/api/admin/embedding-indexes';
const KEY = ['admin', 'embedding-indexes'] as const;

/** The semantic indexes, refreshed while the page is open: one of them may be filling up. */
export function useEmbeddingIndexes(): UseQueryResult<EmbeddingIndexListResponse> {
  return useQuery({
    queryKey: KEY,
    queryFn: () => apiRequest<EmbeddingIndexListResponse>(PATH),
    refetchInterval: 60_000,
  });
}

export function useDeleteEmbeddingIndex() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (key: string) =>
      apiRequest<EmbeddingIndexDeleteResponse>(`${PATH}?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
  });
}
