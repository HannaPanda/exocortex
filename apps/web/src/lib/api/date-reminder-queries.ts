'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  type DatabaseDateReminder,
  type DatabaseDateRemindersResponse,
  type SetDatabaseDateReminderRequest,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/**
 * The caller's own push reminders on a database's DATE columns (issue #372).
 * Never anybody else's: the API answers only the person asking.
 */
const remindersKey = (documentId: string) => ['database', documentId, 'date-reminders'] as const;

export function useDatabaseDateReminders(documentId: string, enabled: boolean) {
  return useQuery({
    queryKey: remindersKey(documentId),
    queryFn: async () => {
      const response = await apiRequest<DatabaseDateRemindersResponse>(
        `/api/documents/${documentId}/date-reminders`,
      );
      return response.reminders;
    },
    enabled,
  });
}

export function useSetDatabaseDateReminder(documentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { propertyId: string; request: SetDatabaseDateReminderRequest }) =>
      apiRequest<DatabaseDateReminder>(
        `/api/documents/${documentId}/properties/${input.propertyId}/reminder`,
        { method: 'PATCH', body: input.request },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: remindersKey(documentId) }),
  });
}

export function useRemoveDatabaseDateReminder(documentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (propertyId: string) =>
      apiRequest<{ removed: boolean }>(
        `/api/documents/${documentId}/properties/${propertyId}/reminder`,
        { method: 'DELETE' },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: remindersKey(documentId) }),
  });
}
