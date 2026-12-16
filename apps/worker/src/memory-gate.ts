import {
  decisionFailureOutcome,
  type DecisionProvider,
  judgeMemorySession,
  MEMORY_GATE_THRESHOLD,
  type MemoryGateJudgement,
} from '@exocortex/ai';
import {
  type AiUsage,
  type DecisionOutcome,
  type MemoryCaptureJobResult,
} from '@exocortex/contracts';
import { type DecisionRecorder, type DecisionRecordInput } from '@exocortex/database';
import { type Logger } from '@exocortex/logger';

/**
 * The memory capture gate in shadow mode (issue #108, ADR-127).
 *
 * Jev is asked whether the session is worth distilling while the distiller
 * already works on it, so the capture takes no longer than before; nothing
 * waits on the answer and nothing is skipped. When the capture has ended, the
 * answer is recorded beside its outcome, which is what makes the record worth
 * having: a session the gate would have skipped and that wrote a note is a
 * memory a productive gate would have lost, one that came back `NICHTS` is a
 * call it would have saved.
 */
export interface MemoryGateShadow {
  /** Records the gate's answer beside how the capture ended. Never throws. */
  finish(result: MemoryCaptureJobResult, distillUsage: AiUsage | null): Promise<void>;
}

type GateAnswer = { judgement: MemoryGateJudgement } | { failure: 'timeout' | 'invalid' | 'error' };

export function startMemoryGateShadow(input: {
  /** `ai.decisionsEnabled` and `memory.captureGateShadow`, both resolved. */
  enabled: boolean;
  /** `null` when the deployment has no engine to ask. */
  decisions: DecisionProvider | null;
  /** The tail the distiller reads, so both judge the same text. */
  transcript: string;
  transcriptChars: number;
  workspaceId: string;
  correlationId: string;
  record: DecisionRecorder;
  logger: Logger;
}): MemoryGateShadow | null {
  if (!input.enabled) return null;

  const decisions = input.decisions;
  const answer: Promise<GateAnswer | null> =
    decisions === null
      ? Promise.resolve(null)
      : judgeMemorySession({
          decisions,
          transcript: input.transcript,
          correlationId: input.correlationId,
        }).then(
          (judgement) => ({ judgement }),
          (error: unknown) => {
            input.logger.warn('Memory gate shadow got no answer', {
              correlationId: input.correlationId,
              reason: error instanceof Error ? error.message : String(error),
            });
            return { failure: decisionFailureOutcome(error) };
          },
        );

  return {
    async finish(result, distillUsage) {
      try {
        await input.record(gateRecord(input, await answer, result, distillUsage));
      } catch (error) {
        input.logger.warn('Memory gate shadow could not be recorded', {
          correlationId: input.correlationId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

/** The record of one gate question beside how its capture ended: ids and numbers. */
function gateRecord(
  input: { transcript: string; transcriptChars: number; workspaceId: string },
  gate: GateAnswer | null,
  result: MemoryCaptureJobResult,
  distillUsage: AiUsage | null,
): DecisionRecordInput {
  const judgement = gate !== null && 'judgement' in gate ? gate.judgement : null;
  const probability = judgement?.probability ?? null;
  const sentChars = gate === null ? 0 : input.transcript.length;
  return {
    useCase: 'memory_gate',
    shadow: true,
    outcome: gateOutcome(gate),
    workspaceId: input.workspaceId,
    ...callFacts(judgement),
    inputChars: sentChars,
    confidence: probability === null ? null : Math.abs(2 * probability - 1),
    data: {
      transcriptChars: input.transcriptChars,
      sentChars,
      threshold: MEMORY_GATE_THRESHOLD,
      probability,
      wouldSkip: probability === null ? null : probability < MEMORY_GATE_THRESHOLD,
      distillOutcome: result.outcome,
      documentId: result.documentId,
      ...distillFacts(distillUsage),
    },
  };
}

function gateOutcome(gate: GateAnswer | null): DecisionOutcome {
  if (gate === null) return 'unavailable';
  return 'judgement' in gate ? 'decided' : gate.failure;
}

/** What the gate call itself cost and took; all `null` when nothing answered. */
function callFacts(judgement: MemoryGateJudgement | null) {
  if (judgement === null) {
    return { model: null, provider: null, inputTokens: null, latencyMs: null, costMicroUsd: null };
  }
  return {
    model: judgement.model,
    provider: judgement.provider,
    inputTokens: judgement.inputTokens,
    latencyMs: judgement.latencyMs,
    costMicroUsd: judgement.costMicroUsd,
  };
}

/** What the distillation used, which is what a skipped one would have saved. */
function distillFacts(usage: AiUsage | null) {
  return {
    distillInputTokens: usage?.inputTokens ?? null,
    distillOutputTokens: usage?.outputTokens ?? null,
    distillCostMicroUsd: usage?.providerCostMicroUsd ?? null,
  };
}
