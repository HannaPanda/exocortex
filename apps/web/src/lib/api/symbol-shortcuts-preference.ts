'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import {
  DEFAULT_SYMBOL_SHORTCUTS,
  type UpdateUserPreferencesRequest,
  type UserPreferences,
} from '@exocortex/contracts';

import { apiRequest } from './client';
import { preferenceKeys, useUserPreferences } from './preferences-queries';

export interface SymbolShortcutsPreference {
  enabled: boolean;
  change: (enabled: boolean, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Whether the editor turns `(/)`, `(x)` and the other short codes into
 * symbols while typing (issue #380). Read by the editor on every match, so a
 * change takes effect without rebuilding it; changed from the settings
 * dialog and the palette. Optimistic like the other switches, and on until
 * the preferences have loaded.
 */
export function useSymbolShortcutsPreference(): SymbolShortcutsPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (symbolShortcuts: boolean) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { symbolShortcuts } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (symbolShortcuts) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          symbolShortcuts,
        });
      }
      return { before };
    },
    onError: (_error, _enabled, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    enabled: query.data?.symbolShortcuts ?? DEFAULT_SYMBOL_SHORTCUTS,
    change: (enabled, options) => mutation.mutate(enabled, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}
