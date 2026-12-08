'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';

import type { AiConversation } from '@exocortex/contracts';

import {
  CONTEXT_DEFAULT,
  CONTEXT_STORAGE_KEY,
  PANEL_PREFERENCE_SCOPE,
  parsePanelPreference,
} from '@/components/shell/panel-preferences';
import { usePersistentState } from '@/lib/use-persistent-state';

import { chooseConversationForPage } from './use-active-conversation';

/** Where a conversation is continued: on its page, or on its workspace's start page. */
export function conversationHomeHref(
  conversation: Pick<AiConversation, 'workspaceId' | 'documentId'>,
): string {
  return conversation.documentId === null
    ? `/arbeitsbereich/${conversation.workspaceId}`
    : `/arbeitsbereich/${conversation.workspaceId}/seite/${conversation.documentId}`;
}

/**
 * Hands a conversation back to the panel and goes where it can be seen.
 *
 * Three steps, and all three are needed: the panel reads its active
 * conversation per tab and per page (issue #231), so it is handed over for
 * the page the conversation is about to open on; the context panel has to be
 * open for it to be on screen at all, and the panel only renders inside a
 * workspace route -- on the page the conversation was standing on, when it
 * still has one. `/chats` ("Im Panel fortsetzen", issue #69) and the start
 * page's recent chats (issue #353) both continue a chat this way.
 */
export function useContinueInPanel(): (conversation: AiConversation) => void {
  const router = useRouter();
  const [context, setContext] = usePersistentState(
    CONTEXT_STORAGE_KEY,
    CONTEXT_DEFAULT,
    parsePanelPreference,
    PANEL_PREFERENCE_SCOPE,
  );
  return React.useCallback(
    (conversation: AiConversation): void => {
      chooseConversationForPage(conversation.workspaceId, conversation.documentId, conversation.id);
      if (!context.open) setContext({ ...context, open: true });
      router.push(conversationHomeHref(conversation));
    },
    [context, router, setContext],
  );
}
