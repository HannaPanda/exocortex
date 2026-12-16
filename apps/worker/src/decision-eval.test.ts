import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  hitMatchesLiterally,
  JEV_DECISION_MODEL,
  MAX_DISTILL_TRANSCRIPT_CHARS,
  MEMORY_GATE_QUESTION,
  MEMORY_GATE_THRESHOLD,
  searchRelevanceRequest,
  searchShadowVerdicts,
  transcriptTail,
} from '@exocortex/ai';

/**
 * The shadow questions the worker asks are the questions that were measured
 * (issue #108, ADR-127).
 *
 * `scripts/decision-eval.mjs` asks Jev about every case of
 * `evals/decisions/v1.json` and commits the answers, keyed by the hash of the
 * model, the state and the questions. A reworded question, a new case or a
 * new model pin without a fresh measurement shows up here as a missing
 * answer; a measurement in which a productive rerank would drop a relevant
 * hit, or a gate would skip a session worth keeping, shows up as a failure.
 * Nothing here calls a model: it reads the committed evidence.
 */

const EVALS = join(__dirname, '../../../evals/decisions');

interface Answers {
  answers: Record<string, { kind: 'yesNo'; probability: number }>;
}

const evalSet = JSON.parse(readFileSync(join(EVALS, 'v1.json'), 'utf8')) as {
  search: {
    id: string;
    query: string;
    hits: { title: string; excerpt: string; relevant: boolean | null }[];
  }[];
  memory: { id: string; worth: boolean; transcript: string }[];
};
const cache = JSON.parse(readFileSync(join(EVALS, 'results/jev-answers.json'), 'utf8')) as Record<
  string,
  Answers
>;

function cached(state: unknown, questions: unknown): Answers | undefined {
  const key = createHash('sha256')
    .update(JSON.stringify([JEV_DECISION_MODEL, state, questions]))
    .digest('hex')
    .slice(0, 24);
  return cache[key];
}

describe('decision shadow evaluation evidence (issue #108)', () => {
  it.each(evalSet.search.map((item) => [item.id, item] as const))(
    'search case %s is measured, and no relevant hit would be dropped',
    (_id, item) => {
      const hits = item.hits.map((hit) => ({
        title: hit.title,
        excerpt: hit.excerpt,
        keywordMatch: hitMatchesLiterally(item.query, hit.title, hit.excerpt),
      }));
      const request = searchRelevanceRequest(item.query, hits);
      const answer = cached(request.state, request.questions);
      expect(answer, 'run node scripts/decision-eval.mjs and commit the answers').toBeDefined();
      const probabilities = hits.map(
        (_, index) => answer?.answers[`r${index + 1}`]?.probability ?? null,
      );
      const verdicts = searchShadowVerdicts(hits, probabilities);
      item.hits.forEach((hit, index) => {
        if (hit.relevant === true) expect(verdicts[index]?.wouldDrop).toBe(false);
      });
    },
  );

  it.each(evalSet.memory.map((item) => [item.id, item] as const))(
    'memory case %s is measured, and a session worth keeping would not be skipped',
    (_id, item) => {
      const state = transcriptTail(item.transcript, MAX_DISTILL_TRANSCRIPT_CHARS);
      const answer = cached(state, MEMORY_GATE_QUESTION);
      expect(answer, 'run node scripts/decision-eval.mjs and commit the answers').toBeDefined();
      const probability = answer?.answers.worthKeeping?.probability ?? 0;
      if (item.worth) expect(probability).toBeGreaterThanOrEqual(MEMORY_GATE_THRESHOLD);
    },
  );
});
