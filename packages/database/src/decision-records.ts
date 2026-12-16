import {
  type DecisionOutcome,
  type DecisionUseCase,
  type MemoryGateRecordData,
  type SearchRerankRecordData,
} from '@exocortex/contracts';

import {
  type DecisionOutcome as DbDecisionOutcome,
  type DecisionUseCase as DbDecisionUseCase,
  type PrismaClient,
} from './client';

/**
 * The decision engine's records outside a run (issue #108, ADR-127).
 *
 * Written once per question, after the answer or the failure, and never in
 * the way of what asked: a record that cannot be written is reported to the
 * caller's logger and dropped, because a shadow measurement is never worth a
 * failed search or a lost memory. Ids, sizes, timings, probabilities and
 * outcomes only; the types below have no field that could carry a query or a
 * transcript.
 */

/** How long a record is kept (`prune-decision-records`). */
export const DECISION_RECORD_RETENTION_DAYS = 180;

interface DecisionRecordBase {
  shadow: boolean;
  outcome: DecisionOutcome;
  workspaceId: string | null;
  model: string | null;
  provider: string | null;
  inputChars: number;
  inputTokens: number | null;
  latencyMs: number | null;
  costMicroUsd: number | null;
  confidence: number | null;
}

export type DecisionRecordInput =
  | (DecisionRecordBase & { useCase: 'search_rerank'; data: SearchRerankRecordData })
  | (DecisionRecordBase & { useCase: 'memory_gate'; data: MemoryGateRecordData });

const USE_CASES: Record<DecisionUseCase, DbDecisionUseCase> = {
  search_rerank: 'SEARCH_RERANK',
  memory_gate: 'MEMORY_GATE',
};

const OUTCOMES: Record<DecisionOutcome, DbDecisionOutcome> = {
  decided: 'DECIDED',
  unavailable: 'UNAVAILABLE',
  timeout: 'TIMEOUT',
  invalid: 'INVALID',
  error: 'ERROR',
};

/** The use case as the contracts spell it, for a reader of the rows. */
export function decisionUseCaseOf(value: DbDecisionUseCase): DecisionUseCase {
  return value === 'SEARCH_RERANK' ? 'search_rerank' : 'memory_gate';
}

/** The outcome as the contracts spell it, for a reader of the rows. */
export function decisionOutcomeOf(value: DbDecisionOutcome): DecisionOutcome {
  return value.toLowerCase() as DecisionOutcome;
}

export type DecisionRecorder = (record: DecisionRecordInput) => Promise<void>;

/** A recorder that never throws: a failed write is logged and dropped. */
export function createDecisionRecorder(input: {
  prisma: PrismaClient;
  onError: (error: unknown, record: { useCase: DecisionUseCase }) => void;
}): DecisionRecorder {
  return async (record) => {
    try {
      await input.prisma.decisionRecord.create({
        data: {
          useCase: USE_CASES[record.useCase],
          shadow: record.shadow,
          outcome: OUTCOMES[record.outcome],
          workspaceId: record.workspaceId,
          model: record.model,
          provider: record.provider,
          inputChars: record.inputChars,
          inputTokens: record.inputTokens,
          latencyMs: record.latencyMs,
          costMicroUsd: record.costMicroUsd,
          confidence: record.confidence,
          data: record.data,
        },
      });
    } catch (error) {
      input.onError(error, { useCase: record.useCase });
    }
  };
}
