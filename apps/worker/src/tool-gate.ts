import {
  type AiMutationPolicy,
  type AiRunAutonomyReview,
  type AiWriteMode,
  decideMutation,
  type ForeignMark,
  grantsAnything,
  MAX_AUTONOMOUS_NEW_PAGES_PER_RUN,
  type MutationRefusalDetail,
  type MutationScope,
  PROPOSE_TOOL_NAME,
  type ToolDomain,
  type UntrustedOrigin,
  untrustedRefusalDetail,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { type AnyToolDefinition, type ExocortexApiClient, findTool } from '@exocortex/mcp-tools';

import { type AutonomyReviewer, type ReviewDiversion } from './autonomy-review';
import { refusalForModel } from './diagnosis';
import {
  type AncestorChain,
  guidedTargetOf,
  type GuidesRuns,
  mutationScopeFor,
  type RunGrant,
} from './tool-scope';

/**
 * The fetch tool, which alone renders a page in a browser and may ask a
 * second one (issue #407): its last unit of budget renders one page only.
 */
export const WEB_FETCH_TOOL = 'exo_web_fetch';

/**
 * How one call of a tool reaches out of this deployment, to an address the
 * run chose.
 */
export interface WebReach {
  /** Requests one call makes, read from its arguments before they are parsed. */
  requests: (args: Record<string, unknown>) => number;
  /**
   * Whether every call reaches out. Such a tool is not offered to a run
   * without budget; one that reaches out only when asked (a clip that fetches
   * its article) stays and is refused when it asks.
   */
  everyCall: boolean;
}

/**
 * Every tool of the built-in AI that makes this deployment request an address
 * the run chose, and what one call costs of the run's web budget (issues #26
 * and #425, ADR-033).
 *
 * One budget for all of them, `ai.webResearchMaxFetchesPerRun`, and zero
 * while `ai.webResearchEnabled` is off: reading a title, importing a picture
 * or reading a page is the same thing from the outside, a request this host
 * makes to a place the run named. `tool-runner.test.ts` holds this table
 * against every tool on the surface whose answer is fenced as web content, so
 * a new one cannot be added without saying what it costs.
 */
export const WEB_REACH_TOOLS: Readonly<Record<string, WebReach>> = {
  [WEB_FETCH_TOOL]: { requests: () => 1, everyCall: true },
  exo_link_title: { requests: () => 1, everyCall: true },
  exo_attachment_upload_url: { requests: () => 1, everyCall: true },
  exo_page_cover_from_url: { requests: () => 1, everyCall: true },
  // One request per address, side by side (issue #212).
  exo_attachment_embed_urls: {
    requests: (args) => (Array.isArray(args.images) ? Math.max(1, args.images.length) : 1),
    everyCall: true,
  },
  // A clip reads its article only when asked to (ADR-037).
  exo_clip: { requests: (args) => (args.fetchPage === true ? 1 : 0), everyCall: false },
};

/** Whether a run without web budget is offered this tool at all. */
export function offeredWithoutWebBudget(toolName: string): boolean {
  return WEB_REACH_TOOLS[toolName]?.everyCall !== true;
}

/**
 * Browser renders a web fetch reported (issue #407): `auto` asks the stealth
 * browser after a bot check, and that second render counts like a fetch of its
 * own. Read from the answer, because only the API knows whether it happened.
 */
function webFetchAttempts(data: unknown): number {
  if (typeof data !== 'object' || data === null || !('attempts' in data)) return 0;
  return typeof data.attempts === 'number' ? data.attempts : 0;
}

/** A call the gate refused, as the loop hands it back to the model. */
export interface GateRefusal {
  text: string;
  isError: true;
  refused: true;
  failureCode: string;
  /** Why, as facts the timeline keeps (issue #428); only for a refusal after foreign text. */
  refusal?: MutationRefusalDetail;
}

/**
 * Who a run is and what it may reach, as far as a refusal after foreign text
 * names its ways out (issue #428).
 */
export interface RefusalContext {
  /** The run belongs to a person's own chat, not to a work item. */
  chatRun: boolean;
  /** The domains the run's profile allows, null for all. */
  allowedDomains: readonly ToolDomain[] | null;
  /**
   * Whether the loop can freeze this call for an approval (issue #427);
   * absent when the run may lay no call before anybody.
   */
  callPresentable?: ((toolName: string, argumentsJson: string) => boolean) | undefined;
}

/** Whether a run may call the proposal tool at all: its profile has to allow the domain. */
export function proposalsReachable(allowedDomains: readonly ToolDomain[] | null): boolean {
  const tool = findTool(PROPOSE_TOOL_NAME);
  if (tool === null || !tool.surfaces.includes('ai')) return false;
  return allowedDomains === null || allowedDomains.includes(tool.domain);
}

/**
 * The refusal of a call after foreign text, as the model reads it and as the
 * timeline keeps it (issue #428): which text marked the run, and only the
 * ways out that exist for this call.
 */
export function untrustedRefusal(input: {
  toolName: string;
  untrustedOrigins: readonly UntrustedOrigin[];
  foreignMarks: readonly ForeignMark[];
  context: RefusalContext;
  /** The refused call itself, which the loop may freeze for an approval (issue #427). */
  call?: { number: number; argumentsJson: string };
}): { text: string; refusal: MutationRefusalDetail } {
  const presentable =
    input.call !== undefined &&
    input.context.callPresentable !== undefined &&
    input.context.callPresentable(input.toolName, input.call.argumentsJson);
  const refusal = untrustedRefusalDetail({
    toolName: input.toolName,
    untrustedOrigins: input.untrustedOrigins,
    marks: input.foreignMarks,
    proposalsReachable: proposalsReachable(input.context.allowedDomains),
    chat: input.context.chatRun,
    callPresentable: presentable,
    ...(input.call === undefined ? {} : { call: input.call.number }),
  });
  return { text: refusalForModel(refusal), refusal };
}

/** A granted write the second reviewer did not let through (issue #397). */
export type GateDiversion = ReviewDiversion;

/** What the gate let through, and what it needs to hear once the call is done. */
export interface GatePass {
  scope: MutationScope | undefined;
  /** The second reviewer's verdict, when one was asked and said yes. */
  review?: AiRunAutonomyReview;
  /**
   * A web fetch that holds the run's last unit of budget (issue #407): it may
   * render one page and no second one, so `auto` is read as `standard`.
   */
  webFetchSingleAttempt?: true;
}

export interface ToolGate {
  /**
   * Whether this call may run, decided before its arguments are parsed: by
   * the tool, the workspace's switch for writing tools, what the run has
   * read, its write mode, and for a scoped run (issues #208 and #397) the
   * page the call names, compared with the grant and the tree.
   */
  check(input: {
    tool: AnyToolDefinition;
    argumentsJson: string;
    untrustedOrigins: readonly UntrustedOrigin[];
    /** Where that foreign text came from (issue #428), named when a write is refused. */
    foreignMarks: readonly ForeignMark[];
    correlationId: string;
    /** The call's number in the run, which a refusal points at (issue #427). */
    callNumber?: number;
    /** The run's own client, for the proposal a doubted write becomes. */
    client: () => ExocortexApiClient;
  }): Promise<GateRefusal | GateDiversion | GatePass>;
  /**
   * Books a finished call: a page created in a granted subtree counts against
   * the run, and so does the second browser a web fetch asked (issue #407),
   * read from the answer's `attempts`.
   */
  settle(pass: GatePass, isError: boolean, data?: unknown): void;
}

export interface ToolGateInput extends Partial<RefusalContext> {
  includeMutating: boolean;
  mutationPolicy: AiMutationPolicy;
  writeMode: AiWriteMode;
  autonomousPageIds?: readonly string[];
  autonomousSubtreeIds?: readonly string[];
  ancestorChain?: AncestorChain;
  /**
   * Whether a page acts on later runs (issues #425 and #431): asked of a
   * granted write's target, and in the direct mode of every page a call of
   * `GUIDED_PAGE_TOOLS` names.
   */
  guidesRuns?: GuidesRuns;
  /**
   * Whether a page or any page under it acts on later runs (issue #431),
   * asked of a call that takes a subtree along. Absent: the page alone.
   */
  subtreeGuidesRuns?: GuidesRuns;
  webFetchesPerRun: number;
  /**
   * The second reviewer of a granted write after foreign text (issue #397);
   * null or absent when `ai.autonomyReview` is `off` or the run holds no grant.
   */
  reviewer?: AutonomyReviewer | null;
  logger: Logger;
}

/**
 * The trust boundary of one run's tool loop (ADR-030), with the grant it
 * holds (ADR-118, ADR-121) and the web-fetch budget (issue #26): everything
 * that decides whether a call runs at all, apart from the run's profile,
 * which `usableTool` asks first.
 */
export function createToolGate(input: ToolGateInput): ToolGate {
  const grant: RunGrant | undefined =
    input.writeMode === 'propose'
      ? { pageIds: input.autonomousPageIds ?? [], subtreeIds: input.autonomousSubtreeIds ?? [] }
      : undefined;
  // Pages this run created in its subtrees (issue #397). The API keeps the
  // count that decides; this one lets the loop say so before the request.
  let pagesCreated = 0;
  let webFetches = 0;

  return {
    async check(call) {
      const { tool, argumentsJson, untrustedOrigins, foreignMarks, correlationId, client } = call;
      const scope = await mutationScopeFor({
        grant,
        tool,
        argumentsJson,
        newPagesLeft: MAX_AUTONOMOUS_NEW_PAGES_PER_RUN - pagesCreated,
        ancestorChain: input.ancestorChain,
        guidesRuns: input.guidesRuns,
      });
      // The direct mode (issue #431); the other modes refuse a content write
      // anyway, and a grant asks through the scope above.
      const targetGuidesRuns =
        input.writeMode === 'direct'
          ? await guidedTargetOf({
              tool,
              argumentsJson,
              guidesRuns: input.guidesRuns,
              subtreeGuidesRuns: input.subtreeGuidesRuns,
            })
          : undefined;
      const decision = decideMutation({
        mutatingToolsEnabled: input.includeMutating,
        policy: input.mutationPolicy,
        mutating: tool.mutating,
        untrustedOrigins,
        writeMode: input.writeMode,
        writeClass: tool.writeClass,
        scope,
        targetGuidesRuns,
      });
      if (!decision.allowed) {
        input.logger.warn('Refused a mutating tool call', {
          tool: tool.name,
          correlationId,
          code: decision.code,
          untrustedOrigins,
          scope,
        });
        if (decision.code === 'untrusted_context') {
          const explained = untrustedRefusal({
            toolName: tool.name,
            untrustedOrigins,
            foreignMarks,
            context: {
              chatRun: input.chatRun ?? false,
              allowedDomains: input.allowedDomains ?? null,
              callPresentable: input.callPresentable,
            },
            ...(call.callNumber === undefined
              ? {}
              : { call: { number: call.callNumber, argumentsJson } }),
          });
          return { ...explained, isError: true, refused: true, failureCode: decision.code };
        }
        return { text: decision.message, isError: true, refused: true, failureCode: decision.code };
      }
      // The budget is spent on the call, not on the page: a fetch that failed
      // still cost a round trip and a browser render, and a run allowed to keep
      // retrying a broken address until one succeeds has no budget at all.
      const reach = WEB_REACH_TOOLS[tool.name];
      const requests = reach === undefined ? 0 : reach.requests(argumentsOf(argumentsJson));
      if (requests > 0) {
        if (webFetches + requests > input.webFetchesPerRun) {
          input.logger.info('Refused a call to the web over the run budget', {
            tool: tool.name,
            correlationId,
            limit: input.webFetchesPerRun,
            requests,
          });
          return {
            text: overBudgetText(input.webFetchesPerRun, webFetches, requests),
            isError: true,
            refused: true,
            failureCode: 'budget_exhausted',
          };
        }
        webFetches += requests;
      }
      const single: Pick<GatePass, 'webFetchSingleAttempt'> =
        tool.name === WEB_FETCH_TOOL && webFetches >= input.webFetchesPerRun
          ? { webFetchSingleAttempt: true }
          : {};
      if (input.reviewer && needsReview(tool, scope, untrustedOrigins)) {
        const outcome = await input.reviewer.review({
          toolName: tool.name,
          args: argumentsOf(argumentsJson),
          untrustedOrigins,
          client: client(),
          correlationId,
        });
        if (!outcome.proceed) return outcome.diversion;
        return { scope, review: outcome.review, ...single };
      }
      return { scope, ...single };
    },
    settle(pass, isError, data) {
      if (pass.scope?.creates === true && !isError) pagesCreated += 1;
      if (webFetchAttempts(data) === 2) webFetches += 1;
    },
  };
}

/**
 * Whether a call that passed is a granted write after foreign text: the one
 * write foreign text does not close (ADR-118), and so the one the second
 * reviewer looks at (issue #397). A report, a proposal or a question is not.
 */
export function needsReview(
  tool: AnyToolDefinition,
  scope: MutationScope | undefined,
  untrustedOrigins: readonly UntrustedOrigin[],
): boolean {
  return (
    tool.mutating &&
    (tool.writeClass ?? 'content') === 'content' &&
    scope !== undefined &&
    scope.toolEligible &&
    grantsAnything(scope) &&
    untrustedOrigins.length > 0
  );
}

/**
 * Why a call to the web was refused, in the words the model reads. A run
 * without any budget is one whose workspace has web research switched off
 * (or its count set to zero); that is said, so the model does not wait for
 * a budget that never comes.
 */
function overBudgetText(limit: number, spent: number, requests: number): string {
  if (limit === 0) {
    return (
      'Dieser Lauf hat kein Kontingent für Abrufe im Netz: die Web-Recherche ist in diesem ' +
      'Arbeitsbereich ausgeschaltet oder ihr Kontingent steht auf null. Arbeite ohne die ' +
      'Adresse weiter und sage, was du nachschlagen oder holen würdest.'
    );
  }
  if (spent >= limit) {
    return (
      `Dieser Lauf hat sein Kontingent von ${String(limit)} Abrufen im Netz aufgebraucht. ` +
      'Arbeite mit dem, was du schon gelesen hast, und sage, was du sonst noch nachschlagen würdest.'
    );
  }
  return (
    `Dieser Aufruf bräuchte ${String(requests)} Abrufe im Netz, vom Kontingent des Laufs ` +
    `(${String(limit)}) sind noch ${String(limit - spent)} übrig. Nimm weniger Adressen auf einmal.`
  );
}

function argumentsOf(argumentsJson: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The last fetch of a run's budget renders one page (issue #407): `auto`,
 * which could ask a second browser after a bot check, becomes `standard`.
 * An explicit `stealth` stays, because that is still one render.
 */
export function withinFetchBudget(pass: GatePass, args: unknown): unknown {
  if (pass.webFetchSingleAttempt !== true) return args;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return args;
  const mode = 'mode' in args ? args.mode : undefined;
  return mode === undefined || mode === 'auto' ? { ...args, mode: 'standard' } : args;
}
