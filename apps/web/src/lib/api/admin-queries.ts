'use client';

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';

import {
  type AddAiModelsFromCatalogRequest,
  type AddAiModelsFromCatalogResponse,
  type AdminOverviewResponse,
  type AdminUser,
  type AdminUserListQuery,
  type AdminUserListResponse,
  type AgentSessionDetailResponse,
  type AgentSessionListQuery,
  type AgentSessionListResponse,
  type AgentSessionRevertResponse,
  type AiModel,
  type AiModelCatalogOutput,
  type AiModelCatalogResponse,
  type AiModelEndpointListResponse,
  type AiModelListResponse,
  type AiUsageResponse,
  type ApiToken,
  type ApiTokenListResponse,
  type AskPersonResponse,
  type ConnectedApp,
  type ConnectedAppListResponse,
  type CreateAiModelRequest,
  type CreateApiTokenRequest,
  type CreateApiTokenResponse,
  type CreateMemoryClientRequest,
  type CreateMemoryClientResponse,
  type DisconnectAppResponse,
  type OpsNoticeListResponse,
  type SettingsResponse,
  type StorageUsageResponse,
  type SyncAiModelsRequest,
  type SyncAiModelsResponse,
  type ToolUsageResponse,
  type ToolUsageSurface,
  type UpdateAiModelRequest,
  type UpdateSettingsRequest,
  type UpdateStorageLimitRequest,
  type UpdateUserRoleRequest,
  type UpdateUserStatusRequest,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/**
 * Query keys for the admin area and personal API tokens.
 *
 * Kept in a second file, mirroring `database-queries.ts`: `queries.ts` stays
 * untouched so it does not conflict with the parallel brief queued on it.
 */
export const adminQueryKeys = {
  overview: ['admin', 'overview'] as const,
  opsNotices: ['admin', 'ops-notices'] as const,
  settings: ['admin', 'settings'] as const,
  users: ['admin', 'users'] as const,
  aiModels: ['admin', 'ai-models'] as const,
  // Deliberately not a child of `aiModels`: a prefix would make every registry
  // invalidation silently refetch the provider's list as well.
  aiModelCatalog: ['admin', 'ai-model-catalog'] as const,
  aiModelEndpoints: (modelId: string) => ['admin', 'ai-models', modelId, 'endpoints'] as const,
  aiUsage: (days: number) => ['admin', 'ai-usage', days] as const,
  storage: ['admin', 'storage'] as const,
  toolUsage: (days: number, surface: ToolUsageSurface | null, unused: boolean) =>
    ['admin', 'tool-usage', days, surface, unused] as const,
  apiTokens: ['me', 'api-tokens'] as const,
  connections: ['me', 'connections'] as const,
  agentSessions: ['admin', 'agent-sessions'] as const,
  agentSession: (sessionId: string) => ['admin', 'agent-sessions', sessionId] as const,
};

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export function useAdminOverview(): UseQueryResult<AdminOverviewResponse> {
  return useQuery({
    queryKey: adminQueryKeys.overview,
    queryFn: () => apiRequest<AdminOverviewResponse>('/api/admin/overview'),
    // A forbidden/admin_required response never resolves on retry, and
    // AdminGuard uses this same query to decide access, so it should fail fast.
    retry: false,
  });
}

/** The latest operational notices the admins were sent (issue #385, ADR-111). */
export function useAdminOpsNotices(): UseQueryResult<OpsNoticeListResponse> {
  return useQuery({
    queryKey: adminQueryKeys.opsNotices,
    queryFn: () => apiRequest<OpsNoticeListResponse>('/api/admin/ops-notices?limit=10'),
  });
}

// ---------------------------------------------------------------------------
// AI usage
// ---------------------------------------------------------------------------

/**
 * The usage report for the last `days` days (issue #10).
 *
 * The window is computed here rather than sent as a bare day count so the
 * endpoint stays a plain from/to range: the same route answers the page's four
 * presets and any range an agent asks for through the MCP tool.
 */
export function useAdminAiUsage(days: number): UseQueryResult<AiUsageResponse> {
  return useQuery({
    queryKey: adminQueryKeys.aiUsage(days),
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
      const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      return apiRequest<AiUsageResponse>(`/api/admin/ai-usage?${params.toString()}`);
    },
  });
}

// ---------------------------------------------------------------------------
// Tool usage
// ---------------------------------------------------------------------------

/** How often each tool was called (issue #402, ADR-125). */
export function useAdminToolUsage(input: {
  days: number;
  surface: ToolUsageSurface | null;
  unused: boolean;
}): UseQueryResult<ToolUsageResponse> {
  return useQuery({
    queryKey: adminQueryKeys.toolUsage(input.days, input.surface, input.unused),
    queryFn: () => {
      const params = new URLSearchParams({ days: String(input.days) });
      if (input.surface !== null) params.set('surface', input.surface);
      if (input.unused) params.set('unused', 'true');
      return apiRequest<ToolUsageResponse>(`/api/admin/tool-usage?${params.toString()}`);
    },
    placeholderData: keepPreviousData,
  });
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** The object storage each workspace occupies (issue #272, step 1b). */
export function useAdminStorageUsage(): UseQueryResult<StorageUsageResponse> {
  return useQuery({
    queryKey: adminQueryKeys.storage,
    queryFn: () => apiRequest<StorageUsageResponse>('/api/admin/storage'),
  });
}

/**
 * Sets the storage limit of the deployment or of one workspace (issue #272,
 * step 1c). The answer is the whole report again, so it replaces the cached
 * one; the settings form shows the deployment's value too.
 */
export function useSetStorageLimit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: UpdateStorageLimitRequest) =>
      apiRequest<StorageUsageResponse>('/api/admin/storage/limit', {
        method: 'PATCH',
        body: request,
      }),
    onSuccess: (usage) => {
      client.setQueryData(adminQueryKeys.storage, usage);
      void client.invalidateQueries({ queryKey: adminQueryKeys.settings });
    },
  });
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/**
 * The whole response, not just `settings`: `invalidKeys` names the stored rows
 * the deployment had to ignore, and the form has to say so (issue #27).
 */
export function useAdminSettings(): UseQueryResult<SettingsResponse> {
  return useQuery({
    queryKey: adminQueryKeys.settings,
    queryFn: () => apiRequest<SettingsResponse>('/api/admin/settings'),
  });
}

export function useUpdateAdminSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: UpdateSettingsRequest) =>
      apiRequest<SettingsResponse>('/api/admin/settings', { method: 'PATCH', body: request }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: adminQueryKeys.settings });
      void client.invalidateQueries({ queryKey: adminQueryKeys.overview });
    },
  });
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/** Leaves out what is undefined, so the server's defaults apply to it. */
function listQueryString(query: Readonly<Record<string, string | number | undefined>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/**
 * One page of the account list (issue #176). The previous page stays on
 * screen while the next one loads, so typing in the search field does not
 * blank the table on every keystroke.
 */
export function useAdminUsers(
  query: Partial<AdminUserListQuery>,
): UseQueryResult<AdminUserListResponse> {
  return useQuery({
    queryKey: [...adminQueryKeys.users, query],
    queryFn: () => apiRequest<AdminUserListResponse>(`/api/admin/users${listQueryString(query)}`),
    placeholderData: keepPreviousData,
  });
}

export function useUpdateUserRole() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; request: UpdateUserRoleRequest }) =>
      apiRequest<AdminUser>(`/api/admin/users/${input.userId}`, {
        method: 'PATCH',
        body: input.request,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: adminQueryKeys.users });
      void client.invalidateQueries({ queryKey: adminQueryKeys.overview });
    },
  });
}

/** Switching an account off or back on. Separate route, separate mutation. */
export function useUpdateUserStatus() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; disabled: boolean }) =>
      apiRequest<AdminUser>(`/api/admin/users/${input.userId}/status`, {
        method: 'PATCH',
        body: { disabled: input.disabled } satisfies UpdateUserStatusRequest,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: adminQueryKeys.users });
      void client.invalidateQueries({ queryKey: adminQueryKeys.overview });
    },
  });
}

// ---------------------------------------------------------------------------
// AI model registry
// ---------------------------------------------------------------------------

export function useAdminAiModels(): UseQueryResult<AiModelListResponse> {
  return useQuery({
    queryKey: adminQueryKeys.aiModels,
    queryFn: () => apiRequest<AiModelListResponse>('/api/admin/ai-models'),
  });
}

export function useCreateAiModel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateAiModelRequest) =>
      apiRequest<AiModel>('/api/admin/ai-models', { method: 'POST', body: request }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.aiModels }),
  });
}

export function useUpdateAiModel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { modelId: string; request: UpdateAiModelRequest }) =>
      apiRequest<AiModel>(`/api/admin/ai-models/${input.modelId}`, {
        method: 'PATCH',
        body: input.request,
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.aiModels }),
  });
}

export function useDeleteAiModel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (modelId: string) =>
      apiRequest<{ deleted: boolean; disabled: boolean }>(`/api/admin/ai-models/${modelId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.aiModels }),
  });
}

/**
 * The provider's current offer, for the "add from the catalogue" dialog, and
 * with `output` for the embedding and image model pickers (issue #171).
 *
 * Only fetched while something needs it (it is a network round trip to
 * OpenRouter), and held for five minutes: prices and context windows do not
 * move within one sitting.
 */
export function useAiModelCatalog(
  enabled: boolean,
  output: AiModelCatalogOutput = 'text',
): UseQueryResult<AiModelCatalogResponse> {
  return useQuery({
    queryKey: [...adminQueryKeys.aiModelCatalog, output],
    queryFn: () =>
      apiRequest<AiModelCatalogResponse>(`/api/admin/ai-models/catalog?output=${output}`),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * One model's endpoint snapshot (ADR-032). Only fetched while the row is
 * expanded: it answers "why did that request not go to the big provider", which
 * is a question somebody asks about one model at a time.
 */
export function useAiModelEndpoints(
  modelId: string,
  enabled: boolean,
): UseQueryResult<AiModelEndpointListResponse> {
  return useQuery({
    queryKey: adminQueryKeys.aiModelEndpoints(modelId),
    queryFn: () =>
      apiRequest<AiModelEndpointListResponse>(`/api/admin/ai-models/${modelId}/endpoints`),
    enabled,
  });
}

export function useAddAiModelsFromCatalog() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: AddAiModelsFromCatalogRequest) =>
      apiRequest<AddAiModelsFromCatalogResponse>('/api/admin/ai-models/catalog', {
        method: 'POST',
        body: request,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: adminQueryKeys.aiModels });
      void client.invalidateQueries({ queryKey: adminQueryKeys.aiModelCatalog });
    },
  });
}

export function useSyncAiModels() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: SyncAiModelsRequest) =>
      apiRequest<SyncAiModelsResponse>('/api/admin/ai-models/sync', {
        method: 'POST',
        body: request,
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.aiModels }),
  });
}

// ---------------------------------------------------------------------------
// Personal API tokens (not admin-only: every signed-in user manages their own)
// ---------------------------------------------------------------------------

export function useApiTokens(): UseQueryResult<ApiToken[]> {
  return useQuery({
    queryKey: adminQueryKeys.apiTokens,
    queryFn: async () => {
      const response = await apiRequest<ApiTokenListResponse>('/api/me/api-tokens');
      return response.tokens;
    },
  });
}

export function useCreateApiToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateApiTokenRequest) =>
      apiRequest<CreateApiTokenResponse>('/api/me/api-tokens', { method: 'POST', body: request }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.apiTokens }),
  });
}

export function useRevokeApiToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (tokenId: string) =>
      apiRequest<{ revoked: true }>(`/api/me/api-tokens/${tokenId}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.apiTokens }),
  });
}

// ---------------------------------------------------------------------------
// Connected OAuth applications (the caller's own, same as the tokens above)
// ---------------------------------------------------------------------------

export function useConnectedApps(): UseQueryResult<ConnectedApp[]> {
  return useQuery({
    queryKey: adminQueryKeys.connections,
    queryFn: async () => {
      const response = await apiRequest<ConnectedAppListResponse>('/api/me/connections');
      return response.applications;
    },
  });
}

/** Credentials for a program that cannot register itself; the secret comes once. */
export function useCreateMemoryClient() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateMemoryClientRequest) =>
      apiRequest<CreateMemoryClientResponse>('/api/me/connections/memory-client', {
        method: 'POST',
        body,
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.connections }),
  });
}

/** A credential an MCP client signs in with. */
export type AskPersonTarget =
  { kind: 'token'; tokenId: string } | { kind: 'app'; clientId: string };

/** Whether a client asks its person before a call nothing undoes (issue #445). */
export function useSetAskPerson() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ askPerson, ...target }: AskPersonTarget & { askPerson: boolean }) =>
      target.kind === 'token'
        ? apiRequest<AskPersonResponse>(`/api/me/api-tokens/${target.tokenId}/ask-person`, {
            method: 'PATCH',
            body: { askPerson },
          })
        : apiRequest<AskPersonResponse>(
            `/api/me/connections/${encodeURIComponent(target.clientId)}/ask-person`,
            { method: 'PATCH', body: { askPerson } },
          ),
    onSuccess: (_answer, target) =>
      client.invalidateQueries({
        queryKey: target.kind === 'token' ? adminQueryKeys.apiTokens : adminQueryKeys.connections,
      }),
  });
}

export function useDisconnectApp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (clientId: string) =>
      apiRequest<DisconnectAppResponse>(`/api/me/connections/${encodeURIComponent(clientId)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.connections }),
  });
}

// ---------------------------------------------------------------------------
// Agent sessions (issue #49): what an agent touched, and taking it back
// ---------------------------------------------------------------------------

/** The query as it travels: `withWrites` is a string in the address. */
type AgentSessionListParams = Partial<Omit<AgentSessionListQuery, 'withWrites'>> & {
  withWrites?: 'true' | 'false';
};

export function useAgentSessions(
  query: AgentSessionListParams,
): UseQueryResult<AgentSessionListResponse> {
  return useQuery({
    queryKey: [...adminQueryKeys.agentSessions, 'list', query],
    queryFn: () =>
      apiRequest<AgentSessionListResponse>(`/api/agent-sessions${listQueryString(query)}`),
    placeholderData: keepPreviousData,
  });
}

export function useAgentSession(
  sessionId: string | null,
): UseQueryResult<AgentSessionDetailResponse> {
  return useQuery({
    queryKey: adminQueryKeys.agentSession(sessionId ?? ''),
    queryFn: () => apiRequest<AgentSessionDetailResponse>(`/api/agent-sessions/${sessionId ?? ''}`),
    enabled: sessionId !== null,
  });
}

/**
 * Takes a whole session back. Answers 200 with two lists -- reverted and
 * skipped -- because the operation is partial by nature, so the caller has to
 * read the result rather than only its success.
 */
export function useRevertAgentSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      apiRequest<AgentSessionRevertResponse>(`/api/agent-sessions/${sessionId}/revert`, {
        method: 'POST',
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: adminQueryKeys.agentSessions }),
  });
}
