'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type TranscribeResponse,
  type TranscriptionStatusResponse,
  type TranscriptionTerms,
} from '@exocortex/contracts';

import { apiRequest, uploadRequest } from './client';

/** Voice messages (issue #211, ADR-136): availability, the consent, and the call itself. */
export const transcriptionKeys = {
  all: ['me', 'transcription'] as const,
  status: (workspaceId: string | null) => ['me', 'transcription', workspaceId ?? '-'] as const,
};

const PATH = '/api/me/transcription';

/** Whether voice messages work for the reader, in `workspaceId` when one is named. */
export function useTranscriptionStatus(
  workspaceId: string | null,
  options: { enabled?: boolean } = {},
): UseQueryResult<TranscriptionStatusResponse> {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: transcriptionKeys.status(workspaceId),
    queryFn: () =>
      apiRequest<TranscriptionStatusResponse>(
        workspaceId === null ? PATH : `${PATH}?workspaceId=${encodeURIComponent(workspaceId)}`,
      ),
    staleTime: 60_000,
  });
}

/** Consents to exactly the terms the person read; a change in between is refused by the API. */
export function useGrantTranscriptionConsent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (terms: TranscriptionTerms) =>
      apiRequest<TranscriptionStatusResponse>(`${PATH}/consent`, { method: 'PUT', body: terms }),
    onSuccess: () => client.invalidateQueries({ queryKey: transcriptionKeys.all }),
  });
}

export function useRevokeTranscriptionConsent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<TranscriptionStatusResponse>(`${PATH}/consent`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: transcriptionKeys.all }),
  });
}

/**
 * Sends one recording or audio file and waits for its text. The fields go
 * before the file, because the API reads the fields that precede it.
 */
export function transcribeAudio(input: {
  workspaceId: string;
  audio: Blob;
  filename: string;
  durationSeconds: number | null;
}): Promise<TranscribeResponse> {
  const form = new FormData();
  form.append('workspaceId', input.workspaceId);
  if (input.durationSeconds !== null && Number.isFinite(input.durationSeconds)) {
    form.append('durationSeconds', String(Math.round(input.durationSeconds * 10) / 10));
  }
  form.append('file', input.audio, input.filename);
  return uploadRequest<TranscribeResponse>('/api/ai/transcriptions', form);
}
