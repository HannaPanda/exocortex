import { Inject, Injectable } from '@nestjs/common';

import {
  isMemoryOnlyClient,
  mcpMemoryResourceIdentifier,
  provisionMemoryClient,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type ConnectedApp,
  type ConnectedAppListResponse,
  type CreateMemoryClientResponse,
  type DisconnectAppResponse,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { API_ENV } from '../common/logger.provider';
import { PRISMA } from '../platform/platform-tokens';

interface ClientRow {
  clientId: string;
  name: string | null;
  redirectUris: string[];
  disabled: boolean | null;
  createdAt: Date | null;
  resources: { resourceId: string }[];
}

/** The name a provisioned client carries on the consent page and in the list. */
const HOME_ASSISTANT_CLIENT_NAME = 'Home Assistant';

interface GrantRow {
  clientId: string;
  createdAt: Date;
  rotatedAt: Date | null;
  expiresAt: Date;
  revoked: Date | null;
}

/**
 * The OAuth clients one account has connected, and how it disconnects them.
 *
 * This exists because consent was previously a one-way door: `/verbinden` let a
 * person say yes to a remote connector, and nothing in the product let them take
 * it back -- the only "off" switch was an UPDATE against the client table.
 *
 * Everything here is scoped to the calling user through `OauthConsent` and
 * `OauthRefreshToken`, both of which carry a `userId`. `OauthClient` does not: a
 * dynamically registered client belongs to nobody in particular, so it is only
 * ever reached through one of those two, never queried by user directly.
 *
 * The refresh token is what stands for a live connection now. Since better-auth
 * 1.7 an access token is a signed JWT the server keeps no copy of, so there is
 * no row to count and no row to delete; what a person can still take away is the
 * client's ability to mint the next one, plus the client row itself.
 */
@Injectable()
export class ConnectionsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(API_ENV) private readonly env: ApiEnv,
  ) {}

  /**
   * Client id and secret for a program that cannot register itself (issue
   * #222, ADR-147). They open nothing alone: the person still has to say yes
   * on `/verbinden`, and the client is linked to the memory resource only.
   */
  async createMemoryClient(
    userId: string,
    redirectUrl: string,
  ): Promise<CreateMemoryClientResponse> {
    const client = provisionMemoryClient({
      userId,
      name: HOME_ASSISTANT_CLIENT_NAME,
      redirectUrl,
      appUrl: this.env.APP_URL,
    });
    await this.prisma.oauthClient.create({ data: client.data });
    return {
      url: mcpMemoryResourceIdentifier(this.env.APP_URL),
      clientId: client.clientId,
      clientSecret: client.clientSecret,
    };
  }

  async list(userId: string): Promise<ConnectedAppListResponse> {
    const clientSelect = {
      clientId: true,
      name: true,
      redirectUris: true,
      disabled: true,
      createdAt: true,
      resources: { select: { resourceId: true } },
    } as const;

    const [consents, grants, owned] = await Promise.all([
      this.prisma.oauthConsent.findMany({
        where: { userId },
        select: {
          clientId: true,
          createdAt: true,
          askPerson: true,
          client: { select: clientSelect },
        },
      }),
      this.prisma.oauthRefreshToken.findMany({
        where: { userId },
        select: {
          clientId: true,
          createdAt: true,
          rotatedAt: true,
          expiresAt: true,
          revoked: true,
          client: { select: clientSelect },
        },
      }),
      this.prisma.oauthClient.findMany({
        where: { userId, OR: [{ disabled: false }, { disabled: null }] },
        select: clientSelect,
      }),
    ]);

    // A grant without a consent row is not a contradiction: consent can be
    // withdrawn or predate the record, and a client that can still renew is
    // exactly the one a person needs to see. So both sources feed the list, and
    // the earliest of the two dates is what "connected since" means.
    const clients = new Map<string, ClientRow>();
    const connectedAt = new Map<string, Date>();
    const grantsByClient = new Map<string, GrantRow[]>();

    function remember(client: ClientRow, since: Date): void {
      clients.set(client.clientId, client);
      const known = connectedAt.get(client.clientId);
      if (known === undefined || since < known) connectedAt.set(client.clientId, since);
    }

    const askPerson = new Map<string, boolean>();
    for (const consent of consents) {
      askPerson.set(
        consent.clientId,
        consent.askPerson || (askPerson.get(consent.clientId) ?? false),
      );
      remember(consent.client, consent.createdAt);
    }
    for (const grant of grants) {
      remember(grant.client, grant.createdAt);
      const list = grantsByClient.get(grant.clientId) ?? [];
      list.push(grant);
      grantsByClient.set(grant.clientId, list);
    }

    // Credentials made here but not used yet: the person has to see them, or
    // nobody could take them back.
    for (const client of owned) {
      if (clients.has(client.clientId)) continue;
      if (!isMemoryOnlyClient(client.resources, this.env.APP_URL)) continue;
      remember(client, client.createdAt ?? new Date());
    }

    const now = new Date();
    const result: ConnectedApp[] = [...clients.values()].map((client) => {
      const clientGrants = grantsByClient.get(client.clientId) ?? [];
      const lastAuthorizedAt = clientGrants.reduce<Date | null>((latest, grant) => {
        // A rotation is the connector coming back for a new access token, which
        // is the most recent moment the authorization server can honestly name.
        const touched = grant.rotatedAt ?? grant.createdAt;
        return latest === null || touched > latest ? touched : latest;
      }, null);
      const access = isMemoryOnlyClient(client.resources, this.env.APP_URL) ? 'memory' : 'full';
      return {
        clientId: client.clientId,
        name: client.name ?? client.clientId,
        redirectUrls: client.redirectUris,
        connectedAt: (connectedAt.get(client.clientId) ?? client.createdAt ?? now).toISOString(),
        lastAuthorizedAt: lastAuthorizedAt === null ? null : lastAuthorizedAt.toISOString(),
        activeGrantCount: clientGrants.filter(
          (grant) => grant.revoked === null && grant.expiresAt > now,
        ).length,
        disabled: client.disabled ?? false,
        // The memory's three tools hold nothing that cannot be undone.
        askPerson: access === 'memory' ? null : (askPerson.get(client.clientId) ?? null),
        access,
      };
    });

    result.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));
    return { applications: result };
  }

  /** Kept on the consent, so a client that is let in again starts without it. */
  async setAskPerson(
    userId: string,
    clientId: string,
    askPerson: boolean,
  ): Promise<{ askPerson: boolean }> {
    const { count } = await this.prisma.oauthConsent.updateMany({
      where: { userId, clientId },
      data: { askPerson },
    });
    if (count === 0) throw AppError.notFound('The connected application');
    return { askPerson };
  }

  /**
   * Cuts one client off from this account.
   *
   * Three things happen, in this order, and all three are needed:
   *
   * 1. The account's refresh grants for the client are deleted, which ends the
   *    client's ability to renew silently. The access token it may be holding
   *    right now is a JWT and cannot be deleted; it dies of old age within the
   *    hour, or immediately with step 3.
   * 2. The account's consent is deleted, so a fresh authorization has to pass
   *    the `/verbinden` page again instead of being waved through.
   * 3. The client row is switched off when no other account still consents to
   *    it -- the normal case, since a dynamically registered connector belongs
   *    to the one person who set it up. `disabled` is checked on every use of a
   *    token, so an access token that is still within its hour dies with it.
   *    When someone else is still using the same registration, the row stays
   *    on: revoking one person's access must not break another's.
   *
   * A client whose credentials a person made here is theirs: only they switch
   * it off, and they do so whoever else signed in with it.
   *
   * Idempotent, like token revocation: disconnecting an already-disconnected
   * client succeeds instead of erroring, so a double click is harmless.
   */
  async disconnect(userId: string, clientId: string): Promise<DisconnectAppResponse> {
    const client = await this.prisma.oauthClient.findUnique({
      where: { clientId },
      select: { clientId: true, userId: true, resources: { select: { resourceId: true } } },
    });
    if (client === null) throw AppError.notFound('The connected application');

    await this.prisma.$transaction([
      // Opaque access tokens belong to grants without a resource audience,
      // which this deployment never issues. Cleared anyway: leaving a row
      // behind that nothing here writes is how a stale credential survives.
      this.prisma.oauthAccessToken.deleteMany({ where: { clientId, userId } }),
      this.prisma.oauthRefreshToken.deleteMany({ where: { clientId, userId } }),
      this.prisma.oauthConsent.deleteMany({ where: { clientId, userId } }),
    ]);

    const otherConsents = await this.prisma.oauthConsent.count({ where: { clientId } });
    const otherGrants = await this.prisma.oauthRefreshToken.count({ where: { clientId } });
    const provisioned =
      client.userId !== null && isMemoryOnlyClient(client.resources, this.env.APP_URL);
    const clientDisabled = provisioned
      ? client.userId === userId
      : otherConsents === 0 && otherGrants === 0;
    if (clientDisabled) {
      await this.prisma.oauthClient.update({ where: { clientId }, data: { disabled: true } });
    }

    return { disconnected: true, clientDisabled };
  }
}
