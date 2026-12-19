import { type ApiEnv } from '@exocortex/config';

import { trustedOrigins } from '../auth/request-origin';

/**
 * The origins a browser may reach this API from with its cookies.
 *
 * One list for both transports a page opens (issue #421): the REST API's CORS
 * and the realtime channel's handshake ask this function, so the two cannot
 * drift apart. The browser talks to the API through its own origin in
 * production; the second entry exists for local development on a separate
 * port. Each address is reduced to its origin, which is what a browser sends.
 */
export function browserOrigins(env: Pick<ApiEnv, 'APP_URL' | 'PUBLIC_API_URL'>): string[] {
  return [...trustedOrigins([env.APP_URL, env.PUBLIC_API_URL])];
}
