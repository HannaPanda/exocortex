import {
  type AiWriteMode,
  type CallApprovalSubject,
  callApprovalSubjectSchema,
  type CallApprovalOutcome,
  type CallApprovalRunResult,
  canonicalJson,
  decideMutation,
  deriveAiRunTimeouts,
  type QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type JobContext } from '@exocortex/queue';

import { callApprovalHash } from '../call-approvals';
import { type ExternalToolLoader, type ExternalToolSource } from '../external-mcp-tools';
import { type ToolRunnerFactory } from '../tool-runner';

import { heldRunnerInput } from './ai-run/run-tools';
import { resolveRunWriteMode } from './ai-run/write-mode';

/**
 * Runs a call the person approved (issue #427, ADR-141).
 *
 * The answer settled the attention item and marked the call `pending` in one
 * statement; this claims it from there with one conditional update, so of
 * two jobs, a retry and a sweep at most one ever runs it, and a call the API
 * gave up waiting for (`not_started`) is never run at all.
 *
 * What runs is the frozen call and nothing else: the tool and the canonical
 * arguments on the item, checked against their hash. It runs through a fresh
 * tool loop built the way the refused run's was, for the person the run acts
 * for, with the run's id in its token: every check the loop and the API make
 * is made again, against the settings, the write mode, the profile and the
 * approvals as they are now. The one thing the fresh loop does not carry is
 * the foreign text the refused run had read, and that is the lock the
 * person's decision replaces. An external tool must still be approved for
 * the fingerprint it had when the call was laid before the person.
 *
 * Only facts are logged: the tool, the outcome, the code. The answer goes onto
 * the item's resolution, as the loop hands it to a model (fenced when it is
 * foreign), for the chat's next run to read.
 */

export interface ApprovedCallDependencies {
  prisma: PrismaClient;
  settings: (workspaceId?: string) => Promise<Settings>;
  toolRunnerFactory: ToolRunnerFactory | null;
  externalTools?: ExternalToolLoader;
}

type ApprovedCallContext = JobContext<typeof QUEUE_NAMES.approvedCall>;

interface Claimed {
  subject: unknown;
  aiRunId: string | null;
  settledById: string | null;
}

/** `pending` to `running`, once: the one statement that decides whether this job runs the call. */
async function claim(prisma: PrismaClient, attentionItemId: string): Promise<Claimed | null> {
  const rows = await prisma.$queryRaw<Claimed[]>`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || '{"callOutcome":"running"}'::jsonb
     WHERE "id" = ${attentionItemId}
       AND "status" = 'RESOLVED'
       AND "resolution"->>'optionId' = 'execute'
       AND "resolution"->>'callOutcome' = 'pending'
     RETURNING "subject", "aiRunId", "settledById"`;
  return rows[0] ?? null;
}

/** Adds what happened to the resolution, keeping the answer. */
async function record(
  prisma: PrismaClient,
  attentionItemId: string,
  facts: {
    callOutcome: CallApprovalOutcome;
    callCode: string | null;
    callResult?: string;
    callResultOrigin?: string | null;
  },
): Promise<void> {
  const json = JSON.stringify(
    Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== null)),
  );
  await prisma.$executeRaw`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || ${json}::jsonb
     WHERE "id" = ${attentionItemId}`;
}

export function createApprovedCallProcessor(dependencies: ApprovedCallDependencies) {
  const { prisma } = dependencies;

  return async ({ payload, logger }: ApprovedCallContext): Promise<CallApprovalRunResult> => {
    const { attentionItemId, correlationId } = payload;
    const claimed = await claim(prisma, attentionItemId);
    if (claimed === null) {
      // Taken by another job, given up on, or never approved: not this job's.
      return { outcome: 'not_started', code: 'not_claimed' };
    }
    const finish: Finish = async (outcome, code, result) => {
      await record(prisma, attentionItemId, {
        callOutcome: outcome,
        callCode: code,
        ...(result === undefined
          ? {}
          : { callResult: result.text, callResultOrigin: result.origin }),
      });
      logger.info('Approved call settled', { attentionItemId, outcome, code, correlationId });
      return { outcome, code };
    };

    try {
      return await runClaimed(dependencies, claimed, correlationId, finish);
    } catch (error) {
      // Claimed and then failed on our side: whether it reached the tool is
      // not known, so it is never tried again; the person sees the code.
      logger.warn('An approved call failed before it could be recorded', {
        attentionItemId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return finish('failed', 'internal_error');
    }
  };
}

type Finish = (
  outcome: CallApprovalOutcome,
  code: string | null,
  result?: { text: string; origin: string | null },
) => Promise<CallApprovalRunResult>;

/**
 * The stored call, when only what its hash covers is there: the text must be
 * the canonical form of itself, and tool and text must hash to what was
 * approved. Null for anything else.
 */
function frozenSubject(value: unknown): CallApprovalSubject | null {
  const parsed = callApprovalSubjectSchema.safeParse(value);
  if (!parsed.success) return null;
  const subject = parsed.data;
  let canonical: string | null;
  try {
    canonical = canonicalJson(JSON.parse(subject.arguments) as unknown);
  } catch {
    canonical = null;
  }
  if (canonical !== subject.arguments) return null;
  return callApprovalHash(subject.tool, subject.arguments) === subject.hash ? subject : null;
}

/**
 * An external tool's source for the call, once it is clear the call may go
 * out (ADR-086): still approved, for the fingerprint it had when the person
 * saw the call, and a write the run could be offered now at all, refused
 * with `decideMutation`'s own reason otherwise.
 */
async function externalStillApproved(
  dependencies: ApprovedCallDependencies,
  input: {
    run: { workspaceId: string; createdById: string };
    subject: CallApprovalSubject;
    settings: Settings;
    writeMode: AiWriteMode;
  },
): Promise<{ externalTools: ExternalToolSource | null } | { refused: string }> {
  const { subject, settings, run } = input;
  if (subject.external === null || dependencies.externalTools === undefined) {
    return subject.external === null ? { externalTools: null } : { refused: 'tool_revoked' };
  }
  const externalTools = await dependencies.externalTools({
    workspaceId: run.workspaceId,
    userId: run.createdById,
  });
  const binding = externalTools?.tools.find((tool) => tool.functionName === subject.tool);
  if (binding === undefined) return { refused: 'tool_revoked' };
  if (binding.fingerprint !== subject.external.fingerprint) return { refused: 'tool_changed' };
  const decision = decideMutation({
    mutatingToolsEnabled: settings['ai.mutatingToolsEnabled'],
    policy: settings['ai.untrustedContentPolicy'],
    mutating: true,
    untrustedOrigins: [],
    writeMode: input.writeMode,
  });
  return decision.allowed ? { externalTools } : { refused: decision.code };
}

/** The claimed call: checked, then run through a fresh loop, as frozen. */
async function runClaimed(
  dependencies: ApprovedCallDependencies,
  claimed: Claimed,
  correlationId: string,
  finish: Finish,
): Promise<CallApprovalRunResult> {
  const { prisma } = dependencies;
  const subject = frozenSubject(claimed.subject);
  if (subject === null) return finish('refused', 'call_altered');

  const run =
    claimed.aiRunId === null
      ? null
      : await prisma.aiRun.findUnique({ where: { id: claimed.aiRunId } });
  if (run?.conversationId == null) return finish('refused', 'conversation_gone');
  // The person the run acts for decided, and nobody else (ADR-108).
  if (claimed.settledById !== run.createdById) return finish('refused', 'not_the_person');
  if (dependencies.toolRunnerFactory === null) return finish('refused', 'tools_unavailable');

  const settings = await dependencies.settings(run.workspaceId);
  const writeMode = await resolveRunWriteMode({ prisma, run, settings });
  const external = await externalStillApproved(dependencies, { run, subject, settings, writeMode });
  if ('refused' in external) return finish('refused', external.refused);
  const { externalTools } = external;

  const runner = dependencies.toolRunnerFactory({
    ...heldRunnerInput({
      prisma,
      run,
      settings,
      policy: {
        // A chat's run: no profile, no eval, no grant (ADR-118 is a work item's).
        profile: null,
        evalHold: null,
        writeMode,
        autonomousPageIds: [],
        autonomousSubtreeIds: [],
        timeouts: deriveAiRunTimeouts(settings),
      },
      externalTools,
    }),
    taskText: '',
    requiredDomains: [],
    // The external tools in the offer from the start, so the frozen name is found.
    offeredDomains: subject.external === null ? ['core'] : ['core', 'external'],
    describeImage: null,
    reviewer: null,
    callApprovals: null,
  });
  const outcome = await runner.run({
    name: subject.tool,
    argumentsJson: subject.arguments,
    correlationId,
  });
  const result = { text: outcome.text, origin: outcome.untrustedOrigin ?? null };
  if (outcome.refused) return finish('refused', outcome.failureCode ?? 'refused');
  if (outcome.isError) return finish('failed', outcome.failureCode ?? 'tool_error', result);
  return finish('executed', null, result);
}
