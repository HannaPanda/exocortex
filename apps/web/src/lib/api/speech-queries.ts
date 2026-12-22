'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import {
  type SetSpeechServerKeyRequest,
  SPEECH_PARTS_HEADER,
  type SpeechServerKey,
  type SpeechStatus,
  type SpeechTerms,
  type SpeechVoicesResponse,
  type UpdateSpeechRequest,
} from '@exocortex/contracts';

import { ApiError, apiRequest } from './client';

/** Reading answers out (issue #436, ADR-143). */
const PATH = '/api/me/speech';
const ADMIN_PATH = '/api/admin/speech-key';

const speechKeys = {
  status: ['me', 'speech', 'status'] as const,
  voices: ['me', 'speech', 'voices'] as const,
  serverKey: ['admin', 'speech-key'] as const,
};

export function useSpeechStatus(): UseQueryResult<SpeechStatus> {
  return useQuery({
    queryKey: speechKeys.status,
    queryFn: () => apiRequest<SpeechStatus>(PATH),
    staleTime: 60_000,
  });
}

export function useSpeechVoices(enabled: boolean): UseQueryResult<SpeechVoicesResponse> {
  return useQuery({
    enabled,
    queryKey: speechKeys.voices,
    queryFn: () => apiRequest<SpeechVoicesResponse>(`${PATH}/voices`),
    staleTime: 10 * 60_000,
    retry: false,
  });
}

function useSpeechMutation<TInput>(send: (input: TInput) => Promise<SpeechStatus>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: (status) => client.setQueryData(speechKeys.status, status),
  });
}

/** Consents to exactly the terms the person read; a change in between is refused by the API. */
export function useGrantSpeechConsent() {
  return useSpeechMutation((terms: SpeechTerms) =>
    apiRequest<SpeechStatus>(`${PATH}/consent`, { method: 'PUT', body: terms }),
  );
}

export function useRevokeSpeechConsent() {
  return useSpeechMutation<void>(() =>
    apiRequest<SpeechStatus>(`${PATH}/consent`, { method: 'DELETE' }),
  );
}

export function useUpdateSpeech() {
  return useSpeechMutation((request: UpdateSpeechRequest) =>
    apiRequest<SpeechStatus>(PATH, { method: 'PATCH', body: request }),
  );
}

/** One piece of a run's answer as sound, and how many pieces there are. */
export async function fetchSpeechPart(
  runId: string,
  part: number,
  signal: AbortSignal,
): Promise<{ audio: Blob; parts: number }> {
  const response = await fetch('/api/ai/speech', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'audio/mpeg, application/json' },
    body: JSON.stringify({ runId, part }),
    signal,
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new ApiError(response.status, body as ConstructorParameters<typeof ApiError>[1]);
  }
  return {
    audio: await response.blob(),
    parts: Number(response.headers.get(SPEECH_PARTS_HEADER) ?? '1'),
  };
}

export function useSpeechServerKey(): UseQueryResult<SpeechServerKey> {
  return useQuery({
    queryKey: speechKeys.serverKey,
    queryFn: () => apiRequest<SpeechServerKey>(ADMIN_PATH),
  });
}

function useServerKeyMutation<TInput>(send: (input: TInput) => Promise<SpeechServerKey>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: (key) => {
      client.setQueryData(speechKeys.serverKey, key);
      void client.invalidateQueries({ queryKey: ['me', 'speech'] });
    },
  });
}

export function useSetSpeechServerKey() {
  return useServerKeyMutation((request: SetSpeechServerKeyRequest) =>
    apiRequest<SpeechServerKey>(ADMIN_PATH, { method: 'PUT', body: request }),
  );
}

export function useRemoveSpeechServerKey() {
  return useServerKeyMutation<void>(() =>
    apiRequest<SpeechServerKey>(ADMIN_PATH, { method: 'DELETE' }),
  );
}
