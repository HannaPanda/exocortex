import { z } from 'zod';

import { memoryCaptureOutcomeSchema } from './memory';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Questions asked of the decision engine outside a run (issue #108, ADR-127):
 * is a search hit relevant to its query, and is a finished session worth
 * distilling. Both are evaluated in shadow mode first: the answer is recorded
 * beside what the product did anyway, and nothing the person sees changes.
 *
 * A record holds ids, sizes, timings, probabilities and outcomes, never the
 * query, a title, an excerpt or a transcript (ADR-073, ADR-125). That is what
 * makes it safe to keep for months, and it is also why a query is described
 * by its length and word count only.
 */

/** Where a decision was asked. */
export const DECISION_USE_CASES = ['search_rerank', 'memory_gate'] as const;
export const decisionUseCaseSchema = z.enum(DECISION_USE_CASES);
export type DecisionUseCase = z.infer<typeof decisionUseCaseSchema>;

/**
 * How the call ended. `unavailable` is a deployment with no engine to ask
 * (no key, the mock provider); the rest are the ways a call that was made
 * can fail, in the words the tool routing already uses (ADR-089).
 */
export const DECISION_OUTCOMES = ['decided', 'unavailable', 'timeout', 'invalid', 'error'] as const;
export const decisionOutcomeSchema = z.enum(DECISION_OUTCOMES);
export type DecisionOutcome = z.infer<typeof decisionOutcomeSchema>;

/** How many hits of one search are judged. The first page is what a person reads. */
export const SEARCH_SHADOW_TOP_K = 10;
/** Characters of a hit's excerpt sent along with its title. */
export const SEARCH_SHADOW_EXCERPT_CHARS = 400;

/**
 * One search, after it answered: what the worker asks Jev about. The titles
 * and excerpts are what the caller was shown, carried in the payload for the
 * job's short life, never stored (the same rule as `search-answer`).
 */
export const searchShadowCandidateSchema = z.object({
  documentId: idSchema,
  /** 1-based position in the answer the caller got. */
  rank: z.number().int().min(1).max(50),
  title: z.string().max(400),
  excerpt: z.string().max(SEARCH_SHADOW_EXCERPT_CHARS),
  /**
   * The words matched literally: the full-text half highlighted them, or the
   * title holds every word of the query. A literal match is never dropped by
   * a semantic judgement, so the shadow records it as protected.
   */
  keywordMatch: z.boolean(),
});
export type SearchShadowCandidate = z.infer<typeof searchShadowCandidateSchema>;

/** What a search shadow record keeps: the ranks and the judgement, no text. */
export const searchRerankRecordDataSchema = z.object({
  queryChars: z.number().int().nonnegative(),
  queryWords: z.number().int().nonnegative(),
  threshold: z.number().min(0).max(1),
  candidates: z.array(
    z.object({
      documentId: idSchema,
      rank: z.number().int().min(1),
      keywordMatch: z.boolean(),
      /** Jev's probability that the hit is relevant; `null` when no answer came. */
      probability: z.number().min(0).max(1).nullable(),
      /** Below the threshold and not protected by a literal match. */
      wouldDrop: z.boolean(),
      /** The rank a productive rerank would give it, `null` for a dropped hit. */
      shadowRank: z.number().int().min(1).nullable(),
    }),
  ),
});
export type SearchRerankRecordData = z.infer<typeof searchRerankRecordDataSchema>;

/** What a memory gate record keeps: Jev's estimate beside what the distillation found. */
export const memoryGateRecordDataSchema = z.object({
  transcriptChars: z.number().int().nonnegative(),
  /** The part of the transcript the gate saw, the tail the distiller reads. */
  sentChars: z.number().int().nonnegative(),
  threshold: z.number().min(0).max(1),
  /** Probability that the session holds something worth keeping. */
  probability: z.number().min(0).max(1).nullable(),
  /** Below the threshold: a productive gate would not have distilled. */
  wouldSkip: z.boolean().nullable(),
  distillOutcome: memoryCaptureOutcomeSchema,
  /** The memory page the distillation wrote, for a look at a would-be loss. */
  documentId: idSchema.nullable(),
  distillInputTokens: z.number().int().nonnegative().nullable(),
  distillOutputTokens: z.number().int().nonnegative().nullable(),
  distillCostMicroUsd: z.number().int().nonnegative().nullable(),
});
export type MemoryGateRecordData = z.infer<typeof memoryGateRecordDataSchema>;

const latencySchema = z.object({ p50: z.number().int(), p95: z.number().int() }).nullable();

const callsSchema = z.object({
  calls: z.number().int().nonnegative(),
  outcomes: z.record(decisionOutcomeSchema, z.number().int().nonnegative()),
  latencyMs: latencySchema,
  inputTokens: z.number().int().nonnegative(),
  /** What the calls with a reported price cost, in micro-USD. */
  costMicroUsd: z.number().int().nonnegative(),
  /** Calls whose price was not reported, so `costMicroUsd` is a floor. */
  costUnknownCalls: z.number().int().nonnegative(),
  /** Mean of |2p - 1| over every probability: 0 is a coin toss, 1 is certainty. */
  meanConfidence: z.number().min(0).max(1).nullable(),
});

/**
 * `GET /api/admin/decisions` and `exo_decision_shadow`: what the shadow
 * records add up to over the last `days`, plus the newest gate records that
 * would have skipped a session, so somebody can look at what a gate would
 * have cost.
 */
export const decisionShadowReportSchema = z.object({
  days: z.number().int().min(1),
  /** The pinned engine (ADR-127). */
  model: z.string(),
  /** `ai.decisionsEnabled`: the kill switch. */
  engineEnabled: z.boolean(),
  search: callsSchema.extend({
    threshold: z.number(),
    hitsJudged: z.number().int().nonnegative(),
    hitsRelevant: z.number().int().nonnegative(),
    hitsWouldDrop: z.number().int().nonnegative(),
    keywordMatches: z.number().int().nonnegative(),
    /** Literal matches Jev judged irrelevant: what the protection kept in. */
    keywordMatchesJudgedIrrelevant: z.number().int().nonnegative(),
    /** Searches whose first hit would have changed under a productive rerank. */
    topHitWouldChange: z.number().int().nonnegative(),
    /** Share judged relevant per original rank, 1 to 10. */
    byRank: z.array(
      z.object({
        rank: z.number().int().min(1),
        judged: z.number().int().nonnegative(),
        relevant: z.number().int().nonnegative(),
      }),
    ),
  }),
  memory: callsSchema.extend({
    threshold: z.number(),
    sessions: z.number().int().nonnegative(),
    wouldSkip: z.number().int().nonnegative(),
    /** Would skip, and the distillation found nothing: a call saved. */
    skipNothing: z.number().int().nonnegative(),
    /** Would skip, and the distillation wrote a note: a memory lost. */
    skipWritten: z.number().int().nonnegative(),
    /** Would distil, and the distillation found nothing: the call stays. */
    passNothing: z.number().int().nonnegative(),
    passWritten: z.number().int().nonnegative(),
    /** `skipWritten` over every session that wrote a note; `null` without one. */
    falseNegativeRate: z.number().min(0).max(1).nullable(),
    /** `wouldSkip` over every session with an answer. */
    skipRate: z.number().min(0).max(1).nullable(),
    /** What the distillations a gate would have saved cost, in micro-USD, as reported. */
    savableCostMicroUsd: z.number().int().nonnegative(),
    /** What the gate itself cost, to set against it. */
    gateCostMicroUsd: z.number().int().nonnegative(),
    /** The newest sessions a gate would have skipped. */
    skippedSample: z.array(
      z.object({
        recordId: idSchema,
        at: isoDateTimeSchema,
        workspaceId: idSchema.nullable(),
        probability: z.number().nullable(),
        distillOutcome: memoryCaptureOutcomeSchema,
        documentId: idSchema.nullable(),
      }),
    ),
  }),
});
export type DecisionShadowReport = z.infer<typeof decisionShadowReportSchema>;

export const decisionShadowReportQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
});
export type DecisionShadowReportQuery = z.infer<typeof decisionShadowReportQuerySchema>;
