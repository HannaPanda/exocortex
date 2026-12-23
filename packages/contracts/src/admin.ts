import { z } from 'zod';

import { aiRunStatusSchema } from './ai';
import { userRoleSchema } from './auth';
import { AI_CONNECTION_SCOPES } from './inference-connections';
import { idSchema, isoDateTimeSchema } from './primitives';
import { apiTokenPageScopeInputSchema, apiTokenPageScopeSchema } from './shares';

export const adminUserSchema = z.object({
  id: idSchema,
  email: z.string(),
  name: z.string(),
  role: userRoleSchema,
  emailVerified: z.boolean(),
  workspaceCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  lastSessionAt: isoDateTimeSchema.nullable(),
  /**
   * When set, the account exists but may not act. The list shows it rather than
   * hiding the row: a switched-off account is something an administrator has to
   * be able to see and undo, not something that disappears.
   */
  disabledAt: isoDateTimeSchema.nullable(),
  /**
   * Whether anything in the deployment still points at this account as its
   * author. Since issue #150 stage 2 it no longer decides whether the account
   * can be deleted: authored content in a shared workspace stays under the
   * "Gelöschtes Konto" placeholder (ADR-131). The deletion dialog says so.
   */
  hasAuthoredContent: z.boolean(),
  /**
   * A deletion waiting, running, blocked or failed for this account (issue
   * #150, ADR-131): when it is due and in which state. `null` when none is open.
   */
  pendingDeletion: z
    .object({
      id: idSchema,
      status: z.enum(['scheduled', 'running', 'blocked', 'failed']),
      scheduledFor: isoDateTimeSchema,
    })
    .nullable(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

/**
 * Searching, filtering, sorting and paging the account list (issue #176).
 *
 * Every parameter is optional and the defaults give the list it always gave,
 * oldest account first, so a caller that sends nothing keeps working. Paging is
 * by offset because the list is sorted by more than one column and a person
 * jumps between pages; `total` is the count after filtering, before paging.
 */
export const adminUserSortSchema = z.enum([
  'name',
  'email',
  'createdAt',
  'lastSessionAt',
  'workspaceCount',
]);
export type AdminUserSort = z.infer<typeof adminUserSortSchema>;

export const adminUserStatusFilterSchema = z.enum(['active', 'disabled']);
export type AdminUserStatusFilter = z.infer<typeof adminUserStatusFilterSchema>;

/**
 * What the sessions table says about activity, and nothing more: a session row
 * is created at sign-in and removed when it expires, so "none" means no live
 * sign-in, not "never signed in".
 */
export const adminUserActivityFilterSchema = z.enum(['recent', 'stale', 'none']);
export type AdminUserActivityFilter = z.infer<typeof adminUserActivityFilterSchema>;

/** How far back "recent" reaches. */
export const ADMIN_USER_RECENT_DAYS = 30;

export const sortOrderSchema = z.enum(['asc', 'desc']);
export type SortOrder = z.infer<typeof sortOrderSchema>;

export const adminUserListQuerySchema = z.object({
  /** Matched against name and email, case-insensitively, anywhere in the text. */
  q: z.string().trim().max(200).optional(),
  role: userRoleSchema.optional(),
  status: adminUserStatusFilterSchema.optional(),
  activity: adminUserActivityFilterSchema.optional(),
  sort: adminUserSortSchema.default('createdAt'),
  order: sortOrderSchema.default('asc'),
  limit: z.coerce.number().int().min(1).max(500).default(500),
  offset: z.coerce.number().int().min(0).default(0),
});
export type AdminUserListQuery = z.infer<typeof adminUserListQuerySchema>;

export const adminUserListResponseSchema = z.object({
  users: z.array(adminUserSchema),
  /** Matching accounts before paging, so a caller can tell how many pages there are. */
  total: z.number().int().nonnegative(),
});
export type AdminUserListResponse = z.infer<typeof adminUserListResponseSchema>;

export const updateUserRoleRequestSchema = z.object({ role: userRoleSchema });
export type UpdateUserRoleRequest = z.infer<typeof updateUserRoleRequestSchema>;

export const adminOverviewResponseSchema = z.object({
  userCount: z.number().int(),
  adminCount: z.number().int(),
  workspaceCount: z.number().int(),
  documentCount: z.number().int(),
  attachmentCount: z.number().int(),
  aiRunsLast24h: z.number().int(),
  aiCostLast24hMicroUsd: z.number().int(),
  aiModelCount: z.number().int(),
  enabledAiModelCount: z.number().int(),
  apiTokenCount: z.number().int(),
});
export type AdminOverviewResponse = z.infer<typeof adminOverviewResponseSchema>;

/**
 * The AI usage view (issue #10).
 *
 * Everything below is derived from `ai_run` alone, over a time range the caller
 * picks. The overview above keeps its two 24-hour counters; this is the
 * separate question of what the AI actually costs and how reliably it answers.
 */
export const aiUsageQuerySchema = z.object({
  /** Inclusive lower bound. Defaults to thirty days back. */
  from: isoDateTimeSchema.optional(),
  /** Exclusive upper bound. Defaults to now. */
  to: isoDateTimeSchema.optional(),
});
export type AiUsageQuery = z.infer<typeof aiUsageQuerySchema>;

/**
 * Money, split by where the figure came from.
 *
 * `measured` is what providers reported; `estimated` is what the price list
 * says the rest of the runs cost. They are never added up silently, because a
 * total that mixes the two hides the fact that half of it is arithmetic --
 * and a total made only of `measured` quietly counts unreported runs as free,
 * which is the bug this split exists to prevent.
 */
export const aiUsageCostSchema = z.object({
  measuredMicroUsd: z.number().int().nonnegative(),
  estimatedMicroUsd: z.number().int().nonnegative(),
  /** Runs whose cost the provider reported. */
  measuredRuns: z.number().int().nonnegative(),
  /** Runs priced from the model registry instead. */
  estimatedRuns: z.number().int().nonnegative(),
  /** Runs with usage but no price anywhere -- neither reported nor estimable. */
  unpricedRuns: z.number().int().nonnegative(),
  /**
   * Runs paid for with a key that is not the deployment's, and what they cost
   * (issue #52, ADR-023): a workspace's own connection, and since issue #406 a
   * person's own. Subsets of the figures above rather than additions to them:
   * the report still shows one total, and these say how much of it was
   * somebody else's money. Read from `ai_run.billingScope` since stage 4.
   */
  ownKeyRuns: z.number().int().nonnegative(),
  ownKeyMicroUsd: z.number().int().nonnegative(),
});
export type AiUsageCost = z.infer<typeof aiUsageCostSchema>;

export const aiUsageTokensSchema = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  /** Subset of `input` the provider served from its prompt cache. */
  cachedInput: z.number().int().nonnegative(),
  /**
   * Thinking as the providers reported it (issue #392): a part of `output`,
   * summed only over the `reasoningRuns` runs that reported a figure, whose
   * whole output was `reasoningOfOutput`. The rest of that output is
   * `reasoningOfOutput - reasoning`. Runs without a figure (older ones, or a
   * provider that does not say) are left out of all three rather than
   * counted as zero, so `reasoningRuns: 0` means unknown, not "no thinking".
   */
  reasoning: z.number().int().nonnegative(),
  reasoningRuns: z.number().int().nonnegative(),
  reasoningOfOutput: z.number().int().nonnegative(),
});
export type AiUsageTokens = z.infer<typeof aiUsageTokensSchema>;

/** Run counts per terminal (and non-terminal) status, all six of them. */
export const aiUsageStatusCountsSchema = z.record(
  aiRunStatusSchema,
  z.number().int().nonnegative(),
);
export type AiUsageStatusCounts = z.infer<typeof aiUsageStatusCountsSchema>;

export const aiUsageKindSchema = z.enum([
  'chat',
  'image',
  'fill',
  'suggestion',
  'extraction',
  'transcription',
  'speech',
]);

export const aiUsageModelRowSchema = z.object({
  model: z.string(),
  provider: z.string(),
  /**
   * What the rows were (issue #252, ADR-090): runs of the built-in AI, or
   * pictures drawn for page covers, database cells filled, or short
   * suggestions such as page symbols (issue #351), or PDFs read by the hosted
   * extraction engine (issue #384), or voice messages turned into text
   * (issue #211, ADR-136), or answers read out (issue #436, ADR-143). A
   * model that did several has a row of each.
   */
  kind: aiUsageKindSchema.default('chat'),
  /** The registry's display name, or null for a model the registry no longer holds. */
  displayName: z.string().nullable(),
  runs: z.number().int().nonnegative(),
  completedRuns: z.number().int().nonnegative(),
  failedRuns: z.number().int().nonnegative(),
  tokens: aiUsageTokensSchema,
  cost: aiUsageCostSchema,
  /** Milliseconds, over the runs that recorded a duration. Null when none did. */
  medianDurationMs: z.number().int().nonnegative().nullable(),
  /** The characters read out, for `speech`; null for every other kind. */
  characters: z.number().int().nonnegative().nullable().default(null),
  toolIterations: z.number().int().nonnegative(),
});
export type AiUsageModelRow = z.infer<typeof aiUsageModelRowSchema>;

export const aiUsageConnectionRowSchema = z.object({
  /** Who carried the cost; null when it was not recorded. */
  scope: z.enum(AI_CONNECTION_SCOPES).nullable(),
  /** Null for the line of all personal connections and for the unknown payer. */
  connectionId: z.string().nullable(),
  /** The connection's name; null where `connectionId` is, or when it was deleted. */
  label: z.string().nullable(),
  /** The connection's provider; null where `connectionId` is, or when it was deleted. */
  provider: z.string().nullable(),
  /** For a workspace's connection: the workspace and its name. */
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  runs: z.number().int().nonnegative(),
  tokens: aiUsageTokensSchema,
  cost: aiUsageCostSchema,
});
export type AiUsageConnectionRow = z.infer<typeof aiUsageConnectionRowSchema>;

export const aiUsageWorkspaceRowSchema = z.object({
  /** Null for the one line of everything people paid with their own connections. */
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  /** What the runs were; null on the line without a workspace. */
  kind: aiUsageKindSchema.nullable(),
  runs: z.number().int().nonnegative(),
  tokens: aiUsageTokensSchema,
  /** `ownKeyRuns` and `ownKeyMicroUsd` are the workspace's own key here. */
  cost: aiUsageCostSchema,
  /** What the deployment's key paid. The rest is a run whose payer is unknown. */
  deploymentRuns: z.number().int().nonnegative(),
  deploymentMicroUsd: z.number().int().nonnegative(),
});
export type AiUsageWorkspaceRow = z.infer<typeof aiUsageWorkspaceRowSchema>;

export const aiUsageErrorRowSchema = z.object({
  /** Null groups the runs that ended badly without naming a code. */
  errorCode: z.string().nullable(),
  runs: z.number().int().nonnegative(),
  lastSeenAt: isoDateTimeSchema,
});
export type AiUsageErrorRow = z.infer<typeof aiUsageErrorRowSchema>;

export const aiUsageDaySchema = z.object({
  /** Calendar day in the server's timezone, `YYYY-MM-DD`. */
  date: z.string(),
  runs: z.number().int().nonnegative(),
  byStatus: aiUsageStatusCountsSchema,
  costMicroUsd: z.number().int().nonnegative(),
});
export type AiUsageDay = z.infer<typeof aiUsageDaySchema>;

/**
 * Model calls without a run of their own (issue #462, ADR-153), by what they
 * were for. A run's own turns are never in here.
 */
export const AI_SIDE_PURPOSES = [
  /** Vectors for the search, for a page and for a question. */
  'embedding',
  /** Jev's yes or no: which tools a run is offered, whether a file is safe. */
  'decision',
  /** A picture put into words for a model that sees none. */
  'vision',
  /** A chat summarised so that it fits again. */
  'compaction',
  /** A chat's title, suggested when somebody asks for one. */
  'title',
  'memory',
  'overview',
  'automation',
  'checkpoint',
] as const;
export type AiSidePurpose = (typeof AI_SIDE_PURPOSES)[number];

export const aiUsageSideRowSchema = z.object({
  purpose: z.enum(AI_SIDE_PURPOSES),
  model: z.string(),
  calls: z.number().int().nonnegative(),
  /** Calls the provider named no price for; `costMicroUsd` lacks them. */
  unpricedCalls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** As reported by the provider, never estimated. */
  costMicroUsd: z.number().nonnegative(),
  /** The part a workspace's or a person's own connection paid. */
  ownKeyMicroUsd: z.number().nonnegative(),
});
export type AiUsageSideRow = z.infer<typeof aiUsageSideRowSchema>;

export const aiUsageResponseSchema = z.object({
  from: isoDateTimeSchema,
  to: isoDateTimeSchema,
  runs: z.number().int().nonnegative(),
  byStatus: aiUsageStatusCountsSchema,
  /**
   * Completed runs over runs that reached a terminal status. Cancelled runs
   * are excluded from both halves: somebody pressing stop is not the system
   * failing. Null when nothing finished in the range.
   */
  successRate: z.number().min(0).max(1).nullable(),
  tokens: aiUsageTokensSchema,
  cost: aiUsageCostSchema,
  medianDurationMs: z.number().int().nonnegative().nullable(),
  p95DurationMs: z.number().int().nonnegative().nullable(),
  toolIterations: z.number().int().nonnegative(),
  /** Runs whose prompt and answer the retention sweep has emptied. */
  prunedRuns: z.number().int().nonnegative(),
  byModel: z.array(aiUsageModelRowSchema),
  /**
   * The same figures by the connection that paid (issue #406, stage 4). The
   * deployment's and the workspaces' connections are named; a person's own
   * connections are one line without a name, an id or a person, because a
   * person's connection and its quota are theirs alone, an admin's reach
   * included. Runs whose payer is not known (old rows, offline runs) are a
   * line with `scope` null.
   */
  byConnection: z.array(aiUsageConnectionRowSchema),
  /**
   * The same figures by workspace and kind (issue #262), the costliest
   * workspace first. Runs a person paid for themselves are left out of their
   * workspace and folded into one nameless line, for the reason above: a
   * personal workspace names its owner.
   */
  byWorkspace: z.array(aiUsageWorkspaceRowSchema),
  byErrorCode: z.array(aiUsageErrorRowSchema),
  /**
   * What ran beside the runs, the costliest first. Counted since 2026-12-23,
   * by whole UTC days, and in none of the figures above.
   */
  beside: z.array(aiUsageSideRowSchema),
  daily: z.array(aiUsageDaySchema),
});
export type AiUsageResponse = z.infer<typeof aiUsageResponseSchema>;

/**
 * How much of the object storage each workspace takes (issue #272, step 1b).
 *
 * Counted from the `attachment` rows whose objects are in the bucket: the live
 * ones and those in the file trash (`restorable`, issue #413). A file on a page
 * in the trash still counts, its object is still stored. Previews (the downscaled copy of an image) are objects of
 * their own and are counted beside the files rather than inside them, so the
 * file figure stays the sum of what people uploaded and the total is what the
 * storage bills. A large upload still in parts is not counted: it has no row
 * until it is complete.
 */
export const storageUsageFiguresSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
});
export type StorageUsageFigures = z.infer<typeof storageUsageFiguresSchema>;

export const storageUsageWorkspaceSchema = z.object({
  workspaceId: idSchema,
  name: z.string(),
  isMemory: z.boolean(),
  archived: z.boolean(),
  /** The workspace's owners, who a share of the cost would go to (#262). */
  owners: z.array(z.object({ userId: idSchema, name: z.string() })),
  files: storageUsageFiguresSchema,
  previews: storageUsageFiguresSchema,
  /** Files plus previews: what this workspace occupies in the bucket. */
  totalBytes: z.number().nonnegative(),
  /**
   * The storage limit that holds for this workspace (issue #272, step 1c),
   * in bytes, or null for none: its own when it set one, otherwise the
   * deployment's, never above the deployment's.
   */
  limitBytes: z.number().int().positive().nullable(),
  /**
   * Whether the workspace set a limit of its own. False inherits the
   * deployment's, whatever that is.
   */
  ownLimit: z.boolean(),
});
export type StorageUsageWorkspace = z.infer<typeof storageUsageWorkspaceSchema>;

export const storageUsageResponseSchema = z.object({
  /** Every workspace, largest first; one without files is listed with zeros. */
  workspaces: z.array(storageUsageWorkspaceSchema),
  total: z.object({
    files: storageUsageFiguresSchema,
    previews: storageUsageFiguresSchema,
    totalBytes: z.number().nonnegative(),
  }),
  /**
   * The deployment's limit per workspace in bytes, or null for none: the
   * value every workspace inherits and none may exceed.
   */
  deploymentLimitBytes: z.number().int().positive().nullable(),
});
export type StorageUsageResponse = z.infer<typeof storageUsageResponseSchema>;

/**
 * Sets a storage limit (issue #272, step 1c), for an administrator in the
 * browser or through `exo_storage_limit_set`.
 *
 * Without `workspaceId` it is the deployment's limit, which every workspace
 * inherits and none may exceed; null removes it. With one it is that
 * workspace's own limit; null removes the workspace's own, so it inherits
 * the deployment's again. Both are the ordinary setting
 * `attachments.workspaceStorageLimitBytes`, written through the ordinary
 * settings service.
 */
export const updateStorageLimitRequestSchema = z
  .object({
    workspaceId: idSchema.optional(),
    limitBytes: z
      .number()
      .int()
      .min(1_024 * 1_024)
      .max(1_024 * 1_024 * 1_024 * 1_024 * 1_024)
      .nullable(),
  })
  .strict();
export type UpdateStorageLimitRequest = z.infer<typeof updateStorageLimitRequestSchema>;

/**
 * What an API token is allowed to do. A token is a credential handed to a
 * machine, so it should be able to carry less authority than the person who
 * issued it -- otherwise every leaked token is a full account takeover.
 *
 * The four levels are cumulative and deliberately coarse: a finer grid would
 * have to be re-decided on every new route, and a scope nobody can reason about
 * is a scope nobody sets correctly.
 *
 *   read    - safe requests (GET, HEAD)
 *   propose - additionally proposing changes and reporting on delegated work:
 *             changesets, work item progress, questions to a person (issue
 *             #141, ADR-070). Nothing that changes a page.
 *   write   - additionally creating, changing and deleting content
 *   admin   - additionally the deployment-wide admin API and token management
 *
 * `notify` stands beside the four rather than below them (issue #211, ADR-135
 * addendum): it reaches exactly one route, `POST /api/me/notify`, a message
 * to the token's own owner, and nothing else at all -- no read, no write, no
 * MCP. It is the token a script on a server holds to say "the backup failed"
 * without being able to read a single page. `write` and `admin` reach that
 * route as well; `read` and `propose` do not.
 */
export const API_TOKEN_SCOPES = ['read', 'propose', 'write', 'admin', 'notify'] as const;
export const apiTokenScopeSchema = z.enum(API_TOKEN_SCOPES);
export type ApiTokenScope = z.infer<typeof apiTokenScopeSchema>;

export const apiTokenSchema = z.object({
  id: idSchema,
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(apiTokenScopeSchema),
  /**
   * The pages this token may reach, empty when it may reach everything its
   * owner may (issue #83). A second dimension beside `scopes` rather than more
   * values in it: what a credential may *do* and what it may do it *to* are
   * different questions, and folding them together is how a list of verbs ends
   * up carrying page ids.
   */
  pageScopes: z.array(apiTokenPageScopeSchema),
  /** Whether an MCP client with this token asks its person first (issue #445). */
  askPerson: z.boolean(),
  lastUsedAt: isoDateTimeSchema.nullable(),
  expiresAt: isoDateTimeSchema.nullable(),
  revokedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

export const apiTokenListResponseSchema = z.object({ tokens: z.array(apiTokenSchema) });
export type ApiTokenListResponse = z.infer<typeof apiTokenListResponseSchema>;

export const createApiTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /**
   * At least one scope; the least dangerous one is the default, so a caller who
   * does not think about it gets a read-only token rather than a master key.
   */
  scopes: z.array(apiTokenScopeSchema).min(1).max(API_TOKEN_SCOPES.length).default(['read']),
  /**
   * Pages this token is confined to (issue #83). An empty list leaves the
   * token as broad as its owner, which is what every token was before scopes
   * existed; naming even one page makes everything else unreachable.
   */
  pageScopes: z.array(apiTokenPageScopeInputSchema).max(20).default([]),
  /** Days until expiry. Null creates a token that does not expire. */
  expiresInDays: z.number().int().min(1).max(3_650).nullable().default(null),
});
export type CreateApiTokenRequest = z.infer<typeof createApiTokenRequestSchema>;

/**
 * Whether an MCP client asks its person before a call no snapshot undoes
 * (issue #445, ADR-151). The same switch on a token and on a connected app.
 */
export const askPersonRequestSchema = z.object({ askPerson: z.boolean() });
export type AskPersonRequest = z.infer<typeof askPersonRequestSchema>;

export const askPersonResponseSchema = z.object({ askPerson: z.boolean() });
export type AskPersonResponse = z.infer<typeof askPersonResponseSchema>;

export const createApiTokenResponseSchema = z.object({
  token: apiTokenSchema,
  /** The raw bearer token. Returned exactly once and never stored in clear. */
  secret: z.string(),
});
export type CreateApiTokenResponse = z.infer<typeof createApiTokenResponseSchema>;

/**
 * An OAuth client a person has connected to their account (ChatGPT and anything
 * else that registers itself remotely). The counterpart of an API token: a token
 * is a secret the person hands out, a connection is a client the person said yes
 * to on `/verbinden`.
 *
 * `name` and `redirectUrls` are whatever the client claimed at registration and
 * are never verified, so the UI must present them as claims -- they exist so a
 * person can recognise the connector they set up, or fail to recognise one they
 * did not.
 */
/**
 * What a connected client can reach: every MCP tool as the person, or the
 * three tools of the memory (ADR-147).
 */
export const connectedAppAccessSchema = z.enum(['full', 'memory']);
export type ConnectedAppAccess = z.infer<typeof connectedAppAccessSchema>;

export const connectedAppSchema = z.object({
  clientId: z.string(),
  name: z.string(),
  redirectUrls: z.array(z.string()),
  /** When this account first said yes to the client. */
  connectedAt: isoDateTimeSchema,
  /**
   * When the client last received or refreshed an access token. Not "last
   * request": tokens are minted and refreshed, not touched per call, so this is
   * the closest honest answer the authorization server can give.
   */
  lastAuthorizedAt: isoDateTimeSchema.nullable(),
  /**
   * Refresh grants that are neither expired nor revoked, i.e. whether the
   * client can still get itself a new access token.
   *
   * Deliberately not a count of access tokens: since better-auth 1.7 those are
   * signed JWTs the server keeps no copy of, so "how many live tokens exist"
   * is a question this deployment cannot answer, and a zero would read as
   * "harmless" when it means "not asked recently".
   */
  activeGrantCount: z.number().int().nonnegative(),
  disabled: z.boolean(),
  /**
   * Whether this client asks its person first (issue #445). `null` when there
   * is nothing to switch: it was never agreed to, or reaches only the memory.
   */
  askPerson: z.boolean().nullable(),
  access: connectedAppAccessSchema,
});
export type ConnectedApp = z.infer<typeof connectedAppSchema>;

export const connectedAppListResponseSchema = z.object({
  applications: z.array(connectedAppSchema),
});
export type ConnectedAppListResponse = z.infer<typeof connectedAppListResponseSchema>;

/** Where Home Assistant takes the answer, unless its own address is entered. */
export const HOME_ASSISTANT_REDIRECT_URL = 'https://my.home-assistant.io/redirect/oauth';

/** The credentials Home Assistant asks for before it can connect (issue #222). */
export const createMemoryClientRequestSchema = z.object({
  redirectUrl: z
    .url({ protocol: /^https$/ })
    .max(2048)
    // The authorization server refuses both in an address it sends a code to.
    .refine((value) => {
      // Runs on a value `z.url` refused as well, so a parse failure is an answer.
      const url = URL.parse(value);
      return url !== null && url.username === '' && url.password === '' && !value.includes('#');
    }, 'The address must carry neither credentials nor a fragment')
    .default(HOME_ASSISTANT_REDIRECT_URL),
});
export type CreateMemoryClientRequest = z.infer<typeof createMemoryClientRequestSchema>;

export const createMemoryClientResponseSchema = z.object({
  /** The MCP address the credentials are for. */
  url: z.string(),
  clientId: z.string(),
  /** Returned once, never again. */
  clientSecret: z.string(),
});
export type CreateMemoryClientResponse = z.infer<typeof createMemoryClientResponseSchema>;

export const disconnectAppResponseSchema = z.object({
  disconnected: z.literal(true),
  /**
   * Whether the client row itself was switched off, which happens when no other
   * account still consents to it. False means only this account's tokens and
   * consent were removed.
   */
  clientDisabled: z.boolean(),
});
export type DisconnectAppResponse = z.infer<typeof disconnectAppResponseSchema>;

/**
 * The tool routing switch and how it has been doing (issue #206, ADR-089).
 *
 * Its own pair of routes rather than the settings form, because the settings
 * are deliberately out of an agent's reach (they decide what agents may do)
 * and this one switch has to be reachable by an operator's agent too: it is
 * the emergency stop for a model call every run makes. It decides which tools
 * a run is told about, never which it may call (ADR-060).
 */
export const toolRoutingStatusSchema = z.object({
  /** `ai.semanticToolRouting` as the deployment has it; a workspace can only switch itself off. */
  enabled: z.boolean(),
  /** The decision model asked, pinned. */
  model: z.string(),
  /** How long a run waits before it starts with the keywords. */
  timeoutMs: z.number().int().positive(),
  /** The probability from which a domain is offered. */
  threshold: z.number().min(0).max(1),
  /** The runs of the last 24 hours, by who chose their tools. */
  last24h: z.object({
    runs: z.number().int().nonnegative(),
    jev: z.number().int().nonnegative(),
    keywords: z.number().int().nonnegative(),
    fallback: z.number().int().nonnegative(),
    /** Fallbacks by reason (`timeout`, `error`, ...). */
    fallbackReasons: z.record(z.string(), z.number().int().nonnegative()),
  }),
});
export type ToolRoutingStatus = z.infer<typeof toolRoutingStatusSchema>;

export const updateToolRoutingRequestSchema = z.object({ enabled: z.boolean() });
export type UpdateToolRoutingRequest = z.infer<typeof updateToolRoutingRequestSchema>;
