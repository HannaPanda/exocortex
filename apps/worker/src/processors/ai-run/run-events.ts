import { type AiRunEventData, type AiUsage } from '@exocortex/contracts';

import { type ToolCallOutcome } from '../../tool-runner';

import { type TurnResult } from './contract';
import { type CallProvenance } from './provenance';

/**
 * The run loop's steps as the run inspector keeps them (issue #145, ADR-073):
 * sizes, names and outcomes, never the text of a turn or a tool answer.
 */

/**
 * A turn's figures as the provider reported them (issue #392): numbers only,
 * null for each one it did not report, never a zero standing in for unknown.
 */
function turnTokens(usage: AiUsage | null) {
  return {
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    cachedInputTokens: usage?.cachedInputTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    cacheWriteTokens: usage?.cacheWriteTokens ?? null,
    costMicroUsd: usage?.providerCostMicroUsd ?? null,
  };
}

/** One exchange with the provider. */
export function turnEvent(input: {
  index: number;
  turn: TurnResult;
  runModel: string;
  eligibleProviders: number | null;
  reasoned: boolean;
}): AiRunEventData {
  const { turn } = input;
  return {
    kind: 'turn',
    data: {
      index: input.index,
      model: turn.usage?.model ?? input.runModel,
      servedBy: turn.usage?.servedBy ?? null,
      provider: turn.usage?.provider ?? null,
      firstTokenMs: turn.usage?.firstTokenMs ?? null,
      eligibleProviders: input.eligibleProviders,
      finishReason: turn.finishReason,
      ...turnTokens(turn.usage),
      toolCalls: turn.toolCalls.length,
      reasoned: input.reasoned,
      outputChars: turn.text.length,
      failureCode: turn.failure?.code ?? null,
    },
  };
}

/** The page a call was about, left out entirely when there was none (older rows have none either). */
function subjectField(subject: string | null | undefined): { subject?: string } {
  return subject === undefined || subject === null ? {} : { subject };
}

/** The facts a call's row carries only when they are there, so older readers see no new keys. */
function optionalOutcomeFacts(
  result: ToolCallOutcome | null,
): Pick<
  Extract<AiRunEventData, { kind: 'tool_call' }>['data'],
  'ownScreenedSource' | 'openedDomain' | 'review'
> {
  if (result === null) return {};
  return {
    ...(result.ownScreenedSource === true ? { ownScreenedSource: true } : {}),
    ...(result.openedDomain === undefined ? {} : { openedDomain: result.openedDomain }),
    ...(result.review === undefined ? {} : { review: result.review }),
  };
}

/**
 * One tool call: what it touched and how it ended. `result` is null for a
 * call the provider never delivered whole, which was never executed.
 */
export function toolCallEvent(input: {
  iteration: number;
  toolName: string;
  target: string | null;
  /** The page it was about, read or written (`toolCallSubject`); absent when none. */
  subject?: string | null;
  result: ToolCallOutcome | null;
  /** An earlier call of the same turn paused the run, so this one was not executed. */
  skipped: boolean;
  /** The source it read, or the sources a change followed (issue #397). */
  provenance?: CallProvenance;
}): AiRunEventData {
  const { result } = input;
  const status =
    result === null
      ? 'undelivered'
      : input.skipped
        ? 'skipped'
        : result.refused
          ? 'refused'
          : result.isError
            ? 'failed'
            : 'succeeded';
  return {
    kind: 'tool_call',
    data: {
      iteration: input.iteration,
      toolName: input.toolName,
      status,
      target: input.target,
      ...subjectField(input.subject),
      resultChars: result?.text.length ?? 0,
      resultTruncated: result?.resultTruncated ?? false,
      untrustedOrigin: result?.untrustedOrigin ?? null,
      repeated: result?.repeated ?? false,
      pausedRun: result?.pausesRun === true,
      failureCode: result?.failureCode ?? null,
      ...optionalOutcomeFacts(result),
      ...input.provenance,
    },
  };
}
