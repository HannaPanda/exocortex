import {
  type AiRunTimeouts,
  type AiWriteMode,
  callApprovalRaiseResponseSchema,
  type Settings,
} from '@exocortex/contracts';
import { type AiMessage } from '@exocortex/contracts';
import {
  type AiRun,
  loadAncestorChain,
  pageGuidesRuns,
  type PrismaClient,
  subtreeGuidesRuns,
} from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { toolOfferNote } from '@exocortex/mcp-tools';

import { replyLanguageMessage } from '../../answer-rules';
import { type AutonomyReviewer, createAutonomyReviewer } from '../../autonomy-review';
import { createCallApprovals } from '../../call-approvals';
import { type CodeExecution, createCodeExecution } from '../../code-execution';
import { type ExternalToolLoader, type ExternalToolSource } from '../../external-mcp-tools';
import { externalOfferNote } from '../../external-offer';
import { type ToolImageDescriber } from '../../tool-images';
import { routeToolDomains, type ToolRoutingOutcome } from '../../tool-routing';
import { type ToolRunner, type ToolRunnerFactoryInput } from '../../tool-runner';
import { type AiRunDependencies } from '../ai-run';

import { profileToolDomains, type RunProfile } from './agent-profile';
import { type CarriedToolUse, carriedToolUse } from './carried-domains';
import { type RunNote } from './context-record';
import { type EvalHold, evalToolDomains } from './eval-hold';
import { taskTextFor } from './preparation';
import { pageRoutingSignals } from './routing-signals';
import { type RunTimeline } from './timeline';

/** What holds one run: its mode, its role, its limits (issues #141 and #143). */
export interface RunPolicy {
  profile: RunProfile | null;
  /** The eval attempt's case, when the run is one (issue #146). */
  evalHold: EvalHold | null;
  writeMode: AiWriteMode;
  /** The pages a person granted this run to write by itself (issue #208); empty when none. */
  autonomousPageIds: string[];
  /** The subtrees a person granted it with everything under them (issue #397); empty when none. */
  autonomousSubtreeIds: string[];
  /** System messages before the conversation: the role, then the mode. */
  notes: RunNote[];
  timeouts: AiRunTimeouts;
  budgetMicroUsd: number;
  maxToolIterations: number;
}

/**
 * The external tools a run may be offered (issue #196). A database or
 * settings failure here costs the run its external tools, never the run.
 */
async function loadExternalTools(
  loader: ExternalToolLoader | undefined,
  run: AiRun,
  policy: RunPolicy,
  logger: Logger,
): Promise<ExternalToolSource | null> {
  // An eval replay never reaches outside the deployment (issue #146): a
  // foreign server is neither replayable nor harmless.
  if (loader === undefined || policy.evalHold !== null) return null;
  try {
    return await loader({ workspaceId: run.workspaceId, userId: run.createdById });
  } catch (error) {
    logger.warn('Running without external MCP tools: they could not be loaded', {
      runId: run.id,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** The prompt note naming what the run's tool offer leaves out; none without tools. */
function toolOfferNotes(runner: ToolRunner | null): RunNote[] {
  if (runner === null) return [];
  const offer = runner.toolContext();
  const content = [
    toolOfferNote({ offered: offer.domains, closed: offer.closedDomains }),
    externalOfferNote(offer.closedExternal),
  ]
    .filter((part) => part !== null)
    .join('\n\n');
  return content === '' ? [] : [{ key: 'tool_offer', message: { role: 'system', content } }];
}

interface RunToolsInput {
  dependencies: AiRunDependencies;
  run: AiRun;
  settings: Settings;
  rest: AiMessage[];
  policy: RunPolicy;
  apiKey: string;
  correlationId: string;
  logger: Logger;
}

/**
 * Which tool domains the run starts with (issues #121 and #206, ADR-089).
 *
 * Jev decides when `ai.semanticToolRouting` is on, the keywords when it is
 * off or Jev cannot answer in time. Either way three facts the words cannot
 * say are added: a database view is open, the run is proposing, or the
 * conversation's last runs already reached for a domain; and a page carrying
 * a picture or a PDF needs the attachment tools before anybody names them.
 */
async function routeRunTools(
  input: RunToolsInput,
  carriedUse: CarriedToolUse,
): Promise<ToolRoutingOutcome> {
  const { dependencies, run } = input;
  const carried = carriedUse.domains;
  return routeToolDomains({
    enabled: input.settings['ai.semanticToolRouting'],
    text: taskTextFor(input.rest),
    required: [
      ...carried,
      ...(run.databaseViewId === null ? [] : (['databases'] as const)),
      // A proposing run needs the proposal tools whatever its words say.
      ...(input.policy.writeMode === 'propose' ? (['changesets'] as const) : []),
    ],
    carried,
    signals: await pageRoutingSignals(dependencies.prisma, run),
    decisions: dependencies.decisionsFor?.(input.apiKey) ?? null,
    correlationId: input.correlationId,
    logger: input.logger,
  });
}

/**
 * What holds a run's tool loop whatever it is offered: who it acts for, the
 * switches, the mode, the grant, the profile's limits and confinement, the
 * external tools. Shared with an approved call (issue #427), which is run
 * under the same rules as the run that was refused it, read again now.
 */
export function heldRunnerInput(input: {
  prisma: PrismaClient;
  run: AiRun;
  settings: Settings;
  policy: Pick<
    RunPolicy,
    'profile' | 'evalHold' | 'writeMode' | 'autonomousPageIds' | 'autonomousSubtreeIds' | 'timeouts'
  >;
  externalTools: ExternalToolSource | null;
}): Omit<
  ToolRunnerFactoryInput,
  | 'taskText'
  | 'requiredDomains'
  | 'offeredDomains'
  | 'describeImage'
  | 'reviewer'
  | 'callApprovals'
  | 'codeExecution'
> {
  const { run, settings, policy, prisma } = input;
  const proposing = policy.writeMode === 'propose';
  return {
    userId: run.createdById,
    includeMutating: settings['ai.mutatingToolsEnabled'],
    mutationPolicy: settings['ai.untrustedContentPolicy'],
    writeMode: policy.writeMode,
    autonomousPageIds: policy.autonomousPageIds,
    autonomousSubtreeIds: policy.autonomousSubtreeIds,
    // Where a page stands in the tree, asked at each call (issue #397): a
    // subtree grant is never a stored list of the pages under it.
    ancestorChain: (documentId) => loadAncestorChain(prisma, documentId),
    guidesRuns: (documentId) => pageGuidesRuns(prisma, documentId),
    subtreeGuidesRuns: (documentId) => subtreeGuidesRuns(prisma, documentId),
    // Zero when web research is off, which is also how the fetch tool
    // disappears from the catalogue instead of refusing every call.
    webFetchesPerRun: settings['ai.webResearchEnabled']
      ? settings['ai.webResearchMaxFetchesPerRun']
      : 0,
    // The agent profile's domains are a limit, not an offer (issue #143),
    // and an eval case can narrow them further (issue #146).
    allowedDomains: evalToolDomains(
      profileToolDomains(policy.profile, { onWorkItem: run.workItemId !== null, proposing }),
      policy.evalHold,
      proposing ? ['changesets'] : [],
    ),
    // An eval attempt is always held to its workspace, and in the fixture
    // mode to its sandbox (issue #146).
    confinedWorkspaceId:
      policy.profile?.snapshot.confineToWorkspace === true || policy.evalHold !== null
        ? run.workspaceId
        : null,
    confinedPageRootId: policy.evalHold?.pageRootId ?? null,
    externalTools: input.externalTools,
    toolCallTimeoutMs: policy.timeouts.toolCallTimeoutMs,
    // One run, one session (ADR-022): the unit somebody would want back is
    // "what the assistant did while answering that question".
    agentSession: { externalId: `ai-run-${run.id}`, label: 'eXocortex KI' },
    runId: run.id,
    // A new conversation is a way out of a refusal only in a person's own
    // chat; a work item hands its text to every run it starts (issue #428).
    chatRun: run.workItemId === null && run.conversationId !== null,
  };
}

/**
 * Who a refused call of this run is laid before (issue #427, #441), or null.
 * In a person's own chat, the person chatting. On a work item, its requester,
 * and only when that is the person the run acts for: the call runs in that
 * person's name, so nobody decides about somebody else's. An eval replay has
 * nobody to ask.
 */
async function callApprovalTarget(input: RunToolsInput): Promise<'chat' | 'work_item' | null> {
  const { run, policy, dependencies } = input;
  if (policy.evalHold !== null || run.evalAttemptId !== null) return null;
  if (run.workItemId === null) return run.conversationId === null ? null : 'chat';
  if (dependencies.callApprovalClientFor == null) return null;
  const work = await dependencies.prisma.workItem.findUnique({
    where: { id: run.workItemId },
    select: { requesterKind: true, requesterId: true, closedAt: true },
  });
  const decides =
    work !== null &&
    work.closedAt === null &&
    work.requesterKind !== 'AGENT' &&
    work.requesterId === run.createdById;
  return decides ? 'work_item' : null;
}

/** The tool loop of one run, told what it may offer and what it may call. */
function createRunToolRunner(
  input: RunToolsInput & {
    externalTools: ExternalToolSource | null;
    describeImage: ToolImageDescriber | null;
    routing: ToolRoutingOutcome;
    carriedExternalTools: readonly string[];
    callTarget: 'chat' | 'work_item' | null;
  },
): ToolRunner {
  const { run } = input;
  const raiseFor = input.dependencies.callApprovalClientFor;
  return input.dependencies.toolRunnerFactory!({
    ...heldRunnerInput({ ...input, prisma: input.dependencies.prisma }),
    // Which part of the catalogue this run hears about (issues #121 and
    // #206): chosen before the runner exists, by `routeRunTools`.
    taskText: taskTextFor(input.rest),
    requiredDomains: [],
    offeredDomains: input.routing.domains,
    // The external tools the conversation called, not its whole server
    // (issue #429, ADR-124).
    carriedExternalTools: input.carriedExternalTools,
    describeImage: input.describeImage,
    reviewer: runReviewer(input),
    codeExecution: runCodeExecution(input),
    callApprovals:
      input.callTarget === null
        ? null
        : createCallApprovals({
            prisma: input.dependencies.prisma,
            bus: input.dependencies.bus,
            run,
            externalTools: input.externalTools,
            logger: input.logger,
            workItemRaiser:
              input.callTarget === 'work_item' && raiseFor != null
                ? (request) =>
                    raiseFor(run.createdById, run.id).request({
                      method: 'POST',
                      path: `/api/ai/runs/${encodeURIComponent(run.id)}/call-approvals`,
                      body: request,
                      responseSchema: callApprovalRaiseResponseSchema,
                    })
                : null,
          }),
  });
}

/**
 * The second reviewer of this run's granted writes after foreign text (issue
 * #397, ADR-121); none when `ai.autonomyReview` is `off`. It reads the task as
 * the run's own messages carry it, and asks with the key that pays for the run.
 */
function runReviewer(input: RunToolsInput): AutonomyReviewer | null {
  const mode = input.settings['ai.autonomyReview'];
  if (mode === 'off') return null;
  return createAutonomyReviewer({
    mode,
    decisions: input.dependencies.decisionsFor?.(input.apiKey) ?? null,
    task: taskTextFor(input.rest),
    workspaceId: input.run.workspaceId,
    workItemId: input.run.workItemId,
    logger: input.logger,
  });
}

/** This run's Python (issue #209, ADR-144); none while it is switched off or no broker is known. */
function runCodeExecution(input: RunToolsInput): CodeExecution | null {
  const { settings, dependencies, logger } = input;
  if (!settings['ai.codeExecutionEnabled'] || dependencies.sandboxSocket === undefined) return null;
  return createCodeExecution({
    socketPath: dependencies.sandboxSocket,
    maxExecutions: settings['ai.codeMaxExecutionsPerRun'],
    logger,
  });
}

/**
 * The reply language rule, last of the notes and so right before the
 * conversation (issue #215): above the tool offer it lost to everything
 * German around it. Only a chat has a person whose language counts; a
 * one-shot run carries its own instructions.
 */
async function replyLanguageNotes(input: RunToolsInput): Promise<RunNote[]> {
  if (input.run.conversationId === null) return [];
  const message = await replyLanguageMessage({
    prisma: input.dependencies.prisma,
    userId: input.run.createdById,
    conversation: input.rest,
  });
  return [{ key: 'reply_language', message }];
}

/**
 * Everything about a run's tools before its first turn: who chose them
 * (recorded first on the timeline), the loop that offers them, and the notes
 * the prompt carries, the tool offer's among them (issue #206) and the reply
 * language last. No tool notes beyond the policy's when the run has no tools.
 */
export async function prepareRunTools(
  input: RunToolsInput & {
    enabled: boolean;
    timeline: RunTimeline;
    describeImage: ToolImageDescriber | null;
  },
): Promise<{ runner: ToolRunner | null; notes: RunNote[] }> {
  if (!input.enabled || input.dependencies.toolRunnerFactory === null) {
    return { runner: null, notes: [...input.policy.notes, ...(await replyLanguageNotes(input))] };
  }
  const carried = await carriedToolUse(input.dependencies.prisma, input.run);
  const routing = await routeRunTools(input, carried);
  input.timeline.record(
    { kind: 'tool_routing', data: routing.event },
    routing.durationMs === null ? {} : { durationMs: routing.durationMs },
  );
  const runner = createRunToolRunner({
    ...input,
    externalTools: await loadExternalTools(
      input.dependencies.externalTools,
      input.run,
      input.policy,
      input.logger,
    ),
    routing,
    carriedExternalTools: carried.externalTools,
    callTarget: await callApprovalTarget(input),
  });
  // What the run was not offered, by name: told in the prompt, because the
  // toolbox's own description did not make the default model look before it
  // said something was missing.
  return {
    runner,
    notes: [...input.policy.notes, ...toolOfferNotes(runner), ...(await replyLanguageNotes(input))],
  };
}
