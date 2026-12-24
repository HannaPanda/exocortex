import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * A refused call laid before the person (issue #427, ADR-141).
 *
 * A run of the built-in AI that has read foreign text may not change anything
 * (ADR-030). For a page there is a way through: the run proposes, the person
 * applies (ADR-070). For every other writing tool, an entry on somebody
 * else's MCP server above all, there was none. Now the loop freezes the call
 * it refused, tool and arguments, at the moment it refused it; the run may
 * point at it by its number, and the person sees exactly that call and
 * decides. "Ausführen" runs it once, as frozen, as the person; anything else
 * runs nothing.
 *
 * Only for the foreign-text lock: every other refusal (switched off, a
 * person's tool, a page that guides runs, the profile, the write mode, the
 * web budget) stays final, and each of them is asked again when the call is
 * run. In a person's own chat the approval is that chat's, like its
 * questions (ADR-103, ADR-108); on a work item it is the requester's, and
 * the work waits for it like for any question (ADR-068, issue #441).
 */

/** The tool a run lays a refused call before the person with; `ai` only, domain `core`. */
export const CALL_APPROVAL_TOOL_NAME = 'exo_chat_call_approval';

/**
 * How long an approval of a call may be given. A day, like an approval
 * button in Telegram (ADR-137): long enough to answer the next morning, short
 * enough that nobody approves values they no longer remember asking for,
 * against a state of the world that has moved on. After that it is obsolete
 * (`expired`) and the run has to lay the call before the person again.
 */
export const CALL_APPROVAL_LIFETIME_MS = 24 * 60 * 60 * 1_000;

/**
 * How long an approved call may wait to be started, and how long the
 * browser's answer waits for it (issue #427). Above the longest a tool call
 * of the loop may take (`AI_TOOL_CALL_TIMEOUT_MS`, and an external server's
 * own `ai.externalMcpTimeoutSeconds`), so a call that answers at all answers
 * before this gives up. A call nobody started within it is `not_started` and
 * never runs: the worker does not claim it any more, and the API's sweep
 * settles it when no worker came. A Telegram press waits for none of this
 * (issue #441): it is answered at once, and its notice is edited with the
 * outcome when the call ends.
 */
export const CALL_APPROVAL_WAIT_MS = 120_000;

/**
 * How long a call may be `running` before it counts as lost (issue #441):
 * the worker that claimed it went away without recording an outcome. Far
 * above every tool call's own timeout; the API's sweep then settles it as
 * `lost`, because whether it reached the tool is not known, and the chat or
 * the work item goes on with that.
 */
export const CALL_APPROVAL_LOST_MS = 30 * 60 * 1_000;

/** Open approvals of calls one run may have at once; a run that wants more asks in words. */
export const MAX_OPEN_CALL_APPROVALS_PER_RUN = 3;

/** The frozen arguments, as canonical JSON, may be this long; a longer call is not presentable. */
export const CALL_APPROVAL_MAX_ARGUMENT_CHARS = 16_000;

/** The two answers, worded by the reader's catalogue (`attention.option`). */
export const CALL_APPROVAL_OPTIONS = ['execute', 'skip'] as const;
export type CallApprovalOption = (typeof CALL_APPROVAL_OPTIONS)[number];

/**
 * What an approval of a call is bound to, stored as the item's subject
 * (ADR-068): the tool, its arguments as canonical JSON, and the SHA-256 over
 * both. Only what the hash covers is ever run. An external tool also keeps
 * the fingerprint of the approval it had (ADR-086): a tool that changed since
 * is another tool, and the call is not run.
 */
export const callApprovalSubjectSchema = z.object({
  kind: z.literal('call'),
  tool: z.string().regex(/^[A-Za-z0-9_.-]{1,160}$/),
  arguments: z.string().max(CALL_APPROVAL_MAX_ARGUMENT_CHARS),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The call's number in the run that was refused it. */
  call: z.number().int().positive(),
  expiresAt: isoDateTimeSchema,
  external: z
    .object({
      serverId: idSchema,
      serverName: z.string().max(200),
      toolName: z.string().max(200),
      toolTitle: z.string().max(200).nullable(),
      fingerprint: z.string().max(200),
    })
    .nullable(),
});
export type CallApprovalSubject = z.infer<typeof callApprovalSubjectSchema>;

/**
 * What became of an approved call, on the item's resolution:
 * `pending` (claimed with the answer, not yet taken by the worker),
 * `running`, `executed`, `failed` (the tool answered with an error, or the
 * arguments did not fit), `refused` (a check refused it when it was run;
 * `callCode` says which), `not_started` (nobody took it within
 * `CALL_APPROVAL_WAIT_MS`, and nobody ever will) and `lost` (it was taken
 * and never came back within `CALL_APPROVAL_LOST_MS`; whether it reached the
 * tool is not known, issue #441).
 */
export const CALL_APPROVAL_OUTCOMES = [
  'pending',
  'running',
  'executed',
  'failed',
  'refused',
  'not_started',
  'lost',
] as const;
export const callApprovalOutcomeSchema = z.enum(CALL_APPROVAL_OUTCOMES);
export type CallApprovalOutcome = z.infer<typeof callApprovalOutcomeSchema>;

/** The outcomes after which nothing more happens to the call: the run or the chat goes on with them. */
export const CALL_APPROVAL_ENDED_OUTCOMES = [
  'executed',
  'failed',
  'refused',
  'not_started',
  'lost',
] as const satisfies readonly CallApprovalOutcome[];

/** Whether a call has ended, so the chat or the work it was asked for can go on (issue #441). */
export function callApprovalEnded(outcome: CallApprovalOutcome | null | undefined): boolean {
  return (
    outcome !== null &&
    outcome !== undefined &&
    (CALL_APPROVAL_ENDED_OUTCOMES as readonly string[]).includes(outcome)
  );
}

/** What the worker answers the waiting request with. */
export const callApprovalRunResultSchema = z.object({
  outcome: callApprovalOutcomeSchema,
  code: z.string().max(64).nullable(),
});
export type CallApprovalRunResult = z.infer<typeof callApprovalRunResultSchema>;

/**
 * A refused call a run of a work item lays before the person (issue #441),
 * as the worker's loop hands it to the API: exactly the frozen call, never a
 * later wording. The API builds the approval from it, addressed to the work
 * item's requester, and moves the work to `waiting_for_human` like any
 * question it waits on. Only the worker sends it, on a route no other
 * credential reaches (`POST /api/ai/runs/:runId/call-approvals`).
 */
export const callApprovalRaiseRequestSchema = z.object({
  call: z.number().int().positive(),
  tool: callApprovalSubjectSchema.shape.tool,
  arguments: callApprovalSubjectSchema.shape.arguments,
  external: z
    .object({
      serverId: idSchema,
      serverName: z.string().max(400),
      toolName: z.string().max(400),
      toolTitle: z.string().max(400).nullable(),
      fingerprint: z.string().max(200),
    })
    .nullable(),
});
export type CallApprovalRaiseRequest = z.infer<typeof callApprovalRaiseRequestSchema>;

/**
 * What became of laying the call before the person: `raised`; `open_here`
 * when the same call already waits on this work; `open_elsewhere` when it
 * waits somewhere this work does not hear from; `on_its_way` when it was
 * approved already and has not come back yet; `limit` when the run has
 * `MAX_OPEN_CALL_APPROVALS_PER_RUN` open already; `unavailable` when this run
 * cannot lay a call before anybody (no person asked for the work, or another
 * person acts in its runs).
 */
export const callApprovalRaiseResponseSchema = z.object({
  outcome: z.enum(['raised', 'open_here', 'open_elsewhere', 'on_its_way', 'limit', 'unavailable']),
  attentionItemId: idSchema.nullable(),
});
export type CallApprovalRaiseResponse = z.infer<typeof callApprovalRaiseResponseSchema>;

/** One argument as the reader sees it: its name and its value as plain text. */
export const callApprovalValueSchema = z.object({
  name: z.string(),
  text: z.string(),
});

/** The call an approval is about, as the reader sees it (issue #427). */
export const attentionCallSchema = z.object({
  tool: z.string(),
  /** Which server and which of its tools, for an external one; null for the catalogue's. */
  external: z
    .object({
      serverName: z.string(),
      toolName: z.string(),
      toolTitle: z.string().nullable(),
    })
    .nullable(),
  /** Every value, as text; never markup. */
  values: z.array(callApprovalValueSchema),
  /** SHA-256 over tool and arguments; the app names the call it showed by it (issue #438). */
  hash: callApprovalSubjectSchema.shape.hash,
  expiresAt: isoDateTimeSchema,
  /** True once the time to answer has run out. */
  expired: z.boolean(),
});
export type AttentionCall = z.infer<typeof attentionCallSchema>;

/**
 * JSON with every object's keys sorted, so the same call always hashes the
 * same however the model ordered its arguments.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The frozen arguments as names and plain text, in their stored order. */
export function callApprovalValues(argumentsJson: string): { name: string; text: string }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson) as unknown;
  } catch {
    return [{ name: '', text: argumentsJson }];
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ name: '', text: argumentsJson }];
  }
  return Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({
    name,
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }));
}
