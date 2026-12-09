'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type CalendarAccountListResponse,
  type CalendarAccountResponse,
  type CalendarAccountSyncResponse,
  type CalendarConnectionCredentials,
  type CalendarConnectionTestResponse,
  type ConnectCalendarAccountRequest,
  type DeleteCalendarAccountResponse,
  type UpdateCalendarAccountRequest,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/**
 * One's own calendar connections (issue #379, ADR-109). The password only
 * ever travels in a request; nothing cached here can hold it.
 */
export const calendarAccountKeys = {
  list: ['me', 'calendars'] as const,
};

export function useCalendarAccounts(): UseQueryResult<CalendarAccountListResponse> {
  return useQuery({
    queryKey: calendarAccountKeys.list,
    queryFn: () => apiRequest<CalendarAccountListResponse>('/api/me/calendars'),
    // The first discovery runs in the background after connecting; a quiet
    // poll lets its calendars appear without a reload.
    refetchInterval: 30_000,
  });
}

export function useTestCalendarConnection() {
  return useMutation({
    mutationFn: (credentials: CalendarConnectionCredentials) =>
      apiRequest<CalendarConnectionTestResponse>('/api/me/calendars/test', {
        method: 'POST',
        body: credentials,
      }),
  });
}

function useInvalidateAccounts(): () => Promise<void> {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: calendarAccountKeys.list });
}

export function useConnectCalendarAccount() {
  const invalidate = useInvalidateAccounts();
  return useMutation({
    mutationFn: (request: ConnectCalendarAccountRequest) =>
      apiRequest<CalendarAccountResponse>('/api/me/calendars', { method: 'POST', body: request }),
    onSuccess: invalidate,
  });
}

export function useUpdateCalendarAccount() {
  const invalidate = useInvalidateAccounts();
  return useMutation({
    mutationFn: (input: { accountId: string; request: UpdateCalendarAccountRequest }) =>
      apiRequest<CalendarAccountResponse>(
        `/api/me/calendars/${encodeURIComponent(input.accountId)}`,
        { method: 'PATCH', body: input.request },
      ),
    onSuccess: invalidate,
  });
}

export function useDisconnectCalendarAccount() {
  const invalidate = useInvalidateAccounts();
  return useMutation({
    mutationFn: (accountId: string) =>
      apiRequest<DeleteCalendarAccountResponse>(
        `/api/me/calendars/${encodeURIComponent(accountId)}`,
        { method: 'DELETE' },
      ),
    onSuccess: invalidate,
  });
}

export function useSyncCalendarAccount() {
  const invalidate = useInvalidateAccounts();
  return useMutation({
    mutationFn: (accountId: string) =>
      apiRequest<CalendarAccountSyncResponse>(
        `/api/me/calendars/${encodeURIComponent(accountId)}/sync`,
        { method: 'POST' },
      ),
    onSuccess: invalidate,
  });
}
