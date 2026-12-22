import {
  type AiWriteMode,
  type ApplicationEvent,
  CALL_APPROVAL_WAIT_MS,
  type CallApprovalOutcome,
  type CallApprovalRunResult,
  type CallApprovalSubject,
  callApprovalSubjectSchema,
  canonicalJson,
  decideMutation,
  QUEUE_NAMES,
  type Settings,
} from '@exocortex/contracts';
import { callApprovalHash, type PrismaClient } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';
import { type JobContext, type QueueRegistry } from '@exocortex/queue';

import { type ExternalToolLoader, type ExternalToolSource } from '../external-mcp-tools';
import { type ToolRunnerFactory } from '../tool-runner';

import { resolveRunPolicy } from './ai-run';
import { resolveRunProfile } from './ai-run/agent-profile';
import { heldRunnerInput } from './ai-run/run-tools';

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
 *
 * Nobody has to wait for it (issue #441): once the outcome is recorded, the
 * end is announced on the bus (`attention.changed`, `call_ended`), and the
 * API carries the chat or the work item on from there, whether the answer
 * that started it still waits or not; a Telegram notice it was pressed under
 * is drawn again with the outcome. A call nobody started within
 * `CALL_APPROVAL_WAIT_MS` is not started any more, and one that ends after it
 * is marked late, so the chat says so.
 */

export interface ApprovedCallDependencies {
  prisma: PrismaClient;
  settings: (workspaceId?: string) => Promise<Settings>;
  toolRunnerFactory: ToolRunnerFactory | null;
  externalTools?: ExternalToolLoader;
  /** Announces the end (issue #441), so the API carries on; absent in tests that do not listen. */
  bus?: { publish: (event: ApplicationEvent) => Promise<void> } | null;
  /** Queues the Telegram notice to be drawn again (issue #441); absent in tests. */
  queues?: Pick<QueueRegistry, 'enqueue'> | null;
  now?: () => Date;
}

type ApprovedCallContext = JobContext<typeof QUEUE_NAMES.approvedCall>;

interface Claimed {
  subject: unknown;
  aiRunId: string | null;
  settledById: string | null;
  settledAt: Date | null;
  workspaceId: string;
}

/**
 * `pending` to `running`, once: the one statement that decides whether this
 * job runs the call. Only within `CALL_APPROVAL_WAIT_MS` of the answer: a
 * call that waited longer approves a moment that has passed.
 */
async function claim(
  prisma: PrismaClient,
  attentionItemId: string,
  now: Date,
): Promise<Claimed | null> {
  const since = new Date(now.getTime() - CALL_APPROVAL_WAIT_MS);
  const rows = await prisma.$queryRaw<Claimed[]>`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || '{"callOutcome":"running"}'::jsonb
     WHERE "id" = ${attentionItemId}
       AND "status" = 'RESOLVED'
       AND "resolution"->>'optionId' = 'execute'
       AND "resolution"->>'callOutcome' = 'pending'
       AND "settledAt" > ${since}
     RETURNING "subject", "aiRunId", "settledById", "settledAt", "workspaceId"`;
  return rows[0] ?? null;
}

/** A call that waited past `CALL_APPROVAL_WAIT_MS`: never to run. Null when it was not waiting. */
async function giveUp(prisma: PrismaClient, attentionItemId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ workspaceId: string }[]>`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || '{"callOutcome":"not_started","callCode":"not_started"}'::jsonb
     WHERE "id" = ${attentionItemId}
       AND "resolution"->>'callOutcome' = 'pending'
     RETURNING "workspaceId"`;
  return rows[0]?.workspaceId ?? null;
}

/**
 * Adds what happened to the resolution, keeping the answer. Only while the
 * call is this job's (`running`): a call the API's sweep already gave up as
 * `lost` keeps that, and what came back so late is only logged.
 */
async function record(
  prisma: PrismaClient,
  attentionItemId: string,
  facts: {
    callOutcome: CallApprovalOutcome;
    callCode: string | null;
    callLate: boolean;
    callResult?: string;
    callResultOrigin?: string | null;
  },
): Promise<boolean> {
  const json = JSON.stringify(
    Object.fromEntries(
      Object.entries(facts).filter(
        ([key, value]) => value !== null && (key !== 'callLate' || value),
      ),
    ),
  );
  const updated = await prisma.$executeRaw`
    UPDATE "attention_item"
       SET "resolution" = "resolution" || ${json}::jsonb
     WHERE "id" = ${attentionItemId}
       AND "resolution"->>'callOutcome' = 'running'`;
  return updated === 1;
}

/**
 * Tells whoever carries on that the call ended (issue #441): the API, which
 * posts the outcome into the chat or the work, and every open view of the
 * card; and the Telegram notice the button was pressed under, drawn again.
 * A failure here loses nothing: the API's sweep finds an ended call that was
 * not carried on.
 */
async function announceEnd(
  dependencies: ApprovedCallDependencies,
  input: {
    attentionItemId: string;
    workspaceId: string;
    channelUpdateRowId: string | undefined;
    correlationId: string;
    logger: Logger;
  },
): Promise<void> {
  const { attentionItemId, correlationId } = input;
  try {
    await dependencies.bus?.publish({
      type: 'attention.changed',
      workspaceId: input.workspaceId,
      correlationId,
      emittedAt: new Date().toISOString(),
      payload: { attentionItemIds: [attentionItemId], action: 'call_ended' },
    });
    if (input.channelUpdateRowId !== undefined) {
      await dependencies.queues?.enqueue(QUEUE_NAMES.channelInbound, {
        correlationId,
        kind: 'approval_notice',
        updateRowId: input.channelUpdateRowId,
        attentionItemId,
      });
    }
  } catch (error) {
    input.logger.warn('Announcing the end of an approved call failed', {
      attentionItemId,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

export function createApprovedCallProcessor(dependencies: ApprovedCallDependencies) {
  const { prisma } = dependencies;
  const now = (): Date => dependencies.now?.() ?? new Date();

  return async ({ payload, logger }: ApprovedCallContext): Promise<CallApprovalRunResult> => {
    const { attentionItemId, correlationId } = payload;
    const announce = (workspaceId: string) =>
      announceEnd(dependencies, {
        attentionItemId,
        workspaceId,
        channelUpdateRowId: payload.channelUpdateRowId,
        correlationId,
        logger,
      });
    const claimed = await claim(prisma, attentionItemId, now());
    if (claimed === null) {
      // Waited too long: never to run, and the chat hears so.
      const workspaceId = await giveUp(prisma, attentionItemId);
      if (workspaceId !== null) {
        logger.info('Approved call not started in time', { attentionItemId, correlationId });
        await announce(workspaceId);
      }
      // Otherwise taken by another job, given up on, or never approved: not this job's.
      return { outcome: 'not_started', code: workspaceId === null ? 'not_claimed' : 'not_started' };
    }
    const finish: Finish = async (outcome, code, result) => {
      const late =
        claimed.settledAt !== null &&
        now().getTime() - claimed.settledAt.getTime() > CALL_APPROVAL_WAIT_MS;
      const recorded = await record(prisma, attentionItemId, {
        callOutcome: outcome,
        callCode: code,
        callLate: late,
        ...(result === undefined
          ? {}
          : { callResult: result.text, callResultOrigin: result.origin }),
      });
      if (!recorded) {
        logger.warn('Approved call came back after it was given up', {
          attentionItemId,
          outcome,
          code,
          correlationId,
        });
        return { outcome: 'lost', code: 'lost' };
      }
      logger.info('Approved call settled', {
        attentionItemId,
        outcome,
        code,
        late,
        correlationId,
      });
      await announce(claimed.workspaceId);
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
  if (run === null) return finish('refused', 'conversation_gone');
  // A chat's call is that chat's; a work item's goes on without the
  // conversation, from its working state (ADR-069, issue #441).
  if (run.workItemId === null && run.conversationId === null) {
    return finish('refused', 'conversation_gone');
  }
  // An eval replay never lays a call before anybody (ADR-074).
  if (run.evalAttemptId !== null) return finish('refused', 'eval_run');
  // The person the run acts for decided, and nobody else (ADR-108). On a
  // work item that is its requester, which the approval was only raised for.
  if (claimed.settledById !== run.createdById) return finish('refused', 'not_the_person');
  if (dependencies.toolRunnerFactory === null) return finish('refused', 'tools_unavailable');

  const settings = await dependencies.settings(run.workspaceId);
  // Everything that holds the run, read again now: the settings, the work
  // item's mode and grant, its agent profile's limits (issue #441).
  const profile = await resolveRunProfile({ prisma, run });
  const policy = await resolveRunPolicy({ prisma, run, settings, profile, evalHold: null });
  const external = await externalStillApproved(dependencies, {
    run,
    subject,
    settings,
    writeMode: policy.writeMode,
  });
  if ('refused' in external) return finish('refused', external.refused);
  const { externalTools } = external;

  const runner = dependencies.toolRunnerFactory({
    ...heldRunnerInput({ prisma, run, settings, policy, externalTools }),
    taskText: '',
    requiredDomains: [],
    // The frozen external tool in the offer from the start, so its name is
    // found however large its server is (issue #429).
    offeredDomains: subject.external === null ? ['core'] : ['core', 'external'],
    carriedExternalTools: subject.external === null ? [] : [subject.tool],
    describeImage: null,
    reviewer: null,
    callApprovals: null,
    callApproved: true,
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
