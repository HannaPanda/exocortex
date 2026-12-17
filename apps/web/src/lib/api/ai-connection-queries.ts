'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type AiConnectionListResponse,
  type AiConnectionResponse,
  type AiConnectionRouteResponse,
  type AiConnectionTestResponse,
  type CreateAiConnectionRequest,
  type DeleteAiConnectionResponse,
  type PersonalRoutePurpose,
  type TestAiConnectionRequest,
  type UpdateAiConnectionRequest,
} from '@exocortex/contracts';

import { aiQueryKeys } from './ai-queries';
import { apiRequest } from './client';

/**
 * One's own AI provider connections (issue #406, ADR-129). A key only ever
 * travels in a request; nothing cached here can hold one.
 */
export const aiConnectionKeys = {
  list: ['me', 'ai-connections'] as const,
};

export function useAiConnections(): UseQueryResult<AiConnectionListResponse> {
  return useQuery({
    queryKey: aiConnectionKeys.list,
    queryFn: () => apiRequest<AiConnectionListResponse>('/api/me/ai-connections'),
  });
}

/**
 * After a change the list is read again, and so is the model menu: a model
 * only a person's own connection serves appears once there is one.
 */
function useInvalidateConnections(): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: aiConnectionKeys.list }),
      client.invalidateQueries({ queryKey: aiQueryKeys.models }),
    ]);
  };
}

export function useTestAiConnectionKey() {
  return useMutation({
    mutationFn: (request: TestAiConnectionRequest) =>
      apiRequest<AiConnectionTestResponse>('/api/me/ai-connections/test', {
        method: 'POST',
        body: request,
      }),
  });
}

export function useTestStoredAiConnection() {
  return useMutation({
    mutationFn: (connectionId: string) =>
      apiRequest<AiConnectionTestResponse>(
        `/api/me/ai-connections/${encodeURIComponent(connectionId)}/test`,
        { method: 'POST' },
      ),
  });
}

export function useCreateAiConnection() {
  const invalidate = useInvalidateConnections();
  return useMutation({
    mutationFn: (request: CreateAiConnectionRequest) =>
      apiRequest<AiConnectionResponse>('/api/me/ai-connections', {
        method: 'POST',
        body: request,
      }),
    onSuccess: invalidate,
  });
}

export function useUpdateAiConnection() {
  const invalidate = useInvalidateConnections();
  return useMutation({
    mutationFn: (input: { connectionId: string; request: UpdateAiConnectionRequest }) =>
      apiRequest<AiConnectionResponse>(
        `/api/me/ai-connections/${encodeURIComponent(input.connectionId)}`,
        { method: 'PATCH', body: input.request },
      ),
    onSuccess: invalidate,
  });
}

export function useDeleteAiConnection() {
  const invalidate = useInvalidateConnections();
  return useMutation({
    mutationFn: (connectionId: string) =>
      apiRequest<DeleteAiConnectionResponse>(
        `/api/me/ai-connections/${encodeURIComponent(connectionId)}`,
        { method: 'DELETE' },
      ),
    onSuccess: invalidate,
  });
}

export function useSetAiConnectionRoute() {
  const invalidate = useInvalidateConnections();
  return useMutation({
    mutationFn: (input: { purpose: PersonalRoutePurpose; connectionIds: string[] }) =>
      apiRequest<AiConnectionRouteResponse>(
        `/api/me/ai-connections/routes/${encodeURIComponent(input.purpose)}`,
        { method: 'PATCH', body: { connectionIds: input.connectionIds } },
      ),
    onSuccess: invalidate,
  });
}
