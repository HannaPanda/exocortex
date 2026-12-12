'use client';

import { useMutation, useQuery, type UseQueryResult } from '@tanstack/react-query';

import {
  type MemberMessageRecipientsResponse,
  type SendMemberMessageRequest,
  type SendMemberMessageResponse,
} from '@exocortex/contracts';

import { apiRequest } from './client';

/** Short messages to somebody one works with, as push (issue #394, ADR-117). */
export const memberMessageKeys = {
  recipients: ['member-messages', 'recipients'] as const,
};

/** Everybody this account may write to. Only asked while the dialog is open. */
export function useMemberMessageRecipients(
  enabled: boolean,
): UseQueryResult<MemberMessageRecipientsResponse> {
  return useQuery({
    queryKey: memberMessageKeys.recipients,
    queryFn: () => apiRequest<MemberMessageRecipientsResponse>('/api/me/messages/recipients'),
    enabled,
  });
}

export function useSendMemberMessage() {
  return useMutation({
    mutationFn: (request: SendMemberMessageRequest) =>
      apiRequest<SendMemberMessageResponse>('/api/me/messages', {
        method: 'POST',
        body: request,
      }),
  });
}
