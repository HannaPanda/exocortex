'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import {
  type AccentColour,
  DEFAULT_ACCENT_COLOUR,
  type UpdateUserPreferencesRequest,
  type UserPreferences,
} from '@exocortex/contracts';

import { apiRequest } from './client';
import { preferenceKeys, useUserPreferences } from './preferences-queries';

export interface AccentPreference {
  accent: AccentColour;
  /** `false` until the account's answer is known. */
  loaded: boolean;
  change: (accent: AccentColour, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * The accent colour the interface draws in (issue #371), applied to the whole
 * page by `AccentSync` and changed from the settings dialog and the palette.
 * Optimistic like the others: the page takes the colour the moment it is
 * chosen and goes back if saving fails.
 */
export function useAccentPreference(): AccentPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (accent: AccentColour) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { accent } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (accent) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, { ...before, accent });
      }
      return { before };
    },
    onError: (_error, _accent, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    accent: query.data?.accent ?? DEFAULT_ACCENT_COLOUR,
    loaded: query.data !== undefined,
    change: (accent, options) => mutation.mutate(accent, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}
