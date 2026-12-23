# ADR-153: what runs beside a run is counted by the day

- Status: accepted
- Date: 2026-12-23

## Context

The usage report reads `ai_run`. A good part of what the deployment pays for never
becomes such a row: vectors for the search, Jev's decisions, picture descriptions,
chat summaries and titles, the memory, overview pages, automation rules and memory
checkpoints. The provider's bill was higher than the report, and nobody could say
what the difference was.

## Decision

**A count per day, not a row per call.** `ai_side_usage_day` holds the day, the
purpose, the model and whether somebody other than the deployment paid. Beside them
stand the calls, the tokens and the price. An indexing night makes thousands of these
calls, and no single one is worth reading. The count works like that of the tools
(ADR-125): added in memory, written every 15 seconds, dropped when a write fails.

**No person, no page, no workspace.** A person's own connection only counts as "not
the deployment", which is what the report already says about it (ADR-129).

**Only the price the provider named.** An estimate would mix two kinds of number, so
a call without a price is counted as one. The price is kept unrounded, because
embedding one question costs a fraction of a micro-dollar.

**Counted where the provider is built.** `chargedProvider`, `chargedDecisions` and
`chargedEmbeddings` wrap it, so a new caller is counted without doing anything. A
call that writes its own `ai_run` row (a cover, a transcription, a page symbol, the
search's short answer) is not wrapped, or it would be counted twice.

**Apart in the report.** The table "Nebenarbeit" says it is not in the figures above
it. Adding it in would change what "cost per run" means for every earlier month.

## Consequences

- A call that failed or timed out is not counted, because no provider named its use.
- A crash loses up to 15 seconds of the count.
- Before 2026-12-23 nothing is known, and nothing is filled in.
