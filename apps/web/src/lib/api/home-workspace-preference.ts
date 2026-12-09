'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { UpdateUserPreferencesRequest, UserPreferences } from '@exocortex/contracts';

import { apiRequest } from './client';
import { preferenceKeys, useUserPreferences } from './preferences-queries';

export interface HomeWorkspacePreference {
  /** `null` while nothing is chosen or the chosen one can no longer be reached. */
  workspaceId: string | null;
  /** False until the preferences have loaded, so the landing does not guess. */
  loaded: boolean;
  change: (workspaceId: string | null, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Which workspace the logo and `/arbeitsbereich` open (issue #369). The API
 * already answers a workspace the account has left as `null`, so a reader
 * only has to fall back to the one this browser was in last (issue #307).
 * Optimistic like the switches beside it.
 */
export function useHomeWorkspacePreference(): HomeWorkspacePreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (homeWorkspaceId: string | null) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { homeWorkspaceId } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (homeWorkspaceId) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          homeWorkspaceId,
        });
      }
      return { before };
    },
    onError: (_error, _workspaceId, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    workspaceId: query.data?.homeWorkspaceId ?? null,
    loaded: query.data !== undefined || query.isError,
    change: (workspaceId, options) => mutation.mutate(workspaceId, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}
