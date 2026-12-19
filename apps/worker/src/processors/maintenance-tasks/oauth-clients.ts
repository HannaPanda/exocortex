import { type Prisma } from '@exocortex/database';

import { DAY_MS, type MaintenanceTask } from './context';

/**
 * How long a client registered by nobody in particular may wait for its first
 * use, counted from its registration. A week, not the minutes a connection
 * takes: a connector keeps its `client_id` when a consent is broken off, and
 * the next attempt may come days later. Deleting it then would answer that
 * attempt with `invalid_client`, and the connector would have to be set up
 * again. The clock is the registration and nothing later, so a client still
 * unused after a week goes even if somebody is on its consent screen right
 * then; a week makes that the rare case, it does not rule it out.
 */
export const UNUSED_OAUTH_CLIENT_GRACE_MS = 7 * DAY_MS;

/** Clients removed per statement, and statements per run. */
const BATCH_SIZE = 500;
const MAX_BATCHES_PER_RUN = 20;

/**
 * The clients that open registration produced and nothing ever used (issue
 * #421): registered anonymously more than a week ago, and never consented to,
 * never given a token and never given a refresh token.
 *
 * Everything else stays, and each exclusion is deliberate:
 *  - a client with a consent, an access token or a refresh token, live or
 *    long expired, is one a person connected; its rows are what "connected
 *    applications" shows, and disconnecting is the person's act;
 *  - a client registered in a session (`userId`) was made by a person;
 *  - a `disabled` client is the record of a person cutting it off
 *    (`ConnectionsService.disconnect`), and deleting it would let the same
 *    registration be answered as unknown rather than refused;
 *  - a client allowed to skip the consent screen was set up by hand;
 *  - a row without a creation time is not one this sweep can date.
 */
export function unusedOauthClientWhere(now: Date): Prisma.OauthClientWhereInput {
  return {
    createdAt: { not: null, lt: new Date(now.getTime() - UNUSED_OAUTH_CLIENT_GRACE_MS) },
    userId: null,
    OR: [{ disabled: null }, { disabled: false }],
    AND: [{ OR: [{ skipConsent: null }, { skipConsent: false }] }],
    consents: { none: {} },
    accessTokens: { none: {} },
    refreshTokens: { none: {} },
  };
}

/**
 * Deletes the OAuth clients nobody ever used (issue #421).
 *
 * Client registration is open, because remote MCP clients register
 * themselves, so the table otherwise only ever grows. Batched, so a flood of
 * registrations is worked off over a few runs rather than in one statement;
 * the delete repeats the whole condition, so a client consented to between
 * the read and the delete is kept. The `oauth_client_resource` rows go with
 * their client by cascade.
 */
export const pruneOauthClients: MaintenanceTask = async ({ prisma, logger, reportProgress }) => {
  await reportProgress(10, 'pruningOauthClients');
  const now = new Date();
  let removed = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
    const candidates = await prisma.oauthClient.findMany({
      where: unusedOauthClientWhere(now),
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: BATCH_SIZE,
    });
    if (candidates.length === 0) break;
    const result = await prisma.oauthClient.deleteMany({
      where: {
        id: { in: candidates.map((candidate) => candidate.id) },
        ...unusedOauthClientWhere(now),
      },
    });
    removed += result.count;
    if (candidates.length < BATCH_SIZE) break;
  }

  await reportProgress(100, 'done');
  if (removed > 0) {
    logger.info('Unused OAuth clients pruned', { removed });
  }
};
