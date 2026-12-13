import { z } from 'zod';

import { agentProfileSnapshotSchema } from './agent-profiles';
import { aiRunDiagnosisArgsSchema } from './ai-diagnosis';
import { aiReasoningLevelSchema } from './ai-models';
import { idSchema, isoDateTimeSchema } from './primitives';

export const aiRunStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
]);
export type AiRunStatus = z.infer<typeof aiRunStatusSchema>;

/**
 * Whether a run belongs to the person who asked rather than to its workspace
 * (issue #357).
 *
 * A chat is its owner's alone, so a run started from one is too: its status,
 * answer and controls reach the requester and nobody else, an admin included,
 * and its live text travels only to them (like the reasoning, ADR-087). The
 * same holds for what else only a person asks for: a run without a
 * conversation from the old panel, a picture, a suggestion.
 *
 * Three kinds of run stay with the workspace, because the thing they serve is
 * shared: a work item's run (the item, its result and its checkpoints are read
 * by every member, ADR-066), an eval attempt's run (an eval is the
 * workspace's measurement, ADR-074) and a column fill (a batch over a shared
 * database, ADR-099). A workflow's agent node is a work item, so it is shared
 * through the first.
 */
export function aiRunIsRequesterOnly(run: {
  kind: string;
  workItemId: string | null;
  evalAttemptId: string | null;
}): boolean {
  return run.workItemId === null && run.evalAttemptId === null && run.kind !== 'FILL';
}

/**
 * Whom a run's live text is addressed to: its requester when the run is
 * theirs alone, `null` when the workspace shares it (issue #357). What the
 * worker writes into `recipientUserId` on every event that carries text.
 */
export function aiRunRecipient(run: {
  kind: string;
  workItemId: string | null;
  evalAttemptId: string | null;
  createdById: string;
}): string | null {
  return aiRunIsRequesterOnly(run) ? run.createdById : null;
}

/**
 * What a run is busy with while it produces no text (issue #6).
 *
 * `reasoning` and `compacting` are the two phases that used to look exactly
 * like a stalled run from the outside: reasoning tokens are dropped by the
 * provider adapter and never become deltas, and compaction only reports
 * itself once it is over (`ai.conversation.compacted`). `generating` ends
 * either of them again, so a client never has to guess when a named silence
 * stopped. `retrying` says the provider's last answer broke off empty and the
 * same turn is being asked for again; a client keeps it as a line of its own,
 * because it is something that happened rather than something going on.
 */
export const aiRunPhaseSchema = z.enum(['reasoning', 'compacting', 'generating', 'retrying']);
export type AiRunPhase = z.infer<typeof aiRunPhaseSchema>;

/** Widened from `['system', 'user', 'assistant']` to support the tool loop. */
export const aiMessageRoleSchema = z.enum(['system', 'user', 'assistant', 'tool']);
export type AiMessageRole = z.infer<typeof aiMessageRoleSchema>;

export const aiMessageSchema = z.object({
  role: aiMessageRoleSchema,
  // Empty string is allowed: an assistant turn that only calls tools has no text.
  content: z.string().max(20_000),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  /** Assistant tool-call requests, provider-shaped and only passed through. */
  toolCalls: z.unknown().optional(),
});
export type AiMessage = z.infer<typeof aiMessageSchema>;

export const createAiRunRequestSchema = z.object({
  workspaceId: idSchema,
  /**
   * Optional document context reference. Only the identifier is transmitted
   * over this API: the worker resolves it server-side. Its images may be sent
   * to a configured vision model as a result (ADR-012); its text is not sent
   * anywhere (see docs/ai-architecture.md).
   */
  documentId: idSchema.nullable().optional(),
  // Raised from 40 to 200: tool turns multiply the message count.
  messages: z.array(aiMessageSchema).min(1).max(200),
  model: z.string().trim().min(1).max(120).optional(),
  conversationId: idSchema.nullable().optional(),
  reasoningLevel: aiReasoningLevelSchema.optional(),
  /** 'off' disables the vision companion for this run. */
  visionCompanionSlug: z.string().trim().min(1).max(120).optional(),
  toolsEnabled: z.boolean().optional(),
});
export type CreateAiRunRequest = z.infer<typeof createAiRunRequestSchema>;

export const aiUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  /** Everything the model generated, its thinking included, as the provider counts it. */
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  /**
   * The part of `outputTokens` that was thinking, as the provider reported it
   * in `completion_tokens_details.reasoning_tokens` (issue #392). A part,
   * never an addition: the rest of the output is `outputTokens` minus this.
   * Null or absent when the provider did not say, which is not the same as
   * a model that did not think; a run is null as soon as one of its turns
   * was. Only the count is ever kept, never the thinking (ADR-087).
   */
  reasoningTokens: z.number().int().nonnegative().nullable().optional(),
  /** Prompt tokens written into a provider's cache; null or absent when not reported. */
  cacheWriteTokens: z.number().int().nonnegative().nullable().optional(),
  provider: z.string(),
  /**
   * The upstream provider behind a gateway that served the request, e.g.
   * `DeepInfra` behind OpenRouter (issue #145). Absent or null when the
   * gateway did not say, and on every usage recorded before it was read.
   */
  servedBy: z.string().nullable().optional(),
  model: z.string(),
  /** Provider cost in the smallest currency unit, when reported. */
  providerCostMicroUsd: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative(),
  /**
   * Milliseconds from the request to the first fragment of the answer,
   * thinking included (issue #187). Only a streamed answer has one; absent on
   * everything recorded before it was measured.
   */
  firstTokenMs: z.number().int().nonnegative().nullable().optional(),
});
export type AiUsage = z.infer<typeof aiUsageSchema>;

export const aiRunSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  documentId: idSchema.nullable(),
  status: aiRunStatusSchema,
  provider: z.string(),
  model: z.string(),
  createdById: idSchema,
  createdAt: isoDateTimeSchema,
  startedAt: isoDateTimeSchema.nullable(),
  /** Last sign of life from the worker while the run is `running` (issue #16). */
  heartbeatAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  usage: aiUsageSchema.nullable(),
  errorCode: z.string().nullable(),
  /**
   * What went wrong, said to the person rather than to the log (issue #118,
   * ADR-059).
   *
   * Several sentences, written to stand on its own: for
   * `ai_tool_limit_exceeded` it names the tools the run spent its calls on,
   * how many of those calls answered nothing new, and the way in that would
   * have worked. Rendered in the requester's language when the run carries
   * `errorDetailKey`, German otherwise (issue #98, ADR-062). `null` wherever
   * the code alone is the whole story.
   */
  errorDetail: z.string().nullable(),
  /**
   * The same diagnosis as facts: a key of the `diagnostics` namespace and its
   * arguments (`aiRunDiagnosisSchema`), so a client renders it in its own
   * language. `null` on a run older than the columns, and wherever
   * `errorDetail` is `null`.
   */
  errorDetailKey: z.string().nullable(),
  errorDetailArgs: aiRunDiagnosisArgsSchema.nullable(),
  /**
   * The answer as the worker has it so far. Complete once the run reached a
   * terminal status, and the authoritative text *while* it is still running:
   * the worker renews it with every heartbeat, so a client that noticed a gap
   * in `ai.run.progress` can reload the answer instead of showing the
   * incomplete text it stitched together from deltas (issue #6).
   */
  resultText: z.string().nullable(),
  conversationId: idSchema.nullable(),
  reasoningLevel: aiReasoningLevelSchema,
  toolIterations: z.number().int().nonnegative(),
  /** Calls made, where `toolIterations` counts the rounds they arrived in. */
  toolCalls: z.number().int().nonnegative(),
  /**
   * What this run was offered, and what that weighed (issue #121).
   *
   * The built-in loop is handed the tool domains its task needs rather than
   * the whole catalogue, and this is what makes that visible per run: how many
   * tools the request carried, how many characters of JSON schema that was,
   * and which domains they came from. `null` for a run that was offered no
   * tools, and for every run from before the measurement existed.
   */
  toolsOffered: z.number().int().nonnegative().nullable(),
  toolSchemaChars: z.number().int().nonnegative().nullable(),
  toolDomains: z.array(z.string()),
  /**
   * The agent profile the run worked under (issue #143, ADR-071), as it was
   * when the run started; null for a run without one.
   */
  agentProfile: agentProfileSnapshotSchema.nullable(),
});
export type AiRun = z.infer<typeof aiRunSchema>;

export const createAiRunResponseSchema = z.object({
  run: aiRunSchema,
});
export type CreateAiRunResponse = z.infer<typeof createAiRunResponseSchema>;
