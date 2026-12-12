import { AsyncLocalStorage } from 'node:async_hooks';

import { type PageScopeRestriction } from '@exocortex/auth';
import {
  parseWorkflowOrigin,
  type UntrustedOrigin,
  WORKFLOW_ORIGIN_HEADER,
  type WorkflowOrigin,
} from '@exocortex/contracts';
import { createCorrelationId } from '@exocortex/logger';

export interface RequestContext {
  correlationId: string;
  userId?: string;
  /**
   * The agent connection this request belongs to, when it named one
   * (ADR-022). A correlation id covers exactly one request, which is what
   * makes it useless for the question people actually ask about an agent:
   * what did it touch all afternoon.
   */
  agentSession?: AgentSessionContext;
  /**
   * The automation rule whose action is making this write, when one is
   * (issue #50, ADR-024). Unlike `agentSession` this *is* read for a decision:
   * it is what stops a rule from triggering itself for ever. So it is accepted
   * only from a service token -- `SessionGuard` clears it for every other
   * credential -- and a caller who forges it can at worst silence an automation
   * on a request they were making anyway.
   */
  automation?: AutomationOriginContext;
  /**
   * The workflow node attempt whose action is making this write, when one is
   * (issue #161). Read for a decision exactly like `automation` -- a
   * workflow never starts from its own change, and the chain depth counts
   * both -- so it is accepted from a service token only, and `SessionGuard`
   * clears it for every other credential.
   */
  workflow?: WorkflowOrigin;
  /**
   * The pages the credential making this request is confined to (issue #83,
   * ADR-044), when it is confined at all.
   *
   * It rides in the request context rather than being passed down, because the
   * alternative is a parameter on every service method that might one day
   * touch a page -- and the one that does not get the parameter is the one
   * that ignores the confinement. `SessionGuard` is the only writer, and
   * `WorkspaceAccessService` the only reader.
   */
  pageScopes?: PageScopeRestriction;
  /**
   * The AI run whose tool loop is making this request (issue #140), read from
   * the signed claim of its service token and from nowhere else. `SessionGuard`
   * is the only writer, and it writes `undefined` for every other credential.
   */
  aiRunId?: string;
  /**
   * The one workspace this request may act in (issue #143), read from the
   * signed claim of a run's service token when its agent profile confines it.
   * `SessionGuard` is the only writer; `WorkspaceAccessService` the reader.
   */
  confinedWorkspaceId?: string;
  /**
   * The foreign origins a run's tool loop says it has read (issue #397),
   * from `FOREIGN_ORIGINS_HEADER` on a service token and from nowhere else.
   * It only ever adds a mark to what the run reports, never a permission.
   */
  foreignOrigins?: readonly UntrustedOrigin[];
}

export interface AutomationOriginContext {
  ruleId: string;
  /** How many automations deep this write already is. */
  depth: number;
}

export interface AgentSessionContext {
  /** The session id as its client knows it. Trusted only within one account. */
  externalId: string;
  /** `clientInfo` from the handshake, verbatim and unverified. */
  clientLabel?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `operation` with a request context available to every nested call. */
export function runWithRequestContext<TResult>(
  context: RequestContext,
  operation: () => TResult,
): TResult {
  return storage.run(context, operation);
}

/**
 * Binds a context to the current async execution. Used from the Fastify
 * `onRequest` hook, which cannot wrap the downstream handler in a callback.
 */
export function enterRequestContext(context: RequestContext): void {
  storage.enterWith(context);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * Correlation id of the current request, or a fresh one when called outside a
 * request (background jobs, bootstrap).
 */
export function currentCorrelationId(): string {
  return storage.getStore()?.correlationId ?? createCorrelationId();
}

export function setRequestUser(userId: string): void {
  const context = storage.getStore();
  if (context !== undefined) context.userId = userId;
}

/** The agent session of the current request, or `undefined` outside one. */
export function currentAgentSession(): AgentSessionContext | undefined {
  return storage.getStore()?.agentSession;
}

/** The automation whose action is writing, or `undefined` when none is. */
export function currentAutomation(): AutomationOriginContext | undefined {
  return storage.getStore()?.automation;
}

/**
 * Forgets the automation and workflow origin of the current request.
 *
 * Called by `SessionGuard` whenever the credential is not a service token. The
 * header is read before authentication runs -- that is where the request
 * context is built -- so the confirmation has to happen afterwards, and
 * forgetting is how it is confirmed.
 */
export function clearAutomationOrigin(): void {
  const context = storage.getStore();
  if (context === undefined) return;
  context.automation = undefined;
  context.workflow = undefined;
}

/** The workflow node attempt whose action is writing, or `undefined` when none is. */
export function currentWorkflowOrigin(): WorkflowOrigin | undefined {
  return storage.getStore()?.workflow;
}

/**
 * Records the page confinement of the credential that just authenticated.
 *
 * Called by `SessionGuard` for every request, with `null` for the credentials
 * that carry their owner's full authority. Passing `null` explicitly rather
 * than leaving the field alone is the point: a context object is reused within
 * one request, and a confinement that survived into the next one would be a
 * confusion in the direction of *more* access on a later request.
 */
export function setPageScopeRestriction(restriction: PageScopeRestriction | null): void {
  const context = storage.getStore();
  if (context !== undefined) context.pageScopes = restriction ?? undefined;
}

/** Records the run a service token was minted for, or forgets it (issue #140). */
export function setRequestAiRun(runId: string | undefined): void {
  const context = storage.getStore();
  if (context !== undefined) context.aiRunId = runId;
}

/** Records the workspace a run's token confines it to, or forgets it (issue #143). */
export function setConfinedWorkspace(workspaceId: string | undefined): void {
  const context = storage.getStore();
  if (context !== undefined) context.confinedWorkspaceId = workspaceId;
}

/** The workspace the current request is confined to, or null when it is not. */
export function currentConfinedWorkspace(): string | null {
  return storage.getStore()?.confinedWorkspaceId ?? null;
}

/**
 * A `workspaceMember` filter that keeps a confined run inside its workspace
 * (issue #143): empty for everybody else. For the listings that read
 * memberships across workspaces directly, because they never ask
 * `WorkspaceAccessService` about one workspace at a time.
 */
export function confinedMembershipWhere(): { workspaceId?: string } {
  const workspaceId = currentConfinedWorkspace();
  return workspaceId === null ? {} : { workspaceId };
}

/** Records what foreign text the requesting run has read (issue #397), or forgets it. */
export function setRequestForeignOrigins(origins: readonly UntrustedOrigin[]): void {
  const context = storage.getStore();
  if (context !== undefined) context.foreignOrigins = origins.length === 0 ? undefined : origins;
}

/** The foreign origins the requesting run has read; empty for every other request. */
export function currentForeignOrigins(): readonly UntrustedOrigin[] {
  return storage.getStore()?.foreignOrigins ?? [];
}

/** The AI run making the current request, or `undefined` when none is. */
export function currentAiRunId(): string | undefined {
  return storage.getStore()?.aiRunId;
}

/** The confinement of the current request's credential, or null outside one. */
export function currentPageScopeRestriction(): PageScopeRestriction | null {
  return storage.getStore()?.pageScopes ?? null;
}

export const CORRELATION_HEADER = 'x-correlation-id';

/**
 * Provenance headers (ADR-022), mirrored from `@exocortex/mcp-tools`.
 *
 * Written out rather than imported: `apps/api` may not depend on the tool
 * catalogue -- the dependency runs the other way, since the catalogue reaches
 * the domain only through this API.
 */
export const AGENT_SESSION_HEADER = 'x-exocortex-agent-session';
export const AGENT_CLIENT_HEADER = 'x-exocortex-agent-client';

/**
 * Automation origin (issue #50, ADR-024), written as `<ruleId>:<depth>`.
 *
 * Mirrored from `@exocortex/contracts` for the same reason as the two above:
 * the value travels as a header so no tool and no service has to know it
 * exists.
 */
export const AUTOMATION_ORIGIN_HEADER_NAME = 'x-exocortex-automation';

function headerValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.length > 0 ? first : undefined;
}

/**
 * Reads the provenance headers off a request.
 *
 * Both are attacker-controlled strings, so both are bounded here and neither
 * is ever used to grant anything: the session id groups rows inside the
 * caller's own account, and the label is only ever shown to a person. Where a
 * decision reads them (an approval or a workflow publish that only a person
 * may make), naming a session can only cost the caller, never gain it.
 */
export function readAgentSessionHeaders(
  headers: Record<string, string | string[] | undefined>,
): AgentSessionContext | undefined {
  const externalId = headerValue(headers[AGENT_SESSION_HEADER]);
  if (externalId === undefined || externalId.length > 100) return undefined;
  const clientLabel = headerValue(headers[AGENT_CLIENT_HEADER])?.slice(0, 200);
  return { externalId, clientLabel };
}

/**
 * Reads the automation origin header.
 *
 * Bounded and parsed strictly: a rule id that is not an id, or a depth that is
 * not a small number, is treated as no origin at all rather than as an origin
 * with surprising values. The decision this feeds -- whether a chain has gone
 * on long enough -- is one where "unparseable" and "zero" must not be the same
 * answer, so an unparseable depth means the header is ignored entirely and the
 * write counts as a fresh one.
 */
/** Reads the workflow origin header (issue #161); see `parseWorkflowOrigin`. */
export function readWorkflowOriginHeader(
  headers: Record<string, string | string[] | undefined>,
): WorkflowOrigin | undefined {
  return parseWorkflowOrigin(headerValue(headers[WORKFLOW_ORIGIN_HEADER]));
}

export function readAutomationOriginHeader(
  headers: Record<string, string | string[] | undefined>,
): AutomationOriginContext | undefined {
  const raw = headerValue(headers[AUTOMATION_ORIGIN_HEADER_NAME]);
  if (raw === undefined || raw.length > 120) return undefined;
  const separator = raw.lastIndexOf(':');
  if (separator <= 0) return undefined;
  const ruleId = raw.slice(0, separator);
  const depth = Number(raw.slice(separator + 1));
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(ruleId)) return undefined;
  if (!Number.isInteger(depth) || depth < 0 || depth > 100) return undefined;
  return { ruleId, depth };
}
