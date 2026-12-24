# The admin area

Deployment-wide administration: the global admin role, runtime settings, the AI
model registry and personal API tokens. Everything here is reachable through
`/api/admin/*` with a session cookie or an admin's API token, and through
`/admin` in the web app.

## The global admin role

`User.role` is a `UserRole`: `USER` (the default) or `ADMIN`. It is **global** and
has nothing to do with `WorkspaceRole` — a workspace `ADMIN` administers one
workspace, a global `ADMIN` administers the deployment.

One policy decides it, `canAdministerDeployment` in
`packages/auth/src/policies.ts`, which returns `admin_required` for anything but
`ADMIN`. It is enforced by `AdminGuard` (`apps/api/src/auth/admin.guard.ts`),
registered as an `APP_GUARD` in `app.module.ts`, so it runs on every request —
but only rejects routes marked `@AdminOnly()`. Both `AdminController` and
`AiModelsController` carry the decorator at class level, so a route added to
either is protected by default rather than by remembering to annotate it.

`GET /api/session` carries the same role, lowercased, on `user.role`. That is
what the browser reads to stop offering what it knows it may not have: the
account menu leaves "Verwaltung" out for an ordinary account, `AdminGuard` in
`apps/web` answers "Kein Zugriff" without a request that was only ever going to
fail, and the entity-database setup says who can do it instead of handing over a
button that refuses. None of it is authorization: a forged field buys a menu
entry and nothing behind it, because every administrative route is still checked
by the API's own guard.

Promoting someone:

```bash
# Through the admin user table: /admin/nutzer, or
PATCH /api/admin/users/:userId   {"role":"ADMIN"}

# Or directly, when no admin exists yet to promote with:
psql -h 127.0.0.1 -p 5433 -U exocortex -d exocortex \
  -c "UPDATE \"user\" SET role='ADMIN' WHERE email='you@example.org';"
```

`pnpm db:seed` does the same for the existing account `SEED_ADMIN_EMAIL` names.

## Who is here: invitations and account status

`/admin/nutzer` is the whole answer to "who has access", in two tables on one
page: the accounts, and the invitations that have not become accounts yet. They
belong together because they are the same question at two points in time — an
accepted invitation turns into a row in the upper table.

Self-registration is off, so an invitation is the only way in besides the seed
script. `docs/security.md` has the token design, the one-use guarantee and the
rate limits; what matters here is the shape of the routes:

| Route                                                             | Who                       | What                                                       |
| ----------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------- |
| `GET /api/admin/invitations`                                      | global admin              | every invitation, newest first                             |
| `POST /api/admin/invitations`                                     | global admin              | invite; `workspaceId` optional, `role: "admin"` allowed    |
| `POST /api/admin/invitations/:id/resend`                          | global admin              | new token, old link dies                                   |
| `DELETE /api/admin/invitations/:id`                               | global admin              | withdraw                                                   |
| `GET`/`POST`/`DELETE` `/api/workspaces/:workspaceId/invitations…` | workspace `OWNER`/`ADMIN` | the same, bounded to that workspace, never a global role   |
| `GET /api/me/invitations`                                         | the invited account       | open invitations to this account's address                 |
| `POST /api/me/invitations/accept`, `…/decline`                    | the invited account       | join or say no with the mail's token; browser session only |
| `GET /api/admin/users`                                            | global admin              | searched, filtered, sorted and paged; see below            |
| `PATCH /api/admin/users/:userId/status`                           | global admin              | `{"disabled":true}` switches the account off               |
| `POST /api/admin/users/:userId/deletion`                          | global admin              | lock now, delete after 7 days; `immediate` skips the wait  |
| `GET /api/admin/users/:userId/deletion-preview`                   | global admin              | what deleting the account would do                         |
| `GET /api/admin/account-deletions`                                | global admin              | every deletion, newest first                               |
| `POST /api/admin/account-deletions/:id/cancel`                    | global admin              | take a deletion back while nothing is deleted              |

The account list takes `q` (name or email, case-insensitive), `role`,
`status` (`active`, `disabled`), `activity` (`recent`: a session created in the
last 30 days, `stale`: only older ones, `none`: no live session), `sort`
(`name`, `email`, `createdAt`, `lastSessionAt`, `workspaceCount`), `order`,
`limit` and `offset`, and answers `{ users, total }` with `total` counted
before paging (issue #176). Without parameters it is the old list, oldest
first. `GET /api/agent-sessions` takes the same paging plus `q`, `transport`
and `withWrites`, newest first; it no longer stops at a hundred sessions
without saying so. Both screens keep these values in the address, through
`apps/web/src/components/admin/list-controls.tsx`, which is where the next
growing admin list gets its search, column sorting and pager from.

An invitation into a workspace may go to an address that has an account (issue
#442). The person then sees it after signing in, on top of "Wartet auf dich"
(`/wartet`) and in its count, and on their devices (`INVITATION`). They answer
it on the page the link in the mail opens. They are a member once they accept, with the invitation's role, and not before. What
holds:

- The answer to the inviter is the same with and without an account, and so is
  the page behind the link: the inviter holds that link too. The one thing left
  is redeeming the link with a name and a password, which creates the account
  when there is none, in the open.
- Answering takes the token from the mail and the account of that address:
  neither is enough alone, because an account proves no mailbox. Another account
  gets `not_found`, and
  a token or a run is refused (`invitation_browser_only`).
- `invitation_already_member` says that the person is in that workspace
  already; whoever may invite sees the member list anyway.
- One open invitation per address and workspace: a second one, or an older one
  sent again, withdraws the other, and joining ends what is left; an invitation into another workspace stays.
- A global role is never granted this way, and an invitation without a
  workspace is refused for an address with an account (`invitation_email_taken`).
  Both are a global admin's requests, who sees every account anyway.

Three things about this that are easy to get wrong later:

- **The invitation link comes back exactly once**, in the create/resend response,
  and is never stored — only its SHA-256 is. If the mail fails, `emailSent` is
  `false` and the dialog stays open with the link, because that is the only
  chance to hand it over.
- **Disabling is not the same as deleting.** Disabling ("Deaktivieren",
  `PATCH …/status`, `exo_user_set_disabled`) takes every credential away and
  deletes nothing; switching the account back on undoes it. Deleting
  ("Löschen", `POST …/deletion`, `exo_user_delete`) locks the account the same
  way and then deletes it after the grace period; see the next section. An
  account with an open deletion cannot be switched back on
  (`account_deletion_pending`): the way back is taking the deletion back.
- **Neither works on your own account**, and neither can remove the last
  active global admin. Same guards as `updateUserRole`, for the same reason: a
  locked-out sole administrator cannot repair themselves. Your own account you
  delete in your settings, like everybody else.

## Deleting an account

Issue #150 stage 2, ADR-131. A person deletes their own account under
Einstellungen → Meine Daten (`POST /api/me/account-deletion`, confirmed with
the password or, without one, a sign-in younger than ten minutes; never with
a token). An admin asks for somebody else's under `/admin/nutzer` →
"Löschen", or with `exo_user_delete` from their own MCP client. Both show the
same preview first (`exo_account_deletion_preview`).

What happens:

1. **At once:** the account is locked. `disabledAt` is set, sessions and
   OAuth token rows are deleted, API tokens revoked, open connections closed
   (ADR-029). An `account_deletion` row records the request.
2. **For seven days** (`ACCOUNT_DELETION_GRACE_DAYS`) nothing is deleted. The
   admin's table "Kontolöschungen" below the accounts lists the deletion and
   offers "Zurücknehmen", which switches the account back on (or leaves it
   off, if it was off before). Signing in does not take it back: the account
   is locked, and only an admin decides.
3. **Then** the `account-deletion` job deletes it (`docs/background-jobs.md`):
   every workspace the person was the only member of, completely, files in
   the storage first; in every other workspace their pages, comments, files,
   saved searches and the shares they granted stay and show "Gelöschtes
   Konto" as their author; their exports, chats, devices, calendar accounts,
   own AI connections, tokens, preferences and the account itself go.
4. **Afterwards** the row stays as a receipt with ids, dates and counts, no
   name and no address.

Refused, with the reason in the error code: the last active admin
(`account_deletion_last_admin`); the only OWNER of a workspace that has other
members (`account_deletion_sole_owner`, `details.workspaces` names them; make
somebody else OWNER first). If that changes during the grace period, the job
stops before deleting anything and the row waits as "Blockiert"; asking for
the deletion again (`exo_user_delete` or the button) schedules it once more,
as it does for a "Fehlgeschlagen" one. A failed run retries on its own up to
five times, resuming at the step where it stopped.

The rules for content are one constant, `ACCOUNT_DELETION_RULES` in
`packages/contracts/src/account-deletion.ts`; what they mean for a person is
in `docs/privacy-data-lifecycle.md`. Backups are not touched, but the job
writes the account's hash into `account_deletion_register`, every snapshot
carries that register, and after a restore `pnpm account-deletions:reapply`
deletes again every account the restored database brought back (issue #150
stage 3, ADR-132; `deploy/README.md`, "Restoring").

## Settings

Runtime configuration lives in the `setting` table and overrides the
environment; see ADR-013 for why, and for the resolution order
(defaults < env < database). Read with `GET /api/admin/settings`, write a
**partial** patch with `PATCH /api/admin/settings`. An empty table is a valid
state: every key falls back to its default.

The keys below are generated from `settingsSchema` in
`packages/contracts/src/settings.ts`, which is the authority. Add a key there
first; the admin form and this table follow.

### Scopes: deployment-wide or per workspace (issue #52)

Every key carries a scope in `SETTING_SCOPES`, and `satisfies` makes a new key
a type error until somebody classifies it. `deployment` is what this page
edits. `workspace` means a workspace OWNER or ADMIN may override it for their
own area, in the settings dialog's workspace groups (`ai.*` under KI,
`memory.*` under Gedächtnis, every other group under Weitere Einstellungen,
`?einstellungen=overrides`; issue #374), and resolution becomes
four layers: defaults < environment < `setting` < `workspace_setting`.

The line is "who can answer this", not "how risky is it":

| Scope        | What lives there                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workspace`  | Prompt, model choice, budgets and timeouts, vision, compaction, PDF and cover switches, the memory regulators, the calendar reminder schedule, the two page-size limits agents write under.                                                                                                                                                                                                                              |
| `deployment` | `ai.enabled`, data retention, which PDF engine exists, `search.*` except `search.rerankShadow` and `search.describePictures` (ADR-020 wants one vector space; whose text or pictures go to a model is the workspace's question), the decision engine's kill switch `ai.decisionsEnabled`, `entities.*` (one entity database per deployment), `mcp.*` and `agents.journalRetentionDays` (they decide what agents may do). |

Two things about overrides that are easy to get wrong later:

- **An absent row means inherit.** There is no third state and no tombstone.
  Unsetting an override is a `DELETE`, sent as `reset: ["ai.systemPrompt"]` in
  the patch, because `null` is already a real value for several keys.
- **`SETTING_CEILINGS` clamps while resolving, not while writing.** A workspace
  may go below the deployment value for budget, timeouts, output tokens, PDF
  size and recall size, never above. Lowering the deployment value therefore
  pulls every workspace down on the next read, without rewriting a single row.

`GET /api/workspaces/:id/settings` answers with the effective values, the
deployment values to fall back to, the keys this workspace has set and the keys
it may set. Both routes are deliberately absent from the MCP catalogue: the
overridable keys include `ai.toolsEnabled`, `ai.mutatingToolsEnabled`,
`ai.untrustedContentPolicy` and `ai.budgetMicroUsdPerRun`, so a tool for them
would let an agent widen its own permissions and raise its own spending limit.
`ai.untrustedContentPolicy` is the sharpest case of that (ADR-030): a boundary a
run could raise for itself is one an injected paragraph could raise for itself.

### A workspace's own provider key (issue #52, AP7)

A key is not a setting, and ADR-013 says so: a setting is a preference, never a
credential. Since issue #406 the key is the workspace's `WORKSPACE` row in
`ai_provider_connection` (ADR-129), AES-256-GCM ciphertext bound to the
workspace and the provider, and nothing reads it back out to a browser. The
same table holds the deployment's connections, which name
`OPENROUTER_API_KEY` and `CLINE_API_KEY` rather than storing them, and from
stage 2 a person's own; which one a call uses is decided by the resolver of
ADR-129, never by a role. The routes are
`GET`, `PUT` and `DELETE /api/workspaces/:id/credentials[/:purpose]`, OWNER
only, and they answer with `configured`, `hint` (the last four characters),
`updatedAt` and `lastUsedAt`.

The server's ElevenLabs key is the one deployment credential that is stored
instead of read from the environment (ADR-143): `/admin/ki-modelle`, section
"Vorlesen", `GET`, `PUT` and `DELETE /api/admin/speech-key`, global admin only.
It pays for everybody who has no ElevenLabs connection of their own, and
storing it needs `CREDENTIAL_ENCRYPTION_KEY`. Reading out also needs
`ai.speechAllowed`.

Setting it up takes one line in `.env`:

```bash
CREDENTIAL_ENCRYPTION_KEY=$(openssl rand -base64 32)
```

Without it the feature is simply off: the form says so, every workspace runs on
`OPENROUTER_API_KEY`, and nothing refuses to boot. Losing the value later makes
the stored rows unreadable: the workspaces that brought a key get no runs and
no covers until the value is restored or their owners enter the key again
(ADR-091); every other workspace keeps running on the deployment key.

#### Whose key pays: three kinds of installation (issue #418, ADR-156)

`ai.deploymentKeyAllowed` ("Schlüssel der Installation darf zahlen") decides it,
for the whole installation under `/admin/einstellungen` or for one workspace in
its settings. It is on by default, and an update never changes it.

| Installation                                                                                           | Setting                   | What it needs                                                                                                                            |
| ------------------------------------------------------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A household or a team, one operator pays                                                               | on                        | A key in the environment. Nothing else.                                                                                                  |
| Mixed: the operator pays, one workspace must not run on that account                                   | on, off in that workspace | That workspace's own key, entered by its owner                                                                                           |
| Several independent customers or groups, where the operator must be neither payer nor contract partner | off                       | `CREDENTIAL_ENCRYPTION_KEY`, so that people and workspaces can store keys. No provider key in the environment is needed, best keep none. |

Before switching it off, know what stops where no key is stored: background
work rests ([background-jobs.md](background-jobs.md), "Without a key"), search
finds words only, and a file nobody screened counts as foreign, so a run that
read it may only propose changes (ADR-030). Existing vectors stay stored and are
not asked. Switching it on again catches up by itself.

People see it where they meet it: every AI function answers that a key is
missing and where to enter one, the workspace's key form says that nothing steps
in, and `exo_ai_privacy` tells agents (`deploymentKeyAllowed`, `workspaceKey`).

The switch is about model providers. The mail relay, the browsers' push
services, Telegram and the other recipients in
[privacy-data-lifecycle.md](privacy-data-lifecycle.md) ("Who receives data") are
contracts of the operator in every mode, and each has its own switch there.

**Keeping, backing up and rotating the key** (issue #406). The key lives in
`.env` only, never in the database: the database holds ciphertext bound to
scope, owner and provider, and is useless without it. The six-hourly backup
(`deploy/backup-to-mega.sh`) carries the database dump and, in a separate
encrypted archive (`config.tar.gz.gpg`), the `.env`; a restore needs both, and
a database restored beside a different key reads like a lost key. Keep a copy
of the value outside the host as well (a password manager), because the
backup's own passphrase is the only other way to it. A rotation is not
automated: `secretKeyVersion` names the key a row was encrypted with, and this
deployment knows version 1 only. Replacing the value makes every stored key
(workspaces', people's, calendar passwords, webhook and external MCP secrets) unreadable at
once; each run, picture and column refuses with `keyUnreadable`, nothing falls
back to the deployment's key, and each owner enters their key again, which
re-encrypts it under the new value. Rotate the provider keys themselves at the
provider: a person replaces theirs under Einstellungen → KI-Anbieter
("Bearbeiten"), a workspace's OWNER in the workspace settings, and the
deployment's in `.env`.

What a workspace key pays for is **runs**: the model call and the vision
companion calls inside it, and since issue #252 (ADR-090) the **cover images**
drawn for the workspace's pages, the overview pages' automatic ones included.
Memory capture and consolidation, and above all search embeddings stay on the
deployment key. Embeddings have to (ADR-020: one vector space for index and
query), the rest is a boundary worth knowing about when a bill arrives. Since
issue #406 stage 4 every `ai_run` row records the connection that paid
(`connectionId`), its scope as the payer (`billingScope`: `USER`,
`WORKSPACE`, `SYSTEM`) and why the resolver chose it (`routingReason`:
`policy`, `explicit`, `personal_fallback`, `subscription_fallback`); they
replaced `usedOwnKey`, and the migration filled them for old rows only where
the payer was certain. A run on a subscription preset (`provider: cline`) is
paid by the plan's connection, unless a turn falls back to OpenRouter
(`ai.subscriptionFallback`): from that turn the row names the same payer's
OpenRouter connection with `subscription_fallback`. The routing question asked
before a run and the vision companion follow the run's payer (ADR-129).

A workspace key that OpenRouter refuses (401: unknown, revoked or disabled;
402: no credits, or a spending limit on the key) fails the run with the
`keyRefused` diagnosis, which tells the person that their workspace's key was
refused and that no other key stepped in. A cover drawn on a refused key fails
the same way (`key_refused` on `document.cover.generated`, worded in the
browser). Nothing falls back to the deployment key for a refused key, and
since issue #260 (ADR-091) nothing falls back for a key that cannot be read
either. A stored row that cannot be **decrypted** (a rotated or restored
`CREDENTIAL_ENCRYPTION_KEY`, a damaged row) ends the run before anything is
sent, with code `ai_key_unreadable` and the `keyUnreadable` diagnosis
(`reason: undecryptable`), which tells the owner to enter the key again; a
deployment with no usable `CREDENTIAL_ENCRYPTION_KEY` ends it the same way
with `reason: noEncryptionKey`, which only the operator can fix. A cover ends
with `key_unreadable` and the same reason. Removing the workspace's key is
the deliberate way back onto the deployment key.

| Key                                           | Type                           | Default                             | Affects                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai.enabled`                                  | boolean                        | `true`                              | Master switch for the AI pipeline.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ai.defaultModelSlug`                         | string \| null                 | `null` → `OPENROUTER_DEFAULT_MODEL` | Model used when a conversation names none. Must be a slug in the `ai_model` registry.                                                                                                                                                                                                                                                                                                                                                                      |
| `ai.systemPrompt`                             | string (≤ 8000)                | `''`                                | Prepended to every run's system prompt, ahead of any AI rule pages.                                                                                                                                                                                                                                                                                                                                                                                        |
| `ai.maxOutputTokens`                          | int 256–200000                 | `4096`                              | Output cap per model call.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ai.timeoutMs`                                | int 5000–600000                | `180000`                            | Timeout for a single model answer, not the whole run — see `ai.maxRunMs`.                                                                                                                                                                                                                                                                                                                                                                                  |
| `ai.maxRunMs`                                 | int 60000–3600000              | `900000`                            | Timeout for the whole run, across every turn and tool round-trip. Ends the run as `timed_out`, never `failed` (ADR-017). Can never be shorter than `ai.timeoutMs`.                                                                                                                                                                                                                                                                                         |
| `ai.budgetMicroUsdPerRun`                     | int 1000–50000000              | `500000`                            | Cost ceiling per run (µUSD), checked per tool iteration.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ai.toolsEnabled`                             | boolean                        | `true`                              | Whether the built-in AI gets tools at all. Also requires `SERVICE_TOKEN_SECRET`.                                                                                                                                                                                                                                                                                                                                                                           |
| `ai.mutatingToolsEnabled`                     | boolean                        | `true`                              | Whether the AI may call tools that change data.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ai.untrustedContentPolicy`                   | `guarded` \| `deny` \| `allow` | `guarded`                           | What the AI may still change once a run has read text from outside this deployment: an extracted document, a described image, later the web (ADR-030). `guarded` refuses mutating tools from that point on, `deny` never offers them, `allow` is the declared exception for a workflow that reads foreign documents and writes about them. A workspace may only tighten this, never loosen it.                                                             |
| `ai.autonomyReview`                           | `propose` \| `review` \| `off` | `review`                            | The second reviewer of a granted write after foreign text (issue #397, ADR-121). `review` asks one separate decision call without tools about each such write and lets only a clear yes through; a doubt, an error, a timeout or more than 20 reviews in a run make the write a submitted proposal instead. `propose` asks nobody and proposes every such write; `off` writes as Phase A did. A workspace may only tighten this.                           |
| `ai.maxToolIterations`                        | int 0–1000                     | `8`                                 | Tool round-trips per run before the loop stops. Deliberately roomy: cost and duration are already bounded by `ai.budgetMicroUsdPerRun` and `ai.maxRunMs`, which know money and time (issue #28).                                                                                                                                                                                                                                                           |
| `ai.visionEnabled`                            | boolean                        | `true`                              | Master switch for describing pictures (ADR-012): the open page's and the chat's. Off, nothing new is described; stored descriptions are still read.                                                                                                                                                                                                                                                                                                        |
| `ai.visionMaxImagesPerRun`                    | int 0–64                       | `4`                                 | Pictures per run: the open page's first ones are described (each once, then stored, ADR-102), a chat message may carry this many, and chat and page pictures share this count as pixels, the chat's first.                                                                                                                                                                                                                                                 |
| `ai.fillMaxRowsPerRun`                        | int 1–500                      | `100`                               | Cells one AI fill of a database column holds (issue #237, ADR-099). Each is one model call; a larger column is filled in several batches. Workspace-overridable, the deployment value is a ceiling.                                                                                                                                                                                                                                                        |
| `ai.sendImagesToModel`                        | boolean                        | `true`                              | Whether a picture on a chat message, or on the open page (ADR-102), goes as pixels to a model marked `supportsVision`, on every turn it stays in the context (issue #223, ADR-097). Off, that model reads the stored description like any other. Pictures are described and screened either way. `ai_run.imageInputs` counts the pictures a run sent.                                                                                                      |
| `ai.pageContextEnabled`                       | boolean                        | `false`                             | Puts the open page's text into the system prompt (ADR-015). Off by default: it is the one switch here that sends document content the user did not ask for in that turn. Off, the model gets the page's title and path and fetches the text with `exo_page_read` when a question needs it — enough for a tool-capable model. Turn it on for models without tool support.                                                                                   |
| `ai.pageContextMaxChars`                      | int 500–100000                 | `12000`                             | Cap on that text. What is cut is stated in the prompt, so the model knows it has an excerpt.                                                                                                                                                                                                                                                                                                                                                               |
| `ai.maxPinnedSources`                         | int 0–32                       | `8`                                 | How many sources a conversation may pin beside the open page (issue #75, ADR-043). Zero switches pinning off for the workspace. A count as well as a budget, because a chip row nobody can read at a glance stops being the promise it is meant to be.                                                                                                                                                                                                     |
| `ai.pinnedContextMaxChars`                    | int 0–200000                   | `24000`                             | Cap on all pinned sources that carry their text, together. Split into equal shares while the prompt is built, so one long page cannot eat it; every cut is stated in the prompt text.                                                                                                                                                                                                                                                                      |
| `ai.compactionThresholdPercent`               | int 30–95                      | `70`                                | Share of the context window at which compaction starts. Capped below 100 because at 100 the window has already overflowed.                                                                                                                                                                                                                                                                                                                                 |
| `ai.compactionKeepRecentMessages`             | int 2–200                      | `8`                                 | Messages left untouched by a compaction. A tail large enough to fill the window on its own turns compaction into a logged no-op.                                                                                                                                                                                                                                                                                                                           |
| `ai.compactionModelSlug`                      | string \| null                 | `null`                              | Model that writes the summary. Null reuses the conversation's model.                                                                                                                                                                                                                                                                                                                                                                                       |
| `ai.providerRouting`                          | object                         | `{}`                                | OpenRouter's `provider` object for every request (issue #135, ADR-063): `sort` (`throughput`, `latency`, `price`), `ignore`, `only`, and any other key it accepts, passed through. A model overrides single keys in the registry. Edited as a form, unknown keys as JSON (#201). Deployment-wide. Empty leaves the choice to OpenRouter.                                                                                                                   |
| `ai.subscriptionFallback`                     | boolean                        | `false`                             | Whether a turn a subscription provider (a model registered with `provider: cline`, issue #187) refuses before answering -- 402, 408, 429, 5xx or no answer at all -- goes to the model's OpenRouter equivalent instead. Deployment-wide. Off fails the run, so a used-up plan never spends money on another account unasked.                                                                                                                               |
| `ai.deploymentKeyAllowed`                     | boolean                        | `true`                              | Whether the installation's own keys (OpenRouter, Cline, ElevenLabs) may pay for anything (issue #418, ADR-156). Off, only a person's or the workspace's own key pays, for every purpose, pictures and voice messages included; background work is paid by the workspace's key alone. Without one nothing is sent. Workspace-scoped; a workspace may only switch it off. See "Whose key pays" below.                                                        |
| `ai.providerOpenrouterAllowed`                | boolean                        | `true`                              | Whether OpenRouter may see the content of a workspace (issue #406, stage 4, ADR-129). Off refuses every call carrying the workspace's content (`provider_not_allowed_workspace`), the deployment's key included: overview pages, memory, the hosted PDF reader and the file screening skip it, and the search answers from full text. Workspace-scoped; a workspace may only switch it off, a deployment that switches it off does so for every workspace. |
| `ai.providerSyntheticAllowed`                 | boolean                        | `true`                              | The same for Synthetic.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ai.providerClineAllowed`                     | boolean                        | `true`                              | The same for Cline.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ai.providerElevenlabsAllowed`                | boolean                        | `true`                              | The same for ElevenLabs. Off, no answer of that workspace is read out.                                                                                                                                                                                                                                                                                                                                                                                     |
| `ai.speechAllowed`                            | boolean                        | `false`                             | Whether answers may be read out here (issue #436, ADR-143). Deployment-wide. On, a person still needs a key that may pay and their own consent.                                                                                                                                                                                                                                                                                                            |
| `ai.speechModel`                              | string                         | `eleven_flash_v2_5`                 | The ElevenLabs model that reads. Changing it asks every person for their consent again. Deployment-wide.                                                                                                                                                                                                                                                                                                                                                   |
| `ai.decisionsEnabled`                         | boolean                        | `true`                              | The kill switch for the decision engine in search and memory capture (issue #108, ADR-127). Deployment-wide. Off, neither `search.rerankShadow` nor `memory.captureGateShadow` sends anything, whatever a workspace set, and a later productive use answers as if no engine existed. On by itself sends nothing. The tool routing and the screening of uploads keep their own switches.                                                                    |
| `ai.pdfExtractionEnabled`                     | boolean                        | `true`                              | Whether the `attachment-text` queue extracts PDF text.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ai.pdfExtractor`                             | `docling` \| `openrouter`      | `docling`                           | Engine tried first. `docling` is local, free per document and reads scans; `openrouter` needs no container but is billed per page.                                                                                                                                                                                                                                                                                                                         |
| `ai.pdfExtractorFallbackEnabled`              | boolean                        | `false`                             | Try the other engine when the one above finds nothing or fails. No effect when only one of the two is configured. Off since issue #384: the hosted engine is paid by document length; switched on, every hosted call is an `ai_run` of kind `EXTRACTION` and a cut answer is stored as truncated. A failing Docling makes the file wait instead (ADR-110).                                                                                                 |
| `ai.pdfExtractionModelSlug`                   | string \| null                 | `null`                              | Model with a file parser. Null reuses `ai.defaultModelSlug`.                                                                                                                                                                                                                                                                                                                                                                                               |
| `ai.pdfMaxBytes`                              | int 1024–52428800              | `10485760`                          | Largest PDF that is extracted.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ai.officeExtractionEnabled`                  | boolean                        | `true`                              | Whether the `attachment-text` queue reads Word, Excel, PowerPoint, OpenDocument, RTF, EPUB and CSV attachments. On by default, unlike the PDF engines: this one is a local library call with no container, no network and no tokens (ADR-050).                                                                                                                                                                                                             |
| `ai.officeMaxBytes`                           | int 1024–104857600             | `26214400`                          | Largest office document that is extracted. Higher than the PDF limit because a compressed XML package of a given size is far more text than a PDF of that size.                                                                                                                                                                                                                                                                                            |
| `attachments.maxUploadBytes`                  | int 1048576–107374182400       | `10737418240`                       | Largest file one upload may bring (issue #272). Deployment-wide; a file above the API's own 25 MB request limit goes into the storage in parts, so this is a decision about storage cost, not a technical limit.                                                                                                                                                                                                                                           |
| `attachments.workspaceStorageLimitBytes`      | int 0–1125899906842624         | `0`                                 | Storage one workspace may occupy with its files and previews, 0 for none (issue #272, step 1c). Per workspace under the deployment's value as a ceiling, set by an admin only (step 1d); see "Storage limit per workspace" below.                                                                                                                                                                                                                          |
| `ai.imageGenerationEnabled`                   | bool                           | `false`                             | Lets a page cover be drawn from a prompt. Off by default: every picture is a paid call.                                                                                                                                                                                                                                                                                                                                                                    |
| `ai.imageModelSlug`                           | string \| null                 | `null`                              | Image-capable model, e.g. `google/gemini-2.5-flash-image`. Null leaves the feature unavailable however the flag above is set.                                                                                                                                                                                                                                                                                                                              |
| `mcp.enabled`                                 | boolean                        | `true`                              | Master switch for the MCP tool surface.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `mcp.maxSearchResults`                        | int 1–100                      | `20`                                | Result cap for `exo_search`.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `mcp.writeConfirmationRequired`               | boolean                        | `false`                             | Widens the two-step, destination-keyed confirmation to _every_ mutating MCP tool. Off, it still covers the four calls no snapshot undoes; see `docs/mcp.md`.                                                                                                                                                                                                                                                                                               |
| `calendar.remindersEnabled`                   | boolean                        | `false`                             | Master switch for appointment reminders, delivered by push to the calendar owner's devices (needs the VAPID pair); a deployment that mirrors a calendar has not thereby asked to be messaged about it.                                                                                                                                                                                                                                                     |
| `calendar.reminderLeadMinutes`                | int 0–1440                     | `30`                                | How long before a timed appointment the reminder goes out. `0` means at the start.                                                                                                                                                                                                                                                                                                                                                                         |
| `calendar.reminderAllDayHour`                 | int 0–23                       | `9`                                 | Local hour at which an all-day appointment is announced. It has no start time to count back from.                                                                                                                                                                                                                                                                                                                                                          |
| `calendar.timeZone`                           | string                         | `Europe/Berlin`                     | IANA zone the two settings above are read in. Validated against `Intl`, so a typo is refused at the boundary instead of thrown inside the worker every minute.                                                                                                                                                                                                                                                                                             |
| `notifications.digestHour`                    | int 0–23                       | `7`                                 | Local hour at which the daily comment digest goes out, for everybody who asked for one. Morning, because the mail is meant to be read once rather than answered at once (issue #106, ADR-053).                                                                                                                                                                                                                                                             |
| `notifications.digestTimeZone`                | string                         | `Europe/Berlin`                     | IANA zone the hour above is read in. Stated rather than taken from the server, which runs in UTC: a guessed zone would post everybody their morning mail at two in the morning with nothing reporting it as a fault.                                                                                                                                                                                                                                       |
| `notifications.commentMailDebounceMinutes`    | int 0–60                       | `2`                                 | How long `IMMEDIATE` comment mail waits so a burst of replies becomes one message. Zero means no waiting, which is the literal reading of the word.                                                                                                                                                                                                                                                                                                        |
| `activity.editSessionSnapshotsEnabled`        | boolean                        | `true`                              | Lets `snapshot-active-documents` take periodic `SCHEDULED` snapshots of a page while somebody is typing into it: the versions the page history (issue #235) shows for a typing session, and the session ranges of the Aktivität tab. On since #235, because typing leaves no other version; measured cost in `docs/background-jobs.md`.                                                                                                                    |
| `activity.editSessionSnapshotIntervalMinutes` | int 5–1440                     | `10`                                | Minimum time between two `SCHEDULED` snapshots of the same page, so an hour of typing is six versions. Only takes effect with the switch above on.                                                                                                                                                                                                                                                                                                         |
| `activity.snapshotRetentionFullDays`          | int 1–365                      | `30`                                | Every snapshot younger than this survives `prune-snapshots` outright, whatever its `reason`. Workspace-overridable, the deployment value is a ceiling: a workspace may keep its versions for less time, never longer.                                                                                                                                                                                                                                      |
| `activity.snapshotRetentionDailyDays`         | int 1–3650                     | `365`                               | Between the full-retention window and this age, at most one snapshot per calendar day survives; older than this, at most one per calendar week. `MANUAL` snapshots and snapshots a write journal still points at are exempt. Workspace-overridable, the deployment value is a ceiling.                                                                                                                                                                     |
| `activity.snapshotRetentionDryRun`            | boolean                        | `false`                             | Computes and logs what tiered retention would delete without deleting anything. Was on from issue #20 until #235, so nothing had been thinned before; the first real runs take the backlog 200 snapshots a night (`SNAPSHOT_PRUNE_MAX_PER_RUN`), one log line per page.                                                                                                                                                                                    |

The bounds in the table are not repeated in the admin form. `SETTING_NUMBER_RANGES`
derives them from `settingsSchema`, and the form reads them for the input's
`min`/`max` and for the "Zulässig: … bis …" line under the field, so a range
cannot be stated in two places and drift. A refused save names the offending
setting at its own row and scrolls it into view; the summary alert sits next to
the save button, not at the top of the page (issue #27).

A row already in the table that does not validate is a second, quieter version
of the same problem. `resolveSettings` drops it and boots on the default, which
must stay that way — one hand-edited row cannot be allowed to stop a process
from starting — but the drop used to be reported only into the log, so the form
showed a default while the table held something else. `GET /api/admin/settings`
and `PATCH /api/admin/settings` therefore both answer with `invalidKeys`
alongside `settings`, and the form states at the top which settings are being
ignored. Saving the field replaces the bad row.

A bound that exists only out of caution is a bug, not a safety measure: the
places where a run can really cost something are `ai.budgetMicroUsdPerRun` and
`ai.maxRunMs`. Every remaining cap above carries the reason it exists in a
comment next to it in `settings.ts` (issue #28).

Secrets are deliberately **not** settings. `OPENROUTER_API_KEY`,
`SERVICE_TOKEN_SECRET` and `DATABASE_URL` stay in `.env`, out of reach of
`GET /api/admin/settings`.

### Memory settings (issue #34)

The agents' memory is off until a workspace is marked as one, and that is
deliberately the whole switch. Since issue #52 the marking is a property of the
workspace (`Workspace.isMemory`, set in the workspace's own settings page), not
a key here: `recall`, `remember` and `capture` are handed a user and a project
and never a workspace, so a deployment-wide pointer meant every account shared
one memory. Everything below resolves against the caller's own memory area, and
the regulators are workspace-scoped ([ADR-023](adr/ADR-023-settings-have-a-scope.md)).

| Setting                                             | Meaning                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory.enabled`                                    | Master switch for writing. Off: nothing is captured or remembered; recall still answers.                                                                                                                                                                                                                                                                |
| `memory.captureModelSlug`                           | Model that distils a session. Empty falls back to `ai.compactionModelSlug`, then `ai.defaultModelSlug`.                                                                                                                                                                                                                                                 |
| `memory.captureMinChars`                            | Shortest session worth remembering. The cheap half of the "is this memorable" question; the other half is the model's, which may answer that there is nothing to keep.                                                                                                                                                                                  |
| `memory.captureGateShadow`                          | Off by default. Asks Jev beside every capture whether the session is worth distilling and records the answer next to what the distillation found (issue #108, ADR-127). Shadow only: nothing is skipped. Sends the transcript tail the distiller reads to OpenRouter's Decisions API as well. Per workspace; `ai.decisionsEnabled` stops it everywhere. |
| `memory.recallMaxChars` / `memory.recallMaxResults` | Hard ceilings on one recall answer, whatever a caller asks for. A memory that eats the context window it is meant to improve is worse than none.                                                                                                                                                                                                        |
| `memory.retentionDays`                              | How long a session note survives. `0` (the default) never deletes anything. With a period set, `prune-memories` moves an untouched note into the trash after it, and destroys it after a second one — so nothing was ever unrecoverable. Project pages and other workspaces are never touched.                                                          |
| `memory.mailboxEnabled`                             | The mailbox between agents ([ADR-047](adr/ADR-047-a-message-is-a-delivery-not-a-page.md)). On by default and free while nobody writes: an empty mailbox changes no recall. Off refuses sending and keeps mail out of recalls.                                                                                                                           |
| `memory.messageExpiryDays`                          | How long a message waits when the sender names no span. Not `memory.retentionDays`: that one defaults to "for ever", which is right for notes and wrong for post. `prune-agent-messages` deletes what has passed it, hourly.                                                                                                                            |
| `memory.recallMessageLimit`                         | Unread messages a recall puts in front of everything else. The hard ceiling: a full mailbox must not eat the context window the recall exists to improve. `0` keeps mail out of recalls; `exo_agent_messages` still reads it.                                                                                                                           |

**Do not mark a curated workspace as the memory area.** Automatically
written session notes belong where they may be tidied and expired; a workspace
somebody reads as a document is not that. The permission model does the rest:
give the agent account a writing role in the memory workspace and a reading role
in the curated ones, and `requireRole` makes the boundary physical, whatever
scope its token carries ([ADR-019](adr/ADR-019-agent-memory-in-its-own-workspace.md)).

### Web research settings (issue #26)

Off until somebody turns it on, and the reason is not cost: this is outgoing
traffic from your server to addresses a model chooses. It needs two containers
to be useful, and neither is configured by default -- SearXNG finds addresses
(`SEARXNG_BASE_URL`), a Steel browser reads the page behind one
(`STEEL_BASE_URL`). With neither set, the switch can be on and the tools still
report that nothing is configured. A third container is optional: the stealth
fetch service (`deploy/stealth-fetch`, `STEALTH_FETCH_BASE_URL`) reads pages
that answer Steel with a bot check, without a profile or a login
([ADR-130](adr/ADR-130-a-stealth-fetch-is-a-second-browser-with-no-memory.md)).

| Setting                          | Meaning                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai.webResearchEnabled`          | Master switch. A workspace may switch it off for itself; a deployment that switches it off switches every workspace off with it.                                                                                                                                                                                                                                |
| `ai.webResearchMaxChars`         | Cap on the text of one fetched page. What is cut is announced as cut, so nothing summarises an ending it never read.                                                                                                                                                                                                                                            |
| `ai.webResearchMaxFetchesPerRun` | Requests to addresses of its choosing one run may make: a page read, a link title, a file, picture or cover fetched from an address, a clip that reads its article (issue #425). `0` takes those tools out of the catalogue and leaves searching in place. The budget is spent on the attempt, not on the page, so a broken address cannot be retried for ever. |
| `ai.webSearchMaxResults`         | Hits one search returns.                                                                                                                                                                                                                                                                                                                                        |
| `ai.webStealthFetchEnabled`      | Whether a page may be read with the stealth browser (issue #407): asked for with `mode: "stealth"`, or as a second attempt after Steel got a bot check. Off by default; needs `STEALTH_FETCH_BASE_URL`.                                                                                                                                                         |
| `ai.codeExecutionEnabled`        | Whether the built-in AI may run Python it wrote (issue #209, ADR-144), in a container without a network. Off by default; needs the container broker and its pinned image, which `scripts/deploy.sh` pulls. A workspace may only switch it off.                                                                                                                  |
| `ai.codeMaxExecutionsPerRun`     | Programs one run may start, 1 to 50, default 10. Every start counts, a corrected program again.                                                                                                                                                                                                                                                                 |

A fetched page is foreign text, so `ai.untrustedContentPolicy` applies to it the
way it applies to an uploaded PDF: after a run has read one, mutating tools are
refused for the rest of that run. Turning research on therefore does not widen
what a poisoned page can ask for
([ADR-030](adr/ADR-030-foreign-content-and-mutating-tools.md),
[ADR-033](adr/ADR-033-web-research-through-rest.md)).

What a search result list cannot promise: SearXNG scrapes the engines itself,
and from a datacentre address some of them answer with a CAPTCHA rather than
results. The engines that stayed silent are named in the answer, so a short list
is readable as "an engine said no" rather than "nothing exists".

### External MCP servers (issue #196)

Off until somebody turns it on. With `ai.externalMcpEnabled` a workspace owner
can connect somebody else's MCP server, and the built-in AI uses the tools
the owner approved in that workspace's chats and work items. Every request to such a server leaves this host
for an address a person typed, carrying arguments a model wrote.

| Setting                        | Meaning                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `ai.externalMcpEnabled`        | Master switch, deployment-wide. Off stops new servers, switching one on and every check; what is configured stays. |
| `ai.externalMcpTimeoutSeconds` | Seconds one operation may take, connect and handshake included.                                                    |

The servers themselves are configured per workspace, by its OWNER and only
from the browser: the tab "Externe Werkzeuge" in the workspace settings
(`?tab=tools`, also `Strg + K`), over `/api/workspaces/:id/mcp-servers`.
Every token is refused for a change. A server needs an `https` address that
resolves to a public address, which today includes reaching an app on this
host through its public name. Its secret is stored like a workspace's provider
key and needs `CREDENTIAL_ENCRYPTION_KEY`. Every tool the server lists starts
blocked; a person approves it as reading, as writing, or as writing after a
question about each call (issue #210), and a server that changes
a tool's description or schema afterwards gets it blocked again
([ADR-086](adr/ADR-086-an-external-tool-is-blocked-until-a-person-approves-what-they-saw.md)).

GitHub is prepared in the form ("GitHub vorbereiten"): it fills in GitHub's own
MCP server, and the person makes a fine-grained token for selected repositories
at GitHub (Contents, Issues and Pull requests read-only; Issues read and write if
the assistant is to write issues). After the check, approve what should be read,
and set `issue_write` and `add_issue_comment` to "Nach Rückfrage"
([ADR-145](adr/ADR-145-github-is-its-own-mcp-server-and-a-write-can-ask-every-time.md)).

A run sees an approved tool as `mcp_<key>__<tool>`. Its answers count as
foreign content, so `ai.untrustedContentPolicy` decides what the run may still
change afterwards. A writing tool is offered only in the `direct` write mode
with `ai.mutatingToolsEnabled` on, and a run under an agent profile needs the
domain "Externe Werkzeuge" in that profile. An eval replay is never offered
one. Blocking a tool, switching a server or the master switch off, or removing
the run's user from the workspace stops the next call of a run that is already
going; the run inspector names each call with its duration and, when it was
refused or failed, a code such as `tool_revoked` or `timeout`.

Two things make a server like a personal health app practical. "Vorschläge
ansehen" proposes read or write for every tool from its name (unclear means
write) and applies the list in one step after the owner has looked at it. And
the switch "Antworten sind meine eigenen Daten" marks the server trusted: its
answers stay fenced as data but no longer lock writes in the same run, so a run
can look a food up and then log the meal. Changing the address clears it.

### Search settings (issue #34, AP4)

Semantic search is off until somebody turns it on, because switching it on
turns every indexed page into a paid embedding call.

| Setting                           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search.semanticEnabled`          | Adds vector similarity beside full-text, fused by rank. Off: the search box and `recall` behave exactly as before. On: newly indexed pages are embedded as they are written, and `backfill-embeddings` works through the ones that already exist.                                                                                                                                                                                                                                                        |
| `search.embeddingModelSlug`       | The model search answers with. A `local/…` slug is served by this host (below), any other is an OpenRouter slug that returns 1536 dimensions when asked for them. The picker offers `EMBEDDING_MODELS_FITTING_COLUMN` (`packages/contracts/src/ai-models.ts`), every OpenRouter embedding model measured once on 2026-10-13, and `LOCAL_EMBEDDING_MODELS`; `text-embedding-ada-002` is not among them, because it refuses the `dimensions` parameter. Anything else is refused rather than stored wrong. |
| `search.embeddingShadowModelSlug` | A second model whose index is built and kept beside the first without answering anything (ADR-146). `null`: one index.                                                                                                                                                                                                                                                                                                                                                                                   |
| `search.semanticWeightPercent`    | How much the semantic list counts against the full-text list. `0` is pure full-text, `100` pure meaning, `50` weighs them equally.                                                                                                                                                                                                                                                                                                                                                                       |
| `search.rerankShadow`             | Off by default. After a search has answered, asks Jev whether each of the first ten hits is relevant and records the probabilities beside the ranks (issue #108, ADR-127). Shadow only: hits and order never change and the search never waits. Sends the query, titles and excerpts to OpenRouter's Decisions API. Per workspace, unlike the rest of `search.*`; `ai.decisionsEnabled` stops it everywhere.                                                                                             |
| `search.describePictures`         | Off by default. Has the pictures on the workspace's pages described by the vision model in the owner's language and puts the descriptions into the search text (issue #463, ADR-155). Sends the pictures to OpenRouter on the deployment's key; needs `ai.enabled`, `ai.visionEnabled` and `ai.providerOpenrouterAllowed`. Per workspace, like `search.rerankShadow`. Off again: nothing more is sent, and the descriptions leave the search text.                                                       |

Cost, so it is not a surprise: `text-embedding-3-small` is about two cents per
million tokens, one vector per page of up to about 8000 tokens (22k characters
of prose, fewer for a table of figures), and a page whose
text has not changed is never embedded twice. A page above 2400 characters pays
for its passages on top of that, at most 64 of them
([ADR-034](adr/ADR-034-passages-beside-the-page-vector.md)); on this
installation that is about 2 percent of the pages. Searching costs one embedding
of the query per search
([ADR-020](adr/ADR-020-semantic-search-beside-full-text.md)).

#### Changing the embedding model, and running one yourself (ADR-146)

A model on this host costs nothing per page and sends no text anywhere. It
needs about 1 GB of memory and an image of 8.6 GB:

```bash
docker compose --profile embeddings up -d embeddings
docker exec exocortex-embeddings ollama pull embeddinggemma-2:270m
```

Then set `EMBEDDING_LOCAL_BASE_URL=http://127.0.0.1:11434` and restart the API
and the worker. Changing over, for any two models:

1. Set the new model as the second one (`search.embeddingShadowModelSlug`).
2. Wait until Verwaltung, KI-Modelle says that no page is missing. On a CPU
   that is hours for some thousand pages; search answers as before meanwhile.
3. Exchange the two settings. To go back, exchange them again.
4. When nobody wants the way back, empty the second model and delete its index
   on the same page.

Setting the new model as the first one straight away works too, but search
answers almost only from full text until the index has filled.

### Retention periods (issue #150 stage 3, ADR-132)

How long the deployment keeps data it no longer needs, in days, under
Einstellungen → Aufbewahrung (`?gruppe=retention`). **Every one defaults to
0, keep for ever**, which is what the deployment did before these settings
existed: deploying them deleted nothing. The form shows 0 as "Unbegrenzt"
beside the number; switching that off starts at 30. All are deployment-wide
(a workspace cannot override them) and, like every key on this page, out of
reach of an agent. `apply-retention` applies them nightly at 05:10 UTC; the
weekly versions are `prune-snapshots`' (04:00).

| Setting                         | What goes once the period is over                                                                                                                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retention.expiredSessionDays`  | Sessions and Better Auth verification values (password reset, e-mail check), counted from their expiry. Neither works after it.                                                                             |
| `retention.revokedAccessDays`   | API tokens, OAuth access and refresh tokens, page shares and public links, counted from revocation or expiry. Until then the lists show when a credential ended.                                            |
| `retention.auditLogDays`        | Audit log entries, including the one that records a page deleted for good. Runs last, so the entries the same night writes are never judged.                                                                |
| `retention.deletionReceiptDays` | Receipts of account deletions that finished or were cancelled ("Kontolöschungen"). Open ones stay; the register used after a restore is a separate table and is never pruned.                               |
| `retention.outboxDays`          | Processed outbox rows (ids only). Rows waiting to be dispatched are never touched.                                                                                                                          |
| `retention.aiRunEventDays`      | The timeline of finished AI runs (the Run Inspector). The run stays in the usage report; its prompt and answer have their own period, `ai.runPayloadRetentionDays` under KI.                                |
| `retention.inactiveChatDays`    | Every person's AI chats whose last message is older, archived or not, deleted as the owner deletes one: files and messages go, runs stay as usage rows without text. A chat with a run still going waits.   |
| `retention.weeklySnapshotDays`  | Page versions in the weekly tier. Values below `activity.snapshotRetentionDailyDays` act as that value. A page's newest version, `MANUAL` versions and versions an agent's write journal needs always stay. |
| `retention.trashDays`           | Pages in the trash with their sub-pages and files, as "Endgültig löschen", audited without an actor. Memory workspaces keep `memory.retentionDays`.                                                         |
| `retention.deletedFileDays`     | Files in the trash (issue #413): after the period objects, text and row go. Until then a file can be restored and counts against the storage limit.                                                         |

Each kind deletes in batches of 500, at most 40 per night, so a first night
with a long backlog spreads over several. The log line `Retention applied`
carries `deleted`, a count per kind and the periods in force, never content,
and is written also when every period is 0. Which values are right is a legal
decision; `docs/privacy-data-lifecycle.md` lists the open ones and what no
setting reaches (backups, the host's logs, AI providers).

### Legal links: imprint, privacy notice, terms (issue #149)

Under Einstellungen → Rechtliches (`?gruppe=legal`) sit `legal.imprintUrl`,
`legal.privacyUrl` and `legal.termsUrl`, deployment-wide and empty by default.
Each takes an https address or a path on this deployment, so a page shared by
link works. What is set is shown below the sign-in, below shared pages, in the
help, in the settings and in the command palette, and `GET /api/legal-links`
answers it without a session.

`legal.translations` ("Andere Sprachen") holds the same pages in other interface
languages, any of the three per language. The reader's language decides
(`legalLinksFor` in `packages/contracts/src/legal.ts`): its own address, else the
English one, else the ordinary address. German is the source language, so a German
reader never falls back to English. The browser asks with `?locale=`; without it
the route answers as for German.

The texts are the operator's; what they have to
cover is listed in `docs/privacy-data-lifecycle.md` ("What a browser stores",
"Who receives data").

### Apps: the development switch for signed decisions (issue #438, ADR-140)

Under Einstellungen → Apps (`?gruppe=apps`) sits one switch,
`apps.debugAttestationAllowed`, deployment-wide and **off by default**:
"Entwicklung: Debug-Version der App für Freigaben zulassen". On, the debug
build of the Android app (`io.github.hannapanda.exocortex.debug`) may hand
in a key for signed decisions without a hardware attestation, from any
root, as an emulator gives it. The release build never may. Switching it
off deletes every key a debug build handed in.

It is the one key in `SETTING_BROWSER_ONLY`: `PATCH /api/admin/settings`
refuses it to every token, an admin token included, with
`setting_browser_only`, and the settings page in the browser is the only
way to change it. A switch that lets a phone decide in a person's name
without proof of its hardware is not something a credential flips.

The release build's own trust anchor is not a setting:
`APP_RELEASE_SIGNING_CERT_SHA256` in the environment names the SHA-256 of
the release app's signing certificate (hex, colons allowed, several
comma-separated during a rotation). It is unset until the app has a release
(`signing-certificate.txt` on the release page); until then switching
approvals on for the release app is refused with
`app_attestation_fingerprint_missing`. `docs/app-sign-in.md` ("Deciding in
the app") has the whole flow.

## The AI model registry

`AiModel` is the admin-editable catalogue of selectable models. The picker, the
context-window arithmetic behind compaction, and the per-run cost estimate all
read from it, so a model that is not in the registry cannot be chosen.

```bash
# Seed the curated list (idempotent: upserts by slug, wires vision companions).
pnpm --filter @exocortex/database db:seed:ai-models

# What the provider offers right now, marked with what the registry has.
GET  /api/admin/ai-models/catalog
# The embedding or image models the settings pickers list (issue #171).
GET  /api/admin/ai-models/catalog?output=embeddings
GET  /api/admin/ai-models/catalog?output=image

# Register picked slugs with everything the provider knows about them.
POST /api/admin/ai-models/catalog     # {"slugs":["z-ai/glm-5.2"],"enabled":true}

# Which providers serve one model, with what capacity (ADR-032).
GET  /api/admin/ai-models/:modelId/endpoints

# Refresh prices, context windows and capabilities from the live provider.
POST /api/admin/ai-models/sync        # optionally {"slugs":["z-ai/glm-5.2"]}
```

**Registering a model is picking it, not typing it.** Everything the registry
stores is already in the provider's list, so `GET .../catalog` maps that list
onto the registry's columns and the admin area shows it as a searchable dialog
(`ModelCatalogDialog`). `POST .../catalog` then creates the picked rows, sorted
after the existing ones and enabled by default — picking a model out of a list
is the deliberate act that `sync`'s `addMissing` switch was asking for, and a
slug that has meanwhile been registered is skipped rather than refused, so one
stale row does not lose the other nine. The manual form stays for a model the
provider does not offer and for correcting a row afterwards. The catalogue is
not cached server-side: a stale price here would be copied into a row.

**An alias is resolved, and so are its providers.** OpenRouter's
`~vendor/model-latest` entries always point at the current model of a family
(`alias_target`), and their row carries the figures of the _cheapest_ endpoint
rather than of the model. So the catalogue describes an alias with the target's
figures, and registering or syncing any model also reads
`GET /models/{target}/endpoints` into `ai_model_endpoint` (ADR-032). That
snapshot is what every request's provider allowlist is planned from; the model's
own `contextWindowTokens` becomes the largest window a provider offers, and its
prices the highest, because the router may pick either end. Expanding a row in
the admin table shows the snapshot: provider, usable input, output limit, price,
capabilities, and when it was last refreshed. `sync-ai-model-routes` keeps it
current hourly, and a run that sees an alias answer as a different model marks
the row for the next sweep itself.

`sync` reads the live OpenRouter model list. A slug that has disappeared
upstream is set to `enabled = false` rather than deleted, so conversations that
already reference it still resolve (ADR-012 / risk R12). CRUD for individual
rows is `POST`, `PATCH /api/admin/ai-models/:modelId` and `DELETE`; a disabled
model leaves the picker but stays resolvable.

**Grouped by vendor.** Both the admin table and the chat's model picker group
the list by the vendor segment of the slug (`openai/gpt-5` is made by OpenAI and
served by OpenRouter). It is derived, not stored: `provider` on the row already
means who serves the model, and a second column would be one more field to fill
in by hand. `aiModelVendorLabel` (`packages/contracts/src/ai-models.ts`) knows
how the common vendors spell themselves and title-cases the rest, so a vendor
nobody has heard of yet still reads as a name.

**Which of them a person sees (issue #271).** The registry decides which
models exist for everybody; which of those the chat's menu lists is each
person's own choice, `User.chatModels` (`chatModels` on `/api/me/preferences`,
`exo_me_preferences_set`), ticked in the settings dialog's `chat` group. It is
on the account rather than the workspace because two people in one workspace
use different models, and the central decision is already the registry's. An
empty list lists everything, as before; the model of the open conversation and
the default are always listed; "Alle Modelle anzeigen" at the end of the menu
shows the rest without changing the choice. A write may only name enabled
models, but a model disabled or deleted later simply drops out of the menu
(`modelMenu` in `apps/web/src/components/ai/model-choice.ts`), and a list that
names none of the offered models counts as no choice.

**Vision companions.** A model with `supportsVision = false` cannot answer
questions about a page containing images. `visionCompanionId` names a cheap
vision-capable model that describes the images in text first, which the main
model then reasons about (ADR-012). Every description is stored on the
attachment row and written once (ADR-102). Who describes, in
`resolveImageDescriber` (`apps/worker/src/processors/ai-run/preparation.ts`):

1. `ai.visionEnabled = false` → nobody; stored descriptions are still read.
2. The main model has `supportsVision = true` and is not a subscription preset
   → the main model itself. It also gets the pictures as pixels while
   `ai.sendImagesToModel` is on.
3. The conversation's `visionCompanionSlug` is the literal `'off'` → nobody for
   this conversation.
4. Otherwise: the conversation's override, else the model's admin-configured
   companion, else `OPENROUTER_VISION_MODEL`. A preset model (`cline-pass/...`)
   always lands here, because OpenRouter does not know its slug.

The seeded companion for the text-only models is `qwen/qwen3.7-flash`.

## AI usage: what it costs and how reliably it answers

`/admin/nutzung`, behind `GET /api/admin/ai-usage?from=…&to=…` and the MCP tool
`exo_ai_usage` (issue #10). Everything on it is derived from `ai_run` over the
requested window: run counts per status, success rate, cost, tokens in and out,
median and 95th-percentile duration, a breakdown per model, an error-code table
and a daily series stacked by outcome. Page covers are in every figure: each
picture asked of an image model is an `ai_run` row of kind `IMAGE` (issue #252,
ADR-090), and the per-model table lists a model's pictures and its runs as two
rows (`kind`: `image` / `chat`). The range defaults to thirty days and may
not exceed a year.

**What ran beside the runs** (issue #462,
[ADR-153](adr/ADR-153-what-runs-beside-a-run-is-counted-by-the-day.md)) is the
table "Nebenarbeit" (`beside`): the model calls that write no `ai_run` row, by
purpose and model. That is the search by meaning, Jev's decisions, picture
descriptions, chat summaries and titles, the memory, overview pages, automation
rules and memory checkpoints. They are in none of the figures above them. The
price is what the provider named and never an estimate, so calls without one are
counted apart. The count starts on 2026-12-23 and knows whole UTC days only. It
holds no person, page or workspace, and it is kept 400 days.

**Which workspace** (issue #262) is the table "Nach Arbeitsbereich": one line
per workspace and kind, the costliest workspace first, with what the
deployment's key paid (`deploymentRuns`, `deploymentMicroUsd`) beside what the
workspace's own key paid (`cost.ownKey*`). A run whose payer was never recorded
is in the total and in neither. What people paid with their own connections
leaves its workspace and is one line without one, because a personal workspace
names its owner.

**Who paid** (issue #406, stage 4) is a table of its own, "Nach Verbindung":
one line per connection of the deployment and per workspace connection, named
with its workspace, and one line for every person's own connection together,
with neither a name, an id nor a person. A person's connection and its quota
are theirs alone, and an admin's reach does not change that (ADR-129); the
per-user figures an admin already sees elsewhere stay as they were. Rows whose
payer was never recorded (old rows, offline runs) form the line "Nicht
erfasst". "Kosten" names how much of the total was paid by a key other than
the deployment's (`ownKeyRuns`, `ownKeyMicroUsd`, from `billingScope`).

What an admin can do about which providers see what is one row of switches,
`ai.provider*Allowed` (below): switched off for the deployment, the provider
sees nothing of any workspace. What a person can do is their own business:
their connections, their order, their usage per connection
(`GET /api/me/ai-usage`, `exo_ai_usage_mine`) and the providers that may see
their work (`/api/me/ai-privacy`, `exo_ai_privacy`, `exo_ai_privacy_set`), all
under Einstellungen → KI-Anbieter. None of it is visible to an admin.

Three decisions are worth knowing before reading the numbers.

**Cost is two figures, never one.** `providerCostMicroUsd` is what the provider
reported; `estimatedCostMicroUsd` is what the model registry's prices say the
run cost, and it is written only when the provider reported nothing. They are
kept in separate columns and shown separately, because a total made only of
reported costs counts every unreported run as free — which was the state before
this view existed. A run that names a model the registry does not hold appears
as `unpricedRuns`: no price from either side, and no invented one.

**Reasoning is a part of the output, and unknown is not zero.** Input and
output are split into "Eingabe-Tokens" (with the cached share) and
"Ausgabe-Tokens", and the output's note says how much of it was thinking, as
the providers reported it (issue #392). That figure is summed only over runs
whose provider reported one, and the note names how many runs those were; a
run without a figure (every run before 2026-12-13, and any provider that does
not say) is left out rather than counted as 0. The per-model table adds the
same figure under the tokens. See "Token figures as the provider reports them"
in `docs/ai-architecture.md`.

**A cancelled run is not a failure.** It counts in neither half of the success
rate and does not appear in the error table. Somebody pressing stop says nothing
about whether the AI works, and counting it would make a deployment look worse
the more its users change their minds.

**The figures are columns, not JSON.** Before issue #10 everything lived inside
`AiRun.usage`, where each question needed a cast and no index helped. The five
figures are columns now (six since issue #392 added `reasoningTokens`); `usage` stays for provider-specific extras. Old rows
were carried over by the migration, except for the estimate, which needs the
price at the time of the run and cannot be recovered after the fact.

Retention: `ai.runPayloadRetentionDays` empties the prompt and answer of old
runs while keeping their figures, so the history stays cheap. See
`prune-ai-run-payloads` in `docs/background-jobs.md`.

## Speicher: what each workspace stores

`/admin/speicher`, behind `GET /api/admin/storage` and the MCP tool
`exo_storage_usage` (on both agent surfaces, admin rights checked by the API;
issue #272, step 1b). One row per workspace, largest first, with its owners:
how many files and how many bytes, the image previews beside them, and the sum
of both, plus the total over the deployment.

It is one grouped aggregate over the `attachment` rows with `deletedAt` null,
never a listing of the bucket. Those rows are exactly the objects that exist:
deleting a file removes its objects at once, and the backup's restore test
relies on the same equality. Consequences worth knowing before reading the
numbers:

- a file on a page in the trash counts, because its object is still stored;
- previews are a column of their own (`previewByteSize`): nobody uploaded
  them, but the storage bills them, so the sum includes them;
- a large upload still in parts (`attachment_large_upload`, ADR-113) counts
  only once it is complete and has a row; an abandoned one is collected by
  maintenance and never counted;
- rendered files and project build artifacts are attachments and count in
  the workspace they belong to.

This is the ground for sharing the cost (#262), which does not exist yet,
and for the storage limit below.

### Storage limit per workspace

`attachments.workspaceStorageLimitBytes` (issue #272, step 1c; 0 is none, the
default, 2026-12-10). It is an ordinary workspace-scoped setting with
a ceiling (ADR-023): the deployment's value is what every workspace inherits
and the most any may have, and a workspace may hold itself to less in its
own settings. The ceiling's 0 is the loosest value, not the smallest
(`clampToCeiling`, `exceedsSettingCeiling` in `packages/contracts`), so a
deployment without a limit leaves a workspace's own, and a workspace asking
for none gets the deployment's.

Where it is set: the deployment's in the settings form (group Anhänge) or on
`/admin/speicher`, a workspace's own only on `/admin/speicher` (issue #272,
step 1d, 2026-12-11). It is the one key in `SETTING_ADMIN_HELD`: the
workspace's settings show it read-only, with its value and whether an admin
set one, and `PATCH /api/workspaces/:id/settings` refuses setting or
resetting it with `setting_admin_only` (403), for the workspace's owner and a
deployment admin alike, so an owner cannot lift an admin's limit back to the
deployment's. `/admin/speicher` and
`exo_storage_limit_set` go through `PATCH /api/admin/storage/limit`
(`{ workspaceId?, limitBytes | null }`, admins only), its own route because
`/api/admin/settings` is deliberately out of an agent's reach; it writes the
same rows through the same settings service, ceiling check included, and is
the one caller that passes `heldBy: 'admin'`. The
report shows each workspace's effective limit and whether it is its own.

What counts is what the report counts: files and previews of live
attachments, also on pages in the trash. `assertStorageRoom`
(`apps/api/src/attachments/storage-quota.ts`) is asked before an object is
stored, with the bytes about to be added, by:

- every ordinary upload (`AttachmentsService.upload`), which is also the path
  of upload tickets, chat pictures, a chat picture copied onto a page, covers,
  image imports and every file the worker stores (render artifacts, project
  builds, generated pictures);
- the large upload at its start, with the announced size, and again before
  the parts are joined; refused at the end it stays open, so freeing room
  and completing again keeps the parts;
- copying cell files (#316): duplicating rows and using a template ask for
  all of a row's cell files before the new page exists.

A refusal is `storage_limit_reached` (409) with `limitBytes`, `usedBytes` and
`requestedBytes` in `details`. Files already stored stay; lowering a limit
below the use only refuses the next upload. Two uploads at the same moment
can both pass; the limit is about cost, not a reservation.

## Werkzeuge: which tools are called, and which never are

`/admin/werkzeuge`, behind `GET /api/admin/tool-usage?days=&surface=&unused=`
and the MCP tool `exo_tool_usage` (on both agent surfaces, admin rights
checked by the API; issue #402, ADR-125). One row per tool with its calls in
the window (7, 30, 90 days or a year; the API takes 1 to 400) per surface
(built-in AI, MCP over HTTP, MCP over stdio), how many ended in an error or a
refusal, and the latest call the count knows. "Nie genutzt" turns the list
round: the catalogue tools of the chosen surface that nobody called in the
window, each with the last call the count still remembers, if any.

Read these numbers knowing three things:

- a call a dispatcher ran (`exo_tool_read`, `exo_tool_write`,
  `exo_tool_execute`) counts for the tool that ran, and the dispatcher keeps
  its own row beside it, so the sum over all tools counts such a call twice;
- the built-in AI's numbers reach back to 2026-10-11, taken over once from the
  run timeline; MCP over HTTP and stdio start on 2026-12-14, and a stdio
  server that was already running counts only after its restart;
- the rows hold no person, by decision: the page says which tools are needed,
  not who uses them. They are kept 400 days (`prune-tool-usage` in
  `docs/background-jobs.md`).

## Connections: API tokens and connected applications

Long-lived bearer credentials for external clients (the MCP server, scripts,
cron jobs). A token carries **at most its user's permissions** — never more —
because `TokenOrSessionGuard` resolves it into the same `VerifiedSession` a
cookie produces (ADR/decision D1). It can carry less: `ApiToken.scopes`
(`read` / `propose` / `write` / `admin`, cumulative) is enforced by
`TokenScopeGuard`, and an empty array grants **nothing**. `notify` stands
apart (issue #211): a token with only that scope reaches `POST /api/me/notify`,
a message to its owner, and nothing else; it is what a script on a server
holds (`docs/notifications.md`).

```bash
pnpm --filter @exocortex/api token:create -- \
  --email you@example.org --name "Hermes MCP" --days 365
```

The raw value is printed on the last line and **never again**: only its SHA-256
hash and a 12-character `prefix` are stored. Users manage their own tokens in
the settings dialog's Verbindungen group (`?einstellungen=connections`; the old
`/einstellungen/verbindungen` and `/einstellungen/tokens` redirect there)
and through `GET`/`POST /api/me/api-tokens` and
`DELETE /api/me/api-tokens/:tokenId`.

That group has three sections, because "which agent may reach my brain" is one
question, not three:

- **Verbundene Anwendungen** — the OAuth clients this account let in through
  `/verbinden`, from `GET /api/me/connections`, each with a button behind
  `DELETE /api/me/connections/:clientId`. That call deletes the account's
  refresh grants for the client, so renewal stops; deletes its consent; and
  switches the `oauth_client` row off when nobody else still consents to it.
  That last step is what ends the access token the client may be holding right
  now: it is a signed JWT with no row to delete, and `disabled` is checked on
  every use. Before this existed, the only way to end a connection was an
  UPDATE against the database.
- **Token** — the personal API tokens described above.
- **Einrichten** — one finished command per client, built from
  `apps/web/src/lib/connection-snippets.ts` and the browser's own origin. The
  reveal dialog renders the same command with the new secret already inside it:
  a token is shown once, so anything a person has to paste in by hand is a step
  where setup fails. The first card is the Claude Code plugin in
  `tools/claude-code-plugin`, which is the only entry that carries no token at
  all: Claude Code asks for it itself when the plugin is enabled.

Both connection routes need the `admin` scope (`requiredScopeForRequest`), for
the same reason token management does: a credential that can manage credentials
is not a narrow credential. An agent holding a `write` token can neither see nor
cut the connections watching over it.

Two prefixes exist, and they are different mechanisms:

- **`exo_`** — a user's `ApiToken` row, revocable, optionally expiring.
- **`exos_`** — a short-lived HMAC service token the worker mints for its own
  tool calls, signed with `SERVICE_TOKEN_SECRET`, TTL `SERVICE_TOKEN_TTL_SECONDS`
  (default 300). No database row per run. It resolves to the run's own user, so a
  tool call the model makes is authorized exactly as that human would be. With
  `SERVICE_TOKEN_SECRET` unset the AI still runs, just without tools, and logs a
  warning — a missing `.env` line can never break boot.

Usage: `Authorization: Bearer exo_…` against `http://127.0.0.1:3211`, which
bypasses nginx and its HTTP basic auth on purpose. Through the public host, the
basic-auth credentials are needed as well.

## Agenten: what an agent wrote, and taking it back

`/admin/agenten` lists every agent session this deployment has recorded: which
client, which account, over what period, how many writes on how many pages
(issue #49, ADR-022). "Details" shows the writes themselves, newest first, with
one column that matters more than the rest — whether the write left a state to
go back to.

"Zurücknehmen" sets every page of that session back to the state before its
first write there. It is partial by nature and reports as such: a page somebody
else has written since is skipped and named, never overwritten, and so is a page
whose only change was a rename or a move, because those leave no snapshot to
return to. The revert itself snapshots the current state of each page first, so
the step is undoable in turn.

The page exists so that giving an agent write access stops being a decision one
has to be brave about. That is also why the revert is **not** an MCP tool: an
agent that could take back an afternoon in one call would be a new way to lose
work. Listing and reading a session are tools
(`exo_agent_session_list`, `exo_agent_session_get`); pressing the button is a
human act.

`agents.journalRetentionDays` under Einstellungen decides how long the list
reaches back. See `prune-agent-journal` in `docs/background-jobs.md`.

### How large an agent may let a page grow

Two more keys under `agents.*`, and unlike the one above they are
workspace-overridable with the deployment value as a ceiling, because how big a
page may get is a fact about what a workspace keeps rather than about what an
agent is allowed to do (issue #118, ADR-023):

- `agents.largePageChars` (15,000) is where the answer to a write starts naming
  the page's new size and its biggest sections, and suggests a subpage for the
  next topic. Nothing is refused.
- `agents.oversizedPageChars` (50,000) is where a write that would make the page
  **bigger** is refused with `document_page_oversized`. The message names the
  biggest sections and `exo_page_extract_section`, which moves one of them onto
  its own page in a single call.

Three things this deliberately does not do. It is not a limit on page size: a
clip, an import, the inbox, the entity profiles, the agent memory and anybody
typing in the editor write past both numbers untouched, and no page is ever
split automatically (issue #118, section 10). It never blocks a write that
leaves the page the same size or smaller, or an oversized page would be one
nothing could repair. And it is judged against the Markdown the write produces,
never the stored `markdown` column, which a job derives and which lags.

## Automationen: the two switches only a global admin has

Rules live in a workspace and are written by its OWNER, but two of the things
that decide whether they can run at all are deployment-wide (issue #50,
ADR-024):

- `automations.enabled` is the main switch and defaults to **off**. It is
  workspace-overridable with this value as a ceiling, so switching it off here
  switches it off everywhere and no workspace can switch it back on.
- `automations.webhookAllowedHosts` starts **empty**, which means no webhook
  rule can be created and none can fire. Hosts are comma-separated, without
  scheme or port; a subdomain of an allowed host counts. It is checked when a
  rule is saved and again every time one fires, so shortening this list stops
  the rules that already exist. The admin form edits it as a list, one host
  per entry (issue #173), and stores the same comma-separated string; the
  marks under an entry come from the server's own parser and matcher
  (`apps/web/src/lib/webhook-hosts.ts`), so an entry that can never match
  (`*`, an unbracketed IPv6 address, a Unicode host) is named rather than
  dropped, and before saving the form names every host the edit would stop
  allowing.

Neither is reachable from a workspace's own settings. Everything else about
automations is, including the run log: `docs/automations.md`.

## Container images: locked until unlocked

`render.image` and `projects.image` name the image a PDF or project build runs
in (ADR-026, ADR-027). The admin form shows them locked, with a copy button
and the default beside them (issue #175); changing one is a deliberate
"Ändern" that warns that the image has to be on the machine already, because
the sandbox broker never pulls (ADR-081), and that finished PDFs do not notice
the change. The default is read from `settingsSchema`, never restated in the
form. Both settings are refused when they do not match
`CONTAINER_IMAGE_REFERENCE` (`packages/contracts/src/container-image.ts`),
which is the same pattern the broker checks before `docker run`: a name it
would refuse on every build is refused at the save instead. The pattern is
syntax only and says nothing about whether the image exists.

## Workflows: the switch and the four ceilings

Workflow runs (issue #161, ADR-076) have their own group. `workflows.enabled`
is the main switch and defaults to **off**; switching it off stops runs in
flight at their next step. `workflows.maxNodeExecutions`,
`workflows.maxParallelBranches`, `workflows.maxLifetimeSeconds` and
`workflows.budgetMicroUsdPerRun` bound every run. All five are
workspace-overridable with the deployment value as a ceiling, and a graph's
own limits can only be stricter still; a run freezes the stricter of each
when it starts. What a workflow is and does: `docs/workflows.md`.

## Übersichtsseiten: what a composition costs

A page marked as an overview describes its sub-pages, and keeps describing them
(issue #53, [ADR-028](adr/ADR-028-overview-pages-are-derived.md)). The marking
is per page and belongs to whoever writes; what belongs here is the spending.

| Setting                    | Meaning                                                                                                                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview.enabled`         | Whether anything is composed at all. **On** by default, and a ceiling: off here is off everywhere. Off still lists every sub-page, because that list is read from the tree and costs nothing.   |
| `overview.modelSlug`       | Empty falls back to `ai.defaultModelSlug`. A small model belongs here: the work is two to five sentences at a time, many times.                                                                 |
| `overview.debounceSeconds` | How long a page has to stay quiet before its overview is recomposed. 300 by default, much longer than an automation's: nobody is waiting for a paragraph.                                       |
| `overview.maxChildren`     | Beyond this no paragraph is written and the list stays complete. A prompt with two hundred digests in it is expensive and says nothing the list does not.                                       |
| `overview.maxPageChars`    | How much of a page's own text reaches its digest prompt.                                                                                                                                        |
| `overview.generateCovers`  | Draws a cover for an overview page that has none, once per page. Needs `ai.imageGenerationEnabled` and an `ai.imageModelSlug`, so it does nothing in a deployment that has not paid for images. |

What is actually spent: one small call per changed page under an overview, one
per overview whose children changed, both only when the input hash has moved.
A page nobody has marked never reaches a model.

## Where a new setting goes

Every setting a person can change lives in one dialog over the page being
read (issue #279), not on a page of its own. It opens from the account menu
("Einstellungen"), from the gear on a workspace's start page, and from one
palette command per group, and every group has an address:
`?einstellungen=<group>` appended to whatever page is open. Escape closes
it (after emptying the search), and on a phone it fills the screen, list
first, then the group. Back walks up one level at a time (issue #362): from
a group to the list of groups (`?einstellungen=`, on a desktop the dialog at
its first group), and from the list out of the dialog. The dialog marks its
own history steps in `history.state` (`exocortexSettings`), which is how
closing knows how many steps lie between it and the page underneath.

The groups are one list, `SETTINGS_SECTIONS` in
`apps/web/src/components/settings-dialog/sections.ts`, each with an area and
an audience:

| Area           | Groups (id)                                                                                                   | Who sees them                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Konto          | `language`, `editor`, `appearance`, `chat`, `notifications`, `telegram`, `connections`, `data` (Meine Daten)  | everybody                                                             |
| Arbeitsbereich | `workspace` (Allgemein), `members`, `ai`, `tools`, `memory` (Gedächtnis), `overrides` (Weitere Einstellungen) | members; `members` from ADMIN, `tools` OWNER only, as the API decides |
| Verwaltung     | `admin`                                                                                                       | a global admin                                                        |

Two levels and no more (issue #374): the left column chooses a group, and a
group shows headings, never tabs of its own. Every subject has exactly one
group: the assistant's key, rule pages and settings are all under KI; the
memory switch and the `memory.*` settings under Gedächtnis; the workspace's
pages of their own (automations, workflows, agent profiles, evals, templates,
shares) are links in the left column under the workspace's groups
(`settings-dialog/workspace-pages.ts`), not a list inside Allgemein.

The workspace groups are about the workspace the page underneath belongs to,
or the first one outside every workspace, and a picker in the navigation
chooses another. The rules for something new:

1. **A personal preference** (on the account, like `User.timeFormat`) goes
   into the account group it belongs to, as a panel in that group's
   component. When no group fits, add one to `SETTINGS_SECTIONS` with its
   panel in `settings-entries.tsx`, its icon in `section-icons.ts`, its name
   and intro under `settings.dialog.sections.<id>` and its palette name and
   search words under `shell.paletteCommands.settingsSections.<id>`. The
   palette command and the search follow from the list.
2. **A workspace-scoped key** in `SETTING_SCOPES` needs nothing: its
   settings group lands in Weitere Einstellungen under its own heading unless
   `settingsSectionOfGroup` in `sections.ts` names another dialog group for
   it (`ai` and `memory` do), and the dialog's search finds it by its label.
3. **A deployment key** goes into the admin form below; the Verwaltung group
   links to its group by name and the search finds it by its label.
4. **An option that also stays where it acts** (the chat's "Am Antwortanfang
   bleiben", #282, the outline's pinning) reads and writes the same stored
   value in both places, so the dialog and the place itself always agree.
5. **Something with a list, a log or an editor of its own** (automations,
   workflows, agent profiles, evals, templates, shares, the admin pages, the
   knowledge map's look) stays a page, and the dialog links to it from the
   group it belongs to (a workspace's pages from the left column) and its
   search names it.

Never a new page under an `einstellungen` address: `check-palette-coverage.mjs`
refuses one that renders instead of redirecting into the dialog, unless it is
listed in `SETTINGS_PAGES` there with the reason (today only
`/admin/einstellungen`), and it refuses a dialog group without its words. An
old settings address stays as a redirect into its group, so no bookmark
breaks: `/einstellungen/<page>` lands on `/arbeitsbereich?einstellungen=<group>`,
and `/arbeitsbereich/:id/einstellungen?tab=<tab>` on the workspace's start
page at the group the tab became.

## Adding a setting

1. Add the field with a `.default()` to `settingsSchema`
   (`packages/contracts/src/settings.ts`). If an env var should seed it, add it to
   `SETTING_ENV_MAP` too.
2. Read it where it applies: `settingsService.getKey('your.key')` in `apps/api`,
   or the resolved `settings` object in the worker.
3. Add a control to `apps/web/src/components/admin/settings-form.tsx`. It diffs
   against the loaded values and sends only what changed — keep that property.
   That diff is also what the unsaved-changes guard counts
   (`components/settings/unsaved-changes-guard.tsx`, issue #113): a setting
   that compares unequal to itself would make the form claim an edit nobody
   made, and warn about losing it on every navigation.
   The row's control follows from the value and the key's name
   (`components/settings/setting-row.tsx`): a setting that names a model is
   listed by key in `MODEL_FIELDS` (`lib/setting-references.ts`, issue #171)
   with the list it picks from and what its empty value means, and gets a
   searchable picker: registry rows for the chat models, the embedding models
   in `EMBEDDING_MODELS_FITTING_COLUMN` for the vector model, the provider's
   image models for the cover model. `entities.databaseId` picks from the
   databases in the reader's workspaces. A stored value no list offers stays
   selected and is named as missing, never replaced. A number whose key ends in `Bytes` gets an amount
   with a unit (B, KB, MB, GB, KiB, MiB, GiB, issue #174). The value stays
   bytes on the wire; the field picks the largest unit that shows it exactly
   and refuses an amount that is no whole number of bytes, so a byte setting
   needs nothing beyond its name. Durations follow the same rule (issue
   #169): a key ending in `Ms`, `Seconds` or `Minutes` is edited as an
   amount with a unit up to days (`components/duration-input.tsx`,
   `lib/duration.ts`), stays in the key's unit on the wire, and names its
   bounds in units (`1 Minute bis 30 Tage`); a key ending in `Hour` is an
   hour of the day, picked from 24 whole hours. Keys ending in `Days` stay
   plain numbers, because a day is already the unit a retention period is
   thought in; like `Percent`, `Chars` and `Tokens` they are stored as shown
   and only name their unit beside the field (`components/with-unit.tsx`,
   `lib/setting-units.ts`, issue #203). That unit is drawn for the eye only;
   the range in the description names it for a screen reader, grouped the
   reader's way (`1.000 Zeichen bis 5.000.000 Zeichen`). Money follows it too (issue #167): a key containing
   `MicroUsd` is stored in millionths of a dollar and edited in dollars
   (`components/money-input.tsx`, `lib/money.ts`), shown as `2,00` in the
   reader's language, read exactly with a comma or a point, and refused
   rather than rounded when it is finer than a micro-dollar. Every other
   money field in the browser (profiles, work items, evals, workflows, model
   prices) uses the same input and the same `formatMicroUsd`, so no screen
   asks a person for micro-dollars; the API and MCP keep them.
4. Add the row to the table above.
5. Check where it shows in the settings dialog ("Where a new setting goes"
   above): a workspace-scoped key appears in its dialog group by itself; a
   personal preference needs its place in an account group.

No migration is needed: the `setting` table is key/value.
