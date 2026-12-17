# ADR-129: A credential has an owner, and a call names its purpose

Status: accepted (stages 1 and 2 of 4 built; stages 3 and 4 follow under the same issue)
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
     and so cannot reach a `USER`-only provider. Both are stage 3.

3. **Stage 3.** The background work moves onto explicit policies: the
   boot-time `routeByModel` provider (overview pages, memory capture and
   consolidation, automations' `AI_RUN`), the API's checkpoint summary, the
   decisions outside a run, the PDF fallback and the embeddings (with #153 to
   #155: one model space for index and query, a fingerprint per index). Until
   then they read the deployment's keys directly, exactly as before.
4. **Stage 4.** Usage and quota per connection, purpose and run; the run
   inspector names the connection's scope, the billing scope and the routing
   reason; the privacy screens; end-to-end acceptance.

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
- `usedOwnKey` on `ai_run` stays the record of who paid until stage 4 records
  the connection itself. The inventory found two places that already record it
  imprecisely for subscription runs (the page symbol and the search's short
  answer store the raw flag, not `ownKeyPays`); they are left for stage 4.
- Deleting a person deletes their connections (`ON DELETE CASCADE`); deleting
  a workspace deletes its own.
