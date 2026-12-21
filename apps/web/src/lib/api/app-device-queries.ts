'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type AppAuthorizationPreview,
  type AppAuthorizeRequest,
  type AppAuthorizeResponse,
  type AppDevice,
  type AppDeviceListResponse,
  type RevokeAppDeviceResponse,
  type SetAppDeviceApprovalsRequest,
  type SetAppDeviceApprovalsResponse,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/**
 * The apps signed in to this account, and the consent page's two calls
 * (issue #434, ADR-138). The app itself never talks to these routes: it uses
 * the token endpoint, as OAuth's public client.
 */

export const appDeviceKeys = {
  devices: ['me', 'app-devices'] as const,
  preview: (query: string) => ['app-auth', 'authorization', query] as const,
};

export function useAppDevices(): UseQueryResult<AppDevice[]> {
  return useQuery({
    queryKey: appDeviceKeys.devices,
    queryFn: async () => {
      const response = await apiRequest<AppDeviceListResponse>('/api/me/app-devices');
      return response.devices;
    },
  });
}

export function useRevokeAppDevice() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (deviceId: string) =>
      apiRequest<RevokeAppDeviceResponse>(`/api/me/app-devices/${encodeURIComponent(deviceId)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: appDeviceKeys.devices }),
  });
}

/**
 * Deciding approvals in the app, on or off for one device (issue #438,
 * ADR-140). On asks for the password and opens the window in which the app
 * hands in its key.
 */
export function useSetAppDeviceApprovals() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { deviceId: string; request: SetAppDeviceApprovalsRequest }) =>
      apiRequest<SetAppDeviceApprovalsResponse>(
        `/api/me/app-devices/${encodeURIComponent(input.deviceId)}/approvals`,
        { method: 'PUT', body: input.request },
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: appDeviceKeys.devices }),
  });
}

/** What the consent page shows for the app's request, passed on verbatim. */
export function useAppAuthorizationPreview(query: string): UseQueryResult<AppAuthorizationPreview> {
  return useQuery({
    queryKey: appDeviceKeys.preview(query),
    queryFn: () => apiRequest<AppAuthorizationPreview>(`/api/app-auth/authorization?${query}`),
    retry: false,
  });
}

/** The person's yes: answers where the browser goes next. */
export function useApproveAppAuthorization() {
  return useMutation({
    mutationFn: (request: AppAuthorizeRequest) =>
      apiRequest<AppAuthorizeResponse>('/api/app-auth/authorization', {
        method: 'POST',
        body: request,
      }),
  });
}
