import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { type LinkTitleResponse } from '@exocortex/contracts';

import { apiRequest } from './client';

/**
 * The title of a web page, for a pasted link (issue #322).
 *
 * Asked of the API, never of the page's host: the browser does not talk to
 * an address somebody pasted. Kept for ten minutes, so pasting the same
 * address twice asks once.
 */
export function linkTitleQueryOptions(workspaceId: string, url: string) {
  return {
    queryKey: ['workspace', workspaceId, 'link-title', url] as const,
    queryFn: () =>
      apiRequest<LinkTitleResponse>(`/api/workspaces/${workspaceId}/research/link-title`, {
        method: 'POST',
        body: { url },
      }),
    staleTime: 10 * 60_000,
    retry: false,
  };
}

/** The title, or `null` for any reason there is none. Never rejects. */
export function fetchLinkTitle(
  queryClient: QueryClient,
  workspaceId: string,
  url: string,
): Promise<string | null> {
  return queryClient
    .fetchQuery(linkTitleQueryOptions(workspaceId, url))
    .then((response) => response.title)
    .catch(() => null);
}

export function useLinkTitleLookup(workspaceId: string): (url: string) => Promise<string | null> {
  const queryClient = useQueryClient();
  return React.useCallback(
    (url: string) => fetchLinkTitle(queryClient, workspaceId, url),
    [queryClient, workspaceId],
  );
}
