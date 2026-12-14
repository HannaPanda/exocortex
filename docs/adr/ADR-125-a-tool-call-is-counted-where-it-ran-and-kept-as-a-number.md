# ADR-125: A tool call is counted where it ran, and kept as a number

Status: accepted
Date: 2026-12-14
Issue: #402
Extends ADR-014, ADR-018, ADR-022 and ADR-073.

## Context

Which tools are used at all could only be pieced together from two places,
and a third was missing. The built-in AI's calls are rows of its run
timeline (`ai_run_event`, ADR-073), but only since 2026-10-11 and only as a
side effect of inspecting runs. MCP over HTTP leaves a journal line "MCP
request" per call, which lives as long as journald keeps it and cannot be
asked. MCP over stdio (`apps/mcp`, which Claude Code on the deployment host
runs) leaves nothing: the bin calls the REST API directly, often with
several requests per tool, and none of them names the tool. An evaluation
for #401 found 197 of 305 tools without a single call, part of them only
because the stdio calls were invisible.

## Decision

1. **One table of numbers.** `tool_usage_day` holds one row per UTC day,
   tool, surface (`ai`, `mcp-http`, `mcp-stdio`), outcome (`ok`, `error`,
   `refused`) and dispatcher, with a count and the latest call. Never an
   argument, an answer, a page, a credential or a person: the question it
   answers is which tools are used, and nothing in that question needs to
   know by whom.
2. **Counted where the call ran, by the code that ran it.** The shared MCP
   dispatcher (`createMcpRequestHandler`) tells its transport about every
   call through `onToolCall`, with the outcome read off the result
   (`toolCallOutcome`: 401 and 403 and a dispatcher's policy refusal are
   `refused`, every other error result is `error`). The API's HTTP handler
   adds it to a tally in its own memory; the worker's run timeline does the
   same for the built-in AI's calls, before its own event limit.
3. **The stdio bin reports, the API counts.** A header on the bin's REST
   calls was the other candidate, and it does not fit: one tool call can make
   several requests (a read before a write, a preview), so the API would have
   to deduplicate by a call id, and no request knows how the call ended. So
   the bin sends one `POST /api/tool-usage` per finished call, never awaited
   by the call itself. The route takes names and outcomes only, writes
   `mcp-stdio` itself, drops a name its catalogue does not have, and accepts
   only an API token (the bin's credential). Its request class is `read` for
   every scope, matched by its exact path in `requestClassFor`: a read-only
   token's calls are calls too, and it is no `@ReadsOnly()` route, which
   promises that not even a counter moves.
4. **Counting never costs a call anything.** A call is added to a map in
   memory, synchronously and inside a `try`; the map is written as one upsert
   every 15 seconds and once more on shutdown (`ToolUsageTally`). A write
   that fails is logged with the number of calls it lost and is not retried.
   A report the stdio bin cannot deliver is a line in its diagnostics log.
5. **A dispatcher counts twice, on purpose.** A call through `exo_tool_read`,
   `exo_tool_write` or `exo_tool_execute` is counted as the tool that ran,
   with the dispatcher in `via`, and the dispatcher's own call is a row
   beside it. A call held at the confirmation gate ran nothing and is not
   counted; its confirmed repetition is.
6. **Kept 400 days, then deleted.** `prune-tool-usage` deletes older days
   every night: a year and a month, so a month can be compared with the same
   month of the year before. The rows say nothing about a person, so the
   period is about usefulness, not about privacy.
7. **The past where it is clean.** The migration adds the built-in AI's
   calls from `ai_run_event` (only calls that ran, only names a catalogue
   tool can have). The API journal is not imported: its lines do not say how
   a call ended, and an outcome made up for 4,000 calls would be a number
   nobody could trust. `scripts/tool-offer-report.mjs --journal` still reads
   it for the time before the count began.

## Consequences

Every surface is counted from the day this is deployed, the built-in AI back
to 2026-10-11. A running stdio bin counts only after it is restarted with the
new code, because a subprocess keeps the code it was started with. A token
holder could post invented counts for real tool names; the route caps a
report at twenty calls and the figures are a usage statistic, not an
account, so that is accepted rather than guarded further. Calls of an
external MCP server's tools (`mcp_<key>__<tool>`) are not counted: they are
not this catalogue's tools.
