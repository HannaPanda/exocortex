# Administration

For whoever runs an eXocortex. Installing, updating, backing up and the server
itself are in [`docs/local-development.md`](../local-development.md) and
[`deploy/README.md`](../../deploy/README.md), every setting in
[`docs/admin.md`](../admin.md).

## After installing

1. Sign in with the first account and open **Settings → Administration**.
2. Set up a model under **AI models** and check that the chat answers.
3. Decide what is off by default and wanted: search by meaning, web research,
   pictures, automations, workflows.
4. Set up mail, so that invitations and password resets arrive.
5. Invite people. Registration without an invitation is closed.
6. Decide how long things are kept. Without a decision they stay for ever.

A setting applies to the whole deployment. Many can be changed per workspace, and
the ones that protect something can there only be made stricter.

## People

<!-- features: einladungen nutzerverwaltung -->

<a id="einladungen"></a>

### By invitation only

**There is no open registration: an account is created from an invitation with an expiration date, which can be resent or revoked. Anyone who already has an account can be invited to a workspace in the same way. This keeps the installation accessible on the web without being open to everyone.**

There is no registration form. An account is only created from an invitation: you enter an email address in user administration, the invited person receives a link, and uses it to set their password.

An invitation expires, can be resent if the email landed in spam, and can be revoked if you change your mind. Pending invitations are listed so none go unnoticed.

If the address already has an account, the person sees the invitation under “Waiting for you” after logging in. They can only accept or decline it via the link in the invitation email, since it proves that the inbox belongs to them. They only become a member upon accepting. You will not find out whether an account already exists for an address when inviting.

This is why this installation can be publicly accessible on the web without being open to everyone. Inviting can also be done via the tools, meaning from within an agent.

- **Where:** Administration, Users, or in the workspace settings, “Invite” button.
- **For agents:** `exo_invitation_create`, `exo_invitation_list`, `exo_invitation_resend`, `exo_invitation_revoke`

<a id="nutzerverwaltung"></a>

### Accounts and roles

**User administration lists all accounts, grants administration privileges to someone, disables an account, or deletes it. A disabled account immediately loses all credentials, instead of being rechecked on every request.**

The list displays all accounts with name, email, role, and status. From here you can invite someone, grant or revoke administration privileges, deactivate an account, or delete it permanently. As the list grows, you can search by name or email, filter by role, status, and last login, and sort by any column except role. Your selection is reflected in the address bar, so a filtered view can be refreshed and shared.

Deactivating revokes all sessions and tokens immediately, instead of checking with each request whether the account is still allowed. That is a crucial difference: a check that someone forgets to write leaves a loophole, whereas revoked access does not.

Deletion is the more drastic step and intended for when someone should truly disappear. The account is locked immediately and deleted by a background job after seven days; until then, you can cancel the deletion in the “Account deletions” list, and for an invitation sent to the wrong address, it can also be done without any waiting time. Workspaces where the person was alone disappear completely; in shared workspaces, their pages remain under “Deleted account”. If you just want to prevent someone from signing in, deactivation is the right choice. Agents initiate a deletion with `exo_user_delete`, check with `exo_account_deletion_list`, and cancel it with `exo_account_deletion_cancel`.

- **Where:** Administration, Users.
- **For agents:** `exo_user_list`, `exo_user_set_disabled`, `exo_user_delete`, `exo_account_deletion_list`, `exo_account_deletion_cancel`

<!-- /features -->

## Settings

<!-- features: einstellungen-geltungsbereiche rechtliche-links aufbewahrungsfristen -->

<a id="einstellungen-geltungsbereiche"></a>

### Settings for the installation and per workspace

**Most toggles apply to the entire installation; many of them can be overridden in an individual workspace. An upper limit propagates downward: if you lower the value for the installation, all workspaces follow suit.**

A setting is resolved in layers: the built-in default, the environment at startup, the value for the installation, and, if present, the workspace value. No entry in the workspace means inherit, not “off”. Changes are made at runtime in administration; a restart is not required.

Not every key can be overridden, and that is deliberate: which model responds in a workspace is its own business; how long logs are kept is not. Which keys belong to which level is fixed.

Some values have an upper limit that propagates downward: if you lower the budget per run for the installation, all workspaces follow suit, even those that had entered a higher value before. Otherwise, a limit would not be one. Credentials are deliberately not a setting and never appear in this list.

- **Where:** Administration, Settings, or in Settings under Workspace, in the AI, Memory, and Other settings groups.

<a id="rechtliche-links"></a>

### Link the imprint and privacy notice

**Whoever runs an installation can link an imprint, a privacy notice and terms of use. The links are visible without signing in.**

In the administration, under “Legal”, you enter up to three addresses. Each can be a page of your website or a page from eXocortex that you shared by link.

The links appear on the sign-in page, below shared pages, at the bottom of the help and in the settings. The command palette opens them too. eXocortex ships no ready-made legal texts, because they depend on how it is run.

Under “Other languages” you can add the same pages in English, for example. Everyone gets the version in the language of their interface. If there is none, they get the English version, and otherwise your default address.

- **Where:** Settings, Administration, group “Legal”.
- **Settings:** `legal.imprintUrl`, `legal.privacyUrl`, `legal.termsUrl`, `legal.translations`

<a id="aufbewahrungsfristen"></a>

### Retention periods

**Under administration, Settings, Retention, you determine how long eXocortex keeps expired sessions, revoked access, the audit log, deletion certificates, completed events, AI run history, inactive chats, old page versions, the trash, and deleted files. Without a retention period, everything remains as before.**

Each type of data has its own period in days, and “Unlimited” is the default everywhere. A nightly background job deletes anything older in small batches, ensuring a second run finds nothing left. It only writes numbers to the log.

Some things are always kept: the latest state of each page, manually saved versions, anything still in progress, and the deletion register. An AI chat is deleted just like doing it manually; its runs remain without text in the usage overview. A page in the trash is deleted along with its subpages and files, and the audit log notes this.

Two retention periods are located elsewhere because they already existed: question and answer of AI runs under AI, and old notes in memory under Memory. Memory facts are always kept.

The deletion register ensures that a deleted account disappears again after an older backup is restored: every backup carries it as a separate file, and a command then deletes all accounts listed in it again. What the register cannot reach are the backups themselves (about six months), the server logs, and whatever is already with an AI provider. Agents do not have access to these settings.

- **Where:** Administration, Settings, Retention.
- **Settings:** `retention.expiredSessionDays`, `retention.revokedAccessDays`, `retention.auditLogDays`, `retention.deletionReceiptDays`, `retention.outboxDays`, `retention.aiRunEventDays`, `retention.inactiveChatDays`, `retention.weeklySnapshotDays`, `retention.trashDays`, `retention.deletedFileDays`, `ai.runPayloadRetentionDays`, `memory.retentionDays`

<!-- /features -->

## Models, keys and cost

<!-- features: modell-registry eigene-schluessel abo-anbieter anbieter-routing eigenes-suchmodell kosten -->

<a id="modell-registry"></a>

### Configure models and enable per provider

**Available models are listed with pricing and context window size per provider. A request only goes to providers that can actually serve it, rather than just the next best one.**

The same model is often offered by multiple providers, at different prices and with different context window sizes. The registry therefore maintains one row per provider and model, with price, window size, and capabilities like image understanding or tool calls.

Before each request, a fresh decision is made about which providers can serve it at all, and only those are considered. A conversation that is too long for the small window of a cheap provider will therefore not end up there and fail halfway through. Which of the suitable providers ultimately handles it is decided by routing, unless you specify an order.

In administration, you define which models exist at all, which one is the default, and which are used for special tasks such as summaries, embeddings, or images. You can see what a model cost in the usage overview.

- **Where:** Administration, AI models.

<a id="eigene-schluessel"></a>

### Custom provider keys per workspace

**A workspace can store its own provider key instead of using the installation’s key. The key is stored encrypted and cannot be read out afterwards.**

In the settings of a workspace, you can store your own key for the model provider. All AI runs in this workspace will then go through this account and appear on its bill instead of the installation’s, and the same goes for the cover images the AI generates for its pages. If the provider rejects the key, no fallback is used: the request fails for that reason.

This is intended for cases where multiple people or multiple projects share an installation and each side covers its own costs. Without a custom key, the installation’s key is used silently, so nobody has to configure anything.

The key is stored encrypted and cannot be read out afterwards, not even by administration; you can only replace or remove it. The key for decryption resides in the server configuration and not in the database.

- **Where:** In Settings under Workspace, AI group.

<a id="abo-anbieter"></a>

### Use a subscription instead of per-token billing

**A model can run through a verified subscription instead of OpenRouter, for example DeepSeek V4.1 Flash via Cline Pass. Once the subscription is exhausted, OpenRouter takes over, but only if you have allowed it.**

Some providers sell a fixed monthly subscription with a quota that supports significantly more requests than the same amount would on OpenRouter. Such a subscription is registered here as its own provider: the AI model then lists the subscription provider instead of OpenRouter, and every request to this model goes there, using the key stored on the server.

Only providers whose terms permit custom automations and whose address is permanently configured are included. If the key is missing, the run fails rather than quietly charging another account.

If the subscription rejects a request before the response has started (quota exhausted, too many requests, provider outage), the same request can be sent to the corresponding model on OpenRouter. This is turned off until you enable it in the settings. The run view shows which provider answered a step and how long it took until the first character.

- **Where:** Administration, AI models, under the Provider field when creating or editing; fallback to OpenRouter in Administration, Settings, AI group.
- **Settings:** `ai.subscriptionFallback`

<a id="anbieter-routing"></a>

### Prefer fast providers, exclude slow ones

**You decide how OpenRouter chooses among the providers of a model: by throughput, latency, or price, with providers that are never picked or the only ones allowed. Each model can override individual preferences for itself.**

The same model runs across multiple providers, and their speeds vary greatly. For a long response, the generation speed is the main factor determining how long you wait: nearly ten thousand tokens take well over five minutes at 32 tokens per second, but just over one minute at 150. Without a preference, routing chooses on its own and sometimes ends up with the slowest one.

In the settings, you’ll therefore find a default for all requests as a form: sort by throughput, latency, or price; exclude providers; only allow specific ones; or try certain ones first. You select providers as chips from a model’s known providers or type them in. Anything OpenRouter adds later that the form doesn’t recognize can be entered below as JSON and is preserved when saving.

A model and an agent profile can override individual values without losing the rest: each field inherits, clears the inherited value, or sets its own, and for models, a preview shows the resulting configuration. If it only changes the sorting, excluded providers remain excluded. Which providers can actually handle a request because their context window is large enough is still checked before each request, and only those are sorted.

- **Where:** Administration, Settings, AI group; per model in Administration, AI Models, when editing; per agent profile in the workspace profile dialog.
- **Settings:** `ai.providerRouting`

<a id="eigenes-suchmodell"></a>

### Semantic search with your own model

**The search by meaning can run with a model on your own server. Then no text leaves eXocortex for it, and it costs nothing. The change leaves no gap, because the new index is built beside the old one first.**

In the settings under “Search” you choose a “second model for vectors”. eXocortex computes all pages for it bit by bit while search keeps answering with the first model. On a server without a graphics card this takes several hours for a few thousand pages.

Under “Administration, AI models” you see how many pages are still missing. Once the index is complete, you swap the two models in the settings. The old index is still kept up to date, so you can go back at any time. When you no longer need it, you remove the second model and delete the index there.

- **Where:** Settings, Search. The state is shown in the administration under AI models.
- **Settings:** `search.embeddingModelSlug`, `search.embeddingShadowModelSlug`
- **For agents:** `exo_embedding_indexes`, `exo_embedding_index_delete`

<a id="kosten"></a>

### What AI cost

**Every run is logged with model, tokens, and cost, broken down by workspace and time period. This turns "what is this actually costing me" into a page rather than a guess.**

Every run is recorded: which model, which provider, how many tokens in (and how many of those from the cache) and out, how much of the output was reasoning, what it cost, and what it belonged to. The overview summarizes this by workspace and time period. Reasoning is listed as reported by the provider, as part of the output; if the provider reports nothing, it says “not reported” and never zero.

This answers the questions usually only answered by a provider bill at the end of the month: which workspace consumes the most, which automation is more expensive than expected, whether switching to a smaller model was worth it.

The numbers are actual records, not estimates; they come from the provider’s per-call billing. Complete requests and responses are kept only for a configurable duration, while the numbers remain.

Some work has no run of its own: search by meaning, picture descriptions, memory or overview pages. These costs have their own table, “Work on the side”. They are not included in the figures above it.

- **Where:** Administration, Usage.
- **Settings:** `ai.runPayloadRetentionDays`
- **For agents:** `exo_ai_usage`

<!-- /features -->

## Storage

<!-- features: speicher-je-arbeitsbereich speichergrenze-je-arbeitsbereich -->

<a id="speicher-je-arbeitsbereich"></a>

### Storage per workspace

**Admins see how much space each workspace occupies in storage with its files, largest first, with owners. This provides the basis for allocating costs or setting a limit per workspace.**

For each workspace, you’ll find the number and size of its files, alongside the preview thumbnails that eXocortex creates for large images, and the total of both. This total is what the workspace actually occupies in storage.

Every file still in storage is counted, including deleted files in the trash and files on pages in the trash. Space is only freed up once a file is permanently deleted. A large upload that is still in progress in chunks is only counted once it is finished.

Agents with administrator permissions read the same numbers via a tool.

- **Where:** Administration, Storage.
- **For agents:** `exo_storage_usage`

<a id="speichergrenze-je-arbeitsbereich"></a>

### Storage limit per workspace

**Admins set how much space a workspace and its files may occupy at most: a limit for all workspaces and, where needed, a stricter one for individual workspaces. An upload that would exceed it is rejected with a clear message. Without a setting, there is no limit.**

Under Administration, Storage, each workspace’s limit is displayed next to its usage; this is where you set it for the entire deployment or for an individual workspace. The deployment limit is a ceiling: a workspace inherits it, and an individual limit for it can only be stricter, never more generous. Only an admin can set, change, or remove a limit for an individual workspace; the owner sees it in the workspace settings, but cannot change it there.

Counting works just like in the storage overview: every file that is not deleted, including on pages in the trash, plus preview images. Checks happen with every upload—for large chunked uploads, at the start and once more upon completion—when copying files from database cells, when adopting an image from chat, and for files created during rendering or building. What is already stored remains.

Agents with administrator permissions set the limit using `exo_storage_limit_set` and read it with `exo_storage_usage`. If an upload is rejected, the response states the limit, current usage, and the amount missing.

- **Where:** Administration, Storage. The installation limit is also under Administration, Settings, Attachments; a workspace’s own limit in its settings.
- **Settings:** `attachments.workspaceStorageLimitBytes`
- **For agents:** `exo_storage_limit_set`

<!-- /features -->

## Keeping an eye on it

<!-- features: betriebsmeldungen werkzeugnutzung -->

<a id="betriebsmeldungen"></a>

### Operational notifications to admins

**What goes wrong in the background and would otherwise only be in the log, admins learn via push: when the subscription hands off responses to OpenRouter, does not cover a model, a model no longer has a provider, or memory jobs fail.**

Immediate notifications are sent when the subscription doesn’t cover a model (once per model and day) and when no provider is reachable anymore for a model (once, until it responds again). Such a model appears in administration under AI models as “currently unreachable” until the next response arrives.

A summary arrives once in the evening, but only if something happened: how many responses ran via OpenRouter instead of the subscription and what OpenRouter estimated their cost to be, and how many memory jobs failed. On top of that, notifications about text recognition for PDFs continue as before.

Each trigger can be disabled per device under push devices. The notifications only mention type, count, amount, and model name—never contents from pages, chats, or notes. The latest notifications appear in the administration overview and can be read by agents via a tool.

- **Where:** Administration, Overview. The toggles are located in Settings under push devices.
- **For agents:** `exo_ops_notices`

<a id="werkzeugnutzung"></a>

### Tool usage

**Admins can see how often each tool was called: by the built-in AI, via MCP over HTTP, and via MCP over stdio, with errors, rejections, and the last call. A toggle shows the tools that nobody used during the period.**

Every tool call is counted right where it runs: in the AI run, in MCP access over the network, and in the MCP server launched on your own machine by a program like Claude Code. If an agent calls a tool via `exo_tool_read`, `exo_tool_write`, or `exo_tool_execute`, the call is recorded under the actual tool, and the dispatcher counts once more for itself alongside it.

Only a number per day, tool, interface, and outcome is stored. No arguments, no responses, no pages, and no people: the overview tells you which tools are needed, not who uses them. The numbers are kept for 400 days, after which nightly maintenance clears them out. Calls from the built-in AI reach back to October 2026.

A tool call never waits for the count and never fails because of it. Agents with administrator privileges can read the same numbers using `exo_tool_usage`.

- **Where:** Administration, Tools, or Ctrl+K “Tool usage”.
- **For agents:** `exo_tool_usage`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
