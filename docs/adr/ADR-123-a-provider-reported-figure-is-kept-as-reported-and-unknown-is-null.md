# ADR-123: A provider's token figure is kept as reported, and unknown is null

Status: accepted
Date: 2026-12-13
Issue: #392
Extends ADR-087 (reasoning is shown and never kept) and the cost columns of
issue #10.

## Context

On 2026-12-12 two runs of the built-in AI on Cline Pass recorded 2,878,014
input and 27,280 output tokens, while Cline's dashboard showed about 5.3
million input and 2.9 million output for the same tests. The obvious
suspect was thinking: eXocortex streams `delta.reasoning` to the person who
asked (ADR-087) but read nothing about its size, and `AiUsage` had no field
for it. Whether a provider's `reasoning_tokens` are already inside
`completion_tokens` or come on top decides whether adding them corrects the
output or counts it twice, and that is a fact about each endpoint, not a
convention to rely on.

## Decision

1. **One reader, numbers only.** `readCompletionTokens` reads a Chat
   Completions `usage` object into `AiUsage`: input, cached input, output,
   `reasoningTokens` and `cacheWriteTokens`. Nothing else of the answer
   reaches a figure, and the thinking's text never does.
2. **Output is everything generated.** `outputTokens` includes the thinking
   for every provider; `reasoningTokens` is a part of it, and the rest is
   derived where it is shown, never stored. Whether an endpoint counts the
   thinking inside or beside `completion_tokens` is the dialect's
   `reasoningTokens: 'included' | 'separate'`, set from a measurement. On
   2026-12-13 OpenRouter and Cline were both measured `included`.
3. **Unknown is null, never 0.** A provider that names no reasoning figure
   leaves it null; a run is null as soon as one of its turns is; every row
   from before this decision is null. A reasoning figure larger than the
   output it belongs to is read as unknown rather than believed.
4. **Aggregates say what they cover.** The usage report sums reasoning only
   over runs with a figure and returns how many runs that was and their
   output, so a share is taken only against output somebody reported
   thinking for. The run's figure is a column (`ai_run.reasoningTokens`)
   beside the other token columns, the turn's sits on its `turn` event.

## Consequences

- The run inspector, the usage report, `exo_ai_run_inspect` and
  `exo_ai_usage` show input with its cached part, output, and the reasoning
  inside it or "nicht gemeldet".
- The measurement showed that thinking cannot explain the dashboard's output
  figure: the recorded output already contained it. What Cline's dashboard
  counts stays open in #392 until a controlled comparison is made.
- The same measurement showed that Cline Pass thinks on DeepSeek V4.1 Flash
  1017 whatever effort is sent, `none` included. The level a run asks for is
  therefore not what it gets there, and the reasoning figure is where that is
  visible.
- Background calls that write no `ai_run` row stay outside every figure here.
