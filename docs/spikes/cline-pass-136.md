# Evaluation #136: Cline Pass as a provider, two months of real use

Evaluated on 2026-12-14 from the live deployment's own records, read-only and
aggregated: `ai_run` and its `turn` events, `ops_event`, `ops_notice` and the
worker's and API's journal, for 2026-10-12 (the day the preset went live,
ADR-083) to 2026-12-14 19:00 UTC, 63 days. No model was called for it. No
figure below belongs to a single person.

**Verdict: the pass works, and by today's numbers it does not pay for itself.**
DeepSeek V4.1 Flash through Cline Pass carried 585 runs without a single run
lost to the provider, about as fast as OpenRouter on its fastest route, and it
never came near a quota window. But the same tokens on OpenRouter would have
cost about 3 USD a month, against 9.99 USD for the monthly pass. It breaks even
at roughly 3.4 times today's volume (2.2 times on the annual price), and the
pass has room for about eighteen times today's volume. So: keep the monthly
pass while the agent is meant to be used more, do not buy the year yet, and
decide again once a month of ordinary use (not tests) reaches about 10 USD of
OpenRouter equivalent.

## What was measured

Three ways of paying for a model call exist on the deployment, and the run row
says which one a run took: `provider` (`cline` or `openrouter`) and
`usedOwnKey` (a workspace's own OpenRouter key, ADR-090/091). Every figure is
what the provider reported (ADR-123); nothing is estimated unless the text says
so.

| Since 2026-10-12              | Runs | Input tokens | of it cached | Output tokens | Reported cost | Tool rounds |
| ----------------------------- | ---: | -----------: | -----------: | ------------: | ------------: | ----------: |
| Cline Pass (deployment key)   |  585 |   88 386 671 |   76 384 198 |     1 338 557 |      4.25 USD |       1 739 |
| OpenRouter, deployment key    |   58 |    1 073 594 |      627 329 |        23 819 |      0.86 USD |          93 |
| OpenRouter, a workspace's key |  322 |   11 231 301 |    8 178 562 |       249 613 |      1.69 USD |         228 |

Cline is the deployment's default model (`ai.defaultModelSlug`) since
2026-10-12 and the `-1017` build since 2026-10-23, so it is what every workspace
without its own key runs on. Of the 585 Cline runs, 529 chats completed, 47
were cancelled, 5 failed (all `ai_tool_limit_exceeded`, a loop
problem, not a provider one), and 4 were a column fill and suggestions.

338 of the 585 Cline runs are eval attempts (ADR-074), mostly from December's
test series. They are real calls on the pass, but they are not the everyday
use the subscription is meant for, so the economics below give both.

Cline runs per calendar month:

| Month              | Runs | Active days | Input (M) | Cached (M) | Output (M) | Reported cost |
| ------------------ | ---: | ----------: | --------: | ---------: | ---------: | ------------: |
| 2026-10 (from 12.) |  149 |           8 |     54.27 |      49.08 |      0.799 |      1.41 USD |
| 2026-11            |   87 |           8 |      5.15 |       3.38 |      0.139 |      0.72 USD |
| 2026-12 (to 14.)   |  349 |          11 |     28.96 |      23.92 |      0.401 |      2.13 USD |

The agent was used on 27 of 63 days. The heaviest day (2026-10-13, 21 runs, 31
million input tokens, 0.61 USD) was the one the first estimate in the Brain
extrapolated from; it stayed the exception.

### Speed, per turn

From the `turn` events (`firstTokenMs`, `durationMs`, `outputTokens`), with the
Run Inspector's own formula: output tokens per second after the first
fragment, thinking included, over turns with at least 200 output tokens. Cline
names the build that answered in the `model` field, which is how the builds are
told apart.

| Route                                      | Turns |   First token p50 |            p95 | Tokens/s p50 |
| ------------------------------------------ | ----: | ----------------: | -------------: | -----------: |
| Cline, `-1017` build (default since 10-23) | 1 029 |            629 ms |       1 433 ms |          385 |
| Cline, first build (October)               |   565 |          1 772 ms |       2 808 ms |          197 |
| Cline, a "contributor fallback" build      |   404 | 1 246 to 2 272 ms | up to 3 868 ms |   162 to 176 |
| Cline, another `cw-` build                 |   251 |            787 ms |       1 266 ms |          430 |
| OpenRouter, Together (`sort: throughput`)  |   393 |            427 ms |       1 090 ms |          395 |

On the current build Cline is as fast as OpenRouter's fastest route, about
0.2 s later to the first token. 18 % of Cline's turns were answered by one of
its slower fallback builds (the risk the October measurement named: Cline
switches upstream silently); those are still at more than twice the speed at
which runs used to break off.

### Errors, fallbacks, rate limits, quota

`ai.subscriptionFallback` has been on since 2026-10-12, so a turn Cline refuses
before answering goes to the OpenRouter equivalent (ADR-083). From the
journal, every refusal Cline gave in the 63 days:

| Status | Count | What it was                                                                            | Fell back |
| ------ | ----: | -------------------------------------------------------------------------------------- | --------: |
| 500    |   889 | 317 "empty response content", 572 with an empty body; all from background jobs but one |       889 |
| 429    |    18 | An HTML "429 Too Many Requests" page, not a JSON quota error; all inside eval runs     |        18 |
| none   |     8 | No answer at all (network)                                                             |         8 |
| 403    |     6 | "not subscribed to required model plan", 2026-11-12 19:47 to 2026-11-13 09:51 UTC      |         0 |
| 502    |     1 | Upstream HTML error page                                                               |         1 |

- **No run was lost to Cline.** Of the 916 fallbacks only 19 happened inside a
  run (the 18 rate limits and one 500); every one of them was answered by
  OpenRouter and the run went on. The run turns record which provider answered
  each turn (`provider` on the `turn` event, shown in the Run Inspector).
- **The 500s are a background-job problem.** Since 2026-11-14 the fallbacks
  that could be attributed came from overview pages (191), memory consolidation
  (55), memory capture (2) and an icon suggestion (1), beside the 18 rate
  limits inside runs. Overview pages ask for at
  most 700 output tokens; Cline's DeepSeek thinks on every turn whatever the
  request says (#392), and when the thinking uses up the budget Cline answers
  500 "empty response content", the failure the October measurement already
  found with a small `max_tokens`. These calls then run on OpenRouter and are
  paid there. Since `ops_event` counts them (2026-12-10) that was 31 fallbacks
  for 0.042 USD; over the whole period, at the same average, about 1.2 USD.
  This is an estimate, because the calls write no `ai_run` row.
- **Rate limits only under eval load.** The 18 refusals came in two bursts,
  3 on 2026-12-12 around 01:00 UTC and 15 on 2026-12-14 between 18:03 and
  18:24 UTC, both while eval series were running. At those moments at most two
  Cline runs were open at once (the AI queue runs two), with background jobs
  possibly beside them. Everyday use never saw one, and the October burst test
  (four requests in parallel for a minute) did not either. The answer is an
  HTML page, so it carries no quota figure, and the log does not keep a
  `Retry-After`.
- **No quota window was ever reached.** There was no 402 and no refusal naming
  a quota in 63 days. The highest reported Cline spend in any rolling window was
  0.52 USD in five hours, 1.61 USD in seven days and 2.70 USD in thirty days.
  The pass publishes no remaining quota through its API, so where those stand
  against its limits can only be read on Cline's dashboard.
- **The six plan refusals** fall on the evening the first month renewed and
  stop the next morning: a gap at renewal, not a limit. 403 is deliberately not
  a fallback status, so the background calls it hit failed; no chat run did.

## The OpenRouter equivalent

The tokens are what Cline reported per turn; the prices are OpenRouter's list
prices for `deepseek/deepseek-v4.1-flash` and `-1017` on Together, the
endpoint `sort: throughput` routes to (ADR-063): 0.30 USD per million input
tokens, 0.006 per million cached input tokens, 1.20 per million output tokens
(OpenRouter's endpoint list for both models, read 2026-12-14). `price` routing
stays excluded, so the cheaper endpoints are not a fair comparison (they broke
runs off; Johanna, 2026-10-12). Measured against eXocortex's own 413 OpenRouter
turns served by Together, the list price under-reads what OpenRouter actually
charged by 11 % (0.93 USD list against 1.03 USD charged), so the "real" column
multiplies by 1.11.

| Window                               | Cline runs | Cline reported | OpenRouter, list | OpenRouter, real |
| ------------------------------------ | ---------: | -------------: | ---------------: | ---------------: |
| Whole period, 63 days                |        532 |       4.23 USD |         5.64 USD |       ≈ 6.25 USD |
| Last 30 days, everything             |        377 |       2.70 USD |         2.70 USD |       ≈ 3.00 USD |
| Last 30 days, without eval attempts  |        161 |       1.59 USD |         1.59 USD |       ≈ 1.76 USD |
| First 33 days, without eval attempts |         82 |       1.27 USD |         2.44 USD |       ≈ 2.71 USD |

(Runs here are the ones with turn events; cancelled runs that never reached a
turn are left out.)

Two things fall out of this:

- **On the current build, Cline's reported cost is the OpenRouter list price
  to the cent** (2.7048 USD both ways for the last 30 days). Cline bills the
  `-1017` build at 0.30/1.20 with the cache at about 0.006, which is
  Together's price list. The first build was reported at half that. So the
  usage report's cost column for a Cline model already is its OpenRouter
  equivalent; what it is not is money spent, since the pass is a flat fee.
- **The cache carries everything.** 86.5 % of Cline's input was a cache read.
  Counted at the full input price, the same use would have been about 28 USD,
  five times the real equivalent, which is the number a comparison of bare
  token counts would wrongly suggest.

### Does the subscription pay off

| Assumption                                          | Price per month |      OpenRouter equivalent today | Break-even at                   |
| --------------------------------------------------- | --------------: | -------------------------------: | ------------------------------- |
| Monthly pass (9.99 USD, #136)                       |        9.99 USD | ≈ 3.0 USD (all) / 1.8 (everyday) | 3.4× all use, 5.7× everyday use |
| Annual pass (about 80 USD, #136, price not checked) |        6.67 USD |                  ≈ 3.0 USD / 1.8 | 2.2× all use, 3.8× everyday use |

What the pass can carry: Cline's monthly budget is not published; a user
report puts it at about 50 USD of reported cost, with a five-hour window of
about 10 USD (Brain, "LLM-API-Abos für eXocortex – Anbieterprüfung"). If that
holds, the highest 30-day spend so far used about 5 % of it, and the pass would
cover roughly 50 USD of OpenRouter list-price use a month for 9.99 USD, about
eighteen times today's volume. That is the case for keeping it: the price is
fixed, so more agent use costs nothing extra, which was the point of #187
(the agent was used little because each call cost money). The case against is
that two months with a free agent did not raise the volume: 87 runs in November,
and most of December's are tests.

Recommendation, for Johanna to decide:

1. Keep the monthly pass; cancel only if a month of ordinary use stays below
   about 3 USD equivalent again.
2. Do not buy the year now. Reconsider when an ordinary month reaches about
   7 USD equivalent (the annual break-even) two months running.
3. DeepSeek V4.1 Flash `-1017` on Cline is fit as the preferred model: no
   lost runs, OpenRouter-class speed. The quality of its answers was not
   compared here; it is the same model as on OpenRouter.
4. Provider order stays as it is: Cline first, OpenRouter as the opt-in
   fallback.

## Acceptance criteria of #136, checked

| Criterion                                                                         | Status           | Evidence                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cline Pass is configurable as an additional provider                              | done             | `packages/ai/src/provider-presets.ts`, `AiModel.provider`, ADR-083; key from the environment, fail closed without it                                                                                                                                        |
| DeepSeek V4.1 Flash works in an ordinary agent run                                | done             | 585 runs, default model since 2026-10-12, tool loops of up to 36 rounds (p95: 11)                                                                                                                                                                           |
| OpenRouter stays usable in parallel                                               | done             | 380 OpenRouter runs in the same period, on both the deployment's and workspaces' keys                                                                                                                                                                       |
| A fallback to OpenRouter is technically possible                                  | done             | `withFallback`, `ai.subscriptionFallback`; 916 fallbacks, none of them losing a run                                                                                                                                                                         |
| Usage data for Cline is persisted and can be evaluated                            | done             | `ai_run` token and cost columns (ADR-123), `turn` events with provider, first token and duration, the usage report by model and provider, `exo_ai_usage`. Background calls write no run row (see "Gaps")                                                    |
| Fallbacks and quota or rate-limit errors are visible in the statistics            | partly, reasoned | Fallbacks: `ops_event`, the evening digest and `exo_ops_notices` (ADR-111), and the answering provider per turn. The refusal's status (429 or 500) is only in the log; that is the "quota signal" of #147's observability section and belongs there         |
| The approximate OpenRouter equivalent can be computed                             | done, by hand    | From the persisted tokens, in this document. Not as a figure in the product: the registry keeps no cache price, and without it a shadow price would overstate it five to ten times. On the current build Cline's reported cost equals the list price anyway |
| After the test phase it is documented whether the monthly or annual pass pays off | done             | This document, "Does the subscription pay off"                                                                                                                                                                                                              |

The issue's further wishes, answered: daily, weekly and monthly use and the
share of Cline against OpenRouter are in the usage report; the remaining
five-hour, weekly and monthly quota is not technically available (the API does
not say); hard-coding the unofficial limits was a non-goal and was not done.

## Gaps found, not fixed here

- **Background jobs on Cline mostly fall back.** Overview pages (700 output
  tokens) and memory consolidation run out of budget in Cline's mandatory
  thinking and are paid on OpenRouter. A larger output cap for these calls, or
  sending them to OpenRouter on purpose, would end that; either is a change of
  behaviour for a person to decide. Small money (about 1.2 USD in two months),
  but it is also 888 needless failed requests.
- **The fallback for `-1017` routes by OpenRouter's default.** Its equivalent
  `deepseek/deepseek-v4.1-flash-1017` has no model row, so the row's
  `sort: throughput` does not apply, and the fallback turns landed on Alibaba,
  Ionstream, StepFun, DigitalOcean and Morph at 96 to 354 tokens/s. A model row
  for it with the same routing override, or mapping the equivalent to the row
  that has one, would keep fallbacks on the fast route.
- **The refusal status is not counted.** `ops_event` says that a fallback
  happened, not whether Cline said 429 or 500. #147 needs exactly that signal.
- **Background calls are invisible to the usage report** (ADR-123 names them).
  Cline's dashboard therefore shows more than eXocortex does; the open
  comparison of 2026-12-12 in #392 is unchanged.
- **The pass is the deployment's key.** Runs of every workspace without its own
  key, and of more than one person, go through it. #187 wanted personal
  subscriptions to stay personal; whether Cline's terms allow this use is a
  question for Johanna.

## Reproducing

All queries are plain SQL over `ai_run`, `ai_run_event` (`kind = 'turn'`,
fields `provider`, `model`, `inputTokens`, `cachedInputTokens`,
`outputTokens`, `costMicroUsd`, `firstTokenMs`), `ops_event` and `ops_notice`,
plus the worker's journal filtered on the messages "Cline request failed" and
"Provider refused the turn; falling back". OpenRouter's prices come from its
public endpoint list for the two model ids. Nothing was written to the
database.
