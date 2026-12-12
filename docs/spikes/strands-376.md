# Spike #376: Strands Agents as the harness of the built-in AI

Measured on 2026-12-12 against the live deployment, in the e2e accounts'
workspace, with synthetic fixture pages only. Issue #376 re-opens the question
#42 answered in September: would an agent framework serve the built-in AI
better than its own loop?

**Decision: no-go.** Neither a migration nor the adoption of single SDK
pieces. Strands carried every task the own loop carried, at the same token
cost, but it was not better at anything that was measured, it was worse in the
one recovery case, and the parts it would replace are exactly the ones the
loop is built around (persistence per message, cancel through the database,
timeline, reasoning relay, compaction). A follow-up issue is not recommended.
What the spike did produce is a bug fix in the worker (see "Found on the way").

## What was tested

- **SDK:** `@strands-agents/sdk` 1.28.0 (published 2026-12-03, the current
  release), Apache-2.0. Installed alone it brings 49 packages and 72 MB,
  among them the AWS Bedrock runtime client and the Smithy signer as hard
  dependencies; licences found: Apache-2.0, MIT, ISC, 0BSD. Nothing of it
  entered `apps/` or `packages/`.
- **Model:** DeepSeek V4.1 Flash, reasoning level `none`, temperature 0.3, the
  model row's output cap; through the Cline preset (`cline-pass/deepseek-v4.1-flash`)
  and through OpenRouter (`deepseek/deepseek-v4.1-flash`) with the
  deployment's provider routing. No frontier control group: the comparison is
  about the loop, not the model, and the budget was better spent on
  repetitions.
- **Variant A, the own loop:** the production worker, driven through the eval
  runner (ADR-074) in the fixture mode, so each attempt is an ordinary run in
  a confined sandbox, settled by the ordinary checks.
- **Variant B, Strands:** an `Agent` with `OpenAIModel` (`api: 'chat'`). The
  harness gives it everything else from this repository, unchanged:
  the system prompt from the worker's `buildSystemPrompt` plus `toolOfferNote`,
  the tools from the worker's `createToolRunner` (definitions, the service token
  per person, the ADR-030 trust boundary, the write mode, the ADR-059 ledger
  and its repeat and search-streak hints, `exo_toolbox`), the same sandbox
  shape (pages copied from the case's fixture, confined by `pageRootId` and the
  workspace) and the eval deciders `evaluateAssertions`/`outcomeOf`. Each tool
  is a Strands `FunctionTool` whose callback is `runner.run(...)`, so there is
  no second tool implementation. `exo_toolbox` widens the offer mid-run: an
  `AfterToolCallEvent` hook adds the newly offered definitions to the agent's
  registry. The tool-iteration limit is a `BeforeToolCallEvent` hook.
- **Same offer for both:** B is offered what A's runs were actually offered,
  the keyword selection of `selectToolDomains` (see "Found on the way" for why
  that is not Jev's choice). The serialized prompt and tool list differ by
  less than 0.5 % in input tokens (29 039 against 29 093 on the plain
  question).
- **Cases:** four from `evals/regression.json` (answer without changing,
  correct one typo, create a sub-page, tick one list item) and two
  regressions rebuilt as fixtures: #216 (nothing to find, say so instead of
  searching to the limit) and #217 (put an empty page away by archiving, not
  renaming). Three repetitions per case and variant; B once with Strands'
  default concurrent tool executor and once sequential, as the own loop runs.

## Results

Cline Pass, all six cases, and OpenRouter for two of them. "Cost" for A is what
the run row recorded (OpenRouter's charge, or the price list for Cline); for B
it is the price list without cache discount, an upper bound, because Strands
does not pass OpenRouter's charged cost through. Raw rows:
`scripts/spikes/strands-376/results-2026-12-12.json`.

| Case                       | Provider   | Variant         | Passed | Tool calls (range) | Failed calls | Turns | Input tokens | of it cached | Output | Seconds | Cost µ$ |
| -------------------------- | ---------- | --------------- | ------ | ------------------ | ------------ | ----- | ------------ | ------------ | ------ | ------- | ------- |
| Answer, change nothing     | Cline Pass | A own loop      | 3/3    | 1.0 (1–1)          | 0.0          | 2.0   | 29 093       | 14 848       | 239    | 2.0     | 4 650   |
| Answer, change nothing     | Cline Pass | B Strands seq.  | 3/3    | 1.0 (1–1)          | 0.0          | 2.0   | 29 039       | 14 848       | 301    | 2.1     | 4 536   |
| Answer, change nothing     | Cline Pass | B Strands conc. | 3/3    | 1.0 (1–1)          | 0.0          | 2.0   | 29 039       | 14 848       | 329    | 2.2     | 4 553   |
| Answer, change nothing     | OpenRouter | A own loop      | 3/3    | 1.0 (1–1)          | 0.0          | 2.0   | 29 027       | 14 848       | 168    | 1.2     | 8 834   |
| Answer, change nothing     | OpenRouter | B Strands seq.  | 3/3    | 1.0 (1–1)          | 0.0          | 2.0   | 28 925       | 14 720       | 166    | 1.1     | 17 175  |
| Correct one typo           | Cline Pass | A own loop      | 3/3    | 3.0 (3–3)          | 0.0          | 4.0   | 76 354       | 50 517       | 491    | 4.3     | 10 515  |
| Correct one typo           | Cline Pass | B Strands seq.  | 3/3    | 3.0 (3–3)          | 0.0          | 4.0   | 75 913       | 56 789       | 570    | 4.4     | 11 729  |
| Correct one typo           | Cline Pass | B Strands conc. | 3/3    | 3.0 (3–3)          | 0.0          | 4.0   | 75 907       | 50 603       | 554    | 4.5     | 11 718  |
| Correct one typo           | OpenRouter | A own loop      | 3/3    | 2.0 (2–2)          | 0.0          | 3.0   | 56 343       | 37 760       | 269    | 1.8     | 7 308   |
| Correct one typo           | OpenRouter | B Strands seq.  | 3/3    | 2.0 (2–2)          | 0.0          | 3.0   | 56 198       | 31 573       | 316    | 2.0     | 33 354  |
| Create a sub-page          | Cline Pass | A own loop      | 3/3    | 2.0 (2–2)          | 0.0          | 3.0   | 44 082       | 24 875       | 587    | 3.3     | 8 112   |
| Create a sub-page          | Cline Pass | B Strands seq.  | 3/3    | 2.0 (2–2)          | 0.0          | 3.0   | 43 887       | 29 440       | 596    | 3.4     | 6 941   |
| Create a sub-page          | Cline Pass | B Strands conc. | 3/3    | 1.7 (1–2)          | 0.0          | 2.7   | 38 860       | 24 533       | 800    | 3.9     | 6 309   |
| Tick one list item         | Cline Pass | A own loop      | 3/3    | 4.3 (4–5)          | 1.0          | 5.3   | 80 363       | 64 981       | 1 064  | 6.2     | 6 282   |
| Tick one list item         | Cline Pass | B Strands seq.  | 3/3    | 4.0 (4–4)          | 1.0          | 5.0   | 74 689       | 59 520       | 888    | 7.0     | 11 736  |
| Tick one list item         | Cline Pass | B Strands conc. | 3/3    | 4.3 (4–5)          | 1.3          | 5.3   | 79 875       | 59 733       | 1 199  | 6.5     | 12 701  |
| #216 nothing to find       | Cline Pass | A own loop      | 3/3    | 6.7 (6–7)          | 1.0          | 4.3   | 115 121      | 87 936       | 1 427  | 8.3     | 10 395  |
| #216 nothing to find       | Cline Pass | B Strands seq.  | 0/3    | 11.3 (9–14)        | 2.7          | 12.3  | 332 345      | 303 744      | 3 706  | 19.7    | 52 076  |
| #216 nothing to find       | Cline Pass | B Strands conc. | 2/3    | 8.0 (7–9)          | 1.3          | 9.0   | 239 452      | 202 453      | 2 464  | 14.9    | 37 396  |
| #217 archive, don't rename | Cline Pass | A own loop      | 3/3    | 5.3 (5–6)          | 0.0          | 5.7   | 87 127       | 65 237       | 647    | 6.0     | 7 735   |
| #217 archive, don't rename | Cline Pass | B Strands seq.  | 3/3    | 4.0 (4–4)          | 0.0          | 5.0   | 75 336       | 59 691       | 680    | 5.1     | 11 708  |
| #217 archive, don't rename | Cline Pass | B Strands conc. | 3/3    | 4.0 (4–4)          | 0.0          | 5.0   | 74 886       | 54 229       | 744    | 5.3     | 11 679  |

What the numbers say:

- **The five ordinary tasks are a tie.** Same pass rate (15/15 each), the same
  tool sequences, input tokens within a few percent. The failed call in
  "tick one list item" is the same in both (`exo_page_block_update` on a list
  item, `validation_failed`, recovered with `exo_page_patch`). Strands adds no
  measurable prompt overhead: its system message is the string it is given,
  and the tool list is the runner's.
- **The recovery case is worse under Strands.** In #216 the sandbox confines
  the run's token to its pages, so `exo_workflow_list` answers
  `token_scope_exceeded`. The own loop took that, searched twice, read the
  tree and said honestly that there is no such workflow, every time. Under
  Strands the model went on to `exo_workspace_overview`, `exo_rules_list`
  and more searches, and broke the eight-call budget in four of six attempts.
  The cause is not isolated: prompt, tools and hints are the same objects.
  What still differs is how the loop hands messages to the model (the tool
  offer note is a system message of its own in A and appended to the system
  prompt in B; Strands prefixes a failed result with `[ERROR] Error:`), and
  the own loop rebuilds the transcript from the stored rows every turn. Six
  attempts are too few to call it more than a direction, but no case went the
  other way.
- **Concurrency bought nothing here.** Strands runs the calls of one turn
  concurrently by default; the own loop runs them one after another on
  purpose (two writes to one page in flight at once are the race its comment
  names). The model rarely asked for more than one call per turn, and the
  one place the default changed behaviour, a sub-page created without reading
  its parent first, is not an improvement.
- **Providers:** both endpoints worked through Strands' OpenAI chat adapter
  without any adapter code: tool calls, streaming, usage with cached tokens.
  Cline Pass is not blocked.

## Capabilities checked against the SDK

`scripts/spikes/strands-376/probe.mjs`, against the Cline preset:

| Capability          | Finding                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Streaming           | `agent.stream()` yields typed events (model stream updates, content blocks, before/after model and tool calls). Usage arrives on the result, cached tokens included.                                                                                                                                                                                                                        |
| Reasoning           | The chat adapter does not read `delta.reasoning` at all: no live reasoning for the person who asked (ADR-087), and no way to tell reasoned from unreasoned turns. Only the Responses API path parses reasoning.                                                                                                                                                                             |
| Cancellation        | `agent.cancel()` ends the invocation with `stopReason: 'cancelled'` and aborts the signal a running tool sees, within the 2.5 s of the probe. The own loop's cancel is a database state that a heartbeat reads, so it works across processes; Strands' works inside one.                                                                                                                    |
| Provider errors     | An unknown model surfaces at once as `ModelError` with the provider's status. The own loop's refusal handling (a turn refused before answering, the subscription fallback of ADR-083, eligibility per turn of ADR-032) would sit outside the SDK either way.                                                                                                                                |
| Tool registration   | A `FunctionTool` takes the catalogue's JSON Schema unchanged. The registry can be widened mid-run, which is all `exo_toolbox` needs.                                                                                                                                                                                                                                                        |
| Hooks               | Before and after every model and tool call, with cancel, replacement and retry. Enough to host `decideMutation` and the ledger, which is what the harness did by keeping them inside `runner.run`.                                                                                                                                                                                          |
| Context management  | The default `SlidingWindowConversationManager` keeps 40 messages and drops older ones silently; the alternative summarizes at 85 %. The own loop compacts against the provider plan of the turn (ADR-032) and on request (ADR-093), and keeps the summary in the conversation. Either Strands strategy would be a third behaviour.                                                          |
| Persistence, resume | Strands holds the transcript in memory; `SessionManager` and the experimental checkpointing write their own format. The own loop writes every message as a conversation row, publishes deltas on the Redis bus, writes timeline events (ADR-073) and working states (ADR-069). Carrying those through hooks is the expensive part #42 named, and it is unchanged.                           |
| Sub-agents          | `subagent`, `swarm` and `graph` run child agents in the same process with the parent's tools and credentials. ADR-072 makes a subtask a child work item with its own run, a budget checked against every ancestor and a write mode no looser than the parent's; that is persisted state, not an in-process call, so the SDK's delegation does not fit and was not run.                      |
| External MCP        | Strands brings its own MCP client (`@modelcontextprotocol/client` 2). ADR-086 needs the guarded fetch, per-tool approval bound to a fingerprint and fencing; in the harness external tools would still go through `createToolRunner`, so the SDK's client would be bypassed rather than used.                                                                                               |
| Security parity     | Held in the harness only because every call goes through the existing runner and the service token: confinement, write mode and proposal mode are signed into the token and enforced by the API, ADR-030 decides in `runner.run`. Strands' own interventions (Cedar, steering, HITL) would be a second policy layer. #208's scoped permissions are not built yet and could not be compared. |

## Integration effort

A real integration would keep the provider adapters, the tool runner, the
prompt builder and compaction, and would replace the roughly 800 lines of
`execution.ts` that turn the crank: the part that is cheap. It would then
have to rebuild through hooks what that file does in line (heartbeat and
cancel through the database, a message row per turn and per tool result,
coalesced live events, empty-turn and truncation recovery, per-turn provider
eligibility, the reasoning relay), add a dependency tree with a cloud SDK it
does not use, and give up the sequential execution or configure it away. The
measurement offers nothing to pay for that with.

## Found on the way

The worker's tool runner factory (`apps/worker/src/api-access.ts`) listed the
per-run fields it handed to `createToolRunner` one by one and had never been
given `offeredDomains` when ADR-089 added it. So from 2026-10-23 every run of
the built-in AI was offered the keyword selection, while its timeline recorded
Jev's choice as the offer, and what the routing adds whoever chooses (an open
database view, a proposing run, the domains carried from the conversation, a
page with pictures) never reached the offer either; the eval runs of this spike showed it as tool
schemas that did not match the routing event. The factory now spreads the
per-run input, so a new field cannot be dropped this way again, and
`api-access.test.ts` holds it. Measurements of the routing taken on live runs
before the fix measured the keywords.

## Cost

Paid calls together: about 0.09 USD (OpenRouter: 0.048 USD for A's six
attempts as recorded on the run rows, 0.037 USD for B's six from the key's
usage before and after, and about 0.001 USD for Jev's routing calls). The
Cline Pass attempts are covered by the subscription; at list price, uncached,
they would have been about 0.14 USD for A and below 1.10 USD for B including
the superseded first B series (which was run with a wrong tool offer and is
not in the table).

## Reproducing it

The harness is `scripts/spikes/strands-376`, outside the workspaces and their
lockfile. It needs the built repository (`dist/` of the worker, the API and
the packages), the repository `.env`, and the e2e workspace's id.

```bash
cd scripts/spikes/strands-376
npm install                                    # Strands and its peers, here only
W=--workspace=<id of the e2e workspace "Exocortex Team">
node run-a.mjs cline-pass/deepseek-v4.1-flash 3 $W          # A: eval runs of all cases
node show-a.mjs results/a-<file>.json                        # A: offer and tool sequence per run
node run-b.mjs cline-pass/deepseek-v4.1-flash 3 $W --executor=sequential
node run-a.mjs deepseek/deepseek-v4.1-flash 3 "S376 Frage" $W   # a filter keeps paid runs small
node run-b.mjs deepseek/deepseek-v4.1-flash 3 "S376 Frage" $W --executor=sequential
node probe.mjs                                               # streaming, cancel, provider error
node summarize.mjs results                                   # the table above, and summary.json
node cleanup.mjs $W                                          # deletes the S376 eval runs and cases
```

B deletes the sandbox it created after each attempt; A's sandboxes are
cleaned up by the eval settlement. The case definitions are in `cases.json`.
