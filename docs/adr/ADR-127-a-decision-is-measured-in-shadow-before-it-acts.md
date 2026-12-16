# ADR-127: A decision is measured in shadow before it acts

Status: accepted
Date: 2026-12-16
Issue: #108
Extends ADR-020, ADR-021, ADR-073, ADR-089 and ADR-096.

## Context

TypeSafe's Jev answers typed questions (yes or no, one of a set, a level)
with a probability, in a fraction of a second and for a few micro-dollars a
call. The `DecisionProvider` boundary beside `AiProvider` already existed
(`packages/ai/src/decision-provider.ts`), with the model pinned to
`typesafe/jev-1.13`, and three features act on it: the tool routing
(ADR-089), the screening of uploads (ADR-096) and the second reviewer of a
granted write (ADR-121). Issue #108 named two more places where a cheap
decision could save work or improve a result:

1. **Search reranking.** The hybrid search (ADR-020) returns hits that only
   share a word with the query, or only sit near it in the vector space. A
   relevance judgement per hit could drop the weak ones.
2. **The memory capture gate.** `memory-capture` sends up to 60,000
   characters of transcript to a generative model, which may answer
   `NICHTS`. A yes/no question first could skip that call.

Both are places where a wrong answer costs something a person notices: a
search that hides the page somebody wanted, a memory that is never written.
A synthetic evaluation can say whether the questions work at all; whether
they help on real searches and real sessions only real traffic can say.

## Decision

1. **Shadow first, and shadow is a separate state from acting.** Both uses
   record Jev's answer beside what the product did, and the product does
   exactly what it did before. The search's hits and order are never touched
   and the search never waits; the distillation always runs. A later
   productive mode is a new decision with these records as its evidence, not
   a flag flipped on this code.
2. **The questions live in one place and are measured.**
   `packages/ai/src/decision-shadow.ts` holds both questions, the thresholds
   and the verdicts. `scripts/decision-eval.mjs` imports them from the build
   and measures them on the versioned, synthetic `evals/decisions/v1.json`;
   the answers are committed (`results/jev-answers.json`), and
   `apps/worker/src/decision-eval.test.ts` goes red when a question, a case
   or the model pin changes without a new measurement, or when the committed
   one would drop a relevant hit or skip a session worth keeping.
3. **What a productive rerank would do is conservative and stated.** Drop a
   hit below 0.2, never one whose words matched literally (highlighted by the
   full-text half, or every query word in the title), and never reorder:
   ranking stays fusion's (ADR-020). The record keeps the original rank, the
   probability, `wouldDrop` and the rank after the drop.
4. **The gate is tuned for recall.** A session counts as skippable below 0.2.
   The record keeps the probability beside the distillation's outcome and its
   tokens and price, so false negatives (skipped, but a note was written) and
   savings (skipped, and it was `NICHTS`) are counted rather than estimated.
5. **Three switches, all off where it matters.** `search.rerankShadow` and
   `memory.captureGateShadow` are per workspace and off by default, because
   they send a second copy of a workspace's text (query, titles, excerpts, or
   the transcript tail) to OpenRouter's Decisions API, and that is a choice
   somebody makes, not a default. `ai.decisionsEnabled` is deployment-wide and
   the kill switch: off, neither sends anything whatever a workspace set, and
   the worker reads it again before every queued question. A deployment
   without an OpenRouter key or on the mock provider records `unavailable`
   and changes nothing else.
6. **Numbers, not content, in a table of their own.** One `decision_record`
   per question: use case, shadow, outcome, workspace id, the build that
   answered, characters sent, input tokens, latency, reported price, mean
   confidence (|2p − 1|), and the use case's facts (document ids and ranks, or
   the gate's probability and the capture's outcome and page id). Never a
   query, a title, an excerpt or a transcript (ADR-073, ADR-125). The run
   timeline does not fit, because neither use belongs to a run, and `ai_run`
   does not either, because a search is not a paid run somebody asked for.
   `GET /api/admin/decisions` and `exo_decision_shadow` (both agent surfaces,
   admins only) add the records up; `prune-decision-records` keeps 180 days.
7. **Never in the way.** The search enqueues after it has built its answer,
   debounced per person and workspace (a search typed letter by letter is
   judged once), and swallows a queue that refuses. The gate runs beside the
   distillation and its failure is a record. A shadow job has one attempt: a
   retry would pay twice for a measurement nobody waits on.
8. **The deployment's key pays**, like the distiller and the embeddings
   (ADR-090): neither use belongs to a run whose workspace could pay.
9. **`AiProvider` and the route planner do not change.** A decision is not a
   chat and provider routing is deterministic code (ADR-032).

## The measurement (2026-12-16)

`node scripts/decision-eval.mjs` on `evals/decisions/v1.json` (version 1),
answered by `typesafe/jev-1.13-20260917`:

| Search relevance (20 queries, 64 hits, 51 labelled) | Result                                        |
| --------------------------------------------------- | --------------------------------------------- |
| accuracy at 0.5                                     | 98 % (one miss: a related German term, 0.39)  |
| relevant hits a rerank would drop (0.2)             | 0 of 29                                       |
| irrelevant hits it would drop (0.2)                 | 21 of 22                                      |
| literal matches below 0.2 (kept anyway)             | 0 of 20                                       |
| latency                                             | p50 166 ms, p95 408 ms, one call per search   |
| price                                               | 541 micro-USD for 20 calls, about 27 per call |

| Memory gate (18 sessions, 9 worth keeping) | Result                                                      |
| ------------------------------------------ | ----------------------------------------------------------- |
| false negatives at 0.2                     | 0 of 9                                                      |
| sessions skipped that had nothing (0.2)    | 6 of 9 (8 of 9 at 0.3, still no false negative)             |
| lowest probability of a session worth it   | 0.81 (a two-line session naming where a password now lives) |
| latency                                    | p50 160 ms, p95 482 ms                                      |
| price                                      | 467 micro-USD for 18 calls, about 26 per call               |

The whole evaluation cost about 0.001 USD.

What this says and what it does not: the set is small, hand-written and
clear-cut, so these numbers show that the questions are understood, not that
they help. The deployment's own logs say more about the gate than the set
does: over the last 30 days, 41 captures wrote a note and one came back
`NICHTS`, because `memory.captureMinChars` already turns the short sessions
away. A gate could therefore save about one distillation in forty, while
every false negative is a lost memory.

## Recommendation

- **Memory gate: not productive.** The saving is about one call in forty on
  this deployment, the loss of a single note costs more than that, and the
  shadow records would have to show a false-negative rate of zero over weeks
  before it is worth reconsidering. The shadow stays available for a
  deployment whose sessions look different.
- **Search rerank: not yet.** The synthetic set is promising (no relevant
  hit dropped, nearly every irrelevant one caught, about 0.2 s off the
  critical path), but a productive drop changes what a person sees, so it
  waits for shadow records on real searches. If they show no drop of a hit
  that was then opened, a productive mode would drop only (never reorder),
  keep the literal-match protection, run with a timeout that falls back to
  the unchanged list, and answer to `ai.decisionsEnabled`.
- **Memory consolidation: not rebuilt.** Jev could take the relation
  (`BESTAETIGT`, `WIDERSPRUCH`, `NICHTS`) and the fact id as a choice
  question per note, but `NEU` and `ERSETZT` still need a generative model to
  word the fact, the consolidation is one call per project per night (cheap
  already), and a choice among dozens of facts per note is a harder question
  than either measured here. It becomes interesting if the nightly call's
  cost grows or its lines fail to parse; the fact layer (ADR-021) would then
  get its own shadow record first, like these.
- **Before any productive use:** the Decisions API is alpha; what OpenRouter
  and TypeSafe keep and for how long, and whether a data processing agreement
  covers it, is the deployment owner's question and is not answered here.

## Consequences

- A deployment that never switches anything on sends nothing new anywhere and
  has an empty table.
- Switching a shadow on sends a workspace's text to one more recipient; the
  settings' help texts say so in the words the person reads.
- The records answer the questions a productive decision needs (false
  negatives, savings, drops of literal matches, latency, price) without
  holding anything a person wrote.
- A reworded question is a new measurement, enforced by the evaluation test.
