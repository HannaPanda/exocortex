import {
  type AiMutationPolicy,
  type AiRunAutonomyReview,
  type AiWriteMode,
  decideMutation,
  grantsAnything,
  MAX_AUTONOMOUS_NEW_PAGES_PER_RUN,
  type MutationScope,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { type AnyToolDefinition, type ExocortexApiClient } from '@exocortex/mcp-tools';

import { type AutonomyReviewer, type ReviewDiversion } from './autonomy-review';
import { type AncestorChain, mutationScopeFor, type RunGrant } from './tool-scope';

/**
 * The one tool with a per-run budget (issue #26).
 *
 * Named here rather than made into a general "budgeted tools" table, because a
 * table with one row is a design decision pretending to be a mechanism. When a
 * second tool needs a budget, that is the moment to build the table.
 */
export const WEB_FETCH_TOOL = 'exo_web_fetch';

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
    correlationId: string;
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

export interface ToolGateInput {
  includeMutating: boolean;
  mutationPolicy: AiMutationPolicy;
  writeMode: AiWriteMode;
  autonomousPageIds?: readonly string[];
  autonomousSubtreeIds?: readonly string[];
  ancestorChain?: AncestorChain;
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
    async check({ tool, argumentsJson, untrustedOrigins, correlationId, client }) {
      const scope = await mutationScopeFor({
        grant,
        tool,
        argumentsJson,
        newPagesLeft: MAX_AUTONOMOUS_NEW_PAGES_PER_RUN - pagesCreated,
        ancestorChain: input.ancestorChain,
      });
      const decision = decideMutation({
        mutatingToolsEnabled: input.includeMutating,
        policy: input.mutationPolicy,
        mutating: tool.mutating,
        untrustedOrigins,
        writeMode: input.writeMode,
        writeClass: tool.writeClass,
        scope,
      });
      if (!decision.allowed) {
        input.logger.warn('Refused a mutating tool call', {
          tool: tool.name,
          correlationId,
          code: decision.code,
          untrustedOrigins,
          scope,
        });
        return { text: decision.message, isError: true, refused: true, failureCode: decision.code };
      }
      // The budget is spent on the call, not on the page: a fetch that failed
      // still cost a round trip and a browser render, and a run allowed to keep
      // retrying a broken address until one succeeds has no budget at all.
      if (tool.name === WEB_FETCH_TOOL) {
        if (webFetches >= input.webFetchesPerRun) {
          input.logger.info('Refused a web fetch over the run budget', {
            correlationId,
            limit: input.webFetchesPerRun,
          });
          return {
            text:
              `Dieser Lauf hat sein Kontingent von ${input.webFetchesPerRun} Webseiten aufgebraucht. ` +
              'Arbeite mit dem, was du schon gelesen hast, und sage, was du sonst noch nachschlagen würdest.',
            isError: true,
            refused: true,
            failureCode: 'budget_exhausted',
          };
        }
        webFetches += 1;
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
