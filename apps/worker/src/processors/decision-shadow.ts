import {
  decisionConfidence,
  decisionFailureOutcome,
  judgeSearchHits,
  SEARCH_DROP_THRESHOLD,
  type SearchJudgement,
  searchShadowVerdicts,
} from '@exocortex/ai';
import { type DecisionOutcome, type QUEUE_NAMES, type Settings } from '@exocortex/contracts';
import { type DecisionRecorder } from '@exocortex/database';
import { type JobHandler } from '@exocortex/queue';

import { type WorkspaceDecisions } from '../workspace-decisions';

export interface DecisionShadowDependencies {
  /** OpenRouter's Decisions API for the workspace that searched; `null` with nobody to pay. */
  decisionsIn: WorkspaceDecisions | null;
  settings: (workspaceId?: string) => Promise<Settings>;
  record: DecisionRecorder;
}

/**
 * A search judged after it answered (issue #108, ADR-127).
 *
 * The caller got its hits long ago; this asks Jev whether each was relevant
 * and records the probabilities beside the ranks, with what a productive
 * rerank would have done (drop a confident miss that matched no word, keep
 * the order). Nothing goes back to anybody. The settings are read again here
 * because the switch may have gone off since the search: a kill switch that
 * only stopped new searches would still send the queued ones.
 *
 * Never throws for a refusal of the engine: a shadow that failed is a record
 * saying so, and a retry would pay twice for a question nobody waits on.
 */
export function createDecisionShadowProcessor(
  dependencies: DecisionShadowDependencies,
): JobHandler<typeof QUEUE_NAMES.decisionShadow> {
  return async ({ payload, logger }) => {
    const settings = await dependencies.settings(payload.workspaceId);
    if (!shadowSwitchedOn(settings)) {
      logger.debug('Search shadow skipped: switched off since the search', {
        workspaceId: payload.workspaceId,
      });
      return;
    }

    const decisions = (await dependencies.decisionsIn?.(payload.workspaceId)) ?? null;
    const hits = payload.candidates;
    let judgement: SearchJudgement | null = null;
    let outcome: DecisionOutcome = 'unavailable';
    if (decisions !== null) {
      try {
        judgement = await judgeSearchHits({
          decisions,
          query: payload.query,
          hits,
          correlationId: payload.correlationId,
        });
        outcome = 'decided';
      } catch (error) {
        outcome = decisionFailureOutcome(error);
        logger.warn('Search shadow got no answer', {
          workspaceId: payload.workspaceId,
          outcome,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const probabilities = judgement?.probabilities ?? hits.map(() => null);
    const verdicts = searchShadowVerdicts(hits, probabilities);
    const sentChars =
      payload.query.length +
      hits.reduce((sum, hit) => sum + hit.title.length + hit.excerpt.length, 0);
    await dependencies.record({
      useCase: 'search_rerank',
      shadow: true,
      outcome,
      workspaceId: payload.workspaceId,
      model: judgement?.model ?? null,
      provider: judgement?.provider ?? null,
      inputChars: decisions === null ? 0 : sentChars,
      inputTokens: judgement?.inputTokens ?? null,
      latencyMs: judgement?.latencyMs ?? null,
      costMicroUsd: judgement?.costMicroUsd ?? null,
      confidence: decisionConfidence(probabilities),
      data: {
        queryChars: payload.query.length,
        queryWords: payload.query.trim().split(/\s+/u).filter(Boolean).length,
        threshold: SEARCH_DROP_THRESHOLD,
        candidates: hits.map((hit, index) => ({
          documentId: hit.documentId,
          rank: hit.rank,
          keywordMatch: hit.keywordMatch,
          probability: probabilities[index] ?? null,
          wouldDrop: verdicts[index]?.wouldDrop ?? false,
          shadowRank: verdicts[index]?.shadowRank ?? null,
        })),
      },
    });
  };
}

/**
 * Whether the shadow may ask at all. The question carries the workspace's
 * search hits to OpenRouter, so not for a workspace that does not allow it to
 * see them (issue #406, stage 4).
 */
function shadowSwitchedOn(settings: Settings): boolean {
  return (
    settings['ai.enabled'] &&
    settings['ai.decisionsEnabled'] &&
    settings['search.rerankShadow'] &&
    settings['ai.providerOpenrouterAllowed']
  );
}
