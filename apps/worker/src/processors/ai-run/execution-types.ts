import { type AiProvider, type RoutingEndpoint } from '@exocortex/ai';
import {
  type AiUsage,
  type deriveAiRunTimeouts,
  type ProviderRoutingOverride,
  type QUEUE_NAMES,
} from '@exocortex/contracts';
import { type AiRun, type PrismaClient } from '@exocortex/database';
import { type JobContext, type RedisEventBus } from '@exocortex/queue';

import { type RunBilling } from '../../ai-key';
import { type ToolContext, type ToolRunner } from '../../tool-runner';

import { type RunPromptMessage } from './chat-images';
import { type RunFailure } from './contract';
import { type RunTimeline } from './timeline';

/** What the turn loop in `execution.ts` is handed, and what it hands back. */

type AiJob = JobContext<typeof QUEUE_NAMES.ai>;
type RunTimeouts = ReturnType<typeof deriveAiRunTimeouts>;

/** Everything the turn loop needs to decide who may serve a request (ADR-032). */
export interface RunRoutingInput {
  endpoints: readonly RoutingEndpoint[];
  /** The model an alias resolves to, for noticing that it moved. `null` for an ordinary model. */
  aliasTargetSlug: string | null;
  usableSharePercent: number;
  requiresTools: boolean;
  requiresReasoningEffort: boolean;
  /** The smallest this prompt could be made; decides whether compacting is worth trying. */
  floorInputTokens: number;
  /** Compacts to the given budget and returns the rebuilt prompt. `null` when this run cannot compact. */
  compact: ((budgetInputTokens: number) => Promise<RunPromptMessage[]>) | null;
  /** Called when the provider answered as a different model than the alias last resolved to. */
  onAliasDrift: ((actualModel: string) => void) | null;
  /** The agent profile's routing keys (issue #143), sent with every request. */
  preferences: ProviderRoutingOverride | null;
}

export interface RunExecutionInput {
  prisma: PrismaClient;
  provider: AiProvider;
  bus: RedisEventBus;
  run: AiRun;
  payload: AiJob['payload'];
  logger: AiJob['logger'];
  timeouts: RunTimeouts;
  runner: ToolRunner | null;
  /** Where each turn and tool call is recorded for the run inspector (issue #145). */
  timeline: RunTimeline;
  toolsEnabled: boolean;
  maxOutputTokens: number;
  maxToolIterations: number;
  budgetMicroUsd: number;
  /** The prompt, with chat pictures as pixels where the model sees them (ADR-097). */
  messages: RunPromptMessage[];
  routing: RunRoutingInput;
  /**
   * Whether the workspace brought its own OpenRouter key (ADR-023). Whether it
   * also pays for this run depends on who serves it (`ownKeyPays`): a
   * subscription run that falls back to OpenRouter is paid by it from that
   * turn on, and a refusal names whose account refused.
   */
  workspaceKey: boolean;
  /**
   * Set when the run's own turns are paid by the person's own connection
   * (issue #406, stage 2): a refusal then names their key, and one that their
   * order could not absorb says so. Null or absent for every other run.
   */
  personal?: PersonalConnectionState | null;
  /**
   * Who pays when a workspace's or the deployment's subscription refuses and
   * the same payer's OpenRouter connection answers (ADR-083, issue #406 stage
   * 4): the run's row moves to it on the first such turn. Null for a run that
   * cannot fall back that way.
   */
  subscriptionFallback?: RunBilling | null;
}

/**
 * What a run knows about the person's own connections it runs on (issue
 * #406, stage 2), for its diagnosis: whether they ordered any, how many may
 * step in, and how many did (counted as they step in).
 */
export interface PersonalConnectionState {
  ordered: boolean;
  fallbacks: number;
  tried: number;
}

/** What the run produced, whether or not it got as far as an answer. */
export interface RunOutcome {
  text: string;
  usage: AiUsage | null;
  failure: RunFailure | null;
  toolIterations: number;
  /** Calls made, where `toolIterations` counts the rounds they arrived in. */
  toolCalls: number;
  /** What the run was offered and what that weighed (issue #121); `null` without tools. */
  toolContext: ToolContext | null;
  /** Chat pictures sent as pixels in the last turn (ADR-097); 0 after falling back to descriptions. */
  imageInputs: number;
}
