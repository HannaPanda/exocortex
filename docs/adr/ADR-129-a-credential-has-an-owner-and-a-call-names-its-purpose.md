# ADR-129: A credential has an owner, and a call names its purpose

Status: accepted (all four stages built, 2026-12-17)
Date: 2026-12-16
Issue: #406 (stage 1), relates to #405, #187, #147, #152 to #155
Amends ADR-023 (the workspace key table), ADR-083 (whose key a preset uses),
ADR-090 and ADR-091 (whose key pays, unchanged in effect).

## Context

Every model call in eXocortex is paid for by one of two keys today: the
deployment's (`OPENROUTER_API_KEY`, and `CLINE_API_KEY` for the subscription
preset of ADR-083) or a workspace's own OpenRouter key (ADR-023, ADR-090,
ADR-091), chosen by `aiKeyFor(workspaceId)` in the worker. That was enough for
one person running a deployment. It is not enough for what #405 and #406 ask:
Cline Pass ends in January 2027, its successor (Synthetic) is a personal
subscription whose terms do not cover a key shared by several people, and two
people in one workspace should each be able to bring their own key without
either being able to spend the other's.

Four things were one before this decision:

- **who owns the credential** (the deployment, a workspace, a person),
- **on whose behalf a call runs** (the execution identity: a person, or work
  nobody asked for),
- **who receives the data** (the provider the connection points at),
- **who carries the cost** (the owner of the connection that was used).

The workspace key made "owner" and "who pays" the same by accident, and the
deployment key made "who receives the data" a deployment decision nobody was
asked about. A personal key that became usable through a workspace role, a
shared page or an admin's reach would make all four collapse again.

An inventory of every place that calls a model (31 entry points, in
`docs/ai-architecture.md` under "Inference entry points") showed two families:
work a person asks for, which already goes through `aiKeyFor` and records
`usedOwnKey`, and background work (embeddings, decisions, memory, overview
pages, the PDF fallback, automations' single model call, the API's checkpoint
summary), which reads `OPENROUTER_API_KEY` directly or through `routeByModel`.

## Decision

**A credential is a provider connection with exactly one owner.**
`ai_provider_connection` replaces `workspace_credential`. A row has a scope,
`USER`, `WORKSPACE` or `SYSTEM`, and the owner the scope names: a person
(`ownerUserId`), a workspace (`workspaceId`) or nobody (the deployment). A
check constraint holds that exactly the right owner column is set. A person
may have several connections; a workspace and the deployment have at most one
per provider (partial unique indexes), as `workspace_credential` had one per
purpose. Each row has a provider from a closed list (`openrouter`, `cline`; a
new one is a migration), a status (`ACTIVE`, `DISABLED`, `REVOKED`) and the
purposes it is released for.

**The secret is either stored or referenced, never both.** A `USER` or
`WORKSPACE` row holds AES-256-GCM output under `CREDENTIAL_ENCRYPTION_KEY`,
bound as additional data to scope, owner and provider
(`aiConnectionSecretPurpose`), so a ciphertext copied onto another person's,
workspace's or provider's row does not decrypt (the rule of ADR-109). A
`SYSTEM` row names an environment variable instead, and only the one that
belongs to its provider (`SYSTEM_CREDENTIAL_REFS`, mirrored by a check
constraint): a row can never make the worker send an unrelated secret of this
host to a provider as a bearer token. The secret never leaves the server; the
API answers with the hint, and only the process making the call decrypts.

**A call names its purpose, and one resolver decides.**
`resolveInferenceConnection` (`packages/contracts/src/inference-connections.ts`)
is a pure function of the principal, the workspace, the purpose, the provider
the model's registry row names, an optional explicitly chosen connection and
the candidates. It answers with the connection, its scope, who is billed and
why, or with a refusal code a machine can read (`no_connection`,
`connection_not_found`, `connection_disabled`, `connection_revoked`,
`purpose_not_allowed`, `connection_ambiguous`, `principal_required`,
`workspace_required`, `scope_not_allowed`). It never sees a secret and never
sees a role. The database half (`packages/auth/src/ai-connections.ts`) loads
only connections the request could reach, the resolver checks reach again,
and the secret is read in a separate step once the decision is made.

**A personal connection is never usable through a role.** The resolver takes
no role at all, so an administrator, a workspace owner, a member of a shared
page or a service token acting for somebody else is a principal like any
other. A foreign connection id answers exactly like a missing one, so which
ids exist is not the caller's to learn. A principal that is not a person
(`system`, or `unattributed` for every caller that does not carry an identity
yet) cannot reach a personal connection at all.

**There is no silent fallback.** A purpose's policy (`INFERENCE_POLICIES`) is
an ordered list of the scopes it may use. The resolver moves to the next scope
only when the previous one has no connection for the provider at all. A
connection that exists and cannot serve (disabled, revoked, not released for
the purpose, two candidates and none named) stops the call; moving on would be
exactly the fallback onto somebody else's account that ADR-091 already
refused for an unreadable key. A policy step that cannot be asked (a person's
connection for a call that carries no person, a workspace's for a call that
names none) is a refusal too, never a step to skip. An explicitly named
connection is used or refused, never replaced.

**A job carries ids and is resolved again when it runs.** No payload holds a
key, a connection or a decision. The worker resolves at execution, so a
connection disabled or revoked while a job waited stops that job.

**Stage 1 writes today's behaviour down as rules; it does not change it.** The
policy reproduces exactly what the code did:

| Purpose                                                                                 | Policy                 | Before                          |
| --------------------------------------------------------------------------------------- | ---------------------- | ------------------------------- |
| `chat`, `image`, `title`, `icon`, `search_answer`, `compaction`, `fill`                 | `WORKSPACE` → `SYSTEM` | `aiKeyFor`, the workspace's key |
| `automation`, `checkpoint`, `memory`, `overview`, `decision`, `embedding`, `extraction` | `SYSTEM`               | `OPENROUTER_API_KEY` directly   |

No purpose lists `USER` yet. `chat` covers a run and everything the run spends
on its way (its compaction, the tool routing question, the second reviewer,
pictures and files it describes or screens), as ADR-090 drew the line. A
subscription model (`AiModel.provider = 'cline'`) resolves to the deployment's
`cline` connection, which reads `CLINE_API_KEY` as `presetKeys` did.

## Migration path

1. **Stage 1 (this decision).** The table, the constraints, the migration and
   the resolver. `workspace_credential` is migrated, not mapped: every row
   becomes a `WORKSPACE` connection with its id, dates and ciphertext. The
   ciphertext was encrypted with the purpose `AI_OPENROUTER` as additional
   data and the database never holds the encryption key, so the copy is
   marked `secretBinding = LEGACY_PURPOSE` and decrypted under that purpose
   until its owner stores a key again, which rewrites it under the new
   binding. The old table is dropped in the same migration, so a removed key
   does not linger where nothing reads it. Keeping two tables for one scope
   would have meant two places to ask "does this workspace have a key", which
   is the question ADR-091 depends on. The deployment's two keys become
   `SYSTEM` rows with fixed ids (`aic_system_openrouter`, `aic_system_cline`)
   released for every purpose.
   The worker's `aiKeyFor(workspaceId, { purpose, provider })` and
   `providerFor(workspaceId, provider, purpose)` resolve through it, which
   covers every call a person asks for: runs (chat, work items, evals,
   workflow agent nodes, automations' work items), requested compaction,
   titles, symbols, the search's short answer, AI columns, covers and
   pictures, and the preset key of a subscription run. The `#52` route
   `/api/workspaces/:id/credentials` keeps its contract and writes the
   workspace's connection.
2. **Stage 2.** A person's own connections and their settings (the routes,
   the tools on both agent surfaces, the screen, the palette); the execution
   identity carried through the API, MCP, the queue and the run's service
   token, so `chat` can list `USER`; the Synthetic preset of #405 as a
   connection provider. Before a personal subscription key goes live, no
   personal key may be global or pay for somebody else's run.

   **Built 2026-12-17.** What stage 2 decided on the way:

   - _Who a run acts for._ Every run of the built-in AI acts for its
     `createdById`, whatever queued it: the browser, a token over MCP, a run
     carried on after a question, a proposal or a subtask, an eval, a
     workflow node or an automation's work item (the rule's owner). The
     service token was not needed for this: the worker reads the person off
     the run's row, and the job still carries only ids. `chat` is
     `USER` → `WORKSPACE` → `SYSTEM`; a person without a connection for the
     model's provider runs exactly as before.
   - _Pinned when queued._ The API asks `pinChatConnection` when it creates
     the run and keeps the person's own connection on `AiRun.connectionId`
     (no foreign key). The worker names it explicitly, so a connection
     switched off (`connection_disabled`) or deleted (`connection_not_found`)
     while the run waited refuses the run with the diagnosis
     `connectionRefused`, instead of the run moving on to a workspace's or the
     deployment's key, which is what absence alone would have allowed.
   - _The person's order._ `ai_connection_route` holds, per person and purpose
     (`chat` only, a check constraint), an ordered list of their own
     connection ids. The first one serving the model's provider is the
     connection the person chose, handed to the resolver explicitly, which
     also settles two connections for one provider (`connection_ambiguous`
     otherwise). The ones after it are the person's own fallbacks
     (`planPersonalFallbacks`): only `USER` connections of the same person,
     never a workspace's or the deployment's, never `ai.subscriptionFallback`,
     only before the first fragment and only for "not now" (402, 408, 429,
     5xx, no answer), with the model translated through the presets'
     OpenRouter equivalents. Each switch is a `connection` event on the run,
     without a key; without an order the run ends with
     `personalProviderFailed`. A person's fallbacks are not an operational
     event: the admins hear nothing of them (ADR-111).
   - _A key comes from a person._ Creating a connection, replacing its key
     and testing one take the key, so they are refused from a run's service
     token (`ai_connection_secret_from_run`) and their tools are off the
     built-in AI's surface (`SURFACE_EXEMPT`); listing, deleting and ordering
     are on both. Testing a stored key decrypts it in the API for the one free
     check request (`GET /key` at OpenRouter, `GET /v2/quotas` at Synthetic),
     which is the process making that call; nothing else in the API reads a
     key back.
   - _Synthetic_ (issue #405) is a provider, a preset with its own dialect
     and a `USER`-only connection: no `SYSTEM_CREDENTIAL_REFS` entry, and the
     model menu lists its models only for people with an active connection.
   - _Left for later._ The companions of a run whose own turns are paid by a
     personal subscription (tool routing, vision, a configured compaction
     model) are paid by the person's own OpenRouter connection when they have
     one and by the workspace's or the deployment's otherwise; title, symbol,
     requested compaction and the search's short answer stay `unattributed`
     and so cannot reach a `USER`-only provider. Both are stage 3, which
     settled them (below).

3. **Stage 3.** The background work moves onto explicit policies: the
   boot-time `routeByModel` provider (overview pages, memory capture and
   consolidation, automations' `AI_RUN`), the API's checkpoint summary, the
   decisions outside a run, the PDF fallback and the embeddings (with #153 to
   #155: one model space for index and query, a fingerprint per index).

   **Built 2026-12-17.** Every one of the 31 entry points now asks the
   resolver with a purpose, a principal and, where it is narrower than the
   purpose's policy, an explicit list of scopes. What stage 3 decided:

   | Purpose                                                                   | Principal                             | Policy                          |
   | ------------------------------------------------------------------------- | ------------------------------------- | ------------------------------- |
   | `chat`                                                                    | the run's `createdById`               | `USER` → `WORKSPACE` → `SYSTEM` |
   | `image`, `title`, `icon`, `search_answer`, `compaction`, `fill`           | the person who asked                  | `USER` → `WORKSPACE` → `SYSTEM` |
   | `automation` in the owner's personal workspace                            | the rule's owner                      | `USER` → `WORKSPACE` → `SYSTEM` |
   | `automation` anywhere else, an automatic `fill` in a shared one           | `system` (fill: the author, narrowed) | `WORKSPACE` → `SYSTEM`          |
   | an overview page's own cover (`image`)                                    | `system`                              | `WORKSPACE` → `SYSTEM`          |
   | `checkpoint`, `memory`, `overview`, `decision`, `embedding`, `extraction` | `system`                              | `SYSTEM`                        |
   - _What a person asks for outside a run_ (a title, a page symbol, the
     search's short answer, a requested compaction, a picture, an AI column)
     is the same spending as their chat and resolves the same way: their own
     connection for the model's provider when they have one, exactly as
     before when they do not. Title, symbol and compaction no longer fail on
     a Synthetic conversation.
   - _A run's companions follow the run's payer_ (`planCompanionConnection`,
     Johanna's decision of 2026-12-17). A run on a workspace's or the
     deployment's connection has its companions (tool routing, the second
     reviewer, pictures described and screened, a configured compaction
     model) paid there too, never by the person's own OpenRouter key, which
     stage 2 had done; a run on the person's own connection uses that
     connection when it can do the job, else the next of the person's
     connections in their order that can (the only one that can, without an
     order), else the companion is left out or degraded: no routing question
     (the keywords choose), no second reviewer (a proposal), no picture
     description, the run's own model for a summary, a title without AI. A
     personal run's companion never reaches a workspace's or the deployment's
     key, and a companion that cannot be paid never stops the run. A
     companion whose own connection refuses (switched off, not released for
     the purpose) hands over to the next one in the person's order that serves
     an equivalent model. A person's own connection tells the admins nothing
     about its plan or its fallbacks (ADR-111).
   - _Automations_ (Johanna's decision of 2026-12-17). In the rule owner's
     personal workspace (the owner is its only member) the owner's own
     connection pays, ahead of the workspace's and the deployment's. In a
     workspace somebody else is a member of, an event somebody else caused
     never spends the owner's personal key: the call carries the principal
     `system` and the policy `WORKSPACE` → `SYSTEM`, so the workspace's own
     connection pays when it has one released for `automation` (a workspace
     connection is released for it from this stage, the migration widened the
     existing ones), the deployment's otherwise. Before, `AI_RUN` read the
     deployment's key directly; no rule with that action existed when this was
     deployed. An automatic AI column follows the same rule for its author.
   - _Background work_ resolves through the same resolver as `system`, on
     every call, so a deployment connection switched off stops it: memory
     capture and its gate, the nightly consolidation, overview digests and
     compositions (`routeByModelWithKeys`), the checkpoint summary in the API
     (`resolveDeploymentSecret`), screening and the shadows (a keyed
     `DecisionProvider`), the hosted PDF reader and every embedding, index and
     query. An overview page's cover carries `requestedBy: 'overview'` and is
     never paid by the last editor named on the job. The key these read is the
     environment variable the deployment's row names, so nothing they spend
     moved.
   - _Embeddings stay in one model space._ A person's key never embeds a
     query in this stage. `embedding_index_space` records per model the
     dimension and normalisation its vectors were written in
     (`embeddingSpaceFingerprint`); the first writer records it, the
     migration recorded it for the vectors that existed (1536, unit length),
     and a writer or reader in another space under the same model is refused
     (`EmbeddingSpaceGuard`): the writer before it pays, the reader by
     answering from full text (ADR-020). A new space is a new model slug and
     a controlled re-indexing; variable dimensions and local inference stay
     with #152 to #155.
   - _Preset-neutral plan refusals._ `isPlanRefusal` reads a 403 from any
     subscription dialect that speaks of a plan, a subscription, a tier or a
     model not included, so Synthetic is covered without its wording being
     known; a 403 from OpenRouter is never one.
   - _The personal data export_ (ADR-128) lists the person's own connections
     in `ai-connections.json`: name, provider, hint, status, purposes, place
     in the chat order; never the key.

4. **Stage 4.** Usage and quota per connection, purpose and run; the run
   inspector names the connection's scope, the billing scope and the routing
   reason; the privacy screens; end-to-end acceptance.

   **Built 2026-12-17.** What stage 4 decided:

   - _A row names its payer._ `ai_run.connectionId`, `billingScope` and
     `routingReason` (`policy`, `explicit`, `personal_fallback`,
     `subscription_fallback`) are written for every kind of row and replace
     `usedOwnKey`. The migration filled old rows only where the payer was
     certain (a workspace key's runs, the deployment's OpenRouter runs) and
     left the rest null, because an invented payer is worse than an unknown
     one. The API still answers `usedOwnKey` where a contract had it, derived
     from the scope. A chat run's pinned connection stays a pin only while the
     row says nothing or `USER`, so a run executed again resolves by policy.
     Companions are a `companion` step on the run's timeline, with `null` when
     they were left out. This also settles the imprecision stage 3 named: the
     page symbol and the search's short answer record the connection that
     served their model, not a flag.
   - _Usage per connection, and personal stays personal._ The admin report
     breaks the figures down by connection: the deployment's and every
     workspace's by name, every person's own connections as one line with no
     name, no id and no person. A person reads their own usage per connection
     (`/api/me/ai-usage`, `exo_ai_usage_mine`) and their quota as the provider
     answers the free check, never stored and never shown to anybody else; an
     admin's reach changes nothing about that. Synthetic's quota figures are
     shown as it names them and stay "unmeasured, issue #405" until a real
     key measured them.
   - _The run inspector names facts._ `billing` on the inspection: provider,
     connection (name and scope; a person's own only to that person), payer,
     reason, the number of fallback steps and the companions' connection.
   - _Which providers may see what (Johanna's decision of 2026-12-17)._ No
     setting per purpose: a workspace connection's release for purposes stays
     its key policy. Instead two lists of allowed connection providers hold
     together: the person's (`User.aiProviderAllowlist`, which providers may
     see what they ask for) and the workspace's (`ai.provider*Allowed`, one
     switch per provider, ADR-023: a workspace may only switch one off).
     Nothing set allows everything, so nothing broke. The resolver asks both
     on every call, before it looks at a connection, and refuses with
     `provider_not_allowed_person` or `provider_not_allowed_workspace`
     (rendered by the `connectionRefused` diagnosis); a fallback or a
     companion on a refused provider is skipped, and no refusal ever moves a
     call to another provider. Background work carrying a workspace's content
     asks that workspace's list too; embeddings without an allowed provider
     write no vector and the search answers from full text (ADR-020). A
     person sets their list in the browser or with their own token; a run of
     the built-in AI cannot (`ai_privacy_from_run`, off its surface), because
     a paragraph it read must not widen or narrow it.
   - _Data processing as read, not as promised._ Each connection shows what
     its provider says about the data (land, retention, training, the day it
     was read) from `AI_PROVIDER_DATA_PROCESSING`; what nobody read yet says
     so. It is no legal advice and no promise of deletion at the provider.
   - _Addresses stay fixed._ A test holds that no request to create, change or
     test a connection carries an address into a call: the presets' URLs are
     constants, an unknown provider is refused, and the free checks go to two
     fixed hosts.
   - _Left to other issues._ Embeddings with their own model spaces,
     re-indexing and rollback, and local inference: #152 to #155. A scheduler
     spreading load over a plan's window: #147. Measuring Synthetic's real
     figures: #405.

## Consequences

- One table answers "which credentials exist", and one function answers
  "which may this call use". A new provider is a migration of two check
  constraints and a line in `AI_CONNECTION_PROVIDERS`; a new purpose the same
  plus a policy.
- Losing `CREDENTIAL_ENCRYPTION_KEY` still stops exactly the workspaces that
  brought a key (ADR-091), and from stage 2 the people who did.
- A connection's status stops waiting work. Stage 1 offers no way to set it
  short of the database; storing a workspace key again sets it back to
  `ACTIVE`, because a new key is a new credential.
- Since stage 4 `ai_run` records the connection that paid, its scope and the
  reason, and `usedOwnKey` is gone; old rows say what was certain and nothing
  more.
- Deleting a person deletes their connections (`ON DELETE CASCADE`); deleting
  a workspace deletes its own.

## Addendum (2026-12-22, ADR-143)

The `SYSTEM` row of the provider `elevenlabs` holds a stored, encrypted secret
set by an admin instead of naming an environment variable. Every other
`SYSTEM` row keeps the rule above.
