import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  AI_CONNECTION_PROVIDERS,
  AI_PROVIDER_DATA_PROCESSING,
  type AiConnectionProvider,
  type AiPrivacyResponse,
  type AiUsageQuery,
  type MyAiUsageResponse,
  type SetAiPrivacyRequest,
  workspaceProviderAllowlist,
} from '@exocortex/contracts';
import { Prisma, type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';
import { PRISMA } from '../platform/platform-tokens';
import { SettingsService } from '../platform/settings.service';

/** `SessionGuard` gives a run's service token a session id of this shape. */
const SERVICE_SESSION_PREFIX = 'service:';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_MS = 30 * DAY_MS;
const MAX_RANGE_MS = 366 * DAY_MS;

function toInt(value: bigint | number | null): number {
  if (value === null) return 0;
  return typeof value === 'bigint' ? Number(value) : Math.round(value);
}

interface UsageAggregate {
  runs: bigint;
  inputTokens: bigint | null;
  outputTokens: bigint | null;
  cachedInputTokens: bigint | null;
  reasoningTokens: bigint | null;
  reasoningRuns: bigint;
  reasoningOfOutput: bigint | null;
  measuredMicroUsd: bigint | null;
  estimatedMicroUsd: bigint | null;
  measuredRuns: bigint;
  estimatedRuns: bigint;
  unpricedRuns: bigint;
  ownKeyRuns: bigint;
  ownKeyMicroUsd: bigint | null;
}

function tokensOf(row: UsageAggregate): MyAiUsageResponse['byConnection'][number]['tokens'] {
  return {
    input: toInt(row.inputTokens),
    output: toInt(row.outputTokens),
    cachedInput: toInt(row.cachedInputTokens),
    reasoning: toInt(row.reasoningTokens),
    reasoningRuns: toInt(row.reasoningRuns),
    reasoningOfOutput: toInt(row.reasoningOfOutput),
  };
}

function costOf(row: UsageAggregate): MyAiUsageResponse['byConnection'][number]['cost'] {
  return {
    measuredMicroUsd: toInt(row.measuredMicroUsd),
    estimatedMicroUsd: toInt(row.estimatedMicroUsd),
    measuredRuns: toInt(row.measuredRuns),
    estimatedRuns: toInt(row.estimatedRuns),
    unpricedRuns: toInt(row.unpricedRuns),
    ownKeyRuns: toInt(row.ownKeyRuns),
    ownKeyMicroUsd: toInt(row.ownKeyMicroUsd),
  };
}

/**
 * The aggregate columns both statements select, in the shape the admin
 * report uses (`AiUsageService`), so a person's line and the deployment's
 * line count the same way. `ownKey*` there means "not the deployment's".
 */
const AGGREGATE = Prisma.sql`
  COUNT(*) AS "runs",
  COALESCE(SUM(r."inputTokens"), 0) AS "inputTokens",
  COALESCE(SUM(r."outputTokens"), 0) AS "outputTokens",
  COALESCE(SUM(r."cachedInputTokens"), 0) AS "cachedInputTokens",
  COALESCE(SUM(r."reasoningTokens"), 0) AS "reasoningTokens",
  COUNT(r."reasoningTokens") AS "reasoningRuns",
  COALESCE(SUM(r."outputTokens") FILTER (WHERE r."reasoningTokens" IS NOT NULL), 0)
    AS "reasoningOfOutput",
  COALESCE(SUM(r."providerCostMicroUsd"), 0) AS "measuredMicroUsd",
  COALESCE(SUM(r."estimatedCostMicroUsd"), 0) AS "estimatedMicroUsd",
  COUNT(r."providerCostMicroUsd") AS "measuredRuns",
  COUNT(r."estimatedCostMicroUsd") AS "estimatedRuns",
  COUNT(*) FILTER (
    WHERE r."inputTokens" IS NOT NULL
      AND r."providerCostMicroUsd" IS NULL
      AND r."estimatedCostMicroUsd" IS NULL
  ) AS "unpricedRuns",
  COUNT(*) FILTER (WHERE r."billingScope" IN ('USER', 'WORKSPACE')) AS "ownKeyRuns",
  COALESCE(SUM(
    COALESCE(r."providerCostMicroUsd", r."estimatedCostMicroUsd", 0)
  ) FILTER (WHERE r."billingScope" IN ('USER', 'WORKSPACE')), 0) AS "ownKeyMicroUsd"
`;

function isConnectionProvider(value: string): value is AiConnectionProvider {
  return (AI_CONNECTION_PROVIDERS as readonly string[]).includes(value);
}

/**
 * One's own privacy choices for the AI and one's own usage by connection
 * (issue #406, stage 4, ADR-129).
 *
 * Both answer about the caller alone. The person's list of allowed providers
 * is theirs to set; a workspace's list is read here (for a workspace the
 * caller belongs to) and set where every workspace setting is set, by its
 * owner or admin. Usage names only the caller's own connections: a person's
 * connection and its quota are theirs, an admin's reach included.
 */
@Injectable()
export class AiPrivacyService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly access: WorkspaceAccessService,
    private readonly settings: SettingsService,
  ) {}

  async read(userId: string, workspaceId: string | undefined): Promise<AiPrivacyResponse> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { aiProviderAllowlist: true },
    });
    let workspace: AiPrivacyResponse['workspace'] = null;
    if (workspaceId !== undefined) {
      await this.access.requireRole(workspaceId, userId);
      const settings = await this.settings.getForWorkspace(workspaceId);
      const allowed = workspaceProviderAllowlist(settings);
      const ownKey = await this.prisma.aiProviderConnection.count({
        where: { scope: 'WORKSPACE', workspaceId, status: 'ACTIVE' },
      });
      workspace = {
        workspaceId,
        allowedProviders: allowed === null ? null : [...allowed],
        deploymentKeyAllowed: settings['ai.deploymentKeyAllowed'],
        workspaceKey: ownKey > 0,
      };
    }
    const own = (user?.aiProviderAllowlist ?? []).filter(isConnectionProvider);
    return {
      allowedProviders: own.length === 0 ? null : own,
      workspace,
      providers: AI_CONNECTION_PROVIDERS.map((provider) => ({
        provider,
        dataProcessing: { ...AI_PROVIDER_DATA_PROCESSING[provider] },
      })),
    };
  }

  /**
   * Sets the caller's own list. Refused from a run of the built-in AI: a
   * paragraph a run read must not be able to widen which providers see the
   * person's work, and narrowing it is the person's own decision too.
   */
  async set(
    actor: { userId: string; sessionId: string },
    request: SetAiPrivacyRequest,
  ): Promise<AiPrivacyResponse> {
    if (actor.sessionId.startsWith(SERVICE_SESSION_PREFIX)) {
      throw new AppError(
        'ai_privacy_from_run',
        "A run of the built-in AI cannot change which providers may see a person's work",
      );
    }
    await this.prisma.user.update({
      where: { id: actor.userId },
      data: { aiProviderAllowlist: request.allowedProviders ?? [] },
    });
    return this.read(actor.userId, undefined);
  }

  /**
   * The caller's runs in a window, by the connection that paid. Only rows the
   * caller created and their own connections paid for are named; what the
   * workspace or the deployment paid for them is summed without a name.
   */
  async usage(userId: string, query: AiUsageQuery): Promise<MyAiUsageResponse> {
    const to = query.to === undefined ? new Date() : new Date(query.to);
    const from =
      query.from === undefined ? new Date(to.getTime() - DEFAULT_RANGE_MS) : new Date(query.from);
    if (from.getTime() >= to.getTime()) {
      throw AppError.validation('The start of the range must lie before its end');
    }
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw AppError.validation('The range may not span more than a year');
    }

    const [own, others] = await Promise.all([
      this.prisma.$queryRaw<
        (UsageAggregate & {
          connectionId: string;
          label: string | null;
          provider: string | null;
          lastRunAt: Date | null;
        })[]
      >`
        SELECT
          r."connectionId" AS "connectionId",
          MAX(c."label") AS "label",
          MAX(c."provider") AS "provider",
          MAX(r."createdAt") AS "lastRunAt",
          ${AGGREGATE}
        FROM "ai_run" r
        LEFT JOIN "ai_provider_connection" c
          ON c."id" = r."connectionId" AND c."scope" = 'USER' AND c."ownerUserId" = ${userId}
        WHERE r."createdById" = ${userId}
          AND r."billingScope" = 'USER'
          AND r."connectionId" IS NOT NULL
          AND r."createdAt" >= ${from} AND r."createdAt" < ${to}
        GROUP BY r."connectionId"
        ORDER BY COUNT(*) DESC
      `,
      this.prisma.$queryRaw<(UsageAggregate & { scope: 'WORKSPACE' | 'SYSTEM' | null })[]>`
        SELECT
          r."billingScope"::text AS "scope",
          ${AGGREGATE}
        FROM "ai_run" r
        WHERE r."createdById" = ${userId}
          AND (r."billingScope" IS NULL OR r."billingScope" <> 'USER')
          AND r."createdAt" >= ${from} AND r."createdAt" < ${to}
        GROUP BY r."billingScope"
        ORDER BY COUNT(*) DESC
      `,
    ]);

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      byConnection: own.map((row) => ({
        connectionId: row.connectionId,
        label: row.label,
        provider: row.provider,
        runs: toInt(row.runs),
        tokens: tokensOf(row),
        cost: costOf(row),
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
      })),
      others: others.map((row) => ({ scope: row.scope, runs: toInt(row.runs), cost: costOf(row) })),
    };
  }
}
