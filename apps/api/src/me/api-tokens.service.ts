import { Inject, Injectable, Optional } from '@nestjs/common';

import { generateApiToken, tokenHasScope, WorkspaceAccessService } from '@exocortex/auth';
import {
  type ApiToken,
  type ApiTokenListResponse,
  type ApiTokenPageScope,
  type ApiTokenScope,
  apiTokenScopeSchema,
  type CreateApiTokenRequest,
  type CreateApiTokenResponse,
  type ShareScope,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { type ExocortexCredential } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId, currentPageScopeRestriction } from '../common/correlation';
import { PRISMA } from '../platform/platform-tokens';
import { RealtimeService } from '../realtime/realtime.service';

/** Every user manages their own tokens; a 21st active one is refused rather than silently allowed to grow unbounded. */
const MAX_ACTIVE_TOKENS_PER_USER = 20;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The credential asking for a new token (issue #420): a cookie session is the
 * person, an `exo_` token carries its own scopes, a service token is a run.
 */
export interface TokenMintingCaller {
  credential: ExocortexCredential;
  scopes?: readonly string[];
  /** The row of the `exo_` token asking, whose expiry the new one may not outlast. */
  tokenId?: string;
}

const PERSON: TokenMintingCaller = { credential: 'session' };

function isApiTokenScope(value: string): value is ApiTokenScope {
  return apiTokenScopeSchema.safeParse(value).success;
}

interface ApiTokenRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  pageScoped: boolean;
  pageScopes: {
    documentId: string;
    scope: ShareScope;
    document: { title: string; workspaceId: string };
  }[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  askPerson: boolean;
}

const TOKEN_SELECT = {
  id: true,
  name: true,
  prefix: true,
  scopes: true,
  askPerson: true,
  pageScoped: true,
  pageScopes: {
    select: {
      documentId: true,
      scope: true,
      document: { select: { title: true, workspaceId: true } },
    },
  },
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

function toContract(row: ApiTokenRow): ApiToken {
  const pageScopes: ApiTokenPageScope[] = row.pageScopes.map((entry) => ({
    documentId: entry.documentId,
    scope: entry.scope,
    documentTitle: entry.document.title,
    workspaceId: entry.document.workspaceId,
  }));
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    // Rows predating scopes, and any value the enum no longer knows, are dropped
    // rather than surfaced: the guard already treats them as granting nothing,
    // and the list must not claim an authority the token does not have.
    scopes: row.scopes.filter(isApiTokenScope),
    // A confined token that has lost every page it named answers with an empty
    // list, and that is the truth rather than a gap: it now reaches nothing.
    // The list is not what makes it confined -- `pageScoped` is (issue #83).
    pageScopes,
    askPerson: row.askPerson,
    lastUsedAt: row.lastUsedAt === null ? null : row.lastUsedAt.toISOString(),
    expiresAt: row.expiresAt === null ? null : row.expiresAt.toISOString(),
    revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

function assertMayMint(caller: TokenMintingCaller, scopes: readonly ApiTokenScope[]): void {
  if (caller.credential === 'session') return;
  if (caller.credential === 'service_token') {
    throw new AppError('token_scope_exceeded', 'A run cannot create a lasting credential');
  }
  const held = caller.scopes ?? [];
  if (!scopes.every((scope) => tokenHasScope(held, scope))) {
    throw new AppError(
      'token_scope_exceeded',
      'A token cannot create a token with a scope it does not hold itself',
    );
  }
}

/**
 * Personal API token management. Every user manages only their own tokens --
 * `revoke` scopes its `where` to `{ id, userId }` so one user can never revoke
 * another's token, and no admin role is required (session or token auth is
 * enough, see `SessionGuard`).
 */
@Injectable()
export class ApiTokensService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    // Optional so the unit tests can build the service without Redis; in the
    // application it is always there.
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  async list(userId: string): Promise<ApiTokenListResponse> {
    const rows = await this.prisma.apiToken.findMany({
      where: { userId },
      select: TOKEN_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return { tokens: rows.map(toContract) };
  }

  async create(
    userId: string,
    request: CreateApiTokenRequest,
    caller: TokenMintingCaller = PERSON,
  ): Promise<CreateApiTokenResponse> {
    // A new token is never wider than the credential asking for it (issue
    // #420). `TokenScopeGuard` already keeps every token below `admin` off this
    // route; this holds on its own, so a mistake in the classification can
    // never be turned into a wider credential. A person at the browser may
    // mint what the account may do; a run of the built-in AI mints nothing,
    // because a token would outlive the run it was granted for.
    assertMayMint(caller, request.scopes);

    const activeCount = await this.prisma.apiToken.count({ where: { userId, revokedAt: null } });
    if (activeCount >= MAX_ACTIVE_TOKENS_PER_USER) {
      throw new AppError(
        'conflict',
        `You already have the maximum of ${MAX_ACTIVE_TOKENS_PER_USER} active API tokens`,
      );
    }

    // A confined credential cannot mint an unconfined one (issue #83). Without
    // this line the whole mechanism is decorative: the narrow token would ask
    // for a wide one and carry on. The scopes it *does* name are then checked
    // below by reading each page as the caller, which under a confinement is
    // itself confined -- so a narrow token can only ever mint a token no wider
    // than itself.
    if (currentPageScopeRestriction() !== null && request.pageScopes.length === 0) {
      throw new AppError(
        'token_scope_exceeded',
        'A page-scoped credential cannot create a token without page scopes',
      );
    }

    // "A token can never hold more rights than its account" (issue #83): every
    // page it is confined to has to be one this person can actually reach, so
    // the scope is checked as a read by them, right now. It is checked again on
    // every request the token makes, because a membership can end afterwards --
    // this check is about not issuing a token that was wrong from the start.
    await this.assertScopesAreReachable(userId, request.pageScopes);

    const expiresAt =
      request.expiresInDays === null
        ? null
        : new Date(Date.now() + request.expiresInDays * MILLISECONDS_PER_DAY);
    await this.assertOutlivesNothing(caller, expiresAt);

    // The raw secret is returned exactly once, here, and never logged or stored.
    const generated = generateApiToken();

    const created = await this.prisma.apiToken.create({
      data: {
        userId,
        name: request.name,
        tokenHash: generated.tokenHash,
        prefix: generated.prefix,
        // Deduplicated, because the scopes are cumulative and a repeated entry
        // would only make the stored row harder to read.
        scopes: [...new Set(request.scopes)],
        pageScoped: request.pageScopes.length > 0,
        pageScopes: {
          create: request.pageScopes.map((entry) => ({
            documentId: entry.documentId,
            scope: entry.scope,
          })),
        },
        expiresAt,
      },
      select: TOKEN_SELECT,
    });

    return { token: toContract(created), secret: generated.secret };
  }

  /**
   * A token never mints one that outlives it (issue #420). Refused rather
   * than shortened, so the new token never carries an expiry nobody asked
   * for; the caller asks again for fewer days. A token without an expiry,
   * and a person at the browser, set no bound.
   */
  private async assertOutlivesNothing(
    caller: TokenMintingCaller,
    expiresAt: Date | null,
  ): Promise<void> {
    if (caller.credential !== 'api_token') return;
    const own =
      caller.tokenId === undefined
        ? null
        : await this.prisma.apiToken.findUnique({
            where: { id: caller.tokenId },
            select: { expiresAt: true },
          });
    // A token that cannot be found bounds the new one to nothing: fails closed.
    if (own === null) {
      throw new AppError('token_scope_exceeded', 'The asking token could not be found');
    }
    if (own.expiresAt === null) return;
    if (expiresAt === null || expiresAt > own.expiresAt) {
      throw new AppError(
        'token_scope_exceeded',
        'A token cannot create a token that expires later than itself',
      );
    }
  }

  /** Every named page has to be one this account may read today. */
  private async assertScopesAreReachable(
    userId: string,
    pageScopes: CreateApiTokenRequest['pageScopes'],
  ): Promise<void> {
    const seen = new Set<string>();
    for (const entry of pageScopes) {
      if (seen.has(entry.documentId)) {
        throw AppError.validation('A page may appear only once in the scope list');
      }
      seen.add(entry.documentId);
      const context = await this.access.findDocumentContext(entry.documentId, userId);
      if (context === null) {
        throw AppError.validation(
          'A page named in the scope list does not exist or is not visible to you',
        );
      }
      // A branch is only as wide as the asking credential's own reach
      // (issue #420): a page it reaches on its own is no branch to hand on.
      if (entry.scope === 'SUBTREE') {
        await this.access.requireBranchInConfinement(entry.documentId);
      }
    }
  }

  /** One's own token only; an ended one has no client left to ask. */
  async setAskPerson(
    userId: string,
    tokenId: string,
    askPerson: boolean,
  ): Promise<{ askPerson: boolean }> {
    const { count } = await this.prisma.apiToken.updateMany({
      where: { id: tokenId, userId, revokedAt: null },
      data: { askPerson },
    });
    if (count === 0) throw AppError.notFound('API token');
    return { askPerson };
  }

  /** Idempotent: revoking an already-revoked token is a no-op success. */
  async revoke(userId: string, tokenId: string): Promise<{ revoked: true }> {
    const existing = await this.prisma.apiToken.findFirst({ where: { id: tokenId, userId } });
    if (existing === null) throw AppError.notFound('API token');

    if (existing.revokedAt === null) {
      await this.prisma.apiToken.update({
        where: { id: tokenId },
        data: { revokedAt: new Date() },
      });
      // A request with the token is refused from now on; a stream opened
      // with it ends now too (issue #435, ADR-029), and nothing else of the
      // person's does.
      await this.realtime?.revoke({
        userId,
        workspaceId: null,
        reason: 'api_token_revoked',
        credentialId: `token:${tokenId}`,
        correlationId: currentCorrelationId(),
      });
    }
    return { revoked: true };
  }
}
