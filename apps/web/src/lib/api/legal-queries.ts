'use client';

import { useQuery } from '@tanstack/react-query';

import { type LegalLinksResponse } from '@exocortex/contracts';

import { apiRequest } from './client';

/** One empty list, so a pending or failed request does not rebuild what depends on it. */
const NO_LINKS: LegalLinksResponse['links'] = [];

/** The operator's legal links (issue #149); needs no session. */
export function useLegalLinks(): LegalLinksResponse['links'] {
  const query = useQuery({
    queryKey: ['legal-links'] as const,
    queryFn: () => apiRequest<LegalLinksResponse>('/api/legal-links'),
    staleTime: 5 * 60_000,
  });
  return query.data?.links ?? NO_LINKS;
}
