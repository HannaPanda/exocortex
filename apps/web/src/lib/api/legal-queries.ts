'use client';

import { useQuery } from '@tanstack/react-query';
import { useLocale } from 'next-intl';

import { type LegalLinksResponse } from '@exocortex/contracts';

import { apiRequest } from './client';

/** One empty list, so a pending or failed request does not rebuild what depends on it. */
const NO_LINKS: LegalLinksResponse['links'] = [];

/** The operator's legal links (issue #149) in the interface's language; needs no session. */
export function useLegalLinks(): LegalLinksResponse['links'] {
  const locale = useLocale();
  const query = useQuery({
    queryKey: ['legal-links', locale] as const,
    queryFn: () => apiRequest<LegalLinksResponse>(`/api/legal-links?locale=${locale}`),
    staleTime: 5 * 60_000,
  });
  return query.data?.links ?? NO_LINKS;
}
