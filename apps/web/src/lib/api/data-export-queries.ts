'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { type AccountExport, type AccountExportListResponse } from '@exocortex/contracts';

import { apiRequest } from './client';

/** The export of one's own data (issue #150, ADR-128). */
export const dataExportKeys = {
  list: ['me', 'data-exports'] as const,
};

/** Whether an export is still on its way, which is what keeps the list asking. */
export function isExportInProgress(entry: Pick<AccountExport, 'status'>): boolean {
  return entry.status === 'pending' || entry.status === 'running';
}

export function useDataExports(): UseQueryResult<AccountExportListResponse> {
  return useQuery({
    queryKey: dataExportKeys.list,
    queryFn: () => apiRequest<AccountExportListResponse>('/api/me/data-exports'),
    // Asked every few seconds while an export is on its way, and not at all
    // otherwise: the worker writes its outcome onto the row, nothing pushes it.
    refetchInterval: (query) =>
      query.state.data?.exports.some(isExportInProgress) === true ? 3_000 : false,
  });
}

export function useStartDataExport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<AccountExport>('/api/me/data-exports', { method: 'POST', body: {} }),
    onSuccess: () => client.invalidateQueries({ queryKey: dataExportKeys.list }),
  });
}
