'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  applyWorkspaceOverviewLayoutPatch,
  type CreateOverviewPinRequest,
  type CreateOverviewPinResponse,
  DEFAULT_OVERVIEW_LAYOUT,
  type OverviewPin,
  type OverviewPinTarget,
  overviewPinTargetKey,
  type RemoveOverviewPinResponse,
  type UpdateUserPreferencesRequest,
  type UserPreferences,
  type WorkspaceOverviewLayout,
  type WorkspaceOverviewLayoutPatch,
} from '@exocortex/contracts';

import { apiRequest } from './client';
import { preferenceKeys } from './preferences-queries';
import { queryKeys } from './query-keys';

/**
 * A workspace's start page as this person arranged it, pinned boxes included
 * (issue #432). The fixed boxes' arrangement is also part of the account's
 * preferences, so every change here refreshes those, and a change there (the
 * reset) refreshes this.
 */
export const overviewLayoutKey = (workspaceId: string) =>
  ['workspace', workspaceId, 'overview-layout'] as const;

export function useWorkspaceOverviewLayout(
  workspaceId: string | undefined,
): UseQueryResult<WorkspaceOverviewLayout> {
  return useQuery({
    queryKey: overviewLayoutKey(workspaceId ?? 'none'),
    queryFn: () =>
      apiRequest<WorkspaceOverviewLayout>(
        `/api/workspaces/${encodeURIComponent(workspaceId ?? '')}/overview/layout`,
      ),
    enabled: workspaceId !== undefined,
    staleTime: 30_000,
  });
}

/** What the account's preferences say after a change here, and whether the dates moved. */
function settle(
  client: ReturnType<typeof useQueryClient>,
  workspaceId: string,
  before: WorkspaceOverviewLayout | undefined,
  after: WorkspaceOverviewLayout,
): void {
  client.setQueryData(overviewLayoutKey(workspaceId), after);
  void client.invalidateQueries({ queryKey: preferenceKeys.preferences });
  const upcomingHidden = (layout: WorkspaceOverviewLayout | undefined) =>
    layout?.blocks.some((entry) => entry.block === 'upcoming' && entry.hidden);
  if (upcomingHidden(before) !== upcomingHidden(after)) {
    // The API skips the dates entirely while they are hidden.
    void client.invalidateQueries({ queryKey: queryKeys.workspaceOverview(workspaceId) });
  }
}

export interface WorkspaceOverviewArrangement {
  layout: WorkspaceOverviewLayout | undefined;
  /** Whether the fixed boxes differ from their default arrangement. */
  custom: boolean;
  change: (patch: WorkspaceOverviewLayoutPatch) => void;
  /** The fixed boxes back to their default; pinned boxes stay where they follow. */
  reset: () => void;
  pending: boolean;
  /** The arrangement could not be read; the start page draws the default. */
  failed: boolean;
}

/**
 * Arranging the start page: optimistic like the account preferences it
 * replaces on this screen (issue #375), so a box moves under the pointer and
 * a refused change puts it back.
 */
export function useWorkspaceOverviewArrangement(workspaceId: string): WorkspaceOverviewArrangement {
  const client = useQueryClient();
  const query = useWorkspaceOverviewLayout(workspaceId);
  const key = overviewLayoutKey(workspaceId);

  const change = useMutation({
    mutationFn: (patch: WorkspaceOverviewLayoutPatch) =>
      apiRequest<WorkspaceOverviewLayout>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/overview/layout`,
        {
          method: 'PATCH',
          body: patch,
        },
      ),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: key });
      const before = client.getQueryData<WorkspaceOverviewLayout>(key);
      if (before !== undefined) {
        client.setQueryData<WorkspaceOverviewLayout>(key, {
          ...before,
          width: patch.width ?? before.width,
          blocks: applyWorkspaceOverviewLayoutPatch(before.blocks, patch),
        });
      }
      return { before };
    },
    onError: (_error, _patch, context) => {
      if (context?.before !== undefined) client.setQueryData(key, context.before);
    },
    onSuccess: (result, _patch, context) => settle(client, workspaceId, context.before, result),
  });

  const reset = useMutation({
    mutationFn: () =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { overviewLayout: null } satisfies UpdateUserPreferencesRequest,
      }),
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: queryKeys.workspaceOverview(workspaceId) });
    },
  });

  const layout = query.data;
  const fixed = layout?.blocks.filter((entry) => !entry.block.startsWith('pin:'));
  const custom =
    layout !== undefined &&
    (layout.width !== DEFAULT_OVERVIEW_LAYOUT.width ||
      JSON.stringify(fixed) !== JSON.stringify(DEFAULT_OVERVIEW_LAYOUT.blocks));
  return {
    layout,
    custom,
    change: (patch) => change.mutate(patch),
    reset: () => reset.mutate(),
    pending: change.isPending || reset.isPending,
    failed: query.isError,
  };
}

export function usePinToOverview(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateOverviewPinRequest) =>
      apiRequest<CreateOverviewPinResponse>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/overview/pins`,
        { method: 'POST', body: request },
      ),
    onSuccess: (result) => {
      client.setQueryData(overviewLayoutKey(workspaceId), result.layout);
    },
  });
}

export function useUnpinFromOverview(workspaceId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (pinId: string) =>
      apiRequest<RemoveOverviewPinResponse>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/overview/pins/${encodeURIComponent(pinId)}`,
        { method: 'DELETE' },
      ),
    onSuccess: (result) => {
      client.setQueryData(overviewLayoutKey(workspaceId), result.layout);
    },
  });
}

/**
 * The box that already shows `target`, if any: a menu item says "lösen"
 * instead of "anheften" then. Read only while `enabled`, so a menu that was
 * never opened asks nothing.
 */
export function useOverviewPinFor(
  workspaceId: string | undefined,
  target: OverviewPinTarget | null,
  enabled = true,
): { pin: OverviewPin | null; loading: boolean } {
  const layout = useWorkspaceOverviewLayout(enabled ? workspaceId : undefined);
  if (target === null) return { pin: null, loading: false };
  const wanted = overviewPinTargetKey(target);
  const pin =
    layout.data?.pins.find((entry) => overviewPinTargetKey(entry.target) === wanted) ?? null;
  return { pin, loading: layout.isPending && enabled };
}
