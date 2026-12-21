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
 * run. Only for a person's own chat: the approval is that chat's, like its
 * questions (ADR-103, ADR-108).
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
 * How long an answer waits for its approved call (issue #427). Above the
 * longest a tool call of the loop may take (`AI_TOOL_CALL_TIMEOUT_MS`, and an
 * external server's own `ai.externalMcpTimeoutSeconds`), so a call that
 * answers at all answers before this gives up. Whoever waits for an answer
 * that runs a call (the Telegram press) waits longer than this.
 */
export const CALL_APPROVAL_WAIT_MS = 120_000;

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
 * `callCode` says which) and `not_started` (nobody took it before the answer
 * gave up waiting, and nobody ever will).
 */
export const CALL_APPROVAL_OUTCOMES = [
  'pending',
  'running',
  'executed',
  'failed',
  'refused',
  'not_started',
] as const;
export const callApprovalOutcomeSchema = z.enum(CALL_APPROVAL_OUTCOMES);
export type CallApprovalOutcome = z.infer<typeof callApprovalOutcomeSchema>;

/** What the worker answers the waiting request with. */
export const callApprovalRunResultSchema = z.object({
  outcome: callApprovalOutcomeSchema,
  code: z.string().max(64).nullable(),
});
export type CallApprovalRunResult = z.infer<typeof callApprovalRunResultSchema>;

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
