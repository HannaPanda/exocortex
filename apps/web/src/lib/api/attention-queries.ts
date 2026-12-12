'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type AttentionItemResponse,
  type AttentionListResponse,
  type ResolveAttention,
} from '@exocortex/contracts';

import { aiQueryKeys } from './ai-queries';
import { apiRequest } from './client';
import { workItemKeys } from './work-item-queries';

/**
 * What needs a person (issue #139).
 *
 * The inbox spans workspaces, so its keys hang under `attention` rather than
 * under a workspace. The open list is read by the page and by the button in
 * the top bar alike; the realtime socket carries `attention.changed` for the
 * open workspace (`app-shell.tsx`), and the interval catches the others.
 */

export interface AttentionFilter {
  status: 'open' | 'settled';
  workItemId?: string;
  /**
   * The checkpoints one conversation's runs raised (issue #140). Read across
   * everything the reader may see rather than their own inbox: the person in
   * the chat is not always the one the question is addressed to, and the
   * card says so by refusing an answer they may not give.
   */
  conversationId?: string;
  /** What one run raised, read the same way, for the run inspector (issue #398). */
  runId?: string;
}

export const attentionKeys = {
  all: ['attention'] as const,
  list: (filter: AttentionFilter) => ['attention', filter] as const,
};

function queryString(filter: AttentionFilter): string {
  const params = new URLSearchParams({
    scope: filter.conversationId === undefined && filter.runId === undefined ? 'for_me' : 'all',
    status: filter.status,
    limit: '200',
  });
  if (filter.workItemId !== undefined) params.set('workItemId', filter.workItemId);
  if (filter.conversationId !== undefined) params.set('conversationId', filter.conversationId);
  if (filter.runId !== undefined) params.set('runId', filter.runId);
  return params.toString();
}

export function useAttention(
  filter: AttentionFilter,
  options: { enabled?: boolean } = {},
): UseQueryResult<AttentionListResponse> {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: attentionKeys.list(filter),
    queryFn: () => apiRequest<AttentionListResponse>(`/api/attention?${queryString(filter)}`),
    staleTime: 30_000,
    // Another workspace's socket room is not joined, so its new items would
    // otherwise only arrive with the next navigation.
    refetchInterval: 60_000,
  });
}

/** How many items wait on the reader, across every workspace. */
export function useOpenAttentionCount(): number {
  const open = useAttention({ status: 'open' });
  if (open.data === undefined) return 0;
  return Object.values(open.data.openCounts).reduce((sum, count) => sum + count, 0);
}

export function useResolveAttention() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { attentionItemId: string; request: ResolveAttention }) =>
      apiRequest<AttentionItemResponse>(`/api/attention/${input.attentionItemId}/resolve`, {
        method: 'POST',
        body: input.request,
      }),
    onSuccess: (response) => {
      void queryClient.invalidateQueries({ queryKey: attentionKeys.all });
      const { workItem, workspaceId, run } = response.attentionItem;
      // An answer that carried a chat on is in that chat now (issue #275).
      if (run?.conversationId != null) {
        void queryClient.invalidateQueries({
          queryKey: aiQueryKeys.conversation(run.conversationId),
        });
      }
      if (workItem !== null) {
        void queryClient.invalidateQueries({ queryKey: workItemKeys.detail(workItem.id) });
        void queryClient.invalidateQueries({ queryKey: workItemKeys.all(workspaceId) });
      }
    },
  });
}
