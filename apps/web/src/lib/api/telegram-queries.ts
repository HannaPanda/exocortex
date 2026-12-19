'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type SetTelegramApprovalButtonsRequest,
  type TelegramChannelStatus,
  type TelegramPairingCodeResponse,
  type UnlinkTelegramChannelResponse,
  type UpdateTelegramChannelRequest,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/** One's own Telegram link (issue #211, ADR-134). */
export const telegramKeys = {
  status: ['me', 'channels', 'telegram'] as const,
};

const PATH = '/api/me/channels/telegram';

/**
 * The link as it stands. Asked every few seconds while a code waits and no
 * chat is linked, because the pairing happens in the messenger and nothing
 * tells this page about it.
 */
export function useTelegramChannel(): UseQueryResult<TelegramChannelStatus> {
  return useQuery({
    queryKey: telegramKeys.status,
    queryFn: () => apiRequest<TelegramChannelStatus>(PATH),
    refetchInterval: (query) =>
      query.state.data?.link === null && query.state.data.pendingCodeExpiresAt !== null
        ? 3_000
        : false,
  });
}

export function useCreateTelegramPairingCode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<TelegramPairingCodeResponse>(`${PATH}/pairing-code`, { method: 'POST', body: {} }),
    // The status now has a waiting code, which is what shows it and starts the polling.
    onSuccess: (code) =>
      client.setQueryData<TelegramChannelStatus>(telegramKeys.status, (current) =>
        current === undefined ? current : { ...current, pendingCodeExpiresAt: code.expiresAt },
      ),
  });
}

export function useUpdateTelegramChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: UpdateTelegramChannelRequest) =>
      apiRequest<TelegramChannelStatus>(PATH, { method: 'PATCH', body: request }),
    onSuccess: (status) => client.setQueryData(telegramKeys.status, status),
  });
}

/**
 * The approval buttons under a notice (ADR-137). Only a browser session may
 * switch them, which is what this page is.
 */
export function useSetTelegramApprovalButtons() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: SetTelegramApprovalButtonsRequest) =>
      apiRequest<TelegramChannelStatus>(`${PATH}/approval-buttons`, {
        method: 'PUT',
        body: request,
      }),
    onSuccess: (status) => client.setQueryData(telegramKeys.status, status),
  });
}

export function useUnlinkTelegramChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<UnlinkTelegramChannelResponse>(PATH, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: telegramKeys.status }),
  });
}
