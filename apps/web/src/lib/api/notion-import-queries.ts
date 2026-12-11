'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  NOTION_IMPORT_ACTIVE_STATUSES,
  type NotionImport,
  type NotionImportEntriesResponse,
  type NotionImportListResponse,
  type NotionImportResponse,
  type NotionImportStatus,
  type StartNotionImportRequest,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/**
 * Notion imports (issue #390, ADR-115). An import's state is on its row, so
 * the dialog polls it while the worker is busy rather than listening for an
 * event: the run takes hours and nobody keeps the dialog open that long.
 */
export const notionImportQueryKeys = {
  list: (workspaceId: string) => ['notion-imports', workspaceId] as const,
  one: (importId: string) => ['notion-import', importId] as const,
  entries: (importId: string, parentId: string | null, status?: string) =>
    ['notion-import', importId, 'entries', parentId, status ?? null] as const,
};

const POLL_MS = 2_000;

export function isNotionImportActive(status: NotionImportStatus): boolean {
  return (NOTION_IMPORT_ACTIVE_STATUSES as readonly NotionImportStatus[]).includes(status);
}

export function useNotionImports(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: notionImportQueryKeys.list(workspaceId),
    queryFn: () =>
      apiRequest<NotionImportListResponse>(`/api/workspaces/${workspaceId}/notion-imports`),
    enabled,
  });
}

export function useNotionImport(importId: string | null) {
  return useQuery({
    queryKey: notionImportQueryKeys.one(importId ?? ''),
    queryFn: async () =>
      (await apiRequest<NotionImportResponse>(`/api/notion-imports/${importId ?? ''}`)).import,
    enabled: importId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status !== undefined && isNotionImportActive(status) ? POLL_MS : false;
    },
  });
}

export function useNotionImportEntries(
  importId: string,
  parentId: string | null,
  options: { enabled: boolean; status?: 'FAILED' },
) {
  return useQuery({
    queryKey: notionImportQueryKeys.entries(importId, parentId, options.status),
    queryFn: () => {
      const query = new URLSearchParams({ limit: '500' });
      if (parentId !== null) query.set('parentId', parentId);
      if (options.status !== undefined) query.set('status', options.status);
      return apiRequest<NotionImportEntriesResponse>(
        `/api/notion-imports/${importId}/entries?${query.toString()}`,
      );
    },
    enabled: options.enabled,
  });
}

function useSettle(workspaceId: string) {
  const client = useQueryClient();
  return (result: NotionImport): void => {
    client.setQueryData(notionImportQueryKeys.one(result.id), result);
    void client.invalidateQueries({ queryKey: notionImportQueryKeys.list(workspaceId) });
  };
}

export function useCreateNotionImport(workspaceId: string) {
  const settle = useSettle(workspaceId);
  return useMutation({
    mutationFn: async (input: { attachmentId: string; targetDocumentId: string | null }) =>
      (
        await apiRequest<NotionImportResponse>(`/api/workspaces/${workspaceId}/notion-imports`, {
          method: 'POST',
          body: input,
        })
      ).import,
    onSuccess: settle,
  });
}

export function useStartNotionImport(workspaceId: string) {
  const settle = useSettle(workspaceId);
  return useMutation({
    mutationFn: async (input: { importId: string; request: StartNotionImportRequest }) =>
      (
        await apiRequest<NotionImportResponse>(`/api/notion-imports/${input.importId}/start`, {
          method: 'POST',
          body: input.request,
        })
      ).import,
    onSuccess: settle,
  });
}

export function useCancelNotionImport(workspaceId: string) {
  const settle = useSettle(workspaceId);
  return useMutation({
    mutationFn: async (importId: string) =>
      (
        await apiRequest<NotionImportResponse>(`/api/notion-imports/${importId}/cancel`, {
          method: 'POST',
        })
      ).import,
    onSuccess: settle,
  });
}

export function useRetryNotionImport(workspaceId: string) {
  const client = useQueryClient();
  const settle = useSettle(workspaceId);
  return useMutation({
    mutationFn: async (importId: string) =>
      (
        await apiRequest<NotionImportResponse>(`/api/notion-imports/${importId}/retry`, {
          method: 'POST',
        })
      ).import,
    onSuccess: (result) => {
      settle(result);
      void client.invalidateQueries({ queryKey: ['notion-import', result.id, 'entries'] });
    },
  });
}
