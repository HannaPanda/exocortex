/**
 * Who pays for a model call, and with whose credential (issue #406, ADR-129).
 *
 * Four things that used to be one are kept apart here: who owns a credential
 * (a person, a workspace or the deployment), on whose behalf the call runs
 * (the principal), which provider receives the data (the connection's
 * provider) and who carries the cost (`billedTo`). A connection is a row in
 * `ai_provider_connection`; this file is the pure half of choosing one, so
 * the API and the worker decide alike and a test can hold every rule without
 * a database.
 *
 * The resolver never sees a secret and never sees a role. A person's own
 * connection is reachable by that person alone: an administrator, a workspace
 * owner or a service token acting for somebody else gets the same answer as
 * for a connection that does not exist. There is no implicit fallback from a
 * person to the workspace to the deployment: a policy lists the scopes a
 * purpose may use, in order, and the resolver moves to the next one only when
 * the previous scope has no connection at all. A connection that exists and
 * cannot be used (disabled, revoked, not released for the purpose, more than
 * one candidate) refuses the call with a reason a machine can read.
 */

/** Who owns a connection, and so who may use it and who pays for it. */
export const AI_CONNECTION_SCOPES = ['USER', 'WORKSPACE', 'SYSTEM'] as const;
export type AiConnectionScope = (typeof AI_CONNECTION_SCOPES)[number];

/**
 * `ACTIVE` may be used; `DISABLED` was switched off by its owner and may be
 * switched on again; `REVOKED` is final (the key was withdrawn and is kept
 * only so the history can name it). Both of the latter refuse every call,
 * including a job that was queued while the connection was still active.
 */
export const AI_CONNECTION_STATUSES = ['ACTIVE', 'DISABLED', 'REVOKED'] as const;
export type AiConnectionStatus = (typeof AI_CONNECTION_STATUSES)[number];

/**
 * The providers a connection can hold a credential for: the registry's
 * providers (`AI_MODEL_PROVIDERS`) without the offline mock, which needs none.
 * A test in `inference-connections.test.ts` keeps the two lists in step.
 *
 * `synthetic` (issue #405) exists only as a person's own connection: it has no
 * entry in `SYSTEM_CREDENTIAL_REFS`, so the deployment can never hold one, and
 * a model served by it reaches nobody who did not bring a key of their own.
 */
export const AI_CONNECTION_PROVIDERS = ['openrouter', 'cline', 'synthetic', 'elevenlabs'] as const;
export type AiConnectionProvider = (typeof AI_CONNECTION_PROVIDERS)[number];

export function isAiConnectionProvider(value: string): value is AiConnectionProvider {
  return (AI_CONNECTION_PROVIDERS as readonly string[]).includes(value);
}

/**
 * The environment variables a deployment connection may name, one per
 * provider. A `SYSTEM` row names its key indirectly, so rotating the key never
 * touches the row; the list is closed so a row can never make the worker send
 * an unrelated secret (a storage key, the database password) to a provider as
 * a bearer token. The database holds the same pairs in a check constraint.
 */
export const SYSTEM_CREDENTIAL_REFS: Readonly<Partial<Record<AiConnectionProvider, string>>> = {
  openrouter: 'OPENROUTER_API_KEY',
  cline: 'CLINE_API_KEY',
};

/**
 * The ids the deployment's connections were created with (stage 1's
 * migration): what a row paid by the deployment names when the caller only
 * holds the key the connection resolved to (the hosted PDF reader).
 */
export const SYSTEM_CONNECTION_IDS: Readonly<Partial<Record<AiConnectionProvider, string>>> = {
  openrouter: 'aic_system_openrouter',
  cline: 'aic_system_cline',
};

/**
 * The providers a person may add a connection for (issue #406, stage 2), in
 * the order a form offers them. Cline stays only while Cline Pass exists
 * (until January 2027, issue #405).
 */
export const USER_CONNECTION_PROVIDERS = [
  'openrouter',
  'synthetic',
  'cline',
  'elevenlabs',
] as const;
export type UserConnectionProvider = (typeof USER_CONNECTION_PROVIDERS)[number];

/**
 * Whether only a person's own connection can serve `provider`: the deployment
 * names no key for it. A model of such a provider is offered to the people
 * who brought one, and to nobody else.
 */
export function isPersonalOnlyProvider(provider: string): boolean {
  return (
    isAiConnectionProvider(provider) &&
    (SYSTEM_CREDENTIAL_REFS as Readonly<Record<string, string | undefined>>)[provider] === undefined
  );
}

/**
 * What a model call is for. Every place that calls a model names one, and the
 * list in `docs/ai-architecture.md` ("Inference entry points") says which
 * code path that is. A connection carries the purposes it is released for.
 */
export const INFERENCE_PURPOSES = [
  /**
   * A run of the built-in AI (chat, work item, eval replay, workflow agent
   * node, an automation's work item) and every call the run makes on its way:
   * its turns, the compaction inside it, the tool routing question, the
   * second reviewer, the pictures it describes and the files it screens. They
   * are what the run spends (ADR-090), so they share its connection.
   */
  'chat',
  /** A picture drawn: a page cover or a picture asked for in a chat. */
  'image',
  /** A suggested conversation title. */
  'title',
  /** A suggested page symbol. */
  'icon',
  /** The search's short answer. */
  'search_answer',
  /** A compaction a person asked for. */
  'compaction',
  /** An AI column filled cell by cell, asked for or automatic. */
  'fill',
  /** An automation rule's single model call (`AI_RUN`). */
  'automation',
  /** The summary written into a memory checkpoint before an agent compacts. */
  'checkpoint',
  /** Memory capture, its shadow gate and the nightly consolidation. */
  'memory',
  /** Digests and compositions of overview pages. */
  'overview',
  /** A yes/no decision outside a run: screening a file's text, the search shadow. */
  'decision',
  /** Embeddings for the search index and for a query. */
  'embedding',
  /** The hosted PDF reader. */
  'extraction',
  /**
   * A voice message turned into text (issue #211, ADR-136), in the browser's
   * chat or over Telegram. Asked for by a person, paid like their chat, but
   * reaching a shared connection only where the workspace switched voice
   * messages on (`transcriptionInferencePolicy`).
   */
  'transcription',
  /**
   * An answer read out (issue #436, ADR-143). The one purpose ElevenLabs
   * serves, and nobody else serves it (`connectionPurposesFor`). Paid by the
   * person's own key or by the one the deployment stores for everybody; a
   * workspace holds none.
   */
  'speech',
] as const;
export type InferencePurpose = (typeof INFERENCE_PURPOSES)[number];

export function isInferencePurpose(value: string): value is InferencePurpose {
  return (INFERENCE_PURPOSES as readonly string[]).includes(value);
}

/**
 * Which scopes each purpose may use, in order (issue #406).
 *
 * Stage 1 wrote today's behaviour down as rules: the calls `aiKeyFor` paid
 * with a workspace's own key go to that workspace's connection when it has one
 * and to the deployment's otherwise; everything else runs on the deployment's
 * connection. Stage 2 lets `chat` reach `USER`: a run of the built-in AI is
 * asked for by a person, and when that person has a connection of their own
 * for the model's provider, it pays. A person without one runs exactly as
 * before. Stage 3 moved the other purposes, each as a deliberate change here:
 *
 * - what a person asks for outside a run (a title, a page symbol, the
 *   search's short answer, a compaction, a picture, an AI column) is the same
 *   kind of spending as their chat, so it reaches `USER` the same way, and a
 *   person without a connection of their own runs exactly as before;
 * - an automation's single model call (`AI_RUN`) reaches the rule owner's own
 *   connection only in the owner's personal workspace
 *   (`automationInferencePolicy`); the widest form is listed here so that a
 *   person's and a workspace's connection are released for it;
 * - work nobody asked for in person (checkpoint summaries, memory, overview
 *   pages, decisions outside a run, embeddings, the PDF reader) stays on the
 *   deployment's connection, named explicitly with the principal `system`,
 *   and never reaches a person's connection, not even the editor's.
 *
 * Moving to the next scope happens only when the previous one has no
 * connection for the provider at all, which is ADR-091's rule: whoever brought
 * a key is never paid for by somebody else instead, and a person's connection
 * that exists and cannot serve (switched off, revoked) stops the run.
 */
export const INFERENCE_POLICIES: Readonly<Record<InferencePurpose, readonly AiConnectionScope[]>> =
  {
    chat: ['USER', 'WORKSPACE', 'SYSTEM'],
    image: ['USER', 'WORKSPACE', 'SYSTEM'],
    title: ['USER', 'WORKSPACE', 'SYSTEM'],
    icon: ['USER', 'WORKSPACE', 'SYSTEM'],
    search_answer: ['USER', 'WORKSPACE', 'SYSTEM'],
    compaction: ['USER', 'WORKSPACE', 'SYSTEM'],
    fill: ['USER', 'WORKSPACE', 'SYSTEM'],
    automation: ['USER', 'WORKSPACE', 'SYSTEM'],
    checkpoint: ['SYSTEM'],
    memory: ['SYSTEM'],
    overview: ['SYSTEM'],
    decision: ['SYSTEM'],
    embedding: ['SYSTEM'],
    extraction: ['SYSTEM'],
    transcription: ['USER', 'WORKSPACE', 'SYSTEM'],
    speech: ['USER', 'SYSTEM'],
  };

/**
 * What a policy leaves where the deployment's key may not be used at all
 * (`ai.deploymentKeyAllowed` off, issue #418, ADR-156).
 *
 * The deployment's scope goes and nothing is put in its place for a call a
 * person or a workspace could already pay for. Background work, which runs on
 * the deployment's connection only, belongs to the workspace whose content it
 * carries, so that workspace's own connection pays it or nobody does; never a
 * person's, whose key is not the workspace's to spend.
 */
export function withoutDeploymentKey(
  policy: readonly AiConnectionScope[],
): readonly AiConnectionScope[] {
  const own = policy.filter((scope) => scope !== 'SYSTEM');
  return own.length === 0 && policy.length > 0 ? ['WORKSPACE'] : own;
}

/**
 * The purposes no person asks for in person (issue #406, stage 3): background
 * work whose principal is `system`. Their policy never lists `USER`, so not
 * even the person who last edited a page pays for its overview, its index or
 * its screening.
 */
export const BACKGROUND_INFERENCE_PURPOSES = [
  'checkpoint',
  'memory',
  'overview',
  'decision',
  'embedding',
  'extraction',
] as const satisfies readonly InferencePurpose[];
export type BackgroundInferencePurpose = (typeof BACKGROUND_INFERENCE_PURPOSES)[number];

/**
 * A policy without the person's own scope: what a call carrying a person may
 * use when that person's connection must not pay for it (a shared
 * workspace's automation, a run's companions when the run itself is paid by a
 * workspace or the deployment).
 */
export function sharedInferencePolicy(
  policy: readonly AiConnectionScope[],
): readonly AiConnectionScope[] {
  return policy.filter((scope) => scope !== 'USER');
}

/**
 * Who pays for an automation's single model call (issue #406, stage 3;
 * Johanna's decision of 2026-12-17).
 *
 * In the rule owner's personal workspace (the owner is its only member) the
 * owner's own connection pays, ahead of the workspace's and the deployment's,
 * exactly as their chat would. In a workspace somebody else is a member of,
 * an event somebody else caused must never spend the owner's personal key: the
 * call names no person at all and runs on the workspace's connection, or the
 * deployment's when the workspace has none.
 */
export function automationInferencePolicy(input: {
  ownerUserId: string;
  memberUserIds: readonly string[];
}): { principal: InferencePrincipal; policy: readonly AiConnectionScope[] } {
  const personal = input.memberUserIds.length === 1 && input.memberUserIds[0] === input.ownerUserId;
  return personal
    ? {
        principal: { kind: 'user', userId: input.ownerUserId },
        policy: INFERENCE_POLICIES.automation,
      }
    : {
        principal: { kind: 'system' },
        policy: sharedInferencePolicy(INFERENCE_POLICIES.automation),
      };
}

/**
 * Who may pay for a voice message (issue #211, ADR-136; Johanna's decision
 * of 2026-12-19). The person's own connection first, always: they asked and
 * they consented. The workspace's and then the deployment's connection only
 * where the workspace switched voice messages on (`ai.transcriptionEnabled`);
 * otherwise a person without a connection of their own gets `no_connection`
 * and nothing is sent. Never `ai.subscriptionFallback`: no subscription
 * preset serves speech to text.
 */
export function transcriptionInferencePolicy(
  workspaceEnabled: boolean,
): readonly AiConnectionScope[] {
  return workspaceEnabled ? INFERENCE_POLICIES.transcription : ['USER'];
}

/**
 * The purposes a workspace's own connection is released for: every purpose
 * whose policy reaches `WORKSPACE`, and the background work it pays for where
 * the deployment's key may not be used (`withoutDeploymentKey`, issue #418).
 * The release alone moves nothing: while the deployment's key is allowed, the
 * policy of that work names the deployment and nobody else.
 */
export const WORKSPACE_CONNECTION_PURPOSES: readonly InferencePurpose[] = INFERENCE_PURPOSES.filter(
  (purpose) =>
    INFERENCE_POLICIES[purpose].includes('WORKSPACE') ||
    (BACKGROUND_INFERENCE_PURPOSES as readonly InferencePurpose[]).includes(purpose),
);

/**
 * The purposes a person's own connection is released for when it is created
 * (issue #406, stage 2): every purpose whose policy reaches `USER`. Stage 3
 * widened the policy and the release together; the migration of stage 3
 * released the connections that already existed for the same list.
 */
export const USER_CONNECTION_PURPOSES: readonly InferencePurpose[] = INFERENCE_PURPOSES.filter(
  (purpose) => INFERENCE_POLICIES[purpose].includes('USER') && purpose !== 'speech',
);

/** What a person's new connection is released for: ElevenLabs speaks and does nothing else. */
export function connectionPurposesFor(provider: string): readonly InferencePurpose[] {
  return provider === 'elevenlabs' ? ['speech'] : USER_CONNECTION_PURPOSES;
}

/**
 * The purposes a person orders their own connections for (issue #406, stage
 * 2): which connection answers first and which step in when it refuses. The
 * database holds the same list in a check constraint, so a new purpose is a
 * migration, as for `INFERENCE_PURPOSES`.
 */
export const PERSONAL_ROUTE_PURPOSES = ['chat'] as const;
export type PersonalRoutePurpose = (typeof PERSONAL_ROUTE_PURPOSES)[number];

/** How many connections one order may name: a person's own, never a pool. */
export const PERSONAL_ROUTE_MAX_CONNECTIONS = 10;

/** A connection as the resolver sees it: metadata only, never the secret. */
export interface InferenceConnectionCandidate {
  id: string;
  scope: AiConnectionScope;
  /** Set for `USER` and only for `USER`. */
  ownerUserId: string | null;
  /** Set for `WORKSPACE` and only for `WORKSPACE`. */
  workspaceId: string | null;
  provider: string;
  status: AiConnectionStatus;
  purposes: readonly string[];
}

/**
 * On whose behalf a call runs.
 *
 * `user` is a person, whether at the browser, through their own token, or as
 * the person a service token was minted for: it is the identity the work runs
 * as, never the role that person holds. `system` is work no person asked for
 * (a sweep, a maintenance job). `unattributed` is a caller that does not carry
 * an identity yet (stage 1: every existing call site); it can use workspace
 * and deployment connections and never a person's.
 */
export type InferencePrincipal =
  { kind: 'user'; userId: string } | { kind: 'system' } | { kind: 'unattributed' };

export interface InferenceResolutionRequest {
  principal: InferencePrincipal;
  /** The workspace the work belongs to, or `null` for deployment work. */
  workspaceId: string | null;
  purpose: InferencePurpose;
  /** The provider the model's registry row names (`AiModel.provider`). */
  provider: string;
  /**
   * A connection the caller chose explicitly. It must be one the principal may
   * reach and one the purpose's policy allows; it is never replaced by another.
   */
  connectionId?: string | null;
}

/** Who carries the cost of a call. */
export type InferenceBillingScope =
  | { scope: 'USER'; userId: string }
  | { scope: 'WORKSPACE'; workspaceId: string }
  | { scope: 'SYSTEM' };

export const INFERENCE_REFUSAL_CODES = [
  /** No scope the policy allows has a connection for this provider. */
  'no_connection',
  /** The explicit connection does not exist or is not the principal's to use. */
  'connection_not_found',
  /** The explicit connection's scope is not one the purpose's policy allows. */
  'scope_not_allowed',
  /** The connection was switched off. */
  'connection_disabled',
  /** The connection was withdrawn. */
  'connection_revoked',
  /** The connection exists and is not released for this purpose. */
  'purpose_not_allowed',
  /** More than one usable connection in one scope, and none was named. */
  'connection_ambiguous',
  /** The policy asks for a person's connection and the call carries no person. */
  'principal_required',
  /** The policy asks for a workspace's connection and the call names no workspace. */
  'workspace_required',
  /**
   * The person the call runs for does not allow this provider to see their
   * work (issue #406, stage 4). Checked before any connection is chosen, so
   * the call is refused rather than moved to another provider.
   */
  'provider_not_allowed_person',
  /** The call's workspace does not allow this provider to see its content (stage 4). */
  'provider_not_allowed_workspace',
  /**
   * Only the deployment's connection could have paid, and its key may not be
   * used for this work (`ai.deploymentKeyAllowed` off, issue #418). Somebody
   * has to bring a key of their own; until then nothing is sent.
   */
  'deployment_key_not_allowed',
] as const;
export type InferenceRefusalCode = (typeof INFERENCE_REFUSAL_CODES)[number];

/**
 * Why a call was paid by the connection it was paid by (issue #406, stage 4),
 * as recorded on `ai_run.routingReason` (a check constraint holds the list):
 *
 * - `policy`: the purpose's policy chose it, scope by scope;
 * - `explicit`: the person's order or the connection the run was queued
 *   against named it;
 * - `personal_fallback`: one of the person's own connections stepped in after
 *   another refused before its answer began (their own order);
 * - `subscription_fallback`: a workspace's or the deployment's subscription
 *   refused and the same payer's OpenRouter connection answered (ADR-083).
 */
export const INFERENCE_ROUTING_REASONS = [
  'policy',
  'explicit',
  'personal_fallback',
  'subscription_fallback',
] as const;
export type InferenceRoutingReason = (typeof INFERENCE_ROUTING_REASONS)[number];

/**
 * Which providers may see the content of one call (issue #406, stage 4;
 * Johanna's decision of 2026-12-17). Two lists that hold together: the
 * person's own (which providers may see what they ask for) and the
 * workspace's (which providers may see its content), each `null` when it
 * allows every provider, which is what nothing set means. A provider has to
 * be on both. Neither list ever adds a provider the other refuses, and a
 * refusal never moves the call to another provider.
 */
export interface ProviderAllowlist {
  /** The person's list; `null` for every provider, or for a call no person asked for. */
  person: readonly string[] | null;
  /** The workspace's list; `null` for every provider, or for a call of no workspace. */
  workspace: readonly string[] | null;
}

/** Allows everything: what a call carries when nobody restricted anything. */
export const OPEN_PROVIDER_ALLOWLIST: ProviderAllowlist = { person: null, workspace: null };

/**
 * Which list refuses `provider`, or `null` when both allow it. The person's
 * list is asked first, because it is the one its reader can change.
 */
export function providerRefusedBy(
  allowlist: ProviderAllowlist | undefined,
  provider: string,
): 'person' | 'workspace' | null {
  if (allowlist === undefined) return null;
  if (allowlist.person !== null && !allowlist.person.includes(provider)) return 'person';
  if (allowlist.workspace !== null && !allowlist.workspace.includes(provider)) return 'workspace';
  return null;
}

/** A person's stored list as the resolver reads it: empty means every provider. */
export function personAllowlistOf(stored: readonly string[]): readonly string[] | null {
  return stored.length === 0 ? null : stored;
}

export type InferenceResolution =
  | {
      ok: true;
      connectionId: string;
      scope: AiConnectionScope;
      provider: string;
      billedTo: InferenceBillingScope;
      /** `explicit` when the caller named the connection, `policy` otherwise. */
      reason: 'explicit' | 'policy';
      /** Scopes the policy allowed that had no connection, in the order they were asked. */
      absentScopes: AiConnectionScope[];
    }
  | {
      ok: false;
      code: InferenceRefusalCode;
      /** The scope the refusal happened at, when there was one. */
      scope: AiConnectionScope | null;
      /** The connection the refusal is about, when there was one the principal may know of. */
      connectionId: string | null;
      absentScopes: AiConnectionScope[];
    };

/** Whether the principal may reach a connection at all, before status or purpose. */
function reaches(
  request: InferenceResolutionRequest,
  candidate: InferenceConnectionCandidate,
): boolean {
  switch (candidate.scope) {
    case 'USER':
      return (
        request.principal.kind === 'user' &&
        candidate.ownerUserId !== null &&
        candidate.ownerUserId === request.principal.userId &&
        candidate.workspaceId === null
      );
    case 'WORKSPACE':
      return (
        request.workspaceId !== null &&
        candidate.workspaceId === request.workspaceId &&
        candidate.ownerUserId === null
      );
    case 'SYSTEM':
      return candidate.ownerUserId === null && candidate.workspaceId === null;
  }
}

function billingOf(candidate: InferenceConnectionCandidate): InferenceBillingScope {
  if (candidate.scope === 'USER' && candidate.ownerUserId !== null) {
    return { scope: 'USER', userId: candidate.ownerUserId };
  }
  if (candidate.scope === 'WORKSPACE' && candidate.workspaceId !== null) {
    return { scope: 'WORKSPACE', workspaceId: candidate.workspaceId };
  }
  return { scope: 'SYSTEM' };
}

/** Why a reachable connection cannot serve this purpose, or `null` when it can. */
function unusableBecause(
  candidate: InferenceConnectionCandidate,
  purpose: InferencePurpose,
): InferenceRefusalCode | null {
  if (candidate.status === 'REVOKED') return 'connection_revoked';
  if (candidate.status === 'DISABLED') return 'connection_disabled';
  if (!candidate.purposes.includes(purpose)) return 'purpose_not_allowed';
  return null;
}

function compareIds(a: InferenceConnectionCandidate, b: InferenceConnectionCandidate): number {
  if (a.id < b.id) return -1;
  return a.id > b.id ? 1 : 0;
}

/** The refusal for a provider either list of allowed providers leaves out, or `null`. */
function allowlistRefusal(
  allowlist: ProviderAllowlist | undefined,
  provider: string,
): InferenceResolution | null {
  const refusedBy = providerRefusedBy(allowlist, provider);
  if (refusedBy === null) return null;
  return {
    ok: false,
    code: refusedBy === 'person' ? 'provider_not_allowed_person' : 'provider_not_allowed_workspace',
    scope: null,
    connectionId: null,
    absentScopes: [],
  };
}

/**
 * Chooses the connection for one call, or refuses with a reason.
 *
 * Deterministic: the answer depends on the request, the policy and the set of
 * candidates, never on their order. `candidates` may contain anything the
 * database returned, other people's connections included; the resolver
 * filters by reach itself rather than trusting the query that loaded them.
 */
export function resolveInferenceConnection(input: {
  request: InferenceResolutionRequest;
  candidates: readonly InferenceConnectionCandidate[];
  /** Defaults to `INFERENCE_POLICIES[purpose]`; passed explicitly by tests and later stages. */
  policy?: readonly AiConnectionScope[];
  /**
   * The providers the person and the workspace allow (issue #406, stage 4).
   * Absent allows every provider. A provider either list refuses stops the
   * call before any connection is looked at.
   */
  allowlist?: ProviderAllowlist;
  /**
   * Whether the deployment's key may pay at all (issue #418). Absent allows
   * it. `false` takes the deployment out of every policy, the one a caller
   * passes included, so no call site can reach it by naming its own scopes.
   */
  deploymentKeyAllowed?: boolean;
}): InferenceResolution {
  const refusal = allowlistRefusal(input.allowlist, input.request.provider);
  if (refusal !== null) return refusal;
  const policy = input.policy ?? INFERENCE_POLICIES[input.request.purpose];
  if (input.deploymentKeyAllowed !== false || !policy.includes('SYSTEM')) {
    return resolveAllowedConnection({ ...input, policy });
  }
  const resolution = resolveAllowedConnection({ ...input, policy: withoutDeploymentKey(policy) });
  if (resolution.ok) return resolution;
  // What the deployment would have paid for a moment ago is refused for that
  // reason; a connection of the caller's own that exists and cannot serve
  // keeps the reason it has.
  const onlyDeployment =
    resolution.code === 'no_connection' ||
    resolution.code === 'workspace_required' ||
    (resolution.code === 'scope_not_allowed' && resolution.scope === 'SYSTEM');
  return onlyDeployment ? { ...resolution, code: 'deployment_key_not_allowed' } : resolution;
}

/** The resolver once the provider is allowed: reach, policy, status and purpose. */
function resolveAllowedConnection(input: {
  request: InferenceResolutionRequest;
  candidates: readonly InferenceConnectionCandidate[];
  policy: readonly AiConnectionScope[];
}): InferenceResolution {
  const { request, policy } = input;
  const reachable = input.candidates
    .filter((candidate) => candidate.provider === request.provider)
    .filter((candidate) => reaches(request, candidate))
    .toSorted(compareIds);

  const explicitId = request.connectionId ?? null;
  if (explicitId !== null) {
    const chosen = reachable.find((candidate) => candidate.id === explicitId);
    // A connection that exists and belongs to somebody else answers exactly
    // like one that does not exist: which ids are taken is not the caller's
    // to learn.
    if (chosen === undefined) {
      return {
        ok: false,
        code: 'connection_not_found',
        scope: null,
        connectionId: null,
        absentScopes: [],
      };
    }
    if (!policy.includes(chosen.scope)) {
      return {
        ok: false,
        code: 'scope_not_allowed',
        scope: chosen.scope,
        connectionId: chosen.id,
        absentScopes: [],
      };
    }
    const refusal = unusableBecause(chosen, request.purpose);
    if (refusal !== null) {
      return {
        ok: false,
        code: refusal,
        scope: chosen.scope,
        connectionId: chosen.id,
        absentScopes: [],
      };
    }
    return {
      ok: true,
      connectionId: chosen.id,
      scope: chosen.scope,
      provider: chosen.provider,
      billedTo: billingOf(chosen),
      reason: 'explicit',
      absentScopes: [],
    };
  }

  const absentScopes: AiConnectionScope[] = [];
  for (const scope of policy) {
    // A scope that cannot be asked is a refusal, not a scope to skip: a
    // personal purpose run by a sweep must not quietly become the
    // workspace's or the deployment's bill.
    if (scope === 'USER' && request.principal.kind !== 'user') {
      return { ok: false, code: 'principal_required', scope, connectionId: null, absentScopes };
    }
    if (scope === 'WORKSPACE' && request.workspaceId === null) {
      return { ok: false, code: 'workspace_required', scope, connectionId: null, absentScopes };
    }

    const atScope = reachable.filter((candidate) => candidate.scope === scope);
    if (atScope.length === 0) {
      absentScopes.push(scope);
      continue;
    }

    const usable = atScope.filter(
      (candidate) => unusableBecause(candidate, request.purpose) === null,
    );
    const [only] = usable;
    if (usable.length === 1 && only !== undefined) {
      return {
        ok: true,
        connectionId: only.id,
        scope,
        provider: only.provider,
        billedTo: billingOf(only),
        reason: 'policy',
        absentScopes,
      };
    }
    if (usable.length > 1) {
      return { ok: false, code: 'connection_ambiguous', scope, connectionId: null, absentScopes };
    }
    // Present and unusable: the call stops here. Moving on to the next scope
    // would be the silent fallback this resolver exists to rule out.
    const [first] = atScope;
    return {
      ok: false,
      code:
        first === undefined
          ? 'no_connection'
          : (unusableBecause(first, request.purpose) ?? 'no_connection'),
      scope,
      connectionId: first?.id ?? null,
      absentScopes,
    };
  }

  return { ok: false, code: 'no_connection', scope: null, connectionId: null, absentScopes };
}

/**
 * The additional authenticated data a connection's secret is encrypted under.
 *
 * Bound to scope, owner and provider, so a ciphertext copied onto another
 * person's, another workspace's or another provider's row does not decrypt
 * (the same idea as `calendarSecretPurpose`, ADR-109). Keys migrated from
 * `workspace_credential` keep the purpose they were encrypted under
 * (`secretBinding = LEGACY_PURPOSE`) until they are stored again.
 */
export function aiConnectionSecretPurpose(input: {
  scope: AiConnectionScope;
  ownerUserId: string | null;
  workspaceId: string | null;
  provider: string;
}): string {
  const owner = input.scope === 'USER' ? input.ownerUserId : input.workspaceId;
  return `ai-provider-connection:${input.scope}:${owner ?? '-'}:${input.provider}`;
}

/** The purpose the keys stored before issue #406 were encrypted under. */
export const LEGACY_WORKSPACE_KEY_PURPOSE = 'AI_OPENROUTER';

/**
 * The connection a person's order names for `provider`, or `null` when it
 * names none (issue #406, stage 2).
 *
 * The order is a list of the person's own connection ids, first to last. The
 * first one whose provider serves the model is the connection the person
 * chose for it, and is handed to the resolver as an explicit
 * `connectionId`, so two connections for one provider stop being ambiguous
 * the moment the person ordered them. An id that is not among `candidates`
 * (another person's, or gone) is skipped here and never resolved.
 */
export function routeConnectionFor(input: {
  route: readonly string[];
  candidates: readonly InferenceConnectionCandidate[];
  provider: string;
}): string | null {
  for (const id of input.route) {
    const candidate = input.candidates.find((entry) => entry.id === id);
    if (candidate?.provider === input.provider) return candidate.id;
  }
  return null;
}

/** Why a connection the person ordered after the primary does not step in. */
export type PersonalFallbackSkip =
  | 'not_found'
  | 'connection_disabled'
  | 'connection_revoked'
  | 'purpose_not_allowed'
  /** The person or the workspace does not allow its provider (stage 4). */
  | 'provider_not_allowed';

export interface PersonalFallbackPlan<
  TCandidate extends InferenceConnectionCandidate = InferenceConnectionCandidate,
> {
  /** The connections that may step in, in the person's order. */
  fallbacks: TCandidate[];
  /** The ones the order names that may not, and why. */
  skipped: { connectionId: string; reason: PersonalFallbackSkip }[];
}

/**
 * Which of a person's own connections may answer when the one that was chosen
 * refuses before its answer began (issue #406, stage 2; Johanna's decision of
 * 2026-12-16).
 *
 * Pure, and strict on purpose:
 *
 * - only a person's own primary has fallbacks: a workspace's or the
 *   deployment's connection keeps the rules it had (ADR-083's opt-in
 *   `ai.subscriptionFallback`), and a person's order never extends somebody
 *   else's bill;
 * - only the same person's `USER` connections step in, never a workspace's or
 *   the deployment's, whatever the candidates contain;
 * - only the connections the person ordered after the primary, in that
 *   order; without an order nothing steps in and the run ends with a
 *   diagnosis instead;
 * - a connection that is switched off, revoked or not released for the
 *   purpose is skipped and named, never used.
 *
 * The worker reads each fallback's secret only when it is needed, after
 * resolving it again by its id.
 */
export function planPersonalFallbacks<TCandidate extends InferenceConnectionCandidate>(input: {
  principal: InferencePrincipal;
  purpose: InferencePurpose;
  /** The connection the resolver chose for the run. */
  primary: Pick<InferenceConnectionCandidate, 'id' | 'scope' | 'ownerUserId'>;
  /** The person's order for the purpose, first to last. */
  route: readonly string[];
  candidates: readonly TCandidate[];
  /** A fallback onto a provider either list refuses is skipped, never taken (stage 4). */
  allowlist?: ProviderAllowlist;
}): PersonalFallbackPlan<TCandidate> {
  const { principal, primary } = input;
  const plan: PersonalFallbackPlan<TCandidate> = { fallbacks: [], skipped: [] };
  if (
    principal.kind !== 'user' ||
    primary.scope !== 'USER' ||
    primary.ownerUserId !== principal.userId
  ) {
    return plan;
  }
  const position = input.route.indexOf(primary.id);
  if (position === -1) return plan;

  const seen = new Set<string>([primary.id]);
  for (const id of input.route.slice(position + 1)) {
    if (seen.has(id)) continue;
    seen.add(id);
    const candidate = input.candidates.find((entry) => entry.id === id);
    const own =
      candidate !== undefined &&
      candidate.scope === 'USER' &&
      candidate.ownerUserId === principal.userId &&
      candidate.workspaceId === null;
    if (!own) {
      // Another person's connection, a workspace's, the deployment's or one
      // that is gone: the same answer for all of them.
      plan.skipped.push({ connectionId: id, reason: 'not_found' });
      continue;
    }
    const refusal = unusableBecause(candidate, input.purpose);
    if (refusal !== null) {
      plan.skipped.push({
        connectionId: id,
        reason:
          refusal === 'connection_disabled' ||
          refusal === 'connection_revoked' ||
          refusal === 'purpose_not_allowed'
            ? refusal
            : 'not_found',
      });
      continue;
    }
    if (providerRefusedBy(input.allowlist, candidate.provider) !== null) {
      plan.skipped.push({ connectionId: id, reason: 'provider_not_allowed' });
      continue;
    }
    plan.fallbacks.push(candidate);
  }
  return plan;
}

/** What a companion call of a run is paid with (issue #406, stage 3). */
export type CompanionConnectionPlan<
  TCandidate extends InferenceConnectionCandidate = InferenceConnectionCandidate,
> =
  /** One of the person's own connections, the run's own first. */
  | { kind: 'connection'; connection: TCandidate }
  /** The run is paid by a workspace or the deployment; the companion goes there too. */
  | { kind: 'shared' }
  /** The run is the person's own and none of their connections can do this: leave it out. */
  | { kind: 'skip' };

/**
 * Which connection pays for a companion of a run: its title, its page symbol,
 * a requested compaction, the search's short answer, the tool routing
 * question, a picture described or drawn, the second reviewer (issue #406,
 * stage 3; Johanna's decision of 2026-12-17).
 *
 * Pure, and the rule is the run's payer:
 *
 * - a run a workspace or the deployment pays for has its companions paid the
 *   same way (`shared`), so a person's own key never pays for the helpers of
 *   a run it did not pay for;
 * - a run on the person's own connection uses that connection for its
 *   companion when it can do what the companion needs (`serves`) and is
 *   released for the purpose;
 * - otherwise the next of the person's own connections in their order that
 *   can, and without an order the one connection of theirs that can, when
 *   there is exactly one;
 * - otherwise nothing (`skip`): the companion is left out or degraded, and a
 *   personal run's companion never falls back to a workspace's or the
 *   deployment's key.
 */
export function planCompanionConnection<TCandidate extends InferenceConnectionCandidate>(input: {
  principal: InferencePrincipal;
  purpose: InferencePurpose;
  /** The connection the run itself is paid by. */
  anchor: Pick<InferenceConnectionCandidate, 'id' | 'scope' | 'ownerUserId'>;
  /** The person's order, first to last. */
  route: readonly string[];
  candidates: readonly TCandidate[];
  /** Whether a connection can do what the companion needs (its provider, its model). */
  serves: (candidate: TCandidate) => boolean;
  /** A companion on a provider either list refuses is left out (stage 4). */
  allowlist?: ProviderAllowlist;
}): CompanionConnectionPlan<TCandidate> {
  const { principal, anchor } = input;
  if (anchor.scope !== 'USER') return { kind: 'shared' };
  if (principal.kind !== 'user' || anchor.ownerUserId !== principal.userId) return { kind: 'skip' };

  const usable = (candidate: TCandidate | undefined): candidate is TCandidate =>
    candidate !== undefined &&
    candidate.scope === 'USER' &&
    candidate.ownerUserId === principal.userId &&
    candidate.workspaceId === null &&
    unusableBecause(candidate, input.purpose) === null &&
    providerRefusedBy(input.allowlist, candidate.provider) === null &&
    input.serves(candidate);
  const byId = (id: string): TCandidate | undefined =>
    input.candidates.find((candidate) => candidate.id === id);

  const own = byId(anchor.id);
  if (usable(own)) return { kind: 'connection', connection: own };

  const position = input.route.indexOf(anchor.id);
  const next = position === -1 ? input.route : input.route.slice(position + 1);
  for (const id of next) {
    if (id === anchor.id) continue;
    const candidate = byId(id);
    if (usable(candidate)) return { kind: 'connection', connection: candidate };
  }
  if (input.route.length === 0) {
    // No order at all: the person's one connection that can, as the resolver
    // would choose it by policy; two of them would be a guess.
    const able = input.candidates.filter(
      (candidate) => candidate.id !== anchor.id && usable(candidate),
    );
    const [only] = able;
    if (able.length === 1 && only !== undefined) return { kind: 'connection', connection: only };
  }
  return { kind: 'skip' };
}
