'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import {
  applyOverviewLayoutPatch,
  DEFAULT_OVERVIEW_LAYOUT,
  type OverviewLayout,
  type OverviewLayoutPatch,
  type UpdateUserPreferencesRequest,
  type UserPreferences,
} from '@exocortex/contracts';

import { apiRequest } from './client';
import { preferenceKeys, useUserPreferences } from './preferences-queries';

export interface OverviewLayoutPreference {
  layout: OverviewLayout;
  /** Whether the arrangement differs from the default at all. */
  custom: boolean;
  change: (patch: OverviewLayoutPatch | null) => void;
  pending: boolean;
}

/**
 * How this person arranges a workspace's start page (issue #375). Optimistic
 * like the switches above; `null` goes back to the default. The overview is
 * fetched again when "Demnächst fällig" is shown or hidden, because the API
 * skips the dates entirely while it is off.
 */
export function useOverviewLayoutPreference(): OverviewLayoutPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (overviewLayout: OverviewLayoutPatch | null) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { overviewLayout } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        const overviewLayout =
          patch === null
            ? DEFAULT_OVERVIEW_LAYOUT
            : applyOverviewLayoutPatch(before.overviewLayout, patch);
        const upcomingHidden = overviewLayout.blocks.some(
          (entry) => entry.block === 'upcoming' && entry.hidden,
        );
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          overviewLayout,
          overviewUpcoming: !upcomingHidden,
        });
      }
      return { before };
    },
    onError: (_error, _patch, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result, _patch, context) => {
      client.setQueryData(preferenceKeys.preferences, result);
      if (context.before?.overviewUpcoming !== result.overviewUpcoming) {
        void client.invalidateQueries({
          predicate: (entry) =>
            entry.queryKey[0] === 'workspace' && entry.queryKey[2] === 'overview',
        });
      }
    },
  });
  const layout = query.data?.overviewLayout ?? DEFAULT_OVERVIEW_LAYOUT;
  return {
    layout,
    custom: JSON.stringify(layout) !== JSON.stringify(DEFAULT_OVERVIEW_LAYOUT),
    change: (patch) => mutation.mutate(patch),
    pending: mutation.isPending,
  };
}
