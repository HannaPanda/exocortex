# AI architecture

## Provider contract

`packages/ai/src/provider.ts` is the only interface application code sees:

```ts
interface AiProvider {
  readonly id: string;
  readonly capabilities: AiProviderCapabilities;
  generate(request: AiGenerateRequest): Promise<AiGenerateResult>;
  stream(request: AiGenerateRequest): AsyncIterable<AiStreamEvent>;
}
```

Capabilities describe text generation, vision, tool calling, structured output,
streaming, the context window, usage reporting and cost reporting.

Usage reporting covers input tokens, output tokens, cached input tokens, provider,
model, provider cost (micro-USD) and duration.

Requests carry cancellation (`AbortSignal`), a timeout and a budget ceiling.
Stream events are typed: `start`, `delta`, `usage`, `done`, `error`.

## What runs in this version

- `MockAiProvider` — deterministic, streams word by word, echoes the question and
  reports usage. It is the default (`AI_PROVIDER=mock`).
- `ChatCompletionsProvider` — the one OpenAI-shaped transport: request
  shaping, SSE parsing, tool-call reassembly and usage mapping, including the
  time to the first fragment (`AiUsage.firstTokenMs`). What differs between
  endpoints is a `ChatCompletionsDialect` (ADR-083). Every instance refuses to
  run without its key, so it can never silently start making paid calls.
- `OpenRouterProvider` — the transport with `OPENROUTER_DIALECT` (the routing
  object of ADR-032/ADR-063, `usage.include`). `OPENROUTER_DEFAULT_MODEL` is
  the main driver (currently `z-ai/glm-5.2`, text-only, no vision).
- Subscription presets (`provider-presets.ts`, issue #187) — checked endpoints
  on a fixed address, today `cline` (Cline Pass, key `CLINE_API_KEY`). A model
  whose registry row names a preset in `provider` runs through it;
  `createPresetProvider` builds it. `withFallback` hands a turn the preset
  refused before answering (402, 408, 429, 5xx, no answer, 90 seconds of
  silence on a stream; a tool call that is being written is not silence, and
  `tool_call_started` says so) to the model's OpenRouter equivalent, and only
  when `ai.subscriptionFallback` is on. A
  configured compaction model always stays on OpenRouter. The jobs that call
  a model by a setting (memory capture and consolidation, overview pages,
  automations, the API's checkpoint summary) get a provider wrapped in
  `routeByModel`, which asks the registry row per request, so pointing
  `ai.defaultModelSlug` at a preset's model reaches them too. Two months of
  real use on Cline (runs, speed, refusals, fallbacks and the OpenRouter
  equivalent) are evaluated in `docs/spikes/cline-pass-136.md`.

## Credentials and who pays (issue #406, ADR-129)

A credential is a row of `ai_provider_connection` with scope `USER`,
`WORKSPACE` or `SYSTEM` and exactly the owner that scope names. `SYSTEM` rows
name an environment variable (`OPENROUTER_API_KEY`, `CLINE_API_KEY`, one per
provider and nothing else), except ElevenLabs, whose server key an admin stores
encrypted (ADR-143); `USER` and `WORKSPACE` rows hold an AES-256-GCM
secret bound to scope, owner and provider. Which connection a call uses is
decided by `resolveInferenceConnection` in
`packages/contracts/src/inference-connections.ts`, from the principal, the
workspace, the purpose (`INFERENCE_PURPOSES`), the provider the model's row
names and the purpose's policy (`INFERENCE_POLICIES`). The database half and
the reading of the chosen secret are `packages/auth/src/ai-connections.ts`;
the worker asks through `aiKeyFor(workspaceId, { purpose, provider })` and
`providerFor(workspaceId, provider, purpose)` (`apps/worker/src/ai-key.ts`,
`runtime.ts`).

The rules, in short: no role reaches a person's connection; a foreign
connection id reads as missing; the next scope of a policy is asked only when
the previous one has no connection at all, so a disabled, revoked,
unreleased or ambiguous one refuses (`AiConnectionRefusedError` with the code)
instead of falling back; an unreadable secret is still ADR-091's
`WorkspaceKeyUnreadableError`; a job carries ids and is resolved again when it
runs. Stage 1 states today's behaviour: the purposes a workspace key paid for
go `WORKSPACE` → `SYSTEM`, everything else `SYSTEM`, and no purpose reaches
`USER` yet.

### Personal connections and Synthetic (issue #406 stage 2, issue #405)

A person adds their own provider connections in the settings dialog
("KI-Anbieter", `?einstellungen=providers`), over REST under
`/api/me/ai-connections` and over MCP (`exo_ai_connections`,
`exo_ai_connection_test`, `_create`, `_update`, `_delete`, `_route_set`).
Presets: `openrouter`, `synthetic` and, until Cline Pass ends, `cline`; no
address is ever taken from a request. The key goes one way: it is encrypted
under scope, owner and provider and never answered; a run of the built-in AI
may neither hand one in nor test one (`ai_connection_secret_from_run`, and the
three tools are off its surface). A free check tries a key: OpenRouter's
`GET /key`, Synthetic's `GET /v2/quotas` (`checkProviderKey`).

Synthetic is a preset with its own dialect (`provider-presets.ts`): no envelope,
`stream_options` for usage, `reasoning_effort` instead of OpenRouter's
`reasoning` object (`low`, `medium`, `high`; `none` sends nothing), and model
slugs (`synthetic/deepseek-v4.1-flash-1214`, `-1017`) mapped onto the `hf:` ids
the endpoint expects. It has no `SYSTEM_CREDENTIAL_REFS` entry, so only a
person's own connection serves it, and the model menu offers its models only to
people with an active Synthetic connection. What only a real key can measure
(reasoning in the stream, the reasoning token figure, the shape of a 429) is
marked "unmeasured, issue #405" in the preset.

### Inference entry points

Since stage 3 (2026-12-17) every model call goes through the resolver with a
purpose, a principal and, where it is narrower than the purpose's policy, an
explicit list of scopes (ADR-129). Three families:

- **What a person asks for** (rows 1 to 12 and 14 to 21): the principal is
  that person, the policy `USER` → `WORKSPACE` → `SYSTEM`. Their own
  connection for the model's provider pays when they have one (the run's pin,
  `AiRun.connectionId`, or their order, `ai_connection_route`); without one
  everything runs as before. A person's own connection never takes the
  subscription fallback; only their order steps in, before the first fragment
  (`withFallbackChain`, `run-provider.ts`), and every switch is a `connection`
  event on the run.
- **A run's companions** (rows 2 to 8, and what rows 16 to 20 need besides
  the model's provider) follow the run's payer (`planCompanionConnection`): a
  run a workspace or the deployment pays has them paid there; a run on the
  person's own connection uses that connection, or the next of theirs that
  can, or leaves the companion out (an empty companion key: no routing
  question, no second reviewer, no picture description; the run's own model
  for a summary, a title without AI). Never a shared key for a personal run,
  and a companion that cannot be paid never stops the run.
- **Background work** (rows 13 and 22 to 31): the principal is `system` and
  the policy `SYSTEM`, resolved again on every call (`backgroundProvider`,
  `backgroundDecisions`, the keyed embedding provider and PDF reader in the
  worker, `resolveBackgroundSecret` in the API). An automation (row 13) is
  the exception: the owner's own connection pays in the owner's personal
  workspace (its only member), `WORKSPACE` → `SYSTEM` without a person
  anywhere else (`automationInferencePolicy`). An overview page's cover
  (row 22) carries `requestedBy: 'overview'` and is `WORKSPACE` → `SYSTEM`,
  never the last editor's.

"Key" says what pays: **P** the person's own connection when they have one
for the provider, else the workspace's, else the deployment's; **P/shared**
the same in the owner's personal workspace, the workspace's or the
deployment's anywhere else; **WS** the workspace's, else the deployment's;
**DEP** the deployment's connection (the variable its row names, as before);
**P/voice** the person's own connection, and the workspace's or the
deployment's only where the workspace switched voice messages on
(`transcriptionInferencePolicy`, ADR-136).

| #   | Purpose (`INFERENCE_PURPOSES`) | Entry point                                                                                                                                                        | Triggered by                                       | Principal                                                                                      | Key         |
| --- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------- |
| 1   | `chat`                         | A run's turns, `processors/ai-run/execution.ts` (provider from `ai-run.ts` `resolveRunProvider`); queue `ai`                                                       | a person (chat, `POST /api/ai/runs`)               | `AiRun.createdById`                                                                            | P           |
| 2   | `chat`                         | Compaction inside a run, `compaction.ts` (`ai.compactionModelSlug` on the companion's OpenRouter connection, else the run's own model)                             | the run                                            | the run's `createdById`                                                                        | run's       |
| 3   | `chat`                         | Tool routing question, `tool-routing.ts`                                                                                                                           | the run                                            | the run's `createdById`                                                                        | run's       |
| 4   | `chat`                         | Second reviewer, `autonomy-review.ts`                                                                                                                              | the run                                            | the run's `createdById`                                                                        | run's       |
| 5   | `chat`                         | Chat pictures described, `ai-run/chat-attachments.ts`, `chat-pictures.ts`                                                                                          | the run                                            | the run's `createdById`                                                                        | run's       |
| 6   | `chat`                         | Chat files screened, `ai-run/chat-attachments.ts` → `injection-screen.ts`                                                                                          | the run                                            | the run's `createdById`                                                                        | run's       |
| 7   | `chat`                         | Page pictures described and screened, `ai-run/page-pictures.ts`                                                                                                    | the run                                            | the run's `createdById`                                                                        | run's       |
| 8   | `chat`                         | Pictures a tool returned, `tool-images.ts`                                                                                                                         | the run                                            | the run's `createdById`                                                                        | run's       |
| 9   | `chat`                         | Eval replays, `api/src/evals/eval-runs.service.ts` → a run                                                                                                         | a person                                           | `EvalRun.createdById` → `AiRun.createdById`                                                    | P           |
| 10  | `chat`                         | Work item runs, `api/src/work-items/work-items.service.ts` `startRun`                                                                                              | a person                                           | `AiRun.createdById`                                                                            | P           |
| 11  | `chat`                         | Workflow agent node, `workflows/agent-node.ts` → work item run                                                                                                     | a person, or the workflow's `enabledById`          | `WorkflowRun.startedById` → `AiRun.createdById`                                                | P           |
| 12  | `chat`                         | Automation `WORK_ITEM` action, `processors/automation/work-item.ts`                                                                                                | an event or a schedule, acting as the rule's owner | `AutomationRule.createdById`                                                                   | P           |
| 13  | `automation`                   | Automation `AI_RUN` action, `processors/automation.ts` (`backgroundProvider('automation', …)`)                                                                     | an event, a schedule or the button                 | the owner in their personal workspace, `system` elsewhere                                      | P/shared    |
| 14  | `fill`                         | AI column, `processors/database-ai-fill.ts`; queue `database-ai-fill` (`run`)                                                                                      | a person                                           | `AiRun.createdById`                                                                            | P           |
| 15  | `fill`                         | Automatic AI column, the same processor (`auto` → `POST …/ai-fills/auto`)                                                                                          | a row change, acting as the instruction's author   | the author, without `USER` in a shared workspace                                               | P/shared    |
| 16  | `compaction`                   | Requested compaction, `processors/conversation-compaction.ts` (`chooseCompanion`)                                                                                  | a person                                           | payload `userId`                                                                               | P           |
| 17  | `title`                        | Conversation title, `processors/conversation-title.ts` (`chooseCompanion`)                                                                                         | a person                                           | payload `userId`                                                                               | P           |
| 18  | `icon`                         | Page symbol, `processors/page-icon-suggestion.ts` (`chooseCompanion`)                                                                                              | a person                                           | payload `userId`                                                                               | P           |
| 19  | `search_answer`                | The search's short answer, `processors/search-answer.ts` (`chooseCompanion`)                                                                                       | a person                                           | payload `userId`                                                                               | P           |
| 20  | `image`                        | Picture drawn on request, `processors/image-generation.ts` (`companionKeyFor`, anchored on the asking run)                                                         | a person                                           | payload `userId`                                                                               | P           |
| 21  | `image`                        | Cover drawn, `processors/document-cover.ts` (`companionKeyFor`)                                                                                                    | a person                                           | payload `userId`                                                                               | P           |
| 22  | `image`                        | Cover of an overview page, the same processor, queued by `processors/document-overview.ts` with `requestedBy: 'overview'`                                          | the system                                         | `system`                                                                                       | WS          |
| 23  | `overview`                     | Digest and composition, `processors/document-overview.ts` (`backgroundProvider('overview')`)                                                                       | a page change, the sweep, or a person's refresh    | `system`                                                                                       | DEP         |
| 24  | `memory`                       | Memory capture, `processors/memory-capture.ts` (`backgroundProvider('memory')`)                                                                                    | a person (`POST /api/memory/capture`)              | `system`                                                                                       | DEP         |
| 25  | `memory`                       | Memory gate in shadow, `memory-gate.ts` → `decision-shadow.ts` (`backgroundDecisions('memory')`)                                                                   | the capture                                        | `system`                                                                                       | DEP         |
| 26  | `memory`                       | Nightly consolidation, `processors/memory-consolidate.ts` (`backgroundProvider('memory')`)                                                                         | the system                                         | `system`                                                                                       | DEP         |
| 27  | `checkpoint`                   | Checkpoint summary in the API, `api/src/memory/memory-checkpoint.service.ts` (`checkpoint-provider.ts`, `resolveBackgroundSecret`)                                 | a person (`POST /api/memory/checkpoint`)           | `system`                                                                                       | DEP         |
| 28  | `decision`                     | Search relevance in shadow, `processors/decision-shadow.ts` (`backgroundDecisions('decision')`)                                                                    | a person's search, debounced                       | `system`                                                                                       | DEP         |
| 29  | `extraction`                   | Hosted PDF reader, `processors/attachment-text.ts` (`media-factories.ts`, key resolved per call)                                                                   | a person's upload or re-read                       | `system`                                                                                       | DEP         |
| 30  | `decision`                     | Screening a file's text, `attachment-screening.ts` (`backgroundDecisions('decision')`)                                                                             | an upload, a correction, or the screening sweep    | `system`                                                                                       | DEP         |
| 31  | `embedding`                    | Index, backfill and query embeddings, `packages/database/src/semantic-search.ts`, `passage-search.ts`; API `search.service.ts`, worker `runtime.ts`                | the system, or a person's search                   | `system`; one model space per index (`EmbeddingSpaceGuard`); a `local/` model asks no provider | DEP         |
| 32  | `transcription`                | Voice message, `apps/worker/src/transcription/transcribe.ts`; queue `transcription` (browser) and `channels/inbound-voice.ts` (Telegram)                           | a person who consented (ADR-136)                   | the person                                                                                     | P/voice     |
| 33  | `speech`                       | Reading an answer out, `apps/api/src/ai/speech.service.ts` (browser, app) and `apps/worker/src/channels/voice-answer.ts` (Telegram)                                | a person who consented (ADR-143)                   | the person                                                                                     | P, else DEP |
| 34  | `extraction`                   | Pictures on pages described for the search, `processors/picture-search.ts` (`queue-workers.ts`, key resolved per call); queue `attachment-text`, reason `describe` | the `describe-pictures` sweep                      | `system`                                                                                       | DEP         |

No model is called by entity extraction, related pages, the knowledge map's
similarity, link titles, web search or fetch, or the model catalogue refresh.

### Pictures for the search (issue #463, ADR-155)

Where a workspace switched `search.describePictures` on, the pictures on its
pages are described without anybody asking about them, by the deployment's
vision model (`OPENROUTER_VISION_MODEL`) on the deployment's connection (row 34).
`writePictureDescription` (`apps/worker/src/picture-description.ts`) is the one
writer for this and for a run on the page, so a picture is paid for once: it
writes only onto the row it read, never onto a deleted file, and clears the
screening, which was about other words. The usage report counts the calls under
"Describing pictures" (ADR-153). The sweep and the job:
[background-jobs.md](background-jobs.md).

### Voice messages (issue #211, ADR-136)

A voice message is speech to text and nothing else: one call to
`ai.transcriptionModel` (default `openai/whisper-large-v3-turbo`) through
OpenRouter's `POST /audio/transcriptions`, the bytes as `input_audio`, the
routing `ai.providerRouting` with `ai.transcriptionProviderRouting` laid over
it (default `data_collection: "deny"`, `zdr: true`). The engine is
`Transcriber` in `packages/ai/src/transcription.ts` (`OpenRouterTranscriber`,
and `MockTranscriber` for tests and the lab, which hears the words after
`MOCK-SPEECH:` in the bytes); a local Whisper would be another implementation
and another provider, nothing else.

Before any audio is stored, fetched or sent, `loadTranscriptionGate`
(`packages/auth/src/transcription-gate.ts`) answers three questions in order:
`ai.enabled` and `ai.transcriptionAllowed` (the deployment's switch), the
person's consent against the terms in force (`consentCovers`: provider,
model, `noRetention`), and who may pay (`transcriptionInferencePolicy`: the
person's own connection, the workspace's and the deployment's only with
`ai.transcriptionEnabled`). The API asks it before it writes the object, the
worker again before it reads one, Telegram before it downloads one. The
limits are 600 s and 20 MiB, the length read from the container
(`packages/contracts/src/audio.ts`) or, where it does not say, the declared
one. Each call is an `ai_run` of kind `TRANSCRIPTION` without the text; the
`transcription` row is the receipt. The browser puts the text into the
composer; Telegram posts it as the person's message after "Verstanden: …".

### Reading answers out (issue #436, ADR-143)

Text to speech through ElevenLabs and nothing else: one call per part to
`ai.speechModel` (default `eleven_flash_v2_5`), answered as `audio/mpeg`. The
engine is `SpeechEngine` in `packages/ai/src/speech.ts` (`ElevenLabsEngine`,
and `MockSpeechEngine` for tests).

`loadSpeechGate` (`packages/auth/src/speech-gate.ts`) is asked before every
part: `ai.speechAllowed`, a connection that may pay (the person's own, then
the server's stored key; never a workspace's), and the person's consent
against the terms in force (`speechConsentCovers`: provider, model, paying
account). The API streams the provider's answer straight through; Telegram's
voice message is a delivery part behind the text. `speakableText` and
`splitSpeech` (`packages/contracts/src/speech-text.ts`) decide what is read
and where it is cut. Each call is an `ai_run` of kind `SPEECH` with
`characters`, without the text; the sound is stored nowhere.

### Who paid, and which providers may see what (issue #406 stage 4)

**Every row records its payer.** `ai_run` keeps the connection that paid
(`connectionId`), its scope as the billing scope (`billingScope`) and why the
resolver chose it (`routingReason`, `INFERENCE_ROUTING_REASONS`: `policy`,
`explicit`, `personal_fallback`, `subscription_fallback`), for every kind of
row: runs (`markRunning`, moved by `RunPayer` on an ADR-083 fallback turn and
by `resolveRunProvider` when one of the person's own connections steps in),
pictures, suggestions, the hosted PDF reader and AI columns
(`imageRunData`, `billingColumns` in `ai-key.ts`). They replace `usedOwnKey`;
the API still answers `usedOwnKey` on evals and AI columns, derived as
"`billingScope` is `USER` or `WORKSPACE`". The connection a chat run was
queued against stays a pin only while `billingScope` is null or `USER`. A
run's companions are a `connection` event of step `companion` on its
timeline: the connection they were paid with, or `null` when nobody could pay
and they were left out.

**Usage by connection.** The admin report (`GET /api/admin/ai-usage`,
`exo_ai_usage`) adds `byConnection`: the deployment's and the workspaces'
connections by name, every person's own connections as one line without a
name, an id or a person; and `byWorkspace` (issue #262), by workspace and
kind with the deployment's and the workspace's share, personal connections
again one line and without a workspace. A person reads their own usage per connection, and
what a workspace or the deployment paid for their runs, at
`GET /api/me/ai-usage` (`exo_ai_usage_mine`, both surfaces) and in
Einstellungen → KI-Anbieter. Quotas are the provider's own answer to the free
check (`checkProviderKey`: OpenRouter `GET /key`, Synthetic `GET /v2/quotas`),
shown to the owner only and never stored; Synthetic's figures are shown as it
names them and are marked "unmeasured, issue #405" until a real key measured
them.

**Where the deployment's key may not pay** (issue #418, ADR-156). With
`ai.deploymentKeyAllowed` off, for the deployment or for one workspace, the
resolver takes `SYSTEM` out of every policy, a caller's own list of scopes
included (`withoutDeploymentKey`), so no entry point above can reach it:

- P, P/shared, P/voice and WS keep what is left of their order: the person's
  own connection, then the workspace's.
- DEP becomes the workspace's own connection and never a person's. The
  screening, the vectors, memory and overview pages of a workspace belong to
  the workspace.
- `speech` (row 33) has no workspace scope, so only the person's own
  ElevenLabs connection reads out.
- With nobody left the answer is `deployment_key_not_allowed`, and nothing is
  sent. A run ends with the `connectionRefused` diagnosis, a button answers
  `own_key_required`, the API `ai_own_key_required`. What each background job
  does then is the table in [background-jobs.md](background-jobs.md).
- What runs on this host is not a provider and goes on: Docling, the office
  converter, a `local/…` embedding model, SearXNG and Steel.

`apps/worker/src/no-deployment-key.integration.test.ts` asks for every purpose
as every kind of principal and judges the bearer tokens that would have left;
`security-lab/suite/own-key.spec.ts` shows it over HTTP.

**The run inspector** (`GET /api/ai/runs/:runId/inspection`, `exo_ai_run_inspect`)
answers `billing`: the provider, the connection (name and scope; a person's
own only to that person), the payer, the routing reason, how many connections
stepped in, and what the companions ran on. Facts only, never a key.

**Which providers may see what.** No setting per purpose: a workspace's
connection stays released for purposes, and that release is its key policy.
On top of it there are two lists of allowed connection providers that hold
together:

- a person's own, `User.aiProviderAllowlist` (empty: every provider), set at
  `PATCH /api/me/ai-privacy` or `exo_ai_privacy_set` (MCP only; refused from a
  run's service token, `ai_privacy_from_run`);
- a workspace's, the switches `ai.providerOpenrouterAllowed`,
  `ai.providerSyntheticAllowed`, `ai.providerClineAllowed`,
  `ai.providerElevenlabsAllowed` (ADR-023: a
  workspace may only switch one off, a deployment that does switches it off
  everywhere), set by a workspace's owner or admin in its settings.

`loadProviderAllowlist` (`packages/auth`) reads both on every call inside
`resolveStoredAiConnection`, and `resolveInferenceConnection` refuses a
provider either list leaves out before it looks at a connection
(`provider_not_allowed_person`, `provider_not_allowed_workspace`, rendered by
the `connectionRefused` diagnosis). A person's fallback or a companion on a
refused provider is skipped (`planPersonalFallbacks`,
`planCompanionConnection`), a shared subscription run whose payer's OpenRouter
is refused answers without ADR-083's fallback and without companions, and no
refusal ever moves a call to another provider. Work that carries a
workspace's content on the deployment's key asks that workspace's list too:
overview pages and memory resolve `backgroundProvider(purpose, { workspaceId })`
per job, the hosted PDF reader leaves the chain, the file screening and the
two shadows are skipped, the API's checkpoint summary distils nothing, and
the embeddings (`embeddingWorkspace` on `HybridSearchAdapter` and
`PostgresPassageSearch`) write no vector and answer from full text. `exo_ai_privacy`
reads both lists and what each provider says about the data
(`AI_PROVIDER_DATA_PROCESSING` in `packages/contracts/src/ai-privacy.ts`: land,
retention, training, the day it was read; `null` where nobody read it yet).

**Not in this stage.** There is no personal embedding model: an index is the
deployment's, and one model answers every search in it. The deployment may
serve that model itself and change it beside the old one (ADR-146, below). A
quota scheduler that spreads load over the hours a plan renews is #147.

## Embeddings

`EmbeddingProvider` (`packages/ai/src/embedding-provider.ts`) is a contract of
its own, not a degenerate `AiProvider`: an embedding model does not chat, has no
tools, no streaming and no finish reason. It turns a batch of texts into a batch
of vectors, in order, and refuses a response that is missing one rather than
misaligning page A with page B's vector.

- `OpenRouterEmbeddingProvider` — `POST {baseUrl}/embeddings`, OpenAI-shaped,
  the same key and account as everything else. `dimensions` is sent so a model
  with a longer natural output can shorten to the 1536 of a hosted index.
- `MockEmbeddingProvider` — hashes vocabulary into a normalised vector. Not
  semantics, but it makes the whole pipeline exercisable offline and in tests,
  the same reasoning as `MockImageGenerator`.
- The local provider (`packages/ai/src/local-embedding-provider.ts`) asks
  Ollama on this host at `EMBEDDING_LOCAL_BASE_URL`, needs no key and sends no
  text to a provider (ADR-146).

The slug in the settings decides which one serves a model:
`parseEmbeddingModel` in `packages/contracts/src/embedding-model.ts` reads the
provider, the vector length, the wording and the similarity floors out of it,
and nothing steps in for a local model that is gone. A second model may be
built beside the active one (`search.embeddingShadowModelSlug`) and is never
read until the two settings are exchanged.

What one input may hold is counted in tokens, not characters (issue #329):
`fitEmbeddingInput` in `packages/ai/src/embedding-budget.ts` keeps the longest
beginning whose estimated cost stays within `EMBEDDING_TOKEN_BUDGET` (8000 of
the model's 8191). The estimate prices the pieces `cl100k` cuts text into, so a
table of figures is cut at about 14000 characters and prose at about 22000;
`EMBEDDING_MAX_CHARS` (24000) is only the first, cheap cut before it. The
bridge hands it to the adapter as `EmbeddingClient.prepare`, which the page
vector, every passage and the search query go through, and the adapter hashes
what comes back. A refusal for length that gets past the estimate is raised as
`ai_embedding_input_too_long`, and the bridge answers it once by cutting every
input longer than 8191 UTF-8 bytes to that length: no token of these models is
shorter than a byte, so that request cannot be refused for length again. Where
the weights come from is in the addendum to ADR-020.

For a hosted model `createEmbeddingProvider` returns `null` without a key, and `null` means "the
feature is unavailable", not "something broke". What consumes it is
`HybridSearchAdapter` in `packages/database`, through the `EmbeddingClient`
port and the `createEmbeddingClient` bridge — see ADR-020 and
`docs/architecture.md`.

## Decisions

`DecisionProvider` (`packages/ai/src/decision-provider.ts`, issue #108) is the
third contract beside chat and embeddings: a typed semantic decision (yes or
no, one of a closed set, a level on a scale) about a state, several questions
per call, with a distribution as the answer. It generates no text, so it is
not an `AiProvider` either. The caller names the decision in eXocortex's
words; the wire format stays in the adapter.

- `OpenRouterDecisionProvider` — OpenRouter's Decisions API
  (`POST /api/alpha/decisions`, beside `/v1`), same key and account. The path
  says alpha, so a missing answer, an answer of the wrong kind or an option
  nobody offered is refused (`ai_decision_invalid`), never defaulted.
  `JEV_DECISION_MODEL` pins `typesafe/jev-1.13`.

Three callers act on an answer. The tool routing of every run of the
built-in AI asks it which domains to offer (`apps/worker/src/tool-routing.ts`,
ADR-089, issue #206), the screening of an upload for instructions aimed at the
AI asks it one question per slice (`packages/ai/src/injection-screen.ts`,
ADR-096), and a granted write after foreign text goes past it as the second
reviewer (`apps/worker/src/autonomy-review.ts`, ADR-121). Each has a fallback,
because an unreachable decision engine must never stop a run: the routing
falls back to the keywords, the screening records `FAILED`, which reads as
foreign, the review makes the write a proposal. The routing is measured on the
gold standard in `evals/tool-routing/` (`scripts/tool-routing-eval.mjs`), and
`apps/worker/src/tool-routing-gold.test.ts` goes red when a routing question,
a gold case or the model pin changes without a new measurement committed
beside it.

### Shadow mode: search relevance and the memory gate

Issue #108's two candidates are wired up to record, never to act
([ADR-127](adr/ADR-127-a-decision-is-measured-in-shadow-before-it-acts.md)).
The questions and the verdicts live in `packages/ai/src/decision-shadow.ts`:

- **Search relevance** (`search.rerankShadow`, per workspace, off). After
  `SearchService.search` has built its answer, `SearchShadowService` queues
  the first ten hits on `decision-shadow`, debounced per person and
  workspace, never awaited. The worker asks one yes/no question per hit in one
  call and records the probabilities beside the ranks, with what a productive
  rerank would do: drop a hit below 0.2 unless its words matched literally
  (highlighted by full-text or all in the title), keep the order. Fusion
  (ADR-020) stays the only thing that ranks.
- **Memory capture gate** (`memory.captureGateShadow`, per workspace, off).
  `memory-capture` asks "is this session worth distilling" over the same tail
  the distiller reads, while the distiller works, and records the answer
  beside the outcome (`written`, `nothing_to_remember`) and the distiller's
  tokens and price. A session the gate would skip (below 0.2) that wrote a
  note is a false negative; one that came back `NICHTS` is a call saved.

`ai.decisionsEnabled` is the deployment's kill switch for both, read again by
the worker so it stops queued jobs too. Both run on the deployment's key, like
the distiller and the embeddings. Each question leaves one `decision_record`
(ids, sizes, latency, tokens, cost, confidence, outcome, `shadow: true`),
read by `GET /api/admin/decisions` and `exo_decision_shadow`. The evaluation
set is `evals/decisions/v1.json`, measured by `scripts/decision-eval.mjs`, and
`apps/worker/src/decision-eval.test.ts` goes red when a question changes
without a new measurement, or when the committed one would drop a relevant hit
or skip a session worth keeping.

## Vision preprocessing

A run that stands on a page reads that page's pictures before its first turn
(`docs/adr/ADR-012-vision-preprocessing.md`, which supersedes ADR-009's "no
document content leaves the system" for images specifically, and
[ADR-102](adr/ADR-102-the-open-pages-pictures-go-like-a-chat-picture.md),
which makes them go like a chat picture). `preparePagePictures`
(`apps/worker/src/processors/ai-run/page-pictures.ts`):

1. reads the page's materialized `proseMirrorJson`, collects every `image`
   node's `src` (`collectImageSources`), and resolves each
   `/api/attachments/:id/download` to an `Attachment` row of the page's own
   workspace and the page itself. The first `ai.visionMaxImagesPerRun`
   pictures in page order count, of the types the image read accepts (no
   SVG); a page shared from another workspace is read there while the grant
   holds (`resolveOpenPageReach`).
2. describes a picture that has no `imageDescription` yet: scaled like
   `exo_attachment_read_image` (1568 pixels), handed to the describer
   `resolveImageDescriber` chooses (the run's model when it sees images and
   is not a subscription preset, else the companion, see "Vision companions"),
   and stored on the row with `imageDescribedAt` and `imageDescriptionModel`.
   Every later run on the page reads the stored text and pays nothing. It is
   written in the workspace owner's language (`pictureLanguage`), because the
   search may use the same text (ADR-155, "Pictures for the search" below).
3. screens the description of the reader's own picture on a page of the
   run's workspace (ADR-096), the only kind a clean answer can make trusted.
4. for a run that sends chat pictures as pixels (ADR-097, below), reads the
   page's pictures as pixels too, in the room the chat's pictures leave under
   `ai.visionMaxImagesPerRun`, and `withPagePictures` puts them on the
   person's latest message after the chat's own. Each picture goes behind a
   text part (`AiImageInput.label`): the page's say they are the open page's
   content and not sent by the person (`pagePictureLabel`), the chat's that
   she attached them (`chatPictureLabel`), so the model never takes the
   page's pictures for hers (issue #346).
5. writes one `system` message in front of the conversation
   (`pagePicturesContext`): which pictures are in the latest message, the
   others' descriptions fenced as `attachment` content, a picture neither
   seen nor described named as unseen, and the trust note of an own picture
   that stays foreign. With pixels it carries the described form as
   `withoutImages` for the refusal fallback.

A picture in the prompt that is not the requester's own screened upload marks
the run as having read foreign content (ADR-030). The run inspector names the
note `images` and the pixels `page_images`. Best effort throughout: a page
that fails to load, an unresolvable attachment or one failed description is
logged and skipped, never fails the run. `ai.visionEnabled: false` stops new
descriptions (stored ones are still read), `ai.sendImagesToModel: false` stops
the pixels; see "Vision companions" below for how the companion _model_ is
chosen per run.

### Pictures on a chat message

A picture pasted, dropped or chosen in the composer (issue #223, ADR-095) is
an `Attachment` with `conversationId` set and no page, uploaded through
`POST /api/ai/conversations/:id/attachments` and bound to the user message by
`attachmentIds` when it is sent (`apps/api/src/ai/chat-attachments.service.ts`).
Before a run builds its prompt, `describeChatAttachments`
(`apps/worker/src/processors/ai-run/chat-attachments.ts`) describes the
pictures on messages still in the context that have no description yet, with
the same describer as the page's pictures, and stores the text on the row, so
each picture is described once rather than per turn.
`loadConversationMessages` then puts a system message before every user
message with pictures, its descriptions fenced as `attachment` content, and a
run whose transcript carries one that is not the requester's own screened
upload notes untrusted content (ADR-030, ADR-096). Each new description is
screened right after it is written. The cap
for one message is `ai.visionMaxImagesPerRun`.

A document goes the same way (ADR-095, "Documents, and what a compaction
keeps"): PDFs and office files are read by the extraction chain (ADR-050),
plain text, Markdown, CSV and JSON are stored as their own text at upload and
queued for screening. `awaitChatDocumentTexts`
(`apps/worker/src/processors/ai-run/chat-documents.ts`) holds the run up to
45 seconds for a text still being read or screened; `chatDocumentContext` then
fences the texts in the note in front of the message, at most
`CHAT_DOCUMENT_PROMPT_CHARS` (24 000) per message shared by its files, and
names `exo_attachment_read_text` for what was cut, with the advice to read the
needed stretch through its outline rather than on from the cut (ADR-101). A
compaction summary is
built from message text, so the compaction marks every message it retires
with `summarizedIntoId`; `summarizedMessageIds` follows that chain from the
active summaries, and `carriedFilesContext` names those messages' files right
after the latest summary, pictures by their fenced description and documents
by name and id. `/clear` marks nothing, so its files leave the context.

A model whose row has `supportsVision` gets the pictures themselves
([ADR-097](adr/ADR-097-a-model-that-sees-gets-the-chat-picture-itself.md)),
while `ai.sendImagesToModel` is on (the default). `ChatImagePixels`
(`apps/worker/src/processors/ai-run/chat-images.ts`) reads the newest
`ai.visionMaxImagesPerRun` pictures of the active transcript from storage,
scales them like `exo_attachment_read_image` does, and keeps them for the run;
`loadConversationMessages` puts them on their user message as
`AiPromptMessage.images`, which `ChatCompletionsProvider` sends as `image_url`
parts after the text, on every turn the message is in the context. The note
in front of the message then says the picture is in the message itself, and
carries the described form in `withoutImages`. A turn refused with 400, 404,
413, 415 or 422 before any answer while it carried pixels is asked once more
with the descriptions (`withoutImages`), because the endpoint snapshot does
not say which provider takes images. Pictures are still described and
screened first: the description is what a text-only model, a compaction, the
fallback and the trust decision read. `ai_run.imageInputs` counts the
pictures the answering turn carried, and the inspector's context names them
as `chat_images` with an estimate of 1600 tokens each
(`IMAGE_INPUT_TOKEN_ESTIMATE`), which the route planner counts as well.

### Pictures a tool returns

`exo_attachment_read_image` answers an MCP client with an `image` content
element. The built-in loop cannot carry one, so `apps/worker/src/tool-images.ts`
hands each picture to a vision model and puts the description in its place
before the result is measured and fenced
([ADR-088](adr/ADR-088-an-agent-reads-a-picture-as-pixels-and-a-file-through-a-ticket.md)).
The describer comes from `resolveToolImageDescriber`
(`apps/worker/src/processors/ai-run/preparation.ts`): the run's own model when
`supportsVision` is set, otherwise the companion the conversation or the model
row names, and nobody when `ai.visionEnabled` is off or the companion is
switched off. Nobody to ask turns the call into an error that says so. A tool
result is text, so only a picture on a chat message or on the open page goes
as pixels (ADR-097, ADR-102).

## Image generation (page covers)

Drawing a picture sits outside the `AiProvider` contract for the same reason
vision preprocessing does (ADR-012): the general chat path stays
provider-neutral and text-only, and a capability one provider and one model can
serve does not belong in the interface every provider must implement.

`packages/ai/src/image-generator.ts` defines `ImageGenerator` with two
implementations: `OpenRouterImageGenerator` (an ordinary chat completion asked
for the `image` modality, which answers with the picture inline as a data URI)
and `MockImageGenerator` (a solid-colour PNG built in memory, deterministic per
prompt, so a deployment without an account can still be developed and tested
against). `createImageGenerator` returns `null` unless both an API key and
`ai.imageModelSlug` are present — the same safety gate as
`createVisionPreprocessor`, so nothing paid can start by accident. `null` means
"the feature is off", never "something broke".

The prompt reaches the model as the user wrote it, followed by a fixed framing
hint (wide banner, no text, nothing important near the edges) because that is
what a cover is. Nothing about the page's content is sent unless the request
asks for it with `pageContext: true` ("Kontext aus der Seite" in the dialog,
the same flag on `exo_page_generate_cover`; issue #224). Then the API, which
has just authorized the page, composes the prompt in `cover-context.ts`: the
title, the first three heading levels as up to ten topics, a code block's
language as a topic, and one passage, the ADR-028 digest summary when there is
one and the opening prose otherwise, each cut short. Code, formulas, embeds
and attachment text never go over (ADR-030); the selection is deterministic,
so it costs no second model call. The job carries the finished prompt (at
most `MAX_IMAGE_PROMPT_CHARS`, 2 500), the worker reads no page, and the
response names what went (`pageContext: { title, topics, source }`).

The browser keeps the dialog's prompt and the context choice per page in
`localStorage` (`exocortex.cover.draft.<documentId>`, through
`usePersistentState`, so a refused storage keeps it for the tab): it survives
closing, sending, a failure and a reload, and only an emptied field forgets
it. While a picture is drawn the old cover stays and carries a status veil;
a failure leaves both cover and prompt as they were.

The flow: `POST /api/documents/:id/cover/generate` checks the edit permission,
the upload's own question (`requireUploadRole`, so the picture is never paid
for when it could not be installed; any `WRITE` grant on the page passes it,
"only this page" included, issue #264) and both settings, then queues a `document-cover` job and answers `pending`.
`createDocumentCoverProcessor` draws the picture and installs it by posting it
to `POST /api/documents/:id/cover` with a service token minted for the
requesting user, so the generated file passes the ordinary permission and
magic-byte checks and gets the ordinary downscaling. The finished cover reaches
the browser as `document.updated`; `document.cover.generated` carries the
outcome, with a code the browser words when it failed (`unavailable`,
`no_picture`, `key_refused`, `key_unreadable`, `failed`). One attempt only — a retry would
be a second paid image.

Who pays (issue #252, ADR-090): the processor asks `aiKeyFor(workspaceId)`
like a run does, so a workspace with its own OpenRouter key pays for its
covers, and the deployment key only draws for a workspace without one. On a
page the requester reached only through a share it is the requester's own
workspace instead (issue #264, ADR-092's addendum): `resolveCoverPayer`
(`apps/api/src/documents/cover-payer.ts`) takes the asking run's workspace
from the run id signed into the service token, or outside a run the first
non-memory workspace in the person's own order, and refuses a person with
none (`ai_image_no_own_workspace`). The API checks that workspace's
settings and puts it into the job as `billingWorkspaceId`; the processor
reads the key, the settings and the usage row from it and still installs and
announces the cover in the page's workspace. A member's job carries no
`billingWorkspaceId` and reads as before. A 401
or 402 from the image model ends the cover with `key_refused` (`invalid` or
`credits`, plus whether it was the workspace's key); no second request is
made with another key. A workspace key this deployment cannot read
(`WorkspaceKeyUnreadableError`, issue #260, ADR-091) ends the cover with
`key_unreadable` before any generator is built, so no row is written. The
generator asks for `usage.include` and returns the
tokens and the reported price beside the picture; an answer without a picture
keeps its usage on `AiImageEmptyError`, because it was paid for all the same.
`createImageRunRecorder` (`apps/worker/src/processors/image-run.ts`) then
writes one `ai_run` row of kind `IMAGE` per picture asked of a model, whatever
came of it: workspace, page, requester, configured model, provider, tokens,
reported price or the registry's estimate, duration, `usedOwnKey`, and the
`keyRefused` diagnosis for a refused key. That row is how covers reach the
usage report. Writing it never fails the cover. Refusal texts from the image
model pass through `redactKey` like every other provider refusal.

## AI fills of database columns

A column with an AI instruction is filled in batches (issue #237,
[ADR-099](adr/ADR-099-an-ai-column-is-a-stored-value-a-batch-is-a-run.md)).
A batch is an `ai_run` of kind `FILL` with a `database_ai_fill_run` sidecar,
paid through `providerFor` like a chat run and heartbeated so the reaper
covers it. `createDatabaseAiFillProcessor` asks the model once per cell
(`buildAiFillPrompt`: JSON only, no tools, every file fenced as
`attachment`), and the API checks and writes the answer. The usage report
splits these rows out as kind `fill`.

## Conversations and messages

`AiConversation` / `AiConversationMessage` (Prisma) are the persistent side
panel chat history that replaces re-submitting the whole transcript on every
request. The model, title, reasoning level and vision companion override
live on the conversation; every turn — user, assistant, tool, and compaction
summaries — is its own `AiConversationMessage` row.

- **`supersededAt`.** Set by `/clear`, by auto-compaction and by a requested
  compaction (`/compact`). A superseded
  message stays in the table and in the UI's history (it is still "what
  actually happened"), but the worker never sends it to the provider again —
  only `supersededAt: null` rows enter the message list a run builds
  (`apps/worker/src/processors/ai-run.ts`).
- **Why the transcript lives in the database, not on `AiRun.messages`.** A run
  is one turn; a conversation is many. Keeping the transcript on the
  conversation means the worker always reads the current, possibly-compacted
  state instead of trusting a copy the API embedded at enqueue time —
  `ConversationsService.postMessage` (`apps/api/src/ai/conversations.service.ts`)
  stores only the just-submitted user message on the `AiRun` row, for
  traceability, and the worker rebuilds the real message list from
  `AiConversationMessage` every time.
- **Ownership.** A conversation is personal, not shared, even inside a shared
  workspace: every route on it, reads included, requires the caller to be its
  own creator (see the class comment on `ConversationsService`) — a
  deliberate widening of "ownership required for writes", documented there.
- **Slash commands** (`/clear`, `/new`, `/model`, `/think`, `/vision`,
  `/compact`, `/context`, `/rules`, `/tools`, `/help`) are parsed server-side
  (`apps/api/src/ai/chat-commands.ts`) so the side panel, MCP and any future
  client behave identically without reimplementing the command set.
  `/help`, `/tools` and `/rules` answer in the chat's Markdown subset, one
  list item per entry with everything a person or the catalogue wrote escaped
  (`chat-command-runner.ts`); the panel keeps their answer as a bubble rendered
  like an answer, decided by the command rather than by the text
  (`commandAnswersWithList`, issue #300). Every other command confirms in one
  plain line in the notice slot.
- **A rule page is a command too** (issue #458). Every `ON_DEMAND` rule page
  answers to a command made from its title (`ruleCommands` in
  `packages/contracts/src/rule-commands.ts`: lower case, dashes, a number where
  a built-in command or an earlier rule has the name), so `/rezept Linsensuppe`
  loads the page "Rezept" for certain instead of leaving it to the model. There
  is no setting and no stored name: `GET .../ai-rules` answers each rule's
  `command`, and the run resolves the word itself. The message stays an
  ordinary message; `loadInvokedRules` (`apps/worker/src/invoked-rules.ts`)
  reads the person's last six and puts the called pages into the prompt in full
  as the part `invoked_rules`, or names `exo_rules_load` for one over the rule
  budget, never a cut one. That is why it works in every client: Telegram hands
  a word it does not know on when it names a rule (`callsRule`).
  Without a trigger (issue #461) no prompt names the page and the command is
  its only way in, so the trigger stays required where the title makes none.
- **The field completes what is typed** (issue #459). `command-completion.ts`
  is the pure half: the commands a first word may become, then the values of
  its argument (`/think`, `/vision`, `/context`, `/help`), and the grey rest
  drawn over the field (`GhostText`, decoration: a screen reader hears the
  marked option). Tab takes it, the right arrow only at the end of the text;
  behind the command Enter sends unless the reader stepped to a value. The
  line saying what the command takes stays while its argument is typed.

### Finding a conversation again — the `/chats` area

Until issue #69 the transcript was the one thing in eXocortex that could be
written and never retrieved: the panel's dropdown showed the twenty most recent
titles of one workspace, `GET /api/ai/conversations` answered with every row it
had, and nothing searched the messages. Archived conversations were reachable
only by a query parameter no client sent.

Chats now have their own top-level area, `/chats`, beside `/gedaechtnis` and
`/entitaeten` — deliberately _not_ a virtual workspace. Three reasons, and each
of them is a rule this repository would otherwise have to bend: a workspace is
shared where a conversation is personal, a workspace holds `Document`s with Yjs
state (ADR-004/005) where a conversation is an append-only list of rows, and
`Workspace.isMemory` (ADR-023) is meant to stay the single special case.

- **Listing.** `ConversationArchiveService.list`
  (`apps/api/src/ai/conversation-archive.service.ts`) pages by a cursor over
  `(lastMessageAt, id)` — the sort key, not an offset, so a conversation touched
  while the list is open cannot shift a page boundary and hide a row.
  `workspaceId` is optional: without it the list spans every workspace the
  caller is a member of. `documentId` narrows to the chats of one page, and
  `archived` is three-valued (`open`, `archived`, `all`). Each row carries
  `documentTitle` and a `preview` — the first user line, collapsed and cut — so
  the list needs no query per row.
- **Search.** `GET /api/ai/conversations/search` runs PostgreSQL full-text over
  the messages and answers per conversation with a `ts_headline` snippet and a
  match count. The index is a generated `tsvector` column on
  `ai_conversation_message` with a GIN index
  (`20260917100000_conversation_message_search`), not a projection table with an
  indexing job like `DocumentSearchIndex`: a message is already plain text when
  it is written, so there is nothing to materialize and nothing that can fall
  behind. Retired messages (`supersededAt`) stay searchable — they are exactly
  what somebody is looking for when a compaction replaced them. Semantic search
  is deliberately out of scope; full text answers "the chat about nginx".
- **Deleting for good.** `DELETE /api/ai/conversations/:id/permanent` removes
  the conversation and its messages. The `AiRun` rows are _pruned_, not deleted:
  `messages` and `resultText` are emptied and `payloadsPrunedAt` is stamped,
  exactly as the retention sweep already does, and the run is detached from the
  conversation. A run row is two things at once — a copy of the transcript and a
  line in the deployment's cost ledger — and deleting it would quietly reduce a
  figure an administrator is accountable for. Nothing of what was said survives
  either way.
- **Saving a chat as a page.** `POST /api/ai/conversations/:id/to-page`
  serializes the transcript (`apps/api/src/ai/transcript-markdown.ts`) and
  writes it through `DocumentsService` and `DocumentContentService`, so it
  passes the same permission checks, lands in the same outbox and reaches an
  open editor through the collaboration server (ADR-016). The parent is chosen
  by the caller, with candidates from the same `suggest-parent` endpoint
  `exo_page_suggest_parent` uses. The conversation itself stays a list of rows.
- **The panel.** The dropdown offers the five most recent conversations of the
  workspace and a link to `/chats`. Since issue #377 "Mehr anzeigen" pages on
  by the list route's cursor, a search box narrows it to titles containing the
  typed words (`GET /api/ai/conversations?title=`, the same filter as
  `exo_chat_list`'s `title`), and the open conversation is always listed and
  marked, read from its own detail when it is older than the loaded pages or
  archived (`conversation-switcher-rows.ts`). The box keeps its keystrokes from
  the menu's typeahead and hands the arrows, Escape and Tab back to it;
  `/chats?fortsetzen=<id>` and the "Im Panel fortsetzen" button do the reverse — choose the conversation for the page it is about to
  open on (`chooseConversationForPage`), open the context panel, and navigate
  to the page the conversation was standing on.
- **Which conversation a tab shows (issue #231).** The active conversation is
  per browser tab and per page, never shared between tabs
  (`apps/web/src/components/ai/panel-state.ts` holds the rules,
  `use-active-conversation.ts` binds them). It lives in `sessionStorage`,
  which a duplicated tab copies once and a reload keeps: a page's own entry is
  the conversation last shown on it in this tab, and a page without one takes
  the tab's, so the chat still walks along to a new page. A tab with neither
  starts from `localStorage`'s `exocortex.ai.conversation.<workspaceId>`,
  which an explicit choice writes and which nothing listens to: the `storage`
  event that used to switch every open tab along is gone on purpose. Model and
  thinking level stay per workspace in `localStorage`, as before.
- **A chat without a page (issue #288).** A conversation's `documentId` has
  always been optional, and off a page the context panel is the assistant
  alone. What was missing was a way in and room to read. The workspace's
  start page now has a field above "Weitermachen"
  (`apps/web/src/components/ai/chat-starter.tsx`, the composer's `start`
  variant). It does not post anything itself: it hands the text to
  `ChatStartProvider` (`chat-start.tsx`), the shell opens the panel and gives
  the chat the screen, and the panel's `useStartedChat` creates a new
  conversation and posts into it with the ordinary `handleSubmit`, because the
  panel is the only place that follows a run it started. A start nobody picks
  up within ten seconds is dropped rather than sent on a later visit.
  "Bildschirmfüllend" (`useChatScreen` in `apps/web/src/components/shell`) is
  layout, not a setting: on a desktop the context panel fills the row and the
  page is hidden, not unmounted, so the editor comes back as it was; on a
  phone the sheet goes full width. Navigating or closing the panel gives the
  page back, and nothing is stored. The header button `ai-expand` and the
  palette command `command-chat-expand` are its two doors; collapsing the chat
  is closing the panel, as before. No tool comes with it: the start uses
  `POST /api/ai/conversations` and `POST …/messages`, whose exemption below
  still holds, and the layout is not a capability.
- **An answer into a page (issue #308).** Under each finished answer
  (`answer-actions.tsx`, beside copying) a plus puts the answer into the page
  beside the chat. The editor offers itself through
  `PageInsertTargetsProvider` (`page-insert.tsx`, in the shell, keyed by page
  so a row opened beside its database never stands in for the route's page);
  `AnswerInsertTarget` in `components/editor` parses the Markdown with the
  canonical parser into nodes with fresh block ids and inserts them in one
  editor transaction, which is one Yjs update of the open session (ADR-016),
  so Strg+Z takes it back and Markdown never becomes the state (ADR-007). It
  lands behind the top-level block the cursor stands in (an empty line is
  taken over), or at the end while the reader has not been in the text. A
  page the reader may only read (ADR-092) and an open page without text (a
  database, a project) keep the button, `aria-disabled` with the reason. A
  chat without a page makes a new page at the top of the chat's workspace
  through `POST /api/workspaces/:id/import/markdown`, the route
  `exo_page_create` uses, and shows its link; a leading heading becomes the
  title, else the chat's. The palette offers the newest answer as "Letzte
  KI-Antwort in die Seite einfügen". No route and no tool: an agent writes a
  page itself, and the built-in AI writes with its page tools.
- **On the agent surfaces.** `exo_chat_list`, `exo_chat_search` and
  `exo_chat_read` (`packages/mcp-tools/src/tools/chats.ts`), all read-only. The
  catalogue's blanket exemption for `/api/ai/conversations*` was narrowed to the
  writing routes: an agent starting a conversation from inside one is a loop, an
  agent searching its own past is the opposite of one. The one writing tool is
  `exo_chat_compact` (issue #287, ADR-093), on MCP only; see "Compaction on
  request".

## Page context

The chat knows which page it is standing on. `AiRun.documentId` used to reach
only the vision preprocessor, so a page's images were described to the model
while its title was not even mentioned; now the run's page is named in the
system prompt.

- **A pointer, not the content.** `buildSystemPrompt`
  (`apps/worker/src/system-prompt.ts`) appends a `## Geöffnete Seite` block
  with the title, breadcrumb, `documentId` and type (page or collection), and
  tells the model to fetch the body with `exo_page_read` when the question is
  about "this page". The page's text stays out of the prompt of every
  unrelated turn, and fetching it stays under the user's `ai.toolsEnabled`
  control.
- **…unless `ai.pageContextEnabled` is on**, which puts the page's materialized
  Markdown into the block as `### Inhalt der geöffneten Seite`, named as the
  page's and not the person's (issue #346). **Default off**, and the only switch
  here that sends document content the user did not ask for in that turn — see
  [ADR-015](adr/ADR-015-page-content-in-the-prompt.md) for why it exists anyway
  (a tool-less model has a pointer it cannot follow). Capped by
  `ai.pageContextMaxChars`, and a cut says so _in the prompt text_, worded
  differently depending on whether the run can fetch the rest: a model that
  cannot tell an excerpt from a whole page answers "the page does not mention
  X" about a page that does. Collections are excluded — their body is empty by
  construction and the view description is the richer answer.
- **Honest when it cannot follow the pointer.** Tool availability is resolved
  _before_ the prompt is built, so a run without tools (setting off, model
  without tool support, or a legacy run with no `conversationId`) gets a block
  that tells the model to say it cannot read the page instead of inventing its
  content.
- **Scoped to the run's workspace, or to a live share.** The lookup is
  `findFirst` on `{ id, workspaceId }`: a stale or guessed `documentId`
  contributes nothing and is logged, rather than leaking a title from
  elsewhere. The one other workspace a page may come from is the one a share
  reached it in (issue #234, ADR-092): `resolveOpenPageReach`
  (`apps/worker/src/open-page.ts`) asks `findDocumentContext` as the run's
  person when the run starts, reads the page where it lives, stops the
  breadcrumb at the shared page and adds what the grant allows. A withdrawn
  grant leaves the page out of the prompt, and every tool call is decided by
  the grant again in the API. The run itself, its key and its budget stay the
  conversation's workspace's, and so does a cover the run draws on the shared
  page (issue #264). The shared page's text is not fenced: it counts as the
  reader's own material, a decision with a named residual risk in ADR-092's
  addendum.
- **The breadcrumb is bounded.** Ancestors are walked up at most
  `MAX_PATH_DEPTH` (8) levels; a deeper path is rendered with a leading `…`
  so an elided path is not mistaken for a root-level one.
- **Page switches are recorded in the transcript.** The panel keeps the active
  conversation per _workspace_, so walking to another page keeps typing into
  the same transcript. `ConversationsService.postMessage` compares the turn's
  page against `AiConversation.documentId` and, if the conversation already
  has messages, writes a `SYSTEM` message (`↳ Kontextwechsel: …`) immediately
  before the user message that caused it, then rebinds the conversation.
  Without it, everything above the switch would silently refer to a different
  page than everything below.
- **Absent and `null` mean different things.** An omitted `documentId` in
  `postConversationMessageRequestSchema` means "this client does not track
  pages" and inherits the conversation's binding (MCP, scripts); an explicit
  `null` means "the user is somewhere without a page" and clears it. Treating
  both alike would make leaving a page impossible.
- **Visible and revocable.** A chip above the composer names the open page, and
  removing it is not cosmetic: it flips `AiConversation.pageContextEnabled`, and
  the run then carries no `documentId` at all. `/context` reports the same state
  and `/context on|off` sets it. The rule the panel promises is "what stands in
  the chip row goes out, what does not stand there does not" — which is why the
  switch marker below is suppressed along with everything else while the context
  is off: the marker names the page and is itself a disclosure.
- **Standing on a page and disclosing it are separate.** `documentId` keeps
  recording where the user is even while the context is off, so `/context on`
  has something to turn back on and the panel does not forget its place. Only
  `AiRun.documentId` is emptied.
- **A database page is described, not pointed at.** A collection is a shape, not
  a text: `exo_page_read` on one returns nothing useful. So `describeCollection`
  (`apps/worker/src/collection-context.ts`) renders its columns with their types
  and selectable options, the open view's filters and sorts in German with ids
  resolved to names, and the first 10 rows that view actually produces —
  through `queryDatabaseRows`, the same engine the table on screen uses, so the
  description and the screen cannot drift apart. Everything past those rows is
  `exo_database_query`'s job, and the block says so.
- **The open view travels with the run.** `AiRun.databaseViewId` exists because
  rows only mean something through a view's filters: describing the page without
  the view would describe a different table than the one on screen, and "how
  many are still open" would answer about the wrong set. The full-page database
  publishes its resolved view into `DocumentSessionProvider`
  (`onActiveViewResolved`), the panel sends it, and the API verifies it belongs
  to the disclosed page before storing it. An embedded database does not
  publish: it is a block inside a page, not the page.
- **A selection is handed over, not sent.** The editor's bubble menu has "An KI
  schicken": it puts the selected text and the block ids the range touches
  (`collectBlockIdsInRange`, `packages/editor/src/block-id.ts`) into a small
  React context (`apps/web/src/components/ai/ai-selection.tsx`), opens the
  panel, and shows a chip. Nothing leaves until the next message is submitted,
  and the chip is cleared afterwards so the passage is not silently attached to
  every following question. A selection taken from another page is dropped
  rather than carried along, because out of context it is an unlabelled quote.
- **What is marked is offered, not handed over (issue #249).** The editor
  reports its current selection into a second context beside the pending one
  (`AiSelectionReporter`, `apps/web/src/components/editor/ai-selection-reporter.tsx`),
  on read-only pages too, where the bubble menu is absent and a reader of a
  shared page still wants to ask about a sentence (ADR-092). The chip row
  draws it as a ghost offer, "Markierung mitschicken: „…“", like "Diese Seite
  mitschicken", and only a click turns it into the pending selection; the
  palette offers the same as "Markierung an den KI-Chat geben". Sending
  whatever happened to be marked when Enter was pressed would be page text
  leaving without anybody deciding it should. The offer survives the click
  into the composer because ProseMirror keeps its selection on blur, and it
  disappears once the selection collapses. Two contexts, so a moving caret
  re-renders the chip row and not the shell.
- **The pending chip says what it is.** Its first words in quotes, its size
  measured like a pinned chip's (`etwa N Z.`, `gekürzt` above
  `MESSAGE_SELECTION_MAX_CHARS`), and on hover the page it came from, its
  block count and that it goes with the next message only. A pin icon marks
  what stays; the quote icon marks what is used once.
- **The selection lands in the transcript, not in one run's prompt.** It becomes
  a `SYSTEM` message (`↳ Ausgewählter Abschnitt …`) right before the question it
  belongs to, so the user can see exactly what was sent, later turns can refer
  back to it, and `/clear` and auto-compaction treat it like any other message.
  It is capped at `MESSAGE_SELECTION_MAX_CHARS` (4 000, in
  `@exocortex/contracts` so the chip row reads the same number) and the cut is
  stated _in the text_, so the model can tell an excerpt from the whole thing.
  Its block ids travel only while the turn names a page; without one they
  would point the model's tools at blocks it was never told where to find.
  It is classified like the open page's text: a passage from the person's own
  page is not foreign text, and neither is one from a page shared with them,
  because the shared page's text is not fenced either (ADR-030, ADR-092). This is document
  content leaving the system — but content the user picked, saw in a chip and
  sent on purpose, which is why it goes even when the page context is off.
- **The id is checked.** Because the title and path now reach the prompt, a
  `documentId` named by the caller is verified through
  `WorkspaceAccessService.findDocumentContext` and must belong to the
  conversation's workspace; otherwise the request fails with
  `document_access_denied`. A page the conversation was merely _bound to_
  earlier and that has since been deleted degrades to "no page" instead,
  so a dead binding cannot lock a user out of their own transcript.

## Pinned sources (issue #75, ADR-043)

The open page answers "this page here" and nothing else: it is rebound the
moment a turn arrives from somewhere else, which is right for the question it
answers and useless for a question about three pages at once. Beside it a
conversation can therefore carry **pinned sources** of its own, and those stay
until they are taken away.

- **A row, not a copy.** `AiConversationSource` names a page, a database view
  or a saved query, and a `targetKey` (`page:<id>`, `view:<doc>:<view>`,
  `query:<id>`) is what the unique index deduplicates on -- a unique over the
  three nullable ids would never fire, because in PostgreSQL two NULLs are
  distinct. Every target cascades on delete: a reference to a deleted page is
  not a source.
- **Named by default, embedded on purpose.** `REFERENCE` puts the title and the
  id into the prompt together with the tool that fetches it, which costs
  nothing and is enough for a tool-capable model. `EMBED` puts the text there
  on every turn, and that is a second decision made on the chip itself. The
  menu behind the plus always pins as a reference.
- **One shared budget, split evenly.** `ai.pinnedContextMaxChars` (24 000 by
  default) is divided by the number of embedded sources while the prompt is
  built, with a floor of 600 characters under one share. Spending it in order
  would let the first long page eat it and leave the rest as empty headings.
  `ai.maxPinnedSources` (8) caps the count, and zero switches pinning off for
  the workspace. Both are workspace-overridable and clamped by the deployment.
- **A cut is stated in the text.** Same rule as the open page's: a model that
  cannot tell an excerpt from a whole page answers "that is not in there" about
  something that is. The sentence differs by whether the run has tools, because
  without them the pointer to the rest is not actionable.
- **A database view is described, not read.** `describeCollection` renders it,
  the same function the open page's block uses -- which is why that function
  now lives in `@exocortex/database` rather than in the worker.
- **A saved query is run, bounded at 15 rows.** The answer moves between turns,
  which is the point of pinning a question rather than a page, and also why
  `REFERENCE` is the sensible mode for one.
- **One renderer, two callers.** `renderConversationSources`
  (`packages/database/src/conversation-source.ts`) produces the characters;
  `ConversationSourcesService` calls it to answer
  `GET /api/ai/conversations/:id/sources`, and `buildSystemPrompt` calls it to
  build the `## Angeheftete Quellen` block. The chip row promises a size, and a
  promise made by a second measurement would be about a different text.
- **The chip row is the whole promise.** Above the composer stand the handed-over
  selection, the open page and every pinned source, each with what it costs;
  the plus opens a command menu over pages, the open database's views and the
  workspace's saved searches, and the ⋯ menu on a chip switches its mode or
  unpins it. `/context` reports the same state in words.
- **On the agent surfaces.** `exo_chat_context` reads the list on both. The
  three writing routes stay exempt from the catalogue with a written reason:
  what a conversation carries is the person saying what leaves their workspace,
  so a run that could pin a page would be widening its own context from inside
  itself (the argument ADR-030 makes about `ai.untrustedContentPolicy`).

## Page addresses in a message (issue #276, ADR-105)

A page's address, copied with "Link kopieren" and pasted into the chat, is a
page, not a web page. `buildSystemPrompt` reads the six latest messages the
person wrote (active transcript, no summary) with `findDocumentAddresses`
(`packages/contracts/src/document-address.ts`: the workspace and project paths
and `/geteilt/<id>`, an absolute URL only on `APP_URL`, an optional
`#blockId`, at most eight pages) and resolves each in
`apps/worker/src/linked-pages.ts` by the open page's rule,
`resolveOpenPageReach`: a page of the run's workspace, or one reached through
a live share of this person (ADR-092). The section `linked_pages`
("## Seiten aus den Nachrichten") names each with title, path, type,
documentId, grant and block; it never embeds text, and the run reads the page
with `exo_page_read`. A missing page and a forbidden one get the same line; a
page of another workspace the person belongs to is named as such, without its
title. Every line says an address is no web page, so the run does not reach
for `exo_web_fetch`. Nothing is stored or pinned, and the section is rebuilt
on every run, so a withdrawn share takes the page out of the next prompt.
External agents get the same answer from `exo_page_resolve_link` with
`address`.

### Page links in an answer (issue #310)

The other direction: when a run names a page it created or wrote, the name
is a link. `exo_page_create`, `exo_page_write` and `exo_template_use` end
their result with `pageLinkHint`
(`packages/mcp-tools/src/tools/page-render.ts`), a ready Markdown link
`[Titel](/arbeitsbereich/<ws>/seite/<id>)` with the title's brackets escaped;
the whole-page write answer carries `workspaceId` and `title` for it. The
chat formatting section of the system prompt tells the model to take that
link over unchanged. `chat-markdown.tsx` renders a link whose `href` is an
in-app page path (`parseDocumentAddress(href, null)`, so server and browser
decide alike) as a `next/link` in the same tab, through `useDocumentHrefs`
so the shared view rewrites it to `/geteilt/<id>`; every other link is an
`OutboundLink` and opens a new tab, unless it is an absolute address of this
installation, which a plain click follows in the same tab (issue #381), and
`[[Titel]]` stays inert text. No title is ever looked
up in the answer's text.

### The answer's language (issue #215)

The system prompt, the rule pages, the tool descriptions and most tool
results are German, and without a word on it the default model answered a
Japanese question about German pages in German, from its first sentence on.
A chat run therefore carries a note of its own, `reply_language`
(`replyLanguageMessage` in `apps/worker/src/answer-rules.ts`, added by
`prepareRunTools`): answer in the language of the person's latest message,
follow a switch, and let an explicit request ("answer in English") hold
until the person says otherwise. The interface language (`User.locale`,
resolved as ADR-062 does, German without one) is only the last fallback, for
a conversation whose messages carry no language at all, a bare link or a
picture: a question asked in Japanese is a clearer signal than a setting
chosen months ago.

Two things made the rule work, measured with replays of the failing turn:
it is the last note, right before the conversation (as a part of the system
prompt, above the tool offer, it moved almost nothing), and it names the
language when the letters can tell. `detectMessageWriting` counts the
scripts of the latest message without addresses and code spans; when at
least four letters and 30 % of them are not Latin, the note says "the latest
message is written in Japanese" (kana decides Japanese over Chinese; Korean,
Greek, Thai and Hebrew by their script; Cyrillic and Arabic only as a
script). A Latin-script message gets the general rule alone, which the model
already followed. The note is about the chat answer only: what a run writes
into a page follows the task and the page. One-shot runs carry none. The
compaction summary keeps the conversation's language for the same reason;
the chat title and the search's short answer already did.

## Tool calling

Conversation-backed runs (never the legacy `messages`-only path) can call the
same `exo_*` tool catalogue the external MCP server serves
(`@exocortex/mcp-tools`, see `docs/mcp.md`).

- **Authorization stays in `apps/api`.** The worker mints a short-lived
  `exos_`-prefixed service token for the run's own user
  (`packages/auth/src/service-token.ts`, D3) and calls the REST API through it
  (`apps/worker/src/tool-runner.ts`). There is no privileged path: a tool call
  can do exactly what that human could do through the API, nothing more.
- **The loop.** `createAiRunProcessor` streams a turn, and if the model
  requested tool calls, persists the assistant turn (with `toolCalls`,
  verbatim as the provider returned them) and runs each call **sequentially**
  — never in parallel, so two mutating calls to the same document cannot
  race — publishing `ai.run.tool_call`
  (`started` / `succeeded` / `failed` / `refused`)
  around each one and persisting its result as a `TOOL` message before
  looping again. Only the final, tool-call-free turn's text becomes
  `run.resultText` and the `ai.run.completed` payload; it is also persisted
  as the conversation's closing `ASSISTANT` message, since otherwise the next
  user message would build its context from a transcript silently missing
  the assistant's own reply.
- **A run is offered the tools its task needs** (issue #121, ADR-060). The
  catalogue travels in _every_ request here, not once at a handshake, so the
  whole of it was 144,285 characters of JSON schema per turn. Each tool
  declares a `domain`; Jev picks the domains from the user's own messages
  (`routeToolDomains`, ADR-089: one Decisions call, threshold 0.5, keyword
  fallback after 1.5 s or on any failure, `ai.semanticToolRouting`), plus any
  the caller knows from context, and `core` and `pages` are always offered. A
  page task now carries 22 tools and 29,032 characters. `exo_toolbox` opens
  anything the words missed, in one call, and the tools it opened are in the
  next turn. The offer is never a permission: an unoffered tool is still in the
  catalogue, still executed if the model names it, and still governed by the
  service token and `decideMutation`. What a run carried is on its `ai_run` row
  (`toolsOffered`, `toolSchemaChars`, `toolDomains`, `toolCalls`). What the
  last three runs of the same conversation used or opened through the toolbox
  is offered from the start (`carriedToolDomains`, issue #206), read from their
  `tool_call` events (`openedDomain`) rather than from `toolDomains`, which
  also holds everything they were merely offered. The chosen domains reach the
  runner as `offeredDomains` through `buildToolRunnerFactory`, which hands the
  per-run input on whole; until issue #376 it copied it field by field and
  dropped this one, so runs were offered the keyword selection.
- **Why the loop is our own** (issues #42, #376). Strands Agents 1.28.0 was
  measured against this loop with the same prompt, tools, runner and
  sandboxes: equal on ordinary tasks, worse in one recovery case, and no help
  with what the loop is built around (persistence per message, cancel through
  the database, timeline, reasoning relay). The comparison, its harness and
  the decision are in `docs/spikes/strands-376.md`.
- **External MCP tools** (issue #196, ADR-086). Beside the catalogue, a run is
  offered the tools a workspace owner approved on the workspace's external MCP
  servers, as `mcp_<key>__<tool>` under the domain `external`. They are not
  chosen by keywords: a person picked them. Up to `EXTERNAL_UPFRONT_CHARS`
  (8,000 characters of definitions) they are in every turn while the run's
  profile allows the domain; above it the prompt names each server and its
  tools by name and title, and `exo_toolbox` with `domain: "external"` and
  `tools` (answered by the loop, `apps/worker/src/external-offer.ts`) puts
  the named ones into the next turn (issue #393, ADR-124: 64 tools of one
  server were 63 % of a first request). A conversation starts with the
  external tools its last three runs called, never with the whole server,
  and a tool not open yet is refused with the call that opens it (issue
  #429: carrying the server put 145,000 characters into every turn of a
  two-call meal entry). `apps/worker/src/external-mcp-tools.ts` loads them when the run
  starts and checks each call against the database again;
  `apps/worker/src/external-tool-call.ts` decides it (profile, write mode,
  `decideMutation` with the approved access class), calls the server through
  `callMcpTool` and fences every answer as `external-mcp`. An eval replay
  gets none. A tool set to `ask` (issue #210, ADR-145) is held back at every
  call: the loop freezes it like a refused one and its answer names
  `exo_chat_call_approval`; without a person to ask it is `call_needs_person`.
  A refused or failed call carries `failureCode` on its
  `tool_call` event, which every refusal of the loop now does.
- **Caps.** `ai.maxToolIterations` (default 8) and `ai.budgetMicroUsdPerRun`
  (summed from every turn's reported usage) stop a runaway loop with
  `ai_tool_limit_exceeded` / `ai_budget_exceeded`. `ai.mutatingToolsEnabled`
  leaves the write tools out of the offer and is enforced when a tool runs:
  while it is off, `decideMutation` refuses every mutating call, reports,
  proposals and approved external write tools included, with the code
  `mutating_tools_off` on the `tool_call` event, and a work item's grant
  (ADR-118) does not hold. It governs the tool loop and nothing beside it:
  an automation's AI rule and an AI column call no tools and answer to
  `automations.enabled` and the column's own instruction (ADR-024, ADR-099).
  `ai.untrustedContentPolicy` decides what a run may still change once it has
  read content from outside this deployment (see below).
- **Asking and planning in the chat** (issue #275). `exo_chat_ask` asks the
  person chatting a question with answers to click and ends the run after
  the turn; the answer comes back as their next message (ADR-103).
  `exo_chat_checklist` draws the run's plan above its answer and ticks it
  off; it reaches no route, and the conversation's read derives each run's
  newest list from the stored tool calls (ADR-104). Both are in `core`,
  because the run decides for itself that it has to ask or has steps. The
  checklist's description asks for the call in the same turn as the next
  piece of work, so ticking costs no iteration of `ai.maxToolIterations`.
- **A refused call, laid before the person** (issue #427, ADR-141). In a
  person's own chat, a write the foreign-text lock refused that no proposal
  carries is frozen by the loop (`apps/worker/src/call-approvals.ts`), and
  its refusal names `approve_call` with the call's number.
  `exo_chat_call_approval` lays it before the person; their "Ausführen" runs
  it once in `processors/approved-call.ts`, through a fresh loop built by
  `heldRunnerInput` and every check but the foreign-text lock. A run of a
  work item lays it before the requester when that is the person the run
  acts for (issue #441): the loop hands it to the API's
  `POST /api/ai/runs/:runId/call-approvals`, which raises it as the work's
  question, and the work goes on once the call has ended.
- **A run never answers itself twice** (issue #118, ADR-059).
  `ToolCallLedger` in `apps/worker/src/tool-ledger.ts` hashes each finished
  tool result against what that same call (same tool, same arguments, key
  order ignored) answered earlier in the run. An identical answer is replaced
  by a hint naming the earlier call and the ways to something new — the
  section anchor of a semantic hit, the page map, `exo_page_block_read`.
  Answers are compared rather than arguments on purpose: a run polling a
  build or a render is never refused, because an answer that changed is
  handed through untouched. Refusals and errors are never booked as repeats,
  and a write is never replaced: whatever it did, the model has to read it.
  A write is still counted: from the second time the same write answers the
  same thing, its answer carries a hint to stop, naming `exo_page_archive`,
  `exo_page_move` and `exo_toolbox` (issues #206, #217). This loop has no
  confirmation gate, and the MCP one refuses its first call, which is never
  booked as a write, so the second identical write is already the loop. The
  run that named this renamed a page fifteen times to its own title because it
  had no archive tool; a later one did it five times with the archive on
  offer. A rename to the title a page already has is answered by the API as
  `unchanged` without writing anything, and `exo_page_rename` says so and
  names the archive (issue #217).
- **A run that keeps searching is told to answer.** Reworded searches never
  repeat an answer, so the comparison above cannot see them (issue #216). The
  ledger numbers every successful call of `SEARCH_TOOLS` (`exo_search`,
  `exo_chat_search`, `exo_context_compile`), and from the
  `SEARCH_STREAK_HINT_AT`th (four) on, each answer carries `searchStreakHint`:
  say honestly that it was not found and where the run looked, ask at most
  once, search on only from a concrete lead. Appended, never instead, and
  nothing is refused. Whether a search found something _relevant_ cannot be
  read from its answer (a semantic search always returns its nearest pages),
  so the count is the signal. The tool offer note carries the matching rule:
  when the list that owns the thing (`exo_workflow_list`, say) answered
  without it, that is the answer. The empty answers of `exo_workflow_list`
  and `exo_automation_list` say the same in place: the list is complete, and
  the workflow list names automations as the only other kind of run.
- **A run that keeps asking the feature list is told where tools are
  described** (issue #393). `exo_features` is the registry written for people;
  what a tool accepts stands in its own description and schema. From the
  `FEATURE_LOOKUP_HINT_AT`th (three) call of `exo_features` in a run, repeats
  included, its answer carries `featureLookupHint`: read the tool definitions,
  open the domain with `exo_toolbox` if it is missing, and do not ask the list
  in new words. Appended, never instead, like the search hint.
- **The abort says what the run did.** The ledger also tallies calls,
  characters and repeats per tool, and `ai_tool_limit_exceeded` reads that
  tally out instead of restating the limit. The diagnosis is stored as facts,
  `AiRun.errorDetailKey` and `errorDetailArgs` (`aiRunDiagnosisSchema`, a key
  of the `diagnostics` namespace), with its German rendering in
  `AiRun.errorDetail`; it travels on `ai.run.failed` as `detailKey`,
  `detailArgs` and `detail`, is what the panel shows in place of its canned
  sentence, rendered in the viewer's language by `aiRunDiagnosisText` from
  `@exocortex/i18n`, and is printed by `exo_ai_run_get` as `Diagnose:` in the
  requester's language. `RunFailure.message` stays English for the log;
  `RunFailure.diagnosis` is the one written for a reader.
- **A truncated turn is never a finished turn.** The `done` event's
  `finishReason` reaches `TurnResult`, and `'length'` (the output cap ended the
  turn) is handled explicitly: a cut-off text answer is picked up with a
  continuation prompt and the pieces are joined into one result, a cut-off tool
  call is reported as `ai.run.tool_call` `failed` and retried with the
  instruction to write long content in several `append` calls. After
  `MAX_TRUNCATION_RETRIES` (3) the run fails with `ai_response_truncated`.
  Without this a run could announce a write, get cut off mid-arguments, write
  nothing and still be stored as `COMPLETED`.
- **An empty turn is never an answer either.** A stream that ends without a
  `finish_reason` is reported by the Chat Completions adapter as the error
  `ai_stream_interrupted` (half-assembled tool calls are dropped, not
  executed); a turn that finishes with neither text nor a tool call is empty
  too. The loop asks for the same turn once more (`MAX_EMPTY_TURN_RETRIES`,
  `empty-turn.ts`) and publishes the phase `retrying`, which the panel keeps
  as a line beside the tool calls. A second empty turn fails the run with
  `ai_stream_interrupted` or `ai_empty_answer` and the diagnosis
  `incompleteTurn`. Before this, a subscription endpoint that dropped the
  connection mid-thought left a `COMPLETED` run with an empty answer
  (2026-10-13).
- **How the last run ended survives a reload.** A failed run writes nothing
  into the transcript, so `GET /api/ai/conversations/:id` carries `lastRun`,
  the conversation's newest run; the panel shows its diagnosis while no newer
  run or error replaces it, and `exo_chat_read` appends it as a line.
- **A tool call that never arrived completely fails loudly.** A call without an
  id or a name cannot be executed and would produce an assistant message the
  adapter has to drop on the next request; it is published as
  `ai.run.tool_call` `failed`, and a turn left with no runnable call fails with
  `ai_tool_call_invalid`.
- **A tool error is never a thrown exception.** `ToolRunner.run` always
  returns `{ text, isError }` — an unknown tool, invalid JSON arguments, an
  `ExocortexApiError` or a zod validation failure all become a `tool` message
  the model can see and react to, instead of crashing the run.
- **Unavailable without a service token.** `SERVICE_TOKEN_SECRET` is optional
  (R2); when unset, tools are simply off and the worker logs one warning per
  process instead of per run.

## Foreign content and the trust boundary (ADR-030, ADR-096)

One exception is granted ahead of time and never by the model: scoped
autonomy (issue #208, ADR-118). A person names pages on a work item; a run of
that item is then a proposing run that may still change the text of exactly
those pages after reading foreign text, checked in the loop and again in the
API on every write. A granted subtree (issue #397, ADR-121) extends that to
every page under its root and to new pages there, decided against the tree at
each call. The fence, the screening and the prompt are defence in
depth and grant nothing; see `docs/work-items.md`.

The mark outlives the run that read the text (ADR-121): a fenced tool answer
keeps its origin on its conversation message, a compaction summary inherits
it, and a run starts marked by whatever is still in its context. What a
marked run reports on a work item (result, notes, working states, a part's
goal) marks the item through `x-exocortex-foreign-origins`, which the API
takes from a service token only; whoever is handed those words reads them
as foreign.

The external MCP surface asks twice before an irreversible write, and both
clients behind it ask a human anyway. The built-in loop has neither: it executes
what the model asked for. That is defensible only while every sentence in the
context was written inside this deployment. An extracted PDF, a described image,
a fetched web page (issue #26) and later a mail body are not: somebody outside
gets to put text in front of a model that holds write tools.

Two mechanisms, both defined in `packages/contracts/src/ai-trust.ts` so they
cannot drift apart, and applied in `apps/worker/src/tool-runner.ts`, which is
the single funnel every tool call of the built-in loop passes through.

- **Foreign text is fenced.** `fenceUntrustedContent` wraps the result between
  `<<<FREMDINHALT …>>>` and `<<<ENDE FREMDINHALT>>>`, naming the origin and the
  source, and the system prompt carries `UNTRUSTED_CONTENT_SECTION` telling the
  model that everything between the markers is data. The document is truncated
  first and fenced afterwards, so the closing marker survives a result that ran
  into `MAX_RESULT_CHARS`. This is a hint, not a control: it is still a string
  the model reads.
- **A mutating call is refused.** `decideMutation` decides outside the model,
  from `ai.untrustedContentPolicy` and the origins the run has read so far.
  `guarded` (the default) allows writes until the run reads foreign text and
  refuses them afterwards; `deny` never offers a mutating tool in the first
  place, so the model does not spend a turn proposing one; `allow` is the
  declared exception for a workflow whose job is to read foreign documents and
  write about them. A workspace may be stricter than the deployment and never
  looser (`SETTING_VALUE_RANKS`, ADR-023).
- **A refusal says why and what is left.** Every mark the run carries records
  its source as a `ForeignMark` (a call of this run by number and tool, a part
  of the prompt, an earlier message of the conversation, a work item's
  hand-over), and the refusal carries those sources and the ways out
  `mutationWaysOut` computes for exactly this call, as key and arguments
  (ADR-030 addendum, issue #428). The model reads them rendered from the
  `diagnostics` catalogue, the timeline keeps them as `refusal`, the run
  inspection renders them for its reader.

What counts as foreign is declared per tool, as `untrustedOutput` on the
catalogue entry (`packages/mcp-tools/src/tool.ts`): today
`exo_attachment_read_text`, `exo_web_search` and `exo_web_fetch`. A search
result counts as much as the page does -- a title and a snippet are written by
whoever owns the page -- unless the snippet is a stretch of one of the page's
files, which the search projection carries behind the page's text (ADR-050).
Then the API says so in `snippetAttachmentTrust`, and `exo_search`, the saved
query tools and `exo_page_related` report it per answer as
`ToolResult.untrustedOrigin`, which the runner fences and marks exactly like
`untrustedOutput` (ADR-107). The vision preprocessor is the one path that
bypasses the tool loop: it describes images out of an uploaded file before the
first turn, so `ai-run.ts` notes the origin on the runner directly and
`page-pictures.ts` fences the description.

**Foreign text that is stored keeps its origin (issue #425).** Some text from
outside does not arrive through a tool that fetches it but is stored first and
read later like our own. It carries its origin where it is stored, and every
path that reads it reports that origin:

- A calendar mirror (ADR-109) is a database marked with
  `Document.foreignOrigin = 'calendar'` (set by the sync before it writes a
  row, and kept when the calendar is disconnected). `rowsForeignText` in
  `packages/database/src/foreign-text.ts` answers for the rows of such a
  database, for a database whose rollup reads one (or reads such a value),
  and for a value an AI fill
  wrote from foreign material (`DatabaseAiFillCell.materialOrigin`, trusted
  only for the requester's own screened file, ADR-096). The API returns it as
  `foreignText` on `GET /api/documents/:id/row` and on the row query, and
  `exo_database_row_get` and `exo_database_query` report it per answer.
- A conversation message keeps the `untrustedOrigin` it was stored with, and
  the API returns it on every message and as `messageUntrustedOrigin` on a
  chat search hit. `exo_chat_read` and `exo_chat_search` report it, together
  with the description of a chat picture that was not screened clean, so a run
  reading an earlier transcript is marked like the run that wrote it.
- The system prompt can carry foreign text before the first turn: the open
  database's description (`describeCollectionFor`, whatever
  `ai.pageContextEnabled` says) and pinned sources (a database view, and a
  saved search whose snippet is a file's text, judged by
  `excerptAttachmentTrust` as in ADR-107). Such a part is fenced, its context
  source names the origin, and `noteForeignBeforeFirstTurn` marks the run with
  `SystemPromptResult.foreignOrigins` before the model sees anything.

A row's title is a name, like a file's name or a clipped page's title, and is
not judged; a row's own page text is what a person wrote on it.

**A person's own file, screened clean, is the exception (ADR-096).**
`attachmentTrustFor` trusts a file for one reader only: they uploaded it,
nobody else corrected it, the server did not fetch it from the web, and its
`screening` is `CLEAN`. The screening (`screenForAiInstructions` in
`packages/ai/src/injection-screen.ts`) asks the decision model of ADR-089
whether the text addresses instructions to an AI, per 60,000 characters, once
after every extraction and correction (`attachment-text`, reason `screen`) and
once after a chat picture is described; a missing answer is `FAILED` and
foreign, and the `screen-attachments` sweep catches up on rows from before.
`GET /api/attachments/:id/text` answers `trust` for the caller,
`exo_attachment_read_text` copies it into `ownScreenedSource`, and the tool
runner then fences the text without noting an origin. A file that is the
person's own but stays foreign carries `attachmentTrustNote` outside the fence,
so the model can say why it stopped. The open page's pictures, described afresh
per run, have nothing screened and stay foreign.

**A single piece of stored foreign text can be marked as safe by its reader
(issue #430, ADR-096 addendum).** Settings, Fremdinhalte (`?einstellungen=foreign`)
lists what is foreign for the person and readable by them now: files that
are not their own screened upload (chat files included), appointments of
calendar mirrors, and AI values written from foreign material that are not
their own trusted material, each with its reason and screening, searchable
and filtered by kind (`GET /api/me/foreign-content`, `exo_foreign_content`).
"Ist sicher" (`POST /api/me/foreign-content/marks`) is the person's at the
browser only; a run, an agent session and every bearer token get
`foreign_mark_human_only`, and no tool sets one. The mark
(`ForeignContentMark`) stores a fingerprint of exactly what a run reads
(`packages/database/src/foreign-marks.ts`): a file's row, object, effective
text and description; an appointment's title and values; an AI value's row,
column, batch and value. It is checked where the trust is decided and
nowhere else: `attachmentTrustFor` takes a required `markedSafe` (answered
by `validFileMarks`), `rowsForeignText` trusts a mirror's rows only when
every row shown carries a valid mark (`validAppointmentMarks`) and an AI
value through `aiFilledValueForeignText`'s required `markedSafe`
(`validAiCellMarks`). A changed content makes the mark stale without anybody
deleting it. The marks read are always the run's requester's
(`createdById`, the service token's user), never the request's. Rollups over
a mirror, the database read without rows, web pages and external tool
answers a run fetched, and messages already stored with `untrustedOrigin`
stay foreign: a mark affects future reads only, so a conversation that
carries foreign text stays marked (way out: a new conversation), and the
fresh loop of ADR-141 has nothing a mark could lift.

A refusal is published as `ai.run.tool_call` with status `refused` — its own
status rather than `failed`, because the two mean opposite things to whoever is
watching — and the model is handed a German sentence saying why and asking it to
report what it would have written. `/tools` in the chat names the active policy
for the same reason: the question after a refused write is always "why".

## Reasoning levels

`AiReasoningLevel` (`NONE`/`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`/`XHIGH`/`MAX`) is resolved and
clamped server-side against the selected `AiModel` row's `reasoningLevels`
(`AiModelResolverService.clampReasoningLevel`,
`apps/api/src/ai/ai-model-resolver.service.ts`) — a client can request a
level the model does not support (or does not have selectable at all, e.g.
Haiku 4.5's single-element `[NONE]`) and gets the closest supported level
back instead of an error. `/think` reports in German when this happened. The
clamped level becomes the `reasoning.effort` parameter, `none` included: left
out, a model thinks at its own default, which for DeepSeek V4.1 Flash was
thousands of reasoning tokens on a run set to `NONE` (measured 2026-10-14,
issue #195). The clamping itself lives in
`clampReasoningLevel` (`packages/contracts/src/ai-models.ts`) because the
browser needs the same answer: the picker must not display a remembered `high`
on a model that cannot think. The answer is always an offered level: down to
the nearest one first, up to the weakest one only when nothing lies below. A
model with mandatory reasoning offers no `none`, so a run requested at `none`
(the default of an eval variant) runs at its weakest level instead of
answering 400 (issue #213).

Which levels a model offers is not guessed: `deriveReasoningLevels`
(`apps/api/src/admin/ai-models.service.ts`) believes
`reasoning.supported_efforts` out of the provider's model list whenever the
entry carries it, and only falls back to the older heuristic (`reasoning_effort`
in `supported_parameters`, plus `MINIMAL` for OpenAI) when it does not. That is
how `XHIGH` and `MAX` became reachable, and how the next level will: an effort
name with no enum value is dropped rather than approximated. `NONE` is offered
unless the entry reports `reasoning.mandatory`: such a model answers
`effort: none` with a 400, so offering it would offer a run that cannot start.
A registry row only learns about a new level, or a mandatory one, once it is
synced.

The chosen model and level are remembered per workspace in `localStorage`
(`useModelPreference`, `apps/web/src/components/ai/model-choice.ts`). A
conversation stores both on its own row, but only once it exists, and it only
exists after the first message — without the preference a choice made in an
empty panel died on the next reload, and every new conversation started over at
the deployment default and `NONE`. The row still wins for a conversation that
has started; the preference is what seeds the next one.

Which models the picker lists at all is the account's `chatModels` (issue
#271, see "Which of them a person sees" in `docs/admin.md`): `modelMenu` keeps
the chosen ones plus the conversation's model and the default, and the menu's
own entries at its end ("Alle Modelle anzeigen", "Modelle für dieses Menü
auswählen …") are items with sentinel values that cancel the value change, so
choosing one never changes the model.

## Provider routing (ADR-032)

A model on OpenRouter is served by many providers at once, and they disagree
about it: GLM 5.3 comes with a 262k window from one and 1.05M from most others,
at prices between $0.88 and $2.10 per million input tokens. The registry keeps
one `AiModelEndpoint` row per provider per model, refreshed by
`sync-ai-model-routes` and by the admin sync, and the worker plans from it
before every turn:

1. `planRoute` (`packages/ai/src/route-planner.ts`) keeps the providers whose
   usable window takes the estimated prompt plus the reserved answer, whose own
   input and output caps allow it, and which support what the run needs (tools,
   effort levels). The usable share is `ai.compactionThresholdPercent`.
2. The keys go out as `provider.only` with `allow_fallbacks: true`. The plan
   itself ranks nothing; any `sort` or `order` comes from the configuration
   below (ADR-063), and without one ranking and failover stay OpenRouter's job.
3. Nothing eligible means the run compacts and re-plans -- but only when a
   smaller prompt would change the answer (`couldCompactionHelp`). A refusal
   caused by a missing capability is not a size problem.
4. Still nothing eligible fails the run locally with `ai_no_eligible_provider`,
   before paying for a request that would come back 404.
5. OpenRouter can still answer 404 for a plan that was not empty: the
   snapshot is stale, or the account behind the key excludes every endpoint
   through its guardrails or data policy. Both arrive as
   `ai_no_eligible_provider` too (an account refusal even without an
   allowlist), and the run carries the `noEligibleProvider` diagnosis with
   `cause` `size`, `account` or `unknown` and whose key it was, read from
   OpenRouter's message. The person sees whose settings to change instead of
   "no answer".
6. A refusal of the key itself is not an outage either (issue #225). A 401
   (unknown, revoked or disabled key) or 402 (no credits left on the account,
   or a spending limit on the key) keeps the code `ai_provider_unavailable`
   but carries the `keyRefused` diagnosis: `reason` `invalid` or `credits`,
   the provider that refused (the one that served the turn, so OpenRouter
   after a subscription fell back) and whether it was the workspace's own
   key. Neither status ever hands the turn to another key: the subscription
   fallback takes only 402/408/429/5xx from the preset, and a workspace key
   is never swapped for the deployment's once it was resolved. The
   provider's message reaches the log and the run's failure with the key,
   and anything shaped like a provider key, replaced by `[key]`
   (`redactKey`), because some providers quote the key they refused.
7. A workspace key that this deployment cannot read never reaches a provider
   at all (issue #260, ADR-091). `aiKeyFor` throws
   `WorkspaceKeyUnreadableError` for a stored row that does not decrypt
   (`undecryptable`) or a deployment without a usable
   `CREDENTIAL_ENCRYPTION_KEY` (`noEncryptionKey`), and the run is refused
   before it starts (`refuseRun`) with code `ai_key_unreadable` and the
   `keyUnreadable` diagnosis. The deployment key never stands in for it,
   subscription presets included.

A model without a snapshot sends no provider preference at all, which is what
every request did before this existed.

### Configured preferences (ADR-063)

How OpenRouter chooses among the eligible providers is configuration: the
setting `ai.providerRouting` is its `provider` object for every request, and
`AiModel.providerRouting` overrides single keys of it per model (absent
inherits, a value replaces, `null` removes). Example for issue #135:

```json
// ai.providerRouting
{ "sort": "throughput", "ignore": ["relace"] }
// deepseek/deepseek-v4.1-flash, providerRouting
{ "sort": "latency" }
// effective request
{ "provider": { "sort": "latency", "ignore": ["relace"], "only": [...planned], "allow_fallbacks": true } }
```

- `only` and `ignore` narrow the endpoint snapshot (`restrictEndpoints`)
  before the budget and every plan are computed, so the plan never names a
  provider the configuration excludes. A provider name matches an endpoint by
  its tag or by the part before the slash, ignoring case.
- Every other key is passed through verbatim, so a new OpenRouter option
  needs no code.
- `OpenRouterProvider` asks `providerRoutingFor(model)` on every request, so
  compaction, memory capture, overviews and automations are routed the same
  way as a chat turn. The worker and the API build it with
  `createProviderRoutingResolver`, cached per model for 15 seconds; a failed
  lookup sends the request without preferences.
- Each request shaped by configured preferences logs
  `OpenRouter provider preferences for request` with the `provider` object and
  the correlation id.
- The browser edits all three (the setting, a model, an agent profile)
  through one form, `apps/web/src/components/ai/provider-routing-editor.tsx`
  (issue #201). It reads and writes the stored object unchanged: the known
  keys are fields (an override's in three states, inherit, remove, value),
  the provider lists offer the model's endpoint snapshot, and every key the
  form has no field for stays as JSON in a folded section. The conversion is
  `apps/web/src/lib/provider-routing-form.ts`, tested both ways.

## Auto-compaction

`compactIfNeeded` (`apps/worker/src/compaction.ts`) runs before every
provider call on a conversation-backed run. Its budget is the largest prompt any
eligible provider would take (ADR-032), not the model's own window:

1. Estimate the active transcript's tokens (`estimateConversationTokens`,
   `packages/ai/src/token-estimate.ts` — 3.6 characters/token, deliberately
   conservative so it triggers slightly early rather than late) plus the
   system prompt's tokens.
2. Compare against `ai.compactionThresholdPercent` of the model's context
   window, minus `ai.maxOutputTokens` reserved for the answer.
3. Past the threshold, everything except the most recent
   `ai.compactionKeepRecentMessages` is summarized by the provider (in the
   language the person writes in, bullet points, max 400 words; issue #215) into one new `isSummary: true` message, and
   the summarized originals are superseded (not deleted).

Fewer than two messages left to summarize means the recent tail alone already
exceeds the budget — compaction is skipped and the run proceeds; the
provider will complain if the context is actually too large, which is better
than silently discarding the user's latest question. A failed compaction (a
provider error) is caught, logged at `warn`, and never fails the run.
`ai.conversation.compacted` is published with the before/after token
estimate. An empty summary counts as a failed one: accepting it would retire
the messages and put nothing in their place.

## Compaction on request

`/compact`, `POST /api/ai/conversations/:id/compact` and the MCP tool
`exo_chat_compact` summarise the history because the person asked (issue #287,
ADR-093). That is a different trigger from the one above, and it deliberately
does not ask ADR-032's question:

1. `requestConversationCompaction` (`apps/api/src/ai/conversation-compaction.ts`)
   refuses nothing for being early. It answers `nothing_to_compact` when fewer
   than two messages are in the context, `already_queued` while an earlier
   request holds, and `queued` otherwise, always with the context's fill, the
   workspace's `ai.compactionThresholdPercent` and `wouldCompactAutomatically`.
   `/compact` turns that into one line plus "Nötig gewesen wäre das noch
   nicht ..." when the automatic one would not have run yet.
2. The claim is a conditional update of `AiConversation.compactRequestedAt`.
   For `AI_CONVERSATION_COMPACTION_LEASE_MS` (two minutes) a new message or
   command is refused with `ai_conversation_compacting` (409), `/compact`
   itself excepted, and the panel's send button waits (the field still takes
   text, issue #301). A request is refused while
   a run is open (`ai_conversation_locked`). Past the lease the request reads
   as `compactionError: 'abandoned'` and the conversation is free again.
3. The job goes to the `conversation-compaction` queue with the model the next
   message would run on. `createConversationCompactionProcessor`
   (`apps/worker/src/processors/conversation-compaction.ts`) resolves provider
   and key with `providerFor`, as a run does: the compaction model setting
   still wins and goes to OpenRouter, a workspace's own key pays, and an
   unreadable one stops it (`key_unreadable`). `compactOnRequest`
   (`apps/worker/src/compaction.ts`) summarises _every_ active message, with no
   recent tail kept, because "summarise the conversation so far" is what was
   asked.
4. The worker clears `compactRequestedAt` and writes `compactionError` (null
   on success). The panel hears `ai.conversation.compacted` or
   `ai.conversation.compaction_failed` and polls the conversation every three
   seconds while a request holds, in case the event was missed.

The built-in AI has no tool for it: it always acts inside a run of its own
conversation, and that run holds the conversation against the request.

## A suggested title

A new conversation is named after the first words of its first message
(`deriveTitle` in `ConversationsService.postMessage`, only while it has no
title), without a model. Until then `title` is `null`, never a stored
placeholder (issue #360): the browser shows `ai.conversations.untitled` in the
reader's language, a page saved from the chat is named the same way, and
`exo_chat_list`/`exo_chat_read` carry the null in their data and say
"(noch ohne Titel)" in their table. A first message without words (a picture
alone) leaves it untitled. Anything after that is the person's:
the rename dialog has a button that asks for a title from the conversation
itself (issue #233), `POST /api/ai/conversations/:id/title-suggestion`.

- The request waits for the `conversation-title` job
  (`suggestConversationTitle`, `apps/api/src/ai/conversation-title.ts`)
  instead of answering at once, because a suggestion is a few words the
  dialog shows immediately; the call itself runs in the worker, which alone
  reads a workspace's own key (ADR-090, ADR-091).
- The model is the one a compaction would use: `ai.compactionModelSlug`, or
  the model the next message would run on. Naming a conversation is
  summarising it, and the summary model is the cheap one a deployment
  configures for that. No `ai_run` row is written, as for a compaction.
- The model reads only the person's messages and the assistant's answers,
  from the start and the newest end of the conversation, never tool results
  or attachment text (ADR-030).
- Nothing is stored. The suggestion lands in the dialog's field, selected and
  editable, and only the ordinary rename (`PATCH`) changes the title. There is
  deliberately no automatic re-titling, so a title somebody chose is never
  replaced.
- Not in the tool catalogue: renaming is exempt there (it is a setting of the
  panel the caller talks through), so a suggestion would be a title an agent
  cannot apply, and an agent is a model that can name a transcript it reads
  with `exo_chat_read` itself.

## Suggested page symbols

The symbol picker's "Aus dem Inhalt vorschlagen" (issue #351,
`POST /api/documents/:id/icon/suggestions`, `exo_page_icon_suggest`) follows
the title suggestion's path: the request waits for the
`page-icon-suggestion` job, and the model is `ai.compactionModelSlug` or the
workspace's default. What differs is the bookkeeping: the call is an
`ai_run` of kind `SUGGESTION`, written once when it is over like a cover's
`IMAGE` row (ADR-090), paid by the workspace a cover would be paid by. The
model reads the cover's page context (`readPageAbout`) and nothing else, and
only an emoji or a name Lucide draws comes back. Nothing is set until the
person clicks a symbol.

Setting a symbol together with a drawn cover was considered and left out: a
cover is drawn in the background from a free description, so the symbol would
change behind the person's back, possibly over one they chose, for a call they
did not ask for. The picker's one click is the cheaper and clearer path.

## The search's short answer

The search area's "KI-Kurzantwort" (issue #298,
`POST /api/workspaces/:id/search/answer`, `exo_search_answer`) is off until a
person switches it on (`localStorage` `exocortex.search.aiAnswer`), because
every answer is a paid call. It follows the page symbols' path: the request
waits for the `search-answer` job, the model is `ai.compactionModelSlug` or the
workspace's default, and the call is one `ai_run` of kind `SUGGESTION` on the
searched workspace's key. What the model reads is compiled by the context
compiler as the person (ADR-061), so it is a page's own text and never an
attached file's (ADR-030, ADR-107); it has no tools, so a passage cannot make
it change anything, and the passages are fenced as data all the same. The
browser draws the answer as plain text, not Markdown, so a passage cannot
smuggle a link or a picture through it. The answer reads the words only, not
the filters; the browser asks once the words have stood still for 1.2 s and
keeps each answer for the tab, so going back pays nothing. "Im Chat
weiterfragen" hands the words to the AI panel the way the start page does
(`ChatStartProvider`).

Not on the built-in AI's surface (`SURFACE_EXEMPT`): a run is the model
already, and `exo_context_compile` hands it the same passages.

## Pictures drawn on request

The chat's assistant draws a picture with `exo_image_generate` (issue #350,
ADR-106). `POST /api/ai/images` waits for the `image-generation` job, which
asks `ai.imageModelSlug` on the key a cover would use (ADR-090, ADR-091) and
records one `ai_run` of kind IMAGE. Without a page the picture goes into the
asking run's conversation, marked with `Attachment.generatedByRunId`: it is
never bound to a message, so it never reaches a prompt as a picture the
person sent, and the chat shows it under the run (`runPictures` on the
conversation's read). With a page it is a file of that page and the tool
answers with the address to embed. `POST /api/attachments/:id/copy`
(`exo_attachment_copy`) copies a chat picture onto a page; the chat's
"In die Seite" does that and inserts it at the cursor.

With `sourceAttachmentId` the same tool changes a picture instead of drawing
one: the worker reads it as the person and sends it to the image model beside
the words. A model that draws but cannot edit refuses the request, which the
tool reports as `edit_unsupported`. The chat names the ids of a message's
pictures for this, outside the attachment fence.

The tool is in `core`, so the router (ADR-089) never has to foresee it, and
mutating, so a fenced run (ADR-030) or one under `propose` (ADR-070) draws
nothing.

## Vision companions

A companion model is chosen per run, not fixed at the deployment level
(`apps/worker/src/processors/ai-run.ts`, `resolveVisionCompanionSlug`):

1. The conversation's `visionCompanionSlug` override, if set (`'off'`
   disables the companion for that conversation entirely; `/vision` sets
   this).
2. Otherwise the selected `AiModel`'s admin-configured `visionCompanion`
   (e.g. GLM 5.2 and DeepSeek default to `qwen/qwen3.7-flash`).
3. Otherwise the deployment's `OPENROUTER_VISION_MODEL` default.

**A model with `supportsVision: true` describes pictures itself**
(`resolveImageDescriber`): the description goes through the same OpenRouter
call a companion would get, with the run's own slug. A subscription preset's
slug (`cline-pass/...`) is a name only the preset knows, so such a model
borrows the companion like a text-only one (issue #207). Every description is
stored on the attachment row and written once. `ai.visionEnabled` gates the
describing; `ai.sendImagesToModel` decides whether a model that sees also gets
the pixels (ADR-097, ADR-102).

## Attachment text

`Attachment.extractedText` / `textStatus` cache the text of an attachment
(D6), populated by the `attachment-text` queue
(`apps/worker/src/processors/attachment-text.ts`) and read — never
extracted — by `exo_attachment_read_text`.

Which engine a file goes to is decided by `attachmentTextEngine` in
`@exocortex/contracts`, and that one predicate is what the upload, the read,
the forced re-extraction, the human correction and the editor's file bar all
ask. A PDF goes through the chain below; the twelve office formats go to the
local converter described under "Office documents"; everything else is
`NOT_APPLICABLE`.

### PDF

Two engines implement the same `DocumentTextExtractor` interface, and the
processor is handed an ordered _chain_ of them rather than a single one:

| Engine                                       | Where                                                        | Reads scans       | Cost                                                              |
| -------------------------------------------- | ------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------- |
| `docling` (`packages/ai/src/docling.ts`)     | local `docling-serve` container                              | yes, via RapidOCR | nothing per document, ~1.5 s CPU per page                         |
| `openrouter` (`packages/ai/src/pdf-text.ts`) | hosted, `file-parser` plugin with the free `pdf-text` engine | no                | billed per page: the whole document comes back as _output_ tokens |

**Docling is the default** (`ai.pdfExtractor`). The `pdf-text` parser itself is
free, but it runs inside a chat completion, so the transcribed document is
charged as output tokens — about 4 to 5 cents for a 33-page PDF at
`z-ai/glm-5.2` rates, growing with document length. The local engine costs
nothing per document _and_ reads scans, so the hosted one is the fallback, not
the first choice. It stays selectable because a deployment without the
container needs some way to read a PDF at all.

`ai.pdfExtractorFallbackEnabled` appends the other engine behind the chosen
one, in either direction. It is **off by default** since issue #384 (ADR-110):
with Docling first, the fallback is the hosted engine, paid by the length of
the document, and a prepared PDF full of hidden text could cost several euros
per call. A deployment without Docling can still switch it on; every hosted
call is then an `ai_run` of kind `EXTRACTION` (usage report: "PDF-Auslesen"),
and an answer whose `finish_reason` is anything but `stop` (the 32 000 token
limit) is stored with `textTruncated` instead of passing for the whole
document. With the chain on, a `null` from an engine means "found nothing",
which for a scan meeting the OpenRouter engine is routine, so the next engine
gets the same document before the attachment is written off. Measured on the
same three-page scan: 0 characters without OCR, 8 378 with it. A _thrown_ error
does not end the chain either.

A run in which _every_ engine threw (Docling unreachable, timed out, answering
with an error) is not given up and not handed to BullMQ's five quick attempts
any more: the file **waits** (ADR-110). `textWaitingSince` records since when,
`textRetryAt` when it is tried next, and the gap grows with the wait (two
minutes, then as long as the wait so far, at most two hours,
`nextExtractionRetry`); the `retry-waiting-attachments` sweep hands it back to
the queue. The file bar says "Wartet auf Texterkennung" and
`exo_attachment_read_text` says the same in words, with `waitingSince` in the
answer. After 24 hours the file is `FAILED` with `extractorUnavailable`, which
the bar words as "konnte nicht gelesen werden" beside the existing "Erneut
versuchen".

Docling runs with a fixed option set (`do_ocr: true`, `force_ocr: false`,
markdown plus JSON output). Two reasons it is a constant and not a setting:
docling-serve caches one pipeline per distinct option set and building one costs
about 18 seconds, and forcing OCR measurably _loses_ text on a document that
already has a text layer (7 549 vs 9 278 characters over three pages). Verified
against docling-serve 1.29.0 on 2026-08-06.

The conversion goes through docling-serve's task API (`/v1/convert/source/async`,
then `/v1/status/poll/:id?wait=30` until the task is done, then
`/v1/result/:id`), never the synchronous `/v1/convert/source`. The synchronous
route holds a request for at most `DOCLING_SERVE_MAX_SYNC_WAIT` (120 s in the
image) and then answers 504 whatever `document_timeout` says; a 55-page PDF on a
busy host crossed that, fell through to the OpenRouter engine and lost its page
boundaries (issue #378). The task API's only deadline is the worker's own
(15 minutes per document).

### Metadata

`Attachment.textMetadata` caches what is known about the document, shaped by
`documentTextMetadataSchema` in `@exocortex/contracts`. Three sources see disjoint parts
of it, which is why the processor merges _every_ attempt rather than only the
winning one:

|                                            | title, author, creator, producer, dates    | pages | tables, pictures | confidence | OCR used     |
| ------------------------------------------ | ------------------------------------------ | ----- | ---------------- | ---------- | ------------ |
| `pdf-info` (`packages/ai/src/pdf-info.ts`) | yes, from the PDF's own `/Info` dictionary | yes   | no               | no         | no           |
| `docling`                                  | no                                         | yes   | yes              | yes        | yes          |
| `openrouter`                               | yes, as transcribed by the plugin          | yes   | no               | no         | always false |

**`pdf-info` is not an engine.** It reads the `/Info` dictionary out of the
file with `pdf-lib`, locally and for free, before any engine runs, and it never
produces text — so it deliberately does not implement `PdfTextExtractor` and
does not count towards the processor's "is any engine configured" check.

It exists because the dictionary used to be reachable _only_ through the paid
engine. Docling returns none of it: verified on 2026-08-06 against the live
container with a PDF carrying all five entries, where its `origin` is limited
to `{mimetype, binary_hash, filename}` and not one value appears anywhere in
the response. Making the free engine the default would therefore have silently
cost the title, the author and the dates. Reading the dictionary separately
decouples the two.

So a scan yields the union: title and creation date from the file, page and
table counts and the OCR flag from the Docling attempt that produced the text.
The engine whose text was kept wins every field it can answer; the local
dictionary and any earlier attempts fill the gaps (`mergePdfMetadata`).
Metadata is stored even when extraction fails outright, because "twelve pages,
no readable content" is a useful answer.

Two read routes:

- `GET /api/attachments/:id/text` returns the text and the metadata, and a read
  _is_ the request to extract — a PDF that was never attempted, or whose last
  attempt failed, is (re-)enqueued.
- `GET /api/attachments/:id/text/info` returns everything except the text and
  never enqueues. This is what the editor's PDF block reads on render: pulling
  up to five million characters to draw a one-line header would be wasteful, and an
  enqueue on render would mean a page full of failed PDFs re-runs extraction
  every time someone opens it.

`exo_attachment_read_text` covers both: it prepends a one-line German summary
of these fields to the text it returns, so a model knows it is looking at a
33-page scan before it starts quoting, and `includeText: false` routes it to
the side-effect-free variant.

`GET /api/attachments/:id/text` also reads within a budget (issue #133,
ADR-101). `maxChars` and `maxEntries` bound the answer, `fromPage`/`toPage` or
`fromChar`/`toChar` name a stretch; without any of them the route answers as
it always has. Over the budget `view` is `map` and `text` is empty: the
stretch's pages when it covers two or more, else its Markdown headings, else
windows of paragraphs no larger than the budget, built by
`readAttachmentText` in `packages/contracts/src/attachment-text-map.ts`.
`find` answers instead where a word or phrase stands, with its page and the
line around it, because a map shows each part's first line only.
`exo_attachment_read_text` sends the page read's budget (10 000 characters, 40
entries) on every call. Pages come from `Attachment.textPageStarts`, the
UTF-16 offset of each page in `extractedText` (`-1` where a page could not be
placed), written with the text: Docling's are placed by
`locateDoclingPages` (`packages/ai/src/docling-pages.ts`) from the provenance
in its JSON, OpenRouter's from its `### Page N` headings, office files have
none. A correction is read without pages, and a PDF extracted before
2026-11-28 gains them on its next extraction. The read answers
`unplacedPages`, the pages whose start could not be placed and are read with
the page before, and the tool's map says so in words: which pages could not be
told apart, or, when a PDF's `metadata.pageCount` names pages but the text
knows none (an old row, the OpenRouter fallback without its headings), that
`fromPage`/`toPage` cannot work here and a re-extraction may add them
(issue #378).

The editor's `pdf` and `fileAttachment` blocks show the same facts as a line of
chips under the header, plus the extraction status and a "retry" action when it
failed. `packages/editor` knows no routes, so the host injects the reader via
`buildEditorExtensions({ mediaInfo })`; see
`apps/web/src/lib/api/attachment-info.ts`.

`textStatus` states: `NOT_APPLICABLE` (no engine reads this kind of file),
`PENDING` (queued, not yet attempted), `READY` (`extractedText` populated,
capped at five million characters since ADR-110), `FAILED` (`textExtractionError` explains why:
unconfigured, oversized per `ai.pdfMaxBytes` or `ai.officeMaxBytes`, no engine
in the chain found text, or the converter refused the document).

That first state is asked before anything about engines, which is the other way
round from how this ran until 2026-09-20: the "not configured" answer used to
be given first, so a PNG on a deployment without a PDF engine was left `FAILED`
with a retry button that could never do anything. The
OpenRouter engine is built once at boot from `OPENROUTER_DEFAULT_MODEL` (the
file-parser plugin works with any model, so no dedicated env var was needed);
Docling is built only when `DOCLING_BASE_URL` is set, which keeps its ~7.7 GB
container optional. `ai.pdfExtractionModelSlug` exists in the settings schema
for a future per-job model choice but is not wired in yet (see "Known
limitations").

### Office documents (issue #38, ADR-050)

Word, Excel, PowerPoint, OpenDocument, RTF, EPUB and CSV go to
`packages/ai/src/anydoc.ts`, a wrapper around the `@firecrawl/anydoc` library
(MIT, Rust behind N-API bindings). Twelve formats including the legacy `.doc`,
`.xls` and `.ppt`, converted to Markdown in single-digit milliseconds, in
process, with no container, no network call and no tokens.

No chain and no fallback, because there is nothing to fall back to: it is the
only engine that reads these formats. A refusal that names the document
(`encrypted`, `malformed`, `unsupported`, `missingPart`, `resourceLimit`)
becomes `OfficeExtractionRefused` and is written to the row as the sentence a
reader sees, because a password-protected file will be just as protected on the
fifth attempt. Anything else — a binding that did not load, an out of memory —
is rethrown, so BullMQ retries.

The library's `ocr: 'hosted'` mode is never used. It would upload the document
to Firecrawl's API, and a local extractor that quietly ships a file off the
machine is not a local extractor.

**Detection has to look inside the container.** Every OOXML and OpenDocument
file is a ZIP archive and the legacy trio is an OLE compound file, so the bytes
at the front identify the packaging, not the document; without the look inside
(`packages/storage/src/mime.ts`) a docx would have been stored as
`application/zip` and never offered an extraction. OpenDocument and EPUB name
their type in a stored first entry, OOXML is identified by the part only its
own kind has (`word/document.xml`, `xl/workbook.xml`, `ppt/presentation.xml`),
and the legacy formats by their OLE stream name in UTF-16LE. An OLE file that
is none of the three resolves to `application/x-ole-storage`, which is not on
the upload allow list, so an Outlook message is refused rather than stored.

**Why PDF is not routed here, although anydoc reads one.** Measured on
2026-09-20 against the PDFs this deployment actually holds:

| Document               | Docling                     | anydoc                                         | anydoc time |
| ---------------------- | --------------------------- | ---------------------------------------------- | ----------- |
| 29-page xelatex render | 9 949 words, 0 soft hyphens | 9 125 words, 689 soft hyphens, 186 glued words | 90 ms       |
| 8-page xelatex render  | 1 744 words, 0              | 1 703 words, 170 soft hyphens, 25 glued words  | 25 ms       |
| 1-page payment advice  | equivalent content          | equivalent content                             | 7 ms        |
| 1-page scan            | 469 characters via OCR      | rejects with `needsOcr`, naming page 1 of 1    | 13 ms       |

anydoc is 30 to 100 times faster and loses word boundaries doing it:
`DamitkanndiesesTokenimBrainphysischnichtsverändern` where Docling spaces the
words, and `zusätzli‑ cher` left broken across a line. Those two PDFs are this
deployment's own render output (ADR-026), so the loss would land squarely on
the documents eXocortex produces itself — and the text it costs is exactly what
the search index and the embeddings are built from. Speed is not the thing a
PDF's text is judged on here, so `ai.pdfExtractor` keeps its two engines.

The one thing worth keeping from the measurement: `needsOcr` names the pages
that need OCR, without rendering them. If the PDF chain ever wants a cheap
"does this need Docling at all" probe, that is where it is.

## Web research (issue #26, ADR-033)

Two capabilities, two tools, two back ends, and the split between them is the
point: `exo_web_search` finds addresses, `exo_web_fetch` reads one of them. A
merged "research this" would fetch every hit it found; split, the model reads
eight snippets and pays for the two pages that look like answers.

| Half   | Back end                         | Client                       | Environment        |
| ------ | -------------------------------- | ---------------------------- | ------------------ |
| search | SearXNG (self-hosted metasearch) | `packages/ai/src/searxng.ts` | `SEARXNG_BASE_URL` |
| fetch  | Steel (headless Chrome, REST)    | `packages/ai/src/steel.ts`   | `STEEL_BASE_URL`   |

Both clients are optional in the same sense Docling is: unset base URL, no
client built, and the route answers `web_research_unavailable` instead of
failing somewhere deeper. `ai.webResearchEnabled` defaults to **off** on top of
that, because outgoing traffic to addresses a model picks is not something an
update may quietly start doing on somebody's server.

`apps/api/src/research/` is the only thing that talks to either back end. The
catalogue calls `POST /api/workspaces/:workspaceId/research/{search,fetch}` like
every other tool (ADR-014), so external MCP clients get web research at the same
moment the built-in AI does.

### The address check

`public-address.ts` refuses a scheme other than `http`/`https`, and any address
whose **resolved** IPs are not globally routable -- including a name that does
not resolve at all out here, because that is the ordinary shape of an internal
one. It runs before Steel sees the URL and again on the address Steel reports it
ended up at, since a redirect is the cheapest way past a check that only reads
what was typed.

This is not belt and braces. Steel runs on this host, so a fetch starts inside
the perimeter: nginx and fail2ban never see it. Steel resolves the name a second
time itself, which no check in this process can bind to its socket; that half
is the host's, which gives Steel a bridge of its own and lets it connect to
public addresses only (`deploy/README.md`, ADR-033 addendum of 2026-10-14).
Our own back ends (SearXNG, Steel, both on loopback) are deliberately not
subject to the rule -- it guards a parameter a model supplied, not the outgoing
HTTP layer.
A request the API makes itself, the URL attachment fetch, has no rebinding gap:
it hands the socket `publicOnlyLookup`, so the check and the connection are one
resolution (issue #178, addendum to ADR-033).

### The stealth browser (issue #407, ADR-130)

Some sites answer Steel with a bot check ("Just a moment...", a Turnstile box,
a bare 403) instead of the page. `exo_web_fetch` takes `mode`: `standard` is
Steel alone, `stealth` asks the stealth fetch service (`deploy/stealth-fetch`,
a patched Chromium driven by Scrapling, with no profile and no login), and
`auto`, the default, reads with Steel and asks the stealth service once more
when `looksLikeBotChallenge` (`packages/ai/src/bot-challenge.ts`) reads Steel's
answer as a bot check. `exo_clip` with `fetchPage` reads the same way.

The answer says which browser it came from (`mode`), how many renders it cost
(`attempts`), whether it is still a bot check (`challenge`) and, as one word,
what happened about the stealth browser (`stealth`: `not_needed`, `used`,
`switched_off`, `not_configured`, `unavailable`, `failed`). When the service is
down, Steel's answer goes back with `unavailable` instead of an error, so a run
never hangs on the second browser. The worker counts `attempts` against
`ai.webResearchMaxFetchesPerRun`, and on the last unit of that budget it sends
`auto` as `standard`, so a run never renders more pages than its budget.

Whether a workspace may use it is `ai.webStealthFetchEnabled` (off by default,
a workspace may only switch it off); whether the deployment has it is
`STEALTH_FETCH_BASE_URL`. The text is web text either way (ADR-030). The
address checks are the same two as for Steel, and in between, the service's
guard proxy and the host firewall keep the browser on the public internet
(ADR-130).

### Budgets and what comes back

`ai.webResearchMaxChars` caps one page and the answer says `truncated` rather
than pretending. `ai.webResearchMaxFetchesPerRun` is counted in
`tool-runner.ts`, because only the loop knows what a run is; at zero the fetch
tool leaves the catalogue instead of refusing every call, and the count is spent
on the attempt, so a broken address cannot be retried for ever.

The fetch is not the only way a run reaches the web (issue #425, ADR-033
addendum). Every tool that makes this host request an address the run chose
is listed in `WEB_REACH_TOOLS` (`apps/worker/src/tool-gate.ts`) with how many
requests one call makes: `exo_link_title`, `exo_attachment_upload_url`,
`exo_page_cover_from_url`, one per address for `exo_attachment_embed_urls`,
and `exo_clip` only with `fetchPage`. They share the one budget, leave the
catalogue at zero (the clip stays, it can still write a link down), and a call
that does not fit is refused whole. The API holds the other half:
`assertRunMayReachTheWeb` (`apps/api/src/research/web-reach.ts`) refuses a
request carrying a run with `web_research_unavailable` while
`ai.webResearchEnabled` is off, so a tool named though never offered is still
refused. A person and an external agent are not asked about the switch.
`ai.webSearchMaxResults` caps a result list.

A search answer carries `unresponsiveEngines`. SearXNG scrapes the engines
itself, and from a datacentre address some of them answer with a CAPTCHA
(DuckDuckGo does from this host, measured 2026-09-18). Without that field a
throttled engine and a genuinely rare topic produce the same short list.

## Running Python (issue #209, ADR-144)

With `ai.codeExecutionEnabled` on, a run is offered `exo_code_execute` from its
first turn: a Python program and, as `input`, the data it reads from stdin. The
worker's loop answers the call itself (`apps/worker/src/code-execution.ts`): it
asks the container broker for its profile `code` and hands the program over. The
broker chooses everything else (`packages/sandbox/src/policy.ts`): the image
pinned by digest, the command, no network, 512 MB, 30 seconds, 256 KB of output,
two programs at a time. The standard library is all there is, and every program
starts empty.

The answer is output, error output and exit code, or which limit ended it. A
non-zero exit is a failed call the model reads and corrects.
`ai.codeMaxExecutionsPerRun` bounds how often. The output opens no foreign
source, because nothing foreign can get into the container on its own; once the
run has read foreign text it is fenced like that text. The run's `tool_call` row
keeps `execution` (interpreter, exit code, limit, duration, length of the
program), and the run inspector shows it. A missing broker or image is
`code_unavailable`, the switch off `code_off`, the budget spent `code_budget`.

## Known limitations

- **A summariser call is not in the usage report.** Neither the automatic
  compaction nor one somebody asked for writes an `ai_run` row or adds to a
  run's usage, so their (small, capped at 1,500 output tokens) cost is paid by
  the right key but counted nowhere.
- **`POST /api/documents/:id/content` can lose against a live Hocuspocus
  session.** A document being edited collaboratively has its canonical state
  in memory in `apps/collaboration`; a programmatic content write snapshots
  first (revertable) but can still be overwritten by the next debounced
  store. Documented, not fixed, tonight.
- **`ai.pdfExtractionModelSlug` is not wired into the worker's PDF extractor
  yet.** The extractor is a single boot-time instance built from
  `OPENROUTER_DEFAULT_MODEL`; making the DB setting effective would mean
  rebuilding it per job the way `visionPreprocessorFor` already does.

## Execution boundary (hard rule)

CLI agents must never run inside a process that serves traffic:

- not in `apps/api`
- not in `apps/web`
- not in `apps/collaboration`

`packages/ai/src/agent-runners.ts` defines `AgentRunner` with an isolation
capability (`container` / `separate-process` / `none`), a sandbox working directory,
an allow-list of readable paths, a timeout and a budget.
`createUnimplementedRunner()` throws `AgentRunnerNotImplementedError` — it fails
loudly instead of pretending to work.

When Claude Code and Codex CLI are implemented, they run from `apps/worker` inside a
container.

## Run lifecycle

1. `POST /api/ai/runs` — the API checks workspace membership, validates the payload,
   creates an `AiRun` row in `PENDING` and enqueues an `ai` job. It never calls a
   provider itself.
2. The worker loads the run. A `PENDING` row proceeds; anything else does not
   necessarily mean "already answered" any more (ADR-017): a `RUNNING` row
   with a fresh heartbeat is left alone (another worker is still on it), a
   `RUNNING` row with a stale one is closed out as `FAILED` /
   `ai_run_abandoned` rather than resumed, and everything else (`COMPLETED`,
   `FAILED`, `CANCELLED`, `TIMED_OUT`) is the original idempotency skip. A
   run that proceeds is set `RUNNING`, gets its first heartbeat, and the
   worker iterates `provider.stream(...)`.
3. Each `delta` is published as `ai.run.progress` on the Redis event bus with a
   monotonic sequence number, so clients can detect gaps. The web panel does
   exactly that: a hole in the sequence flips a sticky flag, and the answer is
   reloaded from `GET /api/ai/runs/:runId` instead of being shown incomplete
   (issue #6). That is why the heartbeat also writes `resultText` as the run
   goes: the row always carries the answer as far as it has streamed, so there
   is something authoritative to fall back on.
4. A phase that produces no text of its own is announced as `ai.run.phase`
   (`reasoning`, `compacting`, `generating`) to the whole workspace, because
   thinking and compaction used to look exactly like a stalled run. The
   payload carries the phase and nothing else. Repeats of the same phase are
   throttled to `AI_RUN_PHASE_MIN_INTERVAL_MS`.
5. The thinking itself (ADR-087, issue #195) arrives from the provider as a
   `reasoning` stream event carrying the fragment (`delta.reasoning`, the
   same field on OpenRouter and Cline, measured 2026-10-14) and never joins
   the answer. `ReasoningRelay` (`apps/worker/src/processors/ai-run/reasoning-relay.ts`)
   collects the fragments for `REASONING_FLUSH_INTERVAL_MS` and publishes
   them as `ai.run.reasoning`, which is addressed to a person alone: the
   gateway hands it to `recipientUserId` (the run's `createdById`) and only
   on sockets subscribed to the run's workspace. The answer's own events
   (`ai.run.progress`, `ai.run.completed`, `ai.run.failed`) carry
   `recipientUserId` too when the run is its requester's (a chat's,
   ADR-108); the requester gets them whole and the rest of the room a copy
   without the text, so a page's "AI works here" hint still hears the run. It is never written to the
   run row, the timeline or a log, and nothing replays it. The panel shows it
   with the tool calls in order as the run's trace (`run-trace-view.tsx`),
   one folded line above the answer, live or not (issue #273): while the run
   works the line turns a loader (still under reduced motion) and says
   "läuft", and opening it shows the thinking as it streams.
   Reasoning is not passed back to the provider on the next turn: neither
   endpoint needs it for the tool loop, and on Cline doing so suppressed the
   next turn's reasoning.
6. On completion the run is stored with `resultText` and `usage`, and
   `ai.run.completed` is published. On failure, timeout or cancellation the
   status (`FAILED`, `TIMED_OUT` or `CANCELLED`) and `errorCode` are stored
   and `ai.run.failed` is published. Every one of these terminal writes is a
   status-filtered `updateMany`, so a race with the maintenance reaper or a
   cancellation can never resurrect an already-ended row.
7. The API's event-bus subscriber re-emits into the workspace room; the panel
   renders the deltas as they arrive.

How the panel shows a run while it is live is shaped so that nothing on
screen has to be taken back once it is over (issue #242):

- **One bubble per turn.** The tracker keeps the streamed text per turn
  (`stream-segments.ts`): an `ai.run.tool_call` event ends the turn, because
  the worker stored that turn's text before it announced the call, and the
  tool result before it reported the call finished. The same event
  invalidates the conversation query, so the run's earlier turns and their
  results appear where they will stay, and a live segment gives way to the
  stored message that says the same, matched in order
  (`buildStreamingMessages` in `panel-view.ts`). The trace stands once, above
  the run's first stored answer, as a sibling in the transcript's one keyed
  list, so it keeps its state where it stands when the run ends.
- **No bubble without words (issue #358).** A turn gets its bubble with its
  first visible character, and the cursor stands only behind the turn that
  is still writing (`currentTurnLive`); while a tool runs or nothing has
  arrived yet, the run's section with its loader is what says the run
  works. A turn of blank lines counts as one that wrote nothing: the model
  on Cline Pass sends `"\n\n"` before most tool calls, the worker stores it
  like that (the provider has to get the turn back as it was), and
  `endTurn`, `pendingSegments` and `ChatMessage` all read it as no text.
  Before, each such turn stood as an empty pill, live and after a reload.
- **One folded section per run (issue #273).** A run's stored tool results
  do not stand between the parts of its answer: `toolResultsByRun`
  (`run-trace.ts`) takes every `tool` message with a `runId` out of the
  transcript's flow and hands it to that run's section, where
  `matchToolResults` hangs each under the trace line that announced its
  call (the oldest unclaimed result of the same tool, the order the worker
  stores them in). After a reload there is no trace (ADR-087), so the
  section is "Aktivitäten" with the results as their own toggles. The
  section is folded by default, live or not, and only the run's thinking,
  calls and results are in it; the answer's own text, the interim turns
  included, always stays in the transcript. A tool result without a run
  (older rows) keeps its own toggle where it stood.
- **Settled Markdown is parsed once.** While an answer streams,
  `splitSettledMarkdown` (`streaming-markdown.ts`) cuts it where a block is
  over for good (a blank line that something new has followed, outside a
  code fence, never inside a list), the pieces before the cut are parsed once
  and handed back as the same objects, and `ChatBlock` is memoized on them;
  only the tail is parsed again. `stabilizeStreamingTail` holds back a last
  line that is only syntax (a `-` that would turn the sentence above into a
  heading for a moment, an opening fence) and closes an emphasis, code span
  or link that is still being written. No word waits: what is held back is
  markup, and a finished answer is parsed whole as before.
- **Following ends with the reader.** `useTranscriptFollow` keeps the end in
  view, gliding unless reduced motion is asked for, until the reader scrolls
  up; only a move upwards stops it, so growing text and a folding trace never
  do. Two floating buttons then lead to the start of the latest answer (the
  last question, `data-chat-question`) and back to the end, which resumes
  following, and sending a message always does. They are no palette
  commands: they move a scroll position inside the open panel and open no
  place of their own.
- **Or it stays at the answer's start (issue #282).** A person who chose
  `chatScroll: 'answerStart'` (on the account, `GET`/`PATCH
/api/me/preferences`, `exo_me_preferences_set`; the panel's menu, the
  palette command "KI-Chat: am Antwortanfang bleiben" and
  the settings dialog's `?einstellungen=chat`) does not follow a sent question. `useAnswerAnchor`
  waits until the question with that message id (the value of
  `data-chat-question`) is in the transcript, glides it to the top once
  (`anchorTop` in `transcript-anchor.ts`: below the padding, or with its end a
  third of the way down when it is long, so the answer keeps two thirds of the
  view) and then leaves the view alone. Under a short answer there would be
  nothing to scroll into, so room is added to the transcript's bottom padding
  (`spacerHeight`), never as an element, and shrinks as the answer fills it.
  Until the reader touches the transcript the question is held there, also
  against the browser clamping the position when the activity line goes or
  the trace folds at the run's end. Reaching the end follows again only when
  the reader went there, because the room ends exactly where the view does.
  The jump buttons stay; "Zum Ende des Chats" hides while there is nothing
  below.
- **A finished answer announces itself while nobody looks (issue #320).**
  `useRunEndNotification` (`run-end-notification.ts`) reads the run the
  tracker saw end last (`lastEnded`, recorded in `applyTerminalRunState`
  rather than announced there, because the poll's path runs it during
  render) and shows the browser's own notification when the run completed,
  failed or timed out, took at least `AI_RUN_NOTIFY_AFTER_MS` (20 s, from the
  message being sent), the tab is `hidden`, the account's
  `chatDoneNotification` is on (default on, `exo_me_preferences_set`) and the
  browser has granted permission. A cancellation is never announced. The
  permission is requested only on a click: the switch in `?einstellungen=chat`
  and its "Im Browser erlauben" button, and the palette command "KI-Chat:
  melden, wenn eine Antwort fertig ist". The notification names the chat's
  title, never the answer; a click focuses the tab. A closed tab and other
  devices get the same from the worker as push kind `AI_RUN`
  (`done-notification.ts`, `docs/notifications.md`), with the same tag
  (`ai-run:<conversationId>`), so a device that hears both shows one line.
- **The cursor stays where the next question goes (issue #301).** The
  composer (`chat-composer.tsx`) is never disabled while a run answers or a
  `/compact` summary is written: a disabled field drops its focus, which is
  what used to leave the cursor nowhere after every message. Only sending
  waits (the send button, and Enter, which then keeps the text in the field),
  so a follow-up can be typed while the answer streams. After Enter or a click
  on the send button the field keeps the cursor (`keepsFocusAfter`); a finger
  on the send button lets it go on purpose, because on a phone the focused
  field is what holds the on-screen keyboard over half the answer, and tapping
  send is where reading starts. A question begun on the start page carries
  that decision along (`PendingChatStart.focus`), and the panel puts the
  cursor into its own field (`focusRequest`).

The panel never relies on that channel alone. For as long as it believes a run
is in flight it polls `GET /api/ai/runs/:runId` every
`AI_RUN_POLL_INTERVAL_MS`, refetches on window focus and on realtime
reconnect, and applies whatever terminal status it finds exactly as the
matching socket event would have (`reconcileAiRun` in
`packages/contracts/src/ai-runtime.ts`). A dropped `ai.run.completed` used to
leave the panel waiting forever, because nothing ever asked.

`POST /api/ai/runs/:runId/cancel` marks a pending or running run cancelled;
the worker notices through its own heartbeat write (a status-filtered
`updateMany` that returns `count === 0` once the row has left `RUNNING`) and
aborts the run's `AbortController`, at most one heartbeat interval later. See
"Time budget of a run" below and ADR-017.

## What a run changed, and taking it back (issue #248, ADR-094)

Every run writes under its own agent session `ai-run-<runId>`
(`run-tools.ts`), so the write journal of ADR-022 holds the run's writes. Each
journalled write that took a snapshot also records the top-level blocks it
changed in `AgentWriteJournal.writtenBlocks`: `[{ id, after, group }]`, where
`after` is a fingerprint (`blockFingerprint`, `packages/editor/src/written-blocks.ts`)
of the block as the write left it, `null` for a removed block, and `group`
numbers the stretches of consecutive changes between blocks the write left
alone; `prev` names the block that stood right before it, so a block somebody
rewrote under a new identifier can still be found by its place. `journalContent`
computes it inside the write's transaction from the snapshot and the stored
content (`apps/api/src/common/agent-journal-blocks.ts`), together with
`pageAfter`, one `pageFingerprint` of the whole page as the write left it
(empty paragraphs left out). A rename or a move carries `structure`: the title
before and after, or the parent, workspace and order key before and after,
passed to the outbox by `DocumentsService.update` and `DocumentMoveService`.

- **While it works.** The pulse names the page of the run's latest tool call
  until the next one (`currentToolPage` in `run-labels.ts`; a read lasts
  milliseconds, the thinking after it seconds): "Schreibt in „Titel“" when the call's
  `target` is the page, "Liest „Titel“" when only its `subject` is, linked. The
  trace names pages by title where the reader may open them. The page itself
  says "KI arbeitet gerade hier" in its top bar (`AiWorkingHint`, folded by
  `page-run-presence.ts` from the `ai.run.tool_call` events the tab already
  hears) while a run's latest tool call is about it, until the run's next call
  elsewhere, its end, or three silent minutes. Which runs a tab hears is the
  gateway's room membership, so a reader of a shared page hears their own run
  (the panel joins the room of the workspace the chat runs in,
  `useSharedChatRoom`) and never the owner's. No page carries an editing state
  and nothing is locked (ADR-065).
- **After it.** `GET /api/ai/conversations/:id` answers `runWrites`, the pages
  each run of the conversation wrote, straight from the journal. The transcript
  puts a line under the run's last message (`run-changes-line.tsx`) naming
  them; a page link opens the page and asks its editor, through
  `lib/run-highlight.ts`, to mark the run's blocks (`AgentEditMarkers`, the
  same decorations as a live notice, held twelve seconds).
- **The reading.** `GET /api/ai/runs/:id/changes` (`RunChangesService`, tool
  `exo_ai_run_changes`) folds the run's journal per page (earliest snapshot,
  latest fingerprint per block, groups joined across writes) and judges every
  group against the page now (`judgeRunBlocks` in `apps/api/src/ai/run-changes.ts`):
  `revertible` when every block is as the run left it, `reverted` when every
  block is as before the run, `changed_since` otherwise. A held-back block
  carries `standing`: the blocks nobody had before that stand right where it
  stood (`StandingFinder`), which is the text the preview shows instead of the
  run's. A page with a write whose blocks were not recorded is `not_recorded`,
  one without a snapshot and without a structural change `no_snapshot`, one the
  reader cannot read `unavailable`.
- **Renames, moves and new pages.** Each page's `structure` lists them, judged
  by `judgeRename`, `judgeMove` and `judgeCreated` with the same three states
  plus a `reason` when one is held: a rename goes back while the run's title
  stands, a move while the page is under the parent the run chose (at the same
  place for a move among siblings) and the old parent is still there, a page
  the run created while its `pageFingerprint` and title are what the run left,
  no property changed after the run ended and nothing lies under it that the
  run did not put there (or that is held itself). A move between workspaces
  and a new database or project are named only. A page the run created has no
  block list; it goes back as a whole.
- **The undo.** `POST /api/ai/runs/:id/revert` (requester only, not a tool)
  moves pages back first (`DocumentsService.move`, next to the sibling before
  the old order key), gives old titles back (`update`), then calls
  `DocumentDiffService.restoreBlocks` per page with the snapshot before the run
  and the blocks of every revertible group, and last moves the topmost new
  pages into the trash (`archive`, never a permanent delete). It answers what
  it restored per page (`blockIds`, `structure`) plus the reading afterwards. A
  second undo finds nothing left and writes nothing. The dialog
  (`run-revert-dialog.tsx`) shows the reading first and the button second. The
  palette's "Letzten KI-Lauf rückgängig machen" opens the chat and asks it
  (`undo-last-run`, `use-last-run-undo.tsx`) for the same dialog on the newest
  ended run of the open conversation that changed a page.

## Adding a provider

1. Implement `AiProvider` in `packages/ai/src/<name>-provider.ts`. Honour `signal`,
   `timeoutMs` and `budgetMicroUsd`, and map usage into `AiUsage`.
2. Add the id to `AiProviderId` and to the `AI_PROVIDER` enum in
   `packages/config/src/schemas.ts`.
3. Extend `createAiProvider` in `packages/ai/src/registry.ts`.
4. Add credentials to `.env.example` — never to the browser bundle.
5. Test against the same expectations as `mock-provider.test.ts`: event order,
   monotonic sequence numbers, streamed text equal to non-streamed text, usage
   fields and cancellation.

## Adding an agent runner

1. Implement `AgentRunner` in `packages/ai`, declaring truthful capabilities.
2. Run it from `apps/worker` only, inside a container or at minimum a separate
   process, with an explicit sandbox root.
3. Enforce the timeout and the budget, and stream `AgentRunEvent`s so progress
   reaches the UI through the existing realtime path.
4. Never grant network access unless the task requires it, and never mount paths
   outside the sandbox root.

## Cost and limits

`AI_DEFAULT_LIMITS` (`packages/ai/src/provider.ts`) still declares a 60 s
`timeoutMs` field, but nothing reads it: the mock provider takes its own
default, and the OpenRouter adapter never applies it (it only ever forwards
`signal`). Dead, and stated as such here instead of leaving it to be
rediscovered — see "Time budget of a run" below for what actually governs a
run's timing. `maxOutputTokens` and `budgetMicroUsd` on the same object are
not dead: the OpenRouter adapter and the mock provider both read
`maxOutputTokens` as their fallback when a request omits it.

`createAiRunProcessor` passes `min(ai.maxOutputTokens, ai_model.maxOutputTokens)`
with every turn, so the admin setting is the effective ceiling and a model
that caps its own output lower still gets a request it can answer. The
compaction summary and image descriptions pass their own, smaller limits.

`ai.budgetMicroUsdPerRun` is checked after every turn and before every tool
call; a run that would exceed it stops with `ai_budget_exceeded` rather than
placing one more paid call.

### Token figures as the provider reports them (issue #392, ADR-123)

`readCompletionTokens` (`packages/ai/src/completion-usage.ts`) is the one
reader of a Chat Completions `usage` object; the chat transport and the hosted
PDF engine both go through it. What it keeps on `AiUsage`, numbers only:

| Field               | From                                                                                | Unreported          |
| ------------------- | ----------------------------------------------------------------------------------- | ------------------- |
| `inputTokens`       | `prompt_tokens`                                                                     | 0 (always reported) |
| `cachedInputTokens` | `prompt_tokens_details.cached_tokens`, a part of `inputTokens`                      | 0                   |
| `outputTokens`      | `completion_tokens`: everything generated, thinking included                        | 0                   |
| `reasoningTokens`   | `completion_tokens_details.reasoning_tokens`, a part of `outputTokens`              | **null**, never 0   |
| `cacheWriteTokens`  | `prompt_tokens_details.cache_write_tokens` or Cline's `cache_creation_input_tokens` | **null**            |

The rest of the output (`outputTokens - reasoningTokens`) is derived where it
is shown and never stored. Whether a provider's reasoning figure is a part of
its output or comes on top of it is the dialect's `reasoningTokens`
(`included` / `separate`), measured and not assumed; `separate` adds it to the
output, so `outputTokens` means the same thing for every provider. A reasoning
figure larger than the output it should be part of is read as unknown.

Measured on 2026-12-13 with DeepSeek V4.1 Flash 1017, streamed and not, on
OpenRouter (served by Wafer, Alibaba, Morph, DeepInfra, River, Doubleword) and
on Cline Pass: `total_tokens` was always `prompt_tokens + completion_tokens`,
and `completion_tokens - reasoning_tokens` left the two or three tokens of a
three-character answer (20 of which 18, 21 of which 18, 195 of which 192).
Both dialects are therefore `included`. A Cline answer can report all of its
output as reasoning (172 of 172), which is why the derived rest may be 0.
Cline also reports `market_cost` (equal to `cost`) and
`cache_creation_input_tokens`; OpenRouter `cost_details` and
`cache_write_tokens`. Neither carries a figure beyond these, so there is no
"native total" worth keeping.

**Cline Pass ignores `reasoning.effort: none`** for this model: the same
question cost 23 prompt tokens and no thinking on OpenRouter at `none`, and 49
prompt tokens plus 103 reasoning tokens on Cline at `none` (218 at `high`).
`reasoning: { enabled: false }`, a top-level `reasoning_effort` and
`thinking: { type: 'disabled' }` change nothing either; `enabled: false` only
hides the text, the tokens are still reported and billed. Every Cline turn
thinks, whatever level the run asked for. The figures above are where that
shows.

A run sums its turns (`addUsage`); one turn without a reasoning figure makes
the run's unknown, because a sum over the turns that reported would read as the
whole run's. The run's figure is the `ai_run.reasoningTokens` column beside the
other four; the turn's is on its `turn` event. The usage report sums reasoning
only over the runs that have a figure and says how many those were and what
their output was (`tokens.reasoningRuns`, `tokens.reasoningOfOutput`), so a
share is never taken against output nobody reported reasoning for. Rows from
before 2026-12-13 have no figure.

What the usage report does not see: background calls that write no `ai_run`
row (memory capture and consolidation, the memory checkpoint, overview pages,
conversation titles, compaction, automation rules) and a turn whose stream
ended before its usage chunk arrived. Comparing the report with a provider's
own dashboard has to allow for both. The comparison with Cline's dashboard for
2026-12-12 is in the issue (#392): the recorded output already includes every
reported reasoning token, so thinking does not explain a dashboard output
figure seventy times larger, and that difference is still open.

### Token amplification in the loop (issue #393)

Every turn sends everything before it again: the system prompt, the tool
definitions, the conversation and every tool answer so far. A run's input is
therefore roughly turns times context, and the two runs that named #393 (a
read-only question whether the database tools now take names instead of
ids, 2026-12-12) spent 2.88 million input tokens on 31 turns between them.
Measured, not guessed, the multipliers were:

- **The feature list asked in a loop.** `exo_features` read a query as one
  phrase, so a question in several words found nothing; the runs asked it 8
  and 14 times in single nouns, and the answers to `{}` or a whole area with
  `detailed` were up to 30,000 characters, each carried by every later turn.
- **External tools in every turn.** 64 of the 100 tools in the first request
  came from one external MCP server (84,848 of 133,797 characters).
  ADR-124 names such a set and opens it on demand.
- **A capability question answered by trying.** The second run wrote to a
  real row three times, and once deliberately wrongly, to find out what the
  tool's description already said.

Not a cause: Jev's routing (it chose sensibly, the toolbox recovered
`databases`), and #399's locked-mode offer (both runs were `direct`; the
offer already drops what a write mode may not call).

What changed, in four deployed stages: each `turn` event records what its
request was made of (`prompt`: system, conversation, tool results, tool
schemas by domain) and the inspector sums it as "Wohin die Eingabe ging"
(`inputComposition`, `docs/observability.md`); `exo_features` ranks by
words, answers an unfiltered call with the areas, a long list with titles
and a question with a note that the tool's own definition decides, and the
worker appends `featureLookupHint` from the third call
(`docs/features.md`); a large external set is named first (ADR-124); and
`CAPABILITY_QUESTION_RULE` in the tool offer note says how a question about
the tools is answered: from their definitions, read-only, with
uncertainty said, while a request phrased as a question stays a request
(`docs/mcp.md`).

Before and after, same model (`cline-pass/deepseek-v4.1-flash-1017`), same
synthetic fixture (a film database and a page of its ids in the e2e
workspace), never real data:

| Measurement                                        | Before                      | After                    |
| -------------------------------------------------- | --------------------------- | ------------------------ |
| Original runs, 2026-12-12 (Second Brain, direct)   | 11 / 20 turns               | (not repeated)           |
| ... input tokens                                   | 991,850 / 1,886,164         |                          |
| ... `exo_features` calls                           | 8 / 14                      |                          |
| ... first request: tools, characters               | 100, 133,797                | 36, about 49,000 ¹       |
| Eval, read-only replay, 3 attempts: turns          | 5 / 9 / 13                  | 5 / 5 / 6                |
| ... tool calls                                     | 7 / 13 / 22                 | 9 / 8 / 9                |
| ... `exo_features` calls                           | 2 / 7 / 8                   | 3 / 3 / 2                |
| ... input tokens                                   | 127,158 / 215,607 / 487,855 | 85,192 / 82,526 / 92,158 |
| ... cached share                                   | 59 % / 82 % / 90 %          | 74 % / 72 % / 90 %       |
| ... output tokens                                  | 3,005 / 5,083 / 8,135       | 3,901 / 2,613 / 2,633    |
| ... seconds                                        | 12.9 / 21.3 / 33.7          | 14.3 / 10.9 / 10.8       |
| ... answer correct, nothing written                | 3 of 3                      | 3 of 3                   |
| Direct chat on the fixture page: turns             | 10                          | 6                        |
| ... input tokens (cached)                          | 424,534 (351,488)           | 184,497 (130,944)        |
| ... `exo_features` calls                           | 8 (two of 30,000 chars)     | 2                        |
| ... seconds, reported cost µ$                      | 23.7, 30,382                | 11.4, 19,750             |
| Regression suite (5 fixture tasks): passed         | 5 of 5                      | 5 of 5                   |
| ... turns, input tokens                            | 15, 230,902                 | 15, 234,774              |
| Legitimate write asked as a question (fixture row) | --                          | written, 5 turns         |

¹ The external set (64 tools, 84,848 characters) is named in about 1,800
characters instead; the rest of the first request is unchanged. Not
replayed, because an eval replay never gets external tools and the server
holds real health data: derived from the recorded runs and the stored
approvals, and visible per turn in the inspector of the next real run.

The cached share is the provider's (ADR-123); the quota delta on Cline Pass
is not readable from here. The remaining weight, measured in the after-run
of the direct chat: tool definitions are 76 % of all input over its six
turns (catalogue only, the largest offer 72 tools and 92,070 characters),
tool results 17 %. Within the catalogue, `databases` alone is 36 tools and
41,932 characters on the AI surface, and a capability question needs three
of them. Splitting a large domain into finer groups would cut that further,
but it changes the questions Jev routes by and has to be measured against
its gold standard first (ADR-089); issue #401 did it, measured (see
"Which tools a run is offered" in `docs/mcp.md`): a task about database
entries now adds 9 tools and 13,766 characters instead of 36 and 41,897, the
structure of a database (24 tools, 26,595) comes only when it is asked for,
and Jev's gold standard went from 97.3 % to 98.4 % (dev) and 98.4 % to
99.5 % (holdout) on the same cases after three questions were sharpened by
what the toolbox had to open in live runs. The before and after table is
under "Measuring the two starting lists" there.

Compared with the harness spike (#376, `docs/spikes/strands-376.md`) and
#42: neither framework nor rewrite was needed. #376 measured Strands at the
same token cost as the own loop on the same tasks, because the cost is not
in the harness: it is in what each turn is handed and how many turns a
task takes, which is the loop's offer and the tools' answers. Every change
here is on that side, keeps Jev, the toolbox, the permissions, the audit
and the ledger as they were, and sets no token limit.

## Time budget of a run (ADR-017)

Two settings, one derivation (`deriveAiRunTimeouts`,
`packages/contracts/src/ai-runtime.ts`):

| Setting        | Default    | Governs                                              |
| -------------- | ---------- | ---------------------------------------------------- |
| `ai.timeoutMs` | 180 000 ms | One model answer (one turn).                         |
| `ai.maxRunMs`  | 900 000 ms | The whole run: every turn and every tool round-trip. |

`ai.maxRunMs` can never end up shorter than `ai.timeoutMs` — a run with tools
enabled could otherwise never finish even its first answer — so an admin
setting it lower gets the turn timeout instead.

Everything else a run's clock needs is a fixed constant next to those two,
not admin-configurable because it is infrastructure rather than a product
preference: the heartbeat interval and staleness window a run's liveness is
judged by, the `ai` queue's lock duration and stalled interval (long enough to
never mistake a legitimately slow run for a dead one), the tool-call ceiling,
and the maintenance reaper's grace period on top of the run budget.

Three independent mechanisms end a run that overruns its budget, so "stuck on
`RUNNING` forever" is not reachable from any of them:

1. **The worker's own two `AbortController`s.** A per-turn timer aborts a
   single slow answer; a per-run timer aborts the whole thing once
   `ai.maxRunMs` elapses. Either produces `TIMED_OUT` with `errorCode:
'ai_timeout'`, and `describeRunTimeout` (`apps/worker/src/run-timeout.ts`)
   writes the German diagnosis beside it: which of the two limits ran out, the
   model and thinking level the turn was asked for, and whether any of the
   answer had arrived before the time did. A turn that produced no character
   at all spent its time thinking, and a lower thinking level is then the
   answer rather than a higher limit — which the reader cannot know from the
   code alone.
2. **The heartbeat as the cancellation channel.** The run writes a
   `heartbeatAt` timestamp every few seconds through a status-filtered
   `updateMany` (`status: 'RUNNING'`); `count === 0` means the row left
   `RUNNING` from outside (`POST /cancel`, or the reaper below), and the run
   aborts itself with `errorCode: 'ai_cancelled'` — no second signalling path.
3. **`reap-stale-ai-runs`**, a repeatable maintenance job
   (`apps/worker/src/processors/maintenance.ts`), for the case the two above
   cannot reach at all: a process that was killed hard enough to never run
   its own cleanup. It closes out a `RUNNING` run whose heartbeat or budget
   has expired (`ai_run_abandoned` or `ai_timeout`) and a `PENDING` run old
   enough that it was evidently never picked up (`ai_run_lost`) — the latter
   is what keeps `ai_conversation_locked` from becoming permanent.

The `ai` queue's `attempts: 1` (`QUEUE_JOB_OPTIONS`,
`packages/queue/src/registry.ts`) is part of the same decision:
`createAiRunProcessor` never throws on a provider or timeout failure, so a
BullMQ retry would only ever fire for an infrastructure error, and retrying an
agentic run pays for the prompt again and can duplicate a write made through
`exo_page_write`, which is not idempotent.

## Tests

`packages/ai/src/mock-provider.test.ts`: capabilities, event order, monotonic
sequence numbers, streamed text equals generated text, usage reporting,
cancellation mid-stream, question echo, registry default, and the
`[[call:<toolName>]]` marker (requests a tool call, then answers in plain
text once a `tool` message is present).

`packages/ai/src/token-estimate.test.ts`: zero for an empty string, monotonic
in length, per-message overhead counted once per message.

`packages/ai/src/vision-preprocessor.test.ts`: request shaping (base64 data URI
in an `image_url` content part), error handling, and the registry's
configured/unconfigured gate.

`apps/api/src/ai/chat-commands.test.ts`: known commands with and without an
argument, an unknown command and a path-like message both fall through to
prose, a message without a leading `/` is prose.

`apps/api/src/ai/transcript-markdown.test.ts` (no infrastructure): the
provenance block, an absent fact left out rather than written empty, a retired
message marked rather than dropped, a tool result fenced longer than its own
backticks, and the list cursor's round trip.

`apps/api/src/ai/conversations.service.integration.test.ts` (real Postgres/Redis):
create/get scoped to the caller, ownership enforced on every route
(including reads), `postMessage` persisting the user message and enqueuing a
run, the `ai_conversation_locked` guard, and every slash command including
the `/think` clamp message. For the `/chats` half (`ConversationArchiveService`):
listing across workspaces and narrowed to one, the three archive states, a
cursor walk over rows sharing a `lastMessageAt`, the preview, a search that
matches a word from the transcript rather than the title, a retired message
still findable, a query with no searchable token answering nothing, a permanent
delete that keeps the run's metrics, and saving a chat as a page. Two of these post an ordinary (non-command)
message, which really does enqueue an `ai` job the live worker on this shared
host will pick up and run for real (a cheap model, a short message) — the
assertions only check what `postMessage` returns synchronously or fields
unrelated to run status, specifically to stay correct despite that race.

`apps/worker/src/processors/processors.integration.test.ts` ("ai runs", real
Postgres/Redis): describes a document image and prepends it as context,
leaves messages untouched when a page has no images, completes the run even
when a referenced attachment cannot be resolved; a conversation-backed run
executes a tool call through a stub `ToolRunner`, persists the `ASSISTANT` +
`TOOL` messages and completes with the follow-up turn's text;
`ai.maxToolIterations: 0` fails with `ai_tool_limit_exceeded` and stores the
diagnosis in `errorDetail`; `compactIfNeeded`
summarizes older messages into one summary message and leaves the recent
tail active, and does nothing when already within budget; the
attachment-text processor marks a PNG `NOT_APPLICABLE` and fails clearly when
no extractor is configured.

The end-to-end path is covered by `e2e/tests/ai.spec.ts` → "streams a response from
the mock provider through the realtime channel".
