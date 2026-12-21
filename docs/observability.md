# Observability

Three things answer "what happened": structured logs, the health endpoints, and
distributed tracing. This document is about the third, and about how the three
find each other.

The decision behind it is [ADR-031](adr/ADR-031-tracing-is-optional-and-in-band.md).

## What is on by default

Logs and health checks. Tracing is off until a collector is configured, and
"off" means the OpenTelemetry SDK is never loaded: `startTracing()` returns
before importing it, and every span in the code is a no-op object.

| Signal | Where                                                  | On by default |
| ------ | ------------------------------------------------------ | ------------- |
| Logs   | `packages/logger` (pino), journal of each systemd unit | yes           |
| Health | `GET /health/live`, `GET /health/ready`                | yes           |
| Traces | OTLP/HTTP to a collector you configure                 | no            |

## Switching tracing on

Four variables, in `.env`, read by `apps/api`, `apps/worker` and
`apps/collaboration`:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318   # empty means tracing is off
OTEL_EXPORTER_OTLP_HEADERS=                         # key=value,key2=value2
OTEL_TRACES_SAMPLER_RATIO=1                         # 0 to 1
OTEL_TRACES_ENABLED=true                            # false switches it off
```

The endpoint is the collector's OTLP/HTTP base URL; `/v1/traces` is appended
unless the URL already names it. Restart the units afterwards, then look for the
one line each process writes:

```
sudo journalctl -u exocortex-api -n 50 | grep 'Tracing enabled'
```

A collector to try it against, without installing anything permanently:

```bash
docker run --rm -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one:latest
```

Jaeger's UI is then on `http://127.0.0.1:16686`; Tempo, Grafana Alloy and the
OpenTelemetry Collector speak the same protocol.

## What a trace contains

One trace covers a request and everything it causes, across processes.

| Span                     | Opened in                                      | Says                                           |
| ------------------------ | ---------------------------------------------- | ---------------------------------------------- |
| `GET /api/documents/:id` | `apps/api/src/common/tracing.ts`               | route, status code, correlation id             |
| `queue.enqueue <queue>`  | `QueueRegistry.enqueue`                        | which queue, which job id                      |
| `job <queue>`            | `createTypedWorker`                            | attempt, **queue wait time**, job duration     |
| `outbox.dispatch <type>` | `apps/worker/.../maintenance-tasks/outbox.ts`  | which event type the sweep spent its time on   |
| `ai.run`                 | `apps/worker/src/processors/ai-run.ts`         | model, tool iterations, tokens, cost           |
| `ai.turn`                | `.../ai-run/execution.ts`                      | turn index, finish reason, tokens of that turn |
| `ai.tool <name>`         | `apps/worker/src/tool-runner.ts`               | tool name, whether it failed or was refused    |
| `ai.provider.request`    | `packages/ai/src/chat-completions-provider.ts` | HTTP status, streaming or not, time to headers |

`messaging.bullmq.wait_time_ms` on the job span is what separates "the queue was
busy" from "the work was slow": it is the time between enqueue and pickup, while
the span's own duration is the work.

The delay a job asked for is subtracted from it, so a debounced save and a
repeatable maintenance run report the time they actually waited for a worker
rather than the interval they were scheduled at. Without that the p95 on an idle
queue is the maintenance schedule, which looks alarming and means nothing.

The number comes out of `job.opts.delay`, because BullMQ zeroes `job.delay` when
it moves a delayed job to active; a test in `packages/queue` pins that, since an
upgrade which also cleared the options would silently put the schedule back into
the metric.

An AI run reads end to end: the HTTP request that started it, the enqueue, the
job, the run, each turn, each tool call, and each provider request. The tool
calls go back into the API over loopback and continue the same trace, because
the client sends `traceparent` and the API accepts it as a parent.

## What is deliberately not traced

- **Health checks.** Probed every few seconds forever; tracing them would bury
  everything else.
- **The Yjs hot path** in `apps/collaboration`. A span per document update is a
  span per keystroke. What the collaboration server enqueues is traced from the
  enqueue onwards, which is where the interesting time is.
- **The outbox row's origin.** A dispatch span sits under the sweep, not under
  the request that wrote the row: the row carries no trace context. The two are
  still tied together by the correlation id (ADR-031).
- **Database and Redis calls.** No auto-instrumentation is installed. A slow
  query shows up as a slow span around it; adding a span per statement is a
  choice for the day one of them is actually the suspect.

## Never in a span

Identifiers, durations, counts, model names, tool names, statuses and error
classes. **Never** prompts, messages, tool results, page content, titles,
headers or credentials.

Traces leave the deployment for a collector with a different access model than
the application's, so the rule is stricter than for logs, where
`packages/logger/src/redaction.ts` catches the payload fields. There is no
redaction list for spans: the attributes are written at a handful of boundaries,
and each of those is a place where somebody is deciding what to record.

## Finding the log lines of a trace, and back

Every pino line written while a span is active carries `traceId` and `spanId`
(the `mixin` in `packages/logger/src/logger.ts`):

```bash
sudo journalctl -u exocortex-worker -o cat | grep '"traceId":"4bf92f3577b34da6a3ce929d0e0e4736"'
```

Without tracing configured the fields are simply absent, and the lines look
exactly as they did before.

## The run inspector

Traces and logs are for whoever runs the deployment. The person who started
a run of the built-in AI gets the product's answer to "what did it do, and
why" at `/arbeitsbereich/:id/laeufe/:runId` (the short `/laeufe/:runId` sends there), from `GET /api/ai/runs/:id/inspection` and
`exo_ai_run_inspect` ([ADR-073](adr/ADR-073-a-run-timeline-is-facts-never-content.md)).

| Recorded as `ai_run_event` | Written in                               | Says                                                                                                                                                                                                 |
| -------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context`                  | `apps/worker/src/processors/ai-run.ts`   | each part of the first prompt, its size, and the sources behind it                                                                                                                                   |
| `compaction`               | `.../ai-run/preparation.ts`, `ai-run.ts` | how many messages were folded, before the first turn or a later one                                                                                                                                  |
| `turn`                     | `.../ai-run/execution.ts`                | model, upstream provider, eligible providers, tokens (cached, reasoning, cache writes as reported), cost, ending, and what the request was made of (`prompt`)                                        |
| `tool_call`                | `.../ai-run/execution.ts`                | tool, target, status, result size, foreign origin, repeat, pause, the source it read or the sources a change followed, and for a refused write the sources of the mark and the ways out (issue #428) |
| `truncation_retry`         | `.../ai-run/execution.ts`                | an answer picked up again after the output cap                                                                                                                                                       |

A `tool_call` that ran is also counted for the deployment's tool usage
(issue #402, ADR-125): `RunTimeline` hands the tool's name and outcome to the
worker's `ToolUsageTally` before its own event limit, so a long run stops
being recorded step by step but never stops being counted. The count holds
day, tool, surface and outcome, not the run.

The rule is the span rule: ids, sizes, names, durations and outcomes, never a
prompt, a message, a tool result or a page's text. Human checkpoints,
proposals, working states and resumes are not recorded a second time; the
API joins them in from their own tables when the inspection is read.
Beside the timeline the inspection carries `policy`: the run's write mode
and the pages a person granted it to write by itself (issue #208, ADR-118),
read from the run's own row, so a later change of the grant does not rewrite
what this run was held to.

Every turn also records what its request was made of (`prompt`, issue
#393): characters of the system prompt with its notes, of the conversation
(tool-call arguments included), of the tool answers so far, and of the tool
list, with the list split by domain (`external` is every approved tool of the
workspace's MCP servers together). Each turn sends everything before it
again, so the summary's `inputComposition` adds them up over the run, and the
inspector shows it as "Wohin die Eingabe ging": the answer to "which part of
the 2.9 million input tokens were tool descriptions, which were search
results". Characters, not tokens, because the provider reports one token
figure per turn and nothing about which part of the request it came from.

The token figures are the provider's own (issue #392, ADR-123): the overview
shows input with its cached part, output, and under "Davon Reasoning" how much
of that output was thinking and what is left, or "nicht gemeldet" when any
turn's provider gave no figure. Reasoning is counted, never kept: only
`reasoning_tokens` reaches a row, the text stays where ADR-087 put it.

A call that read foreign text records its source as facts (issue #397,
ADR-121): a number in reading order, the address after redirects, the file
and the pages read, the server. A call that changed something afterwards
records the numbers of every source read before it (`afterSources`,
`RunProvenance` in `.../ai-run/provenance.ts`), and the inspector's
"Herkunft der Änderungen" lists both. Which source a sentence rests on only
the model knows; the list is the candidates, and a change with none rests on
nothing foreign.

The run keeps `correlationId` and, with tracing on, `traceId`, and the
inspector shows both, so the way from a run somebody is looking at to its log
lines and its trace is a copy and a `grep`:

```bash
sudo journalctl -u exocortex-worker -o cat | grep '"correlationId":"<id from the inspector>"'
```

## Adding a span

Use `withSpan` from `@exocortex/logger`. Never import `@opentelemetry/*`
anywhere but `packages/logger/src/otel.ts`.

```ts
import { withSpan } from '@exocortex/logger';

await withSpan(
  'render.pandoc',
  async (span) => {
    const result = await runContainer(input);
    span.setAttributes({ 'render.exit_code': result.exitCode });
    return result;
  },
  { correlationId, attributes: { 'render.template': templateId } },
);
```

Three rules:

1. The span covers a boundary, not a function. A crossing between processes, a
   paid call, a container, a queue. Everything else is noise a profiler answers
   better.
2. Attributes are ids, counts and outcomes. See above.
3. A failure the code handles itself rather than throwing has to set the status:
   `span.setStatus('error', code)`. `withSpan` marks a thrown error, and
   deliberately does not stamp `ok` over a status the operation set.

## Decision engine records

A question asked of the decision engine outside a run (issue #108,
[ADR-127](adr/ADR-127-a-decision-is-measured-in-shadow-before-it-acts.md))
is not part of any run timeline, so it leaves a row of its own in
`decision_record`: use case (`search_rerank`, `memory_gate`), `shadow`, the
outcome (`decided`, `unavailable`, `timeout`, `invalid`, `error`), the build
that answered, characters sent, input tokens, latency, the reported price and
the mean confidence, plus the use case's facts (ranks and probabilities, or
the gate's probability beside the distillation's outcome and cost). Never a
query, a title, an excerpt or a transcript. `GET /api/admin/decisions` and
`exo_decision_shadow` add them up; `prune-decision-records` keeps 180 days.
The tool routing keeps its own record in the run timeline (`tool_routing`).

## Correlation ids, which are older and still there

A correlation id is one request, one socket session or one job, and it exists
whether or not tracing is on. It arrives as `x-correlation-id`, is entered into
`AsyncLocalStorage` before anything else runs, travels into job payloads, and is
on every log line and every API error response.

Tracing does not replace it. The correlation id is what a person pastes into a
search; the trace is what a timeline is built from. Where both exist, the span
carries the correlation id as `exocortex.correlation_id`.
