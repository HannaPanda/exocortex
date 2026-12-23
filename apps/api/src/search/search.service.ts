import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  chargedEmbeddings,
  createEmbeddingClient,
  createKeyedEmbeddingProvider,
  localEmbeddingProvider,
} from '@exocortex/ai';
import {
  embeddingWorkspaceFor,
  resolveBackgroundSecret,
  WorkspaceAccessService,
} from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type DocumentPathEntry,
  isLocalEmbeddingModel,
  type SearchRequest,
  type SearchResponse,
  semanticSearchOptions,
} from '@exocortex/contracts';
import {
  type AiSideUsageTally,
  chargeTo,
  collectAncestors,
  type EmbeddingClient,
  type EmbeddingWorkspacePort,
  HybridSearchAdapter,
  type PassageSearchPort,
  PostgresPassageSearch,
  PostgresSearchAdapter,
  type PrismaClient,
  type SearchAdapter,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

import { API_ENV, LOGGER } from '../common/logger.provider';
import { AI_SIDE_USAGE, PRISMA } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { excerptAttachmentTrust } from './excerpt-trust';
import { SearchShadowService } from './search-shadow.service';

export const SEARCH_ADAPTER = Symbol('EXOCORTEX_SEARCH_ADAPTER');

/**
 * The full-text half on its own.
 *
 * The search box always wants both halves fused, but a saved query may ask for
 * keyword matching explicitly (issue #74): a question about an exact word does
 * not need a vector, and a list that refreshes on every page view should not
 * pay a model call for one. Provided here rather than built where it is used,
 * so both adapters stay configured in the same place.
 */
export const KEYWORD_SEARCH_ADAPTER = Symbol('EXOCORTEX_KEYWORD_SEARCH_ADAPTER');

/**
 * Passages rather than pages, for the context compiler (issue #110, ADR-061).
 * Configured beside the page search so both read the same semantic settings.
 */
export const PASSAGE_SEARCH = Symbol('EXOCORTEX_PASSAGE_SEARCH');

/**
 * How much more a page-confined search asks the adapter for than it keeps.
 *
 * Four is a guess with a floor under it, not a measurement: the filter drops
 * whatever falls outside the branch, and a factor of one would let a workspace
 * full of other people's pages starve the answer. It costs one larger read of
 * an index that is already ranked.
 */
const SCOPED_OVERFETCH = 4;

/**
 * Search application service.
 *
 * Membership is verified before any query runs, and the workspace filter is part
 * of the SQL, so results can never leak across workspaces.
 */
@Injectable()
export class SearchService {
  constructor(
    @Inject(SEARCH_ADAPTER) private readonly adapter: SearchAdapter,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    // Optional so a test can build the service without a queue; in the
    // application it is always there and decides for itself whether to act.
    @Optional() private readonly shadow?: SearchShadowService,
  ) {}

  async search(
    workspaceId: string,
    userId: string,
    request: SearchRequest,
  ): Promise<SearchResponse> {
    const scoped = await this.access.requireScopedRole(workspaceId, userId);

    const startedAt = Date.now();
    const found = await this.adapter.search({
      workspaceId,
      query: request.q,
      // A confined credential asks for more than it will keep, because the
      // filter below runs after ranking and would otherwise turn a limit of
      // ten into two (issue #83). Over-fetching rather than pushing a list of
      // ids into the adapter: the adapter takes no such list (ADR-042), and
      // an engine that is not PostgreSQL would have no way to honour one.
      limit: scoped.documentIds === null ? request.limit : request.limit * SCOPED_OVERFETCH,
      includeArchived: request.includeArchived,
    });
    const hits =
      scoped.documentIds === null
        ? found
        : found
            .filter((hit) => (scoped.documentIds as Set<string>).has(hit.documentId))
            .slice(0, request.limit);

    const [paths, trust] = await Promise.all([
      this.resolvePaths(
        workspaceId,
        hits.map((hit) => hit.documentId),
        scoped.documentIds,
      ),
      // A snippet can be a stretch of an attached file (issue #356): the
      // answer says so, for this reader, so the built-in AI can fence it.
      excerptAttachmentTrust(this.prisma, userId, hits),
    ]);

    // The decision engine's shadow (issue #108, ADR-127): queued, never
    // awaited, and only when a workspace switched it on. What is returned
    // below is the same either way.
    this.shadow?.observe({ workspaceId, userId, query: request.q, results: hits });

    return {
      query: request.q,
      results: hits.map((hit, index) => ({
        ...hit,
        path: paths.get(hit.documentId) ?? [],
        snippetAttachmentTrust: trust[index] ?? null,
      })),
      adapter: this.adapter.id,
      tookMs: Date.now() - startedAt,
    };
  }

  /**
   * The ancestor chain of every hit, root first. Public because the context
   * compiler (issue #110) names its sources the same way and must leak no
   * more of a confined workspace than a search does.
   *
   * One flat read of the workspace's parent links rather than a query per hit:
   * a chain can be any length, and walking it row by row would be a request
   * per level per result. The rows carry three small columns, so even a large
   * workspace stays a single cheap index scan.
   */
  async resolvePaths(
    workspaceId: string,
    documentIds: readonly string[],
    visibleIds: Set<string> | null,
  ): Promise<Map<string, DocumentPathEntry[]>> {
    const paths = new Map<string, DocumentPathEntry[]>();
    if (documentIds.length === 0) return paths;

    const all = await this.prisma.document.findMany({
      where: { workspaceId },
      select: { id: true, parentId: true, title: true },
    });
    // A path is a list of page titles, so it leaks exactly what the hit
    // filter above prevents: the chain of a hit inside a scoped branch stops
    // at the branch, rather than naming the sections above it (issue #83).
    const rows = visibleIds === null ? all : all.filter((row) => visibleIds.has(row.id));

    for (const documentId of documentIds) {
      paths.set(
        documentId,
        collectAncestors(rows, documentId).map((row) => ({ id: row.id, title: row.title })),
      );
    }
    return paths;
  }
}

export const keywordSearchAdapterProvider = {
  provide: KEYWORD_SEARCH_ADAPTER,
  inject: [PRISMA],
  useFactory: (prisma: PrismaClient): SearchAdapter => new PostgresSearchAdapter(prisma),
};

/**
 * The query's embeddings, in the index's model space, paid as the resolver
 * says for `system` and the workspace that is searched, on every call (issue
 * #406, stage 3; issue #418). A person's own key never embeds a query, and a
 * refusal answers from full text.
 */
function embeddingClientFor(
  env: ApiEnv,
  logger: Logger,
  prisma: PrismaClient,
  sideUsage: AiSideUsageTally,
): EmbeddingClient | null {
  const charge = chargeTo(sideUsage);
  return createEmbeddingClient({
    local: chargedEmbeddings(
      localEmbeddingProvider(env.EMBEDDING_LOCAL_BASE_URL),
      charge('embedding', false),
    ),
    openrouter: createKeyedEmbeddingProvider({
      providerId: env.AI_PROVIDER,
      logger,
      appUrl: env.APP_URL,
      baseUrl: env.OPENROUTER_BASE_URL,
      // A stored key can pay where the deployment has none (issue #418).
      configured:
        (env.OPENROUTER_API_KEY ?? '').length > 0 ||
        (env.CREDENTIAL_ENCRYPTION_KEY ?? '').length > 0,
      keyFor: (workspaceId) =>
        resolveBackgroundSecret(prisma, {
          purpose: 'embedding',
          provider: 'openrouter',
          workspaceId,
          environment: { OPENROUTER_API_KEY: env.OPENROUTER_API_KEY },
          credentialKey: env.CREDENTIAL_ENCRYPTION_KEY,
        }),
      onCharge: (ownKey) => charge('embedding', ownKey),
    }),
  });
}

/**
 * Only where the workspace allows the embedding provider (issue #406, stage
 * 4) and somebody may pay (issue #418). A local model is no provider: nothing
 * leaves this deployment (ADR-146).
 */
function embeddingWorkspacePort(prisma: PrismaClient, env: ApiEnv): EmbeddingWorkspacePort {
  const deploymentKeyPresent = (env.OPENROUTER_API_KEY ?? '').length > 0;
  return async (workspaceIds, model) =>
    isLocalEmbeddingModel(model)
      ? (workspaceIds[0] ?? null)
      : embeddingWorkspaceFor(prisma, workspaceIds, deploymentKeyPresent);
}

export const searchAdapterProvider = {
  provide: SEARCH_ADAPTER,
  inject: [PRISMA, API_ENV, LOGGER, SettingsService, AI_SIDE_USAGE],
  useFactory: (
    prisma: PrismaClient,
    env: ApiEnv,
    logger: Logger,
    settings: SettingsService,
    sideUsage: AiSideUsageTally,
  ): SearchAdapter =>
    new HybridSearchAdapter({
      prisma,
      keyword: new PostgresSearchAdapter(prisma),
      embeddings: embeddingClientFor(env, logger, prisma, sideUsage),
      options: async () => semanticSearchOptions(await settings.get()),
      logger,
      embeddingWorkspace: embeddingWorkspacePort(prisma, env),
    }),
};

export const passageSearchProvider = {
  provide: PASSAGE_SEARCH,
  inject: [PRISMA, API_ENV, LOGGER, SettingsService, AI_SIDE_USAGE],
  useFactory: (
    prisma: PrismaClient,
    env: ApiEnv,
    logger: Logger,
    settings: SettingsService,
    sideUsage: AiSideUsageTally,
  ): PassageSearchPort =>
    new PostgresPassageSearch({
      prisma,
      embeddings: embeddingClientFor(env, logger, prisma, sideUsage),
      options: async () => semanticSearchOptions(await settings.get()),
      logger,
      embeddingWorkspace: embeddingWorkspacePort(prisma, env),
    }),
};
