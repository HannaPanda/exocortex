import { type DecisionProvider, JEV_DECISION_MODEL } from './decision-provider';
import { AiProviderError } from './provider';

/**
 * The two questions issue #108 evaluates in shadow mode (ADR-127): is a search
 * hit relevant to its query, and is a finished working session worth a
 * distillation call at all.
 *
 * Here rather than in the worker because the evaluation script
 * (`scripts/decision-eval.mjs`) imports them from the build: a question
 * reworded in one place and not the other would be an unmeasured question.
 * Nothing here decides what the product does. The worker records the answers
 * beside what happened anyway; acting on them is a later decision that needs
 * the numbers these records produce.
 */

/** At or above this, a hit counts as relevant in the report. */
export const SEARCH_RELEVANT_THRESHOLD = 0.5;
/**
 * Below this, a productive rerank would drop a hit, unless its words matched
 * literally. Low on purpose: dropping a page the person wanted costs more
 * than showing one they skip.
 */
export const SEARCH_DROP_THRESHOLD = 0.2;
/**
 * Below this, a productive gate would not distil the session. Low on purpose
 * (issue #108): a skipped call costs a fraction of a cent, a lost note is a
 * memory nobody gets back.
 */
export const MEMORY_GATE_THRESHOLD = 0.2;
/** A search's shadow waits this long for its answer; nobody is waiting on it. */
export const SEARCH_SHADOW_TIMEOUT_MS = 15_000;
/** A session is up to 60,000 characters; one call over it rarely takes two seconds. */
export const MEMORY_GATE_TIMEOUT_MS = 20_000;

/** One hit as it is shown to the engine: what the caller saw of it. */
export interface SearchShadowHit {
  title: string;
  excerpt: string;
  keywordMatch: boolean;
}

/** The engine's own key per hit; the answers come back under the same keys. */
function hitKey(index: number): string {
  return `r${index + 1}`;
}

/**
 * One state for the whole result list and one yes/no question per hit, all
 * answered in one call. The list goes along whole, because "relevant" is
 * partly "more relevant than the others", and one call per search is what
 * keeps the shadow at a few micro-dollars.
 */
export function searchRelevanceRequest(query: string, hits: readonly SearchShadowHit[]) {
  return {
    state: {
      task: 'A person typed a query into the search box of their personal knowledge base.',
      query,
      results: hits.map((hit, index) => ({
        result: index + 1,
        title: hit.title,
        excerpt: hit.excerpt,
      })),
    },
    questions: Object.fromEntries(
      hits.map((_, index) => [
        hitKey(index),
        {
          kind: 'yesNo' as const,
          instructions:
            `Is result ${index + 1} relevant to the query: would the person who typed it ` +
            'plausibly want to open this page? A page about the same topic, term or name is ' +
            'relevant even if it uses other words; a page that only shares a common word is not.',
        },
      ]),
    ),
  };
}

export interface SearchJudgement {
  /** One probability per hit, in the order given. */
  probabilities: number[];
  model: string;
  provider: string;
  latencyMs: number;
  inputTokens: number;
  costMicroUsd: number | null;
}

/** Asks the engine about every hit at once. Throws when any hit got no yes/no answer. */
export async function judgeSearchHits(input: {
  decisions: DecisionProvider;
  query: string;
  hits: readonly SearchShadowHit[];
  correlationId: string;
  timeoutMs?: number;
}): Promise<SearchJudgement> {
  const request = searchRelevanceRequest(input.query, input.hits);
  const result = await input.decisions.decide({
    model: JEV_DECISION_MODEL,
    ...request,
    correlationId: input.correlationId,
    signal: AbortSignal.timeout(input.timeoutMs ?? SEARCH_SHADOW_TIMEOUT_MS),
  });
  const probabilities = input.hits.map((_, index) => {
    const answer = result.answers[hitKey(index)];
    if (answer?.kind !== 'yesNo') {
      throw new AiProviderError('ai_decision_invalid', `No yes/no answer for result ${index + 1}`);
    }
    return answer.probability;
  });
  return {
    probabilities,
    model: result.model,
    provider: result.provider,
    latencyMs: result.latencyMs,
    inputTokens: result.inputTokens,
    costMicroUsd: result.costMicroUsd,
  };
}

/** What a productive rerank would do with one hit. */
export interface SearchShadowVerdict {
  relevant: boolean;
  wouldDrop: boolean;
  /** Its rank after the drop, `null` for a dropped hit. */
  shadowRank: number | null;
}

/**
 * The rerank the shadow describes: drop what the engine is confident is
 * irrelevant, keep everything else in the order the search gave it. A literal
 * match is never dropped (issue #108: an exact full-text hit must not be
 * displaced by a semantic judgement), and nothing is reordered, because
 * reordering is what fusion (ADR-020) already decides and the shadow has no
 * evidence yet that Jev decides it better.
 */
export function searchShadowVerdicts(
  hits: readonly Pick<SearchShadowHit, 'keywordMatch'>[],
  probabilities: readonly (number | null)[],
): SearchShadowVerdict[] {
  let next = 1;
  return hits.map((hit, index) => {
    const probability = probabilities[index] ?? null;
    const wouldDrop =
      probability !== null && probability < SEARCH_DROP_THRESHOLD && !hit.keywordMatch;
    return {
      relevant: probability !== null && probability >= SEARCH_RELEVANT_THRESHOLD,
      wouldDrop,
      shadowRank: wouldDrop ? null : next++,
    };
  });
}

/**
 * Whether the words of a query stand in a hit literally: the full-text half
 * highlighted them in the excerpt, or the title holds every word of the
 * query. The highlight is the search's own judgement; the title check covers
 * a match on the title alone, which carries no highlighted excerpt.
 */
export function hitMatchesLiterally(query: string, title: string, snippet: string): boolean {
  if (snippet.includes('<mark>')) return true;
  const words = query.toLocaleLowerCase('de').split(/\s+/u).filter(Boolean);
  if (words.length === 0) return false;
  const haystack = title.toLocaleLowerCase('de');
  return words.every((word) => haystack.includes(word));
}

/** Mean of |2p - 1|: how far from a coin toss the answers were, 0 to 1. */
export function decisionConfidence(probabilities: readonly (number | null)[]): number | null {
  const known = probabilities.filter((value): value is number => value !== null);
  if (known.length === 0) return null;
  return known.reduce((sum, value) => sum + Math.abs(2 * value - 1), 0) / known.length;
}

/** The gate's question, exported so the evaluation evidence can be matched to it. */
export const MEMORY_GATE_QUESTION = {
  worthKeeping: {
    kind: 'yesNo' as const,
    instructions:
      'This is the transcript of a finished working session between a person and an AI ' +
      'coding or writing agent. Does it contain anything worth remembering for later ' +
      'sessions on the same project: a decision and its reason, a fact about the project, ' +
      'its setup or its people, a file path, identifier or command that will be needed ' +
      'again, a pitfall found, a problem solved and how, a preference stated, or an open ' +
      'task left for later? Answer no only for a session with nothing of that kind, such ' +
      'as small talk, a one-off question answered from general knowledge, or a session ' +
      'that was abandoned before anything happened.',
  },
};

export interface MemoryGateJudgement {
  probability: number;
  model: string;
  provider: string;
  latencyMs: number;
  inputTokens: number;
  costMicroUsd: number | null;
}

/** The gate's one question, over the tail the distiller reads. */
export async function judgeMemorySession(input: {
  decisions: DecisionProvider;
  /** The transcript as the distiller gets it: `transcriptTail` already applied. */
  transcript: string;
  correlationId: string;
  timeoutMs?: number;
}): Promise<MemoryGateJudgement> {
  const result = await input.decisions.decide({
    model: JEV_DECISION_MODEL,
    state: input.transcript,
    questions: MEMORY_GATE_QUESTION,
    correlationId: input.correlationId,
    signal: AbortSignal.timeout(input.timeoutMs ?? MEMORY_GATE_TIMEOUT_MS),
  });
  const answer = result.answers.worthKeeping;
  if (answer?.kind !== 'yesNo') {
    throw new AiProviderError('ai_decision_invalid', 'The memory gate got no yes/no answer');
  }
  return {
    probability: answer.probability,
    model: result.model,
    provider: result.provider,
    latencyMs: result.latencyMs,
    inputTokens: result.inputTokens,
    costMicroUsd: result.costMicroUsd,
  };
}

/** Which way a decision call went wrong, in the words the records use. */
export function decisionFailureOutcome(error: unknown): 'timeout' | 'invalid' | 'error' {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'timeout';
  }
  if (error instanceof AiProviderError && error.code === 'ai_decision_invalid') return 'invalid';
  return 'error';
}
