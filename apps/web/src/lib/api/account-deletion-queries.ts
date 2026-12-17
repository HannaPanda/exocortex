'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type AccountDeletion,
  type AccountDeletionListResponse,
  type AccountDeletionPreview,
  type RequestOwnAccountDeletion,
} from '@exocortex/contracts';

import { adminQueryKeys } from './admin-queries';
import { apiRequest } from './client';

/** Deleting an account (issue #150 stage 2, ADR-131). */
export const accountDeletionKeys = {
  ownPreview: ['me', 'account-deletion', 'preview'] as const,
  preview: (userId: string) => ['admin', 'users', userId, 'deletion-preview'] as const,
  list: ['admin', 'account-deletions'] as const,
};

/** What deleting one's own account would do. Asked when the dialog opens, never cached long. */
export function useOwnAccountDeletionPreview(
  enabled: boolean,
): UseQueryResult<AccountDeletionPreview> {
  return useQuery({
    queryKey: accountDeletionKeys.ownPreview,
    queryFn: () => apiRequest<AccountDeletionPreview>('/api/me/account-deletion/preview'),
    enabled,
    staleTime: 0,
  });
}

export function useRequestOwnAccountDeletion() {
  return useMutation({
    mutationFn: (request: RequestOwnAccountDeletion) =>
      apiRequest<AccountDeletion>('/api/me/account-deletion', { method: 'POST', body: request }),
  });
}

/** What deleting somebody else's account would do, for the admin dialog. */
export function useAccountDeletionPreview(
  userId: string | null,
): UseQueryResult<AccountDeletionPreview> {
  return useQuery({
    queryKey: accountDeletionKeys.preview(userId ?? ''),
    queryFn: () =>
      apiRequest<AccountDeletionPreview>(`/api/admin/users/${userId ?? ''}/deletion-preview`),
    enabled: userId !== null,
    staleTime: 0,
  });
}

export function useAccountDeletions(): UseQueryResult<AccountDeletionListResponse> {
  return useQuery({
    queryKey: accountDeletionKeys.list,
    queryFn: () => apiRequest<AccountDeletionListResponse>('/api/admin/account-deletions'),
  });
}

function useInvalidateAdminDeletions() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: adminQueryKeys.users });
    void client.invalidateQueries({ queryKey: adminQueryKeys.overview });
    void client.invalidateQueries({ queryKey: accountDeletionKeys.list });
  };
}

export function useRequestAccountDeletion() {
  const invalidate = useInvalidateAdminDeletions();
  return useMutation({
    mutationFn: (input: { userId: string; immediate: boolean }) =>
      apiRequest<AccountDeletion>(`/api/admin/users/${input.userId}/deletion`, {
        method: 'POST',
        body: { immediate: input.immediate },
      }),
    onSuccess: invalidate,
  });
}

export function useCancelAccountDeletion() {
  const invalidate = useInvalidateAdminDeletions();
  return useMutation({
    mutationFn: (deletionId: string) =>
      apiRequest<AccountDeletion>(`/api/admin/account-deletions/${deletionId}/cancel`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: invalidate,
  });
}
