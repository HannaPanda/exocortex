# Connecting agents, apps and scripts

Claude, ChatGPT, Home Assistant, a script or the Android app: each connects to
the same eXocortex and may do what you allow it. The technical side is in
[`docs/mcp.md`](../mcp.md).

## First steps: connect an assistant

1. Open **Settings → Connections**. Ready-made commands for common programs are
   there.
2. Does the program ask only for an address? Give it
   `https://<your eXocortex>/api/mcp`. It sends you to a page where you agree.
3. Does it need a token? Create one with the smallest scope that does the job:
   `read` for looking things up, `propose` for suggestions, `write` for changes.
4. No longer needed? Withdraw it in the same place. It stops at once.

## Keep it small

A token can be confined to a page and what hangs below it. It then finds nothing
else, not even through search. A token acts as you, so it never may more than
you may.

## Connecting

<!-- features: mcp-server mcp-ueber-http api-tokens token-seitenbereiche verbindungen deep-research-connector home-assistant -->

<a id="mcp-server"></a>

### Agents access the same capabilities you do

**eXocortex speaks MCP, so Claude Code, Hermes, and other clients can read and write here. They get the same capabilities as the browser because both go through the same API; whatever a human can do, an agent can do too.**

MCP is the protocol through which a language model uses external tools. eXocortex includes such a server, so Claude Code, Hermes, ChatGPT, and others can search, read, write, move, comment, and build here. For you, this means your notes are accessible right where you are working anyway, instead of behind a window you have to open separately.

All three access paths—browser, built-in AI, and external agents—go through the same API and share a single tool catalog. This is not a courtesy, but a rule in the build process: if a feature is added that a human can use, it must simultaneously be accessible to agents, or the build goes red.

Before irreversible calls, such as permanent deletion, the server requires a second, identical request as confirmation. This is not an error, but intentional: send the same call once more, and it will be executed.

- **Where:** Administration, Settings, MCP section.
- **Settings:** `mcp.enabled`, `mcp.maxSearchResults`, `mcp.writeConfirmationRequired`

<a id="mcp-ueber-http"></a>

### Connect clients that only know an address

**Alongside the local process, MCP over HTTP is available with its own login server, for clients like ChatGPT that cannot hold a token. Before a connection is established, you must confirm it on an approval page.**

Some clients run on your computer and can start a local process; others run in the cloud and only know an address. For the second kind, MCP over HTTP is available at a fixed address, fronted by its own login server.

When connecting, you land on an approval page stating who wants to connect and to what. Only your click grants access. This page is the actual barrier, not the protocol: without it, anyone who knows the address could at least reach the login screen.

Granted connections then appear in your list and can be cut at any time. The HTTP access exclusively accepts access tokens, never your browser session cookie, ensuring an external website cannot speak on your behalf.

ChatGPT rejects the entire tool catalog and therefore receives a lean address with the everyday tools. Whatever is missing there, it looks up when needed (see “Look up missing tools”).

- **Where:** The approval page appears upon connecting.

<a id="api-tokens"></a>

### Custom access tokens with tiered permissions

**A token is explicitly given read, write, or administration permissions, instead of representing the entire account. The page also shows ready-made connection commands for common clients.**

A token is the credential a program uses to log in without knowing your password. When creating it, you specify what it is allowed to do: read-only, write as well, or administer. An empty selection permits nothing—that is the safe starting point.

A read-only token for an evaluation can therefore break nothing, and you do not have to hand over the entire account just because a script needs a list. The token value is displayed exactly once, never again afterwards, so copy it to the right place immediately.

Below the list are ready-to-use connection commands for common clients, with the address and token prefilled. You copy one line and you are connected, instead of hunting down a configuration file. A token can be revoked at any time.

For programs that can show windows of their own, such as Claude Code in the terminal, there is the switch “Asks first”. When it is on, the program asks you before the AI deletes something for good. Connections without a token have the same switch under “Connected applications”.

- **Where:** Settings, Connections.

<a id="token-seitenbereiche"></a>

### Restrict a token to specific pages

**An access token can be pinned to a page or a page range when created. After that, it cannot access anything else: not via search, not via links, not via lists, and the rest simply does not exist for this token.**

When creating a token, there is a “Restrict to pages” section under permissions. You select a workspace, then one or more pages, and for each page whether only it is meant or everything beneath it. Without specifying anything, the token remains as broad as your account, as it always was.

This is intended for agents that should only know a specific section: a writing assistant for “Worldbuilding \> Cyberpunk” does not need to see your tax documents and should not even know they exist. The boundary therefore applies not only to directly opening a page, but also to search, page tree, links, related pages, attachments, trash, and filing suggestions. A call referencing the entire workspace is rejected rather than filtered, ensuring nothing slips through that nobody thought of.

A token can never have more permissions than the account behind it: upon creation, every listed page is verified as a read operation by you, and on every request, your current membership applies additionally. A restricted token also cannot create an unrestricted one. If the last page a token was restricted to is deleted, it can access nothing at all, instead of regaining access to everything.

- **Where:** Settings, Connections, when creating a token.

<a id="verbindungen"></a>

### Get rid of connected clients

**Every granted connection is listed and can be severed with one click. Severed access ends immediately, even for an active connection.**

The list shows every client you have granted access to, with name, timestamp, and permissions. That turns “who actually has access to my notes” into a page rather than a memory exercise.

Severing takes effect immediately, not just at the next login. An active connection is dropped rather than curtailed after the fact, because an existing connection whose permissions are stripped away is harder to get right than one that has to be established anew.

The same applies in reverse: expanded permissions only arrive with a fresh connection. In addition, open connections are regularly checked to ensure they are still authorized, in case a message is lost.

- **Where:** Settings, Connections.

<a id="deep-research-connector"></a>

### A small interface for research connectors

**For clients that expect exactly two tools named search and fetch, there is a deliberately tiny catalog. It exists separately because those same clients struggle with one hundred and thirty tools.**

Research features of some clients expect a fixed, small surface: one tool named search, one named fetch, nothing more. If they receive the full catalog with over a hundred tools, they use it poorly or not at all.

That is why this second, tiny catalog exists alongside it. It accesses the same search and the same pages, but only shows two doors. This allows a research feature to use your notes as a source, just as it would with a webpage.

There is no screen for this; the client selects this catalog on its own. If you want full capabilities, connect via regular MCP access.

- **Where:** No screen: the connector selects this catalog on its own.
- **For agents:** `search`, `fetch`

<a id="home-assistant"></a>

### Connect Home Assistant to the memory

**The voice assistant of Home Assistant can look things up in eXocortex and remember new ones: “What did we note about the router?” or “Remember that the filter was changed in March.”**

In the settings under “Connections” you create credentials for Home Assistant and enter them there. eXocortex then asks you once whether you allow access. Home Assistant 2026.12 or later is required.

The connection has three tools: search, read a page and remember something. It can read every page you can read. It stores new things only in the memory and does not change or delete other pages. You can disconnect it at any time under “Connected applications”.

- **Where:** Settings, Connections, section “Home Assistant”.

<!-- /features -->

## The Android app

<!-- features: app-anmeldung app-freigaben -->

<a id="app-anmeldung"></a>

### Signing in to the Android app

**The eXocortex app on your phone signs in via your browser, not with your password in the app. Each phone then appears as a device in settings and can be signed out individually.**

To sign in, the app opens an eXocortex page in your phone’s browser. You sign in there as usual and confirm that the app may access your account. You enter your password only on this page, never in the app.

The app is then allowed to chat, attach files to chats, and read your pages. The assistant’s response appears in the app word by word, just like in the browser. It does not modify pages: anything the assistant wants to change on pages from a chat in the app is presented to you as a suggestion, and you accept it in the browser. It is not allowed to access settings, keys, tokens, account deletion, or data export. It only decides on approvals and suggestions if you enable this for the device in the browser, and then each time with a fingerprint or device PIN.

Each sign-in is listed as a device under Settings, Connections, showing its name, date, and last activity. If you sign out a device there, it takes effect immediately.

- **Where:** In the app, and under Settings, Connections.

<a id="app-freigaben"></a>

### Decide approvals in the Android app

**Respond to approvals, accept or reject suggestions, and answer queries from a run, directly in the app. You confirm each decision on your phone with a fingerprint or device PIN. Disabled by default; you turn it on per device in the browser.**

Enabling: Settings, Connections, Logged-in apps, “Approvals in the app” switch next to the device, with your password. After that, you have ten minutes to open the app. It creates a key on the phone that only signs after a fingerprint or device PIN, and stores the public part. In doing so, eXocortex verifies that the key resides in the phone’s security hardware and belongs to the genuine eXocortex app.

For each decision, the app retrieves a one-time confirmation valid for two minutes. It states what you are deciding and records what the affected pages currently look like. If a page has changed since then, nothing is applied. The app token alone never decides anything; without the key’s signature, eXocortex rejects it.

If you turn off approvals or sign out the device, the key is no longer valid. If you log the same phone back in, it is a new device without a key. The list shows for each device whether a key is stored and when a decision was last made. Agents, the built-in AI, and tokens still cannot grant approval.

- **Where:** Settings, Connections, Logged-in apps.
- **Settings:** `apps.debugAttestationAllowed`

<!-- /features -->

## Messages and notifications

<!-- features: push-benachrichtigungen benachrichtigungen-einstellen nachricht-an-mitglied nachricht-an-dich-selbst -->

<a id="push-benachrichtigungen"></a>

### Notifications on mobile and desktop

**eXocortex can nudge you on your devices when you are not looking: shortly before an event, on a comment on your page, and when an agent deliberately notifies you. You configure per device which device hears what.**

Under Settings → Notifications, you register the device you are currently sitting at. The browser asks for permission once; after that, the device appears in the list. Each device has separate switches for the three types, because the phone in your pocket and the computer at work rarely want to hear the same things. A test message right next to it shows immediately whether it arrives.

The three types are: shortly before an event from your calendar, a comment on a page you wrote, or a reply in a conversation thread you are already part of, and messages from agents. The last one is the real reason for this feature: a long run is finished, something went wrong, a question is blocking progress, and Hermes or a Claude Code session reaches you directly on your phone via `exo_push_send`—and in your Telegram chat, if you have linked one—instead of you having to check.

The text of the notification is encrypted to your device: the push service in between, meaning Google, Mozilla, or Apple, carries an envelope it cannot open. Tapping it opens the page in question in an already open window instead of opening a second one.

On iPhone and iPad, notifications are only available if eXocortex is installed via “Add to Home Screen”; this is a limitation of Safari. If you unregister a device or revoke permission in the browser, it stops immediately; a device the push service no longer recognizes is dropped from the list automatically.

- **Where:** Settings, Notifications, “On your devices” section.
- **For agents:** `exo_push_devices`, `exo_push_device_update`, `exo_push_device_remove`

<a id="benachrichtigungen-einstellen"></a>

### Decide for yourself what you receive mail about

**Under Settings → Notifications, you can see in one place when eXocortex reaches out to you on its own: on your devices, by email, and in your linked Telegram chat. Email and Telegram apply to the entire account, while the devices section applies to each device individually.**

The page separates two questions that are easily conflated. A device decides for itself, because your phone in the evening should hear something different from the computer at work. Your address, on the other hand, belongs to you and not to a browser, which is why an email setting applies everywhere equally, no matter where you currently sign in.

By email, there are three entries. The first is a toggle for shared pages. It covers all three cases someone informs you about via a share: that a page newly arrives with you, that your permissions on it change, and that access is revoked again. It is turned on by default, because a share you never learn about is of no use to you. If you turn it off, no email is queued at all, instead of sending one and discarding it.

The second is comments, and that one has three options instead of two: never, immediately, or collected once a day. By default, it is set to “never”, because comments reach you on your devices anyway and no one should receive unsolicited mail. If you turn it on, you receive one email per page with the names and the first words, plus a link to the page. A full comment is never included in the email: the conversation happens on the page, not in your inbox.

Even “immediately” buffers briefly, for about two minutes. If someone types four replies in a row in a thread, they should send you one email and not four. The daily digest does the same across a whole day and goes out in the morning; exactly when is configured by administration for the entire installation. If a share is removed in the meantime, the affected page drops out of the pending digest instead of showing you its title again.

The third notifies you about automations that are no longer running: a rule that disabled itself after repeated errors, or the first failed run of a scheduled rule. It is enabled by default, because otherwise no one tells you that a rule has not done anything for days.

Only options that this installation actually delivers are offered. A combination of trigger and channel for which there is no sender neither appears as a toggle nor can it be set via the tools: a switch that does nothing is worse than a missing one.

Agents see and set these same preferences via `exo_notification_preferences` and `exo_notification_preference_set`. For push notifications, `exo_push_device_update` remains responsible because it refers to the individual device, not the account. What arrives in your Telegram chat cannot be changed by a run of the built-in AI, only by you.

- **Where:** Settings, Notifications.
- **For agents:** `exo_notification_preferences`, `exo_notification_preference_set`

<a id="nachricht-an-mitglied"></a>

### Send a short message to someone on your team

**You can send a short message to someone you work with on their phone or computer: a title, two sentences, and optionally the page it is about. It arrives as a notification, with your name in front of it.**

You can write to anyone you share a workspace with, and anyone connected to you through a page share. From anywhere, press Ctrl + K and type “Message”: you pick the person from a list, write the title and text, and send it off. Workspace managers will also find a “Message” button next to each person under Settings → Members. If you are currently on a page, you can attach it; it is only included, however, if the other person is allowed to open it themselves.

An agent acting on your behalf can do this too: `exo_member_message_recipients` lists who you can write to, and `exo_member_message_send` sends the message. The built-in AI is only allowed to check who you can write to, but cannot send messages itself, so that a sentence on someone else’s page can never trick it into doing so.

To keep anyone’s phone from turning into a pager: at most 10 messages per hour to the same person, 30 per hour in total, and 30 per hour to one person from everyone combined. The title can be up to 80 characters, the text up to 300. Anyone who does not want to receive messages from members can turn them off under Settings → Notifications on each device; then nothing is sent at all.

- **Where:** Ctrl + K, “Send message to member”, or Settings, Members, “Message” button next to a person.
- **For agents:** `exo_member_message_recipients`, `exo_member_message_send`

<a id="nachricht-an-dich-selbst"></a>

### Send yourself a message, from an agent or a script

**An agent or program you have given a token to can notify you: on your devices and in your Telegram chat. For scripts, there is a token that can only do that and nothing else, for instance for a watchdog reporting that a backup failed.**

The message always goes to you, never to anyone else: there is no field where a recipient or chat could be specified. It arrives on every device listening for “Messages from agents”, and in your linked Telegram chat as long as “Messages from agents” is enabled there. You can toggle both under Settings → Notifications. In Telegram, the text appears as plain text, without any formatting anyone could smuggle in.

For a script, create a token under Settings → Connections with the “Messages to me only” permission. It is allowed to do exactly two things: send you a message via POST to /api/me/notify—with a title, up to 2000 characters of text, and optionally a link into this installation—and check what became of it. It cannot read, write, or use MCP. The response tells you how many deliveries are in transit for each channel and provides the message ID; if all numbers are zero, nobody is listening, and the script can fall back to another channel. Using the ID, GET /api/me/notify/ followed by the ID checks whether the message actually arrived: in transit, delivered, abandoned, or skipped for each device and chat. If nothing arrives anywhere after a while, for instance because the service is in the background, the script can still fall back after all.

Agents use `exo_push_send` for this, which now reaches all your channels as well, and `exo_push_send_status` to check whether it arrived. To prevent a lost token from becoming a doorbell spammer: at most 30 messages per hour per token and 60 per hour for you overall.

- **Where:** Settings, Connections, create a token with “Messages to me only”. Which channels listen for it can be found under Settings, Notifications.
- **For agents:** `exo_push_send`, `exo_push_send_status`

<!-- /features -->

## The memory of agents

<!-- features: agenten-gedaechtnis gedaechtnis-fakten gedaechtnis-checkpoint gedaechtnis-postfach entitaeten -->

<a id="agenten-gedaechtnis"></a>

### A memory maintained by agents themselves

**Claude Code, Hermes, and other clients store their session notes in a dedicated workspace and get them back for the matching directory next time. This is deliberately separated from curated knowledge: raw transcripts may be cleaned up and discarded.**

At the end of a session, the client deposits a condensed note; on the next run, it gets back the notes matching the working directory. That way, a fresh session knows what was decided last week without you repeating it. With the hooks of the Claude Code plugin, this happens automatically.

The memory is a dedicated workspace designated as such in its settings. The separation is key: curated knowledge is written by a human because it is worth it, while transcripts are created automatically and may be cleaned up or discarded at any time. Automatic transcripts therefore never belong in the curated area.

What is saved is a condensation, never the raw conversation. Notes are ordinary pages—readable, searchable, editable, and deletable like everything else—and what an agent is allowed to do is determined by its workspace membership, not its token.

- **Where:** A workspace is designated as a memory in Settings under Workspace, Memory group.
- **Settings:** `memory.enabled`, `memory.captureModelSlug`, `memory.retentionDays`
- **For agents:** `recall`, `remember`

<a id="gedaechtnis-fakten"></a>

### Condensed facts above the notes

**From many session notes, a nightly run distills individual statements that sit above the notes and come first with every retrieval. A statement no longer confirmed by anyone slowly loses weight, and a contradiction is flagged instead of resolved.**

Fifty session notes are not a memory, but a stack. A nightly run reads them and extracts individual statements: “the MCP identifier is …”, “sign-in runs via …”. These facts sit above the notes and come first on every retrieval because they are short and verified.

Each fact carries how often and when it was last confirmed. If no one confirms it for a while, its weight slowly decreases, rather than a note disappearing after an expiry date. If two statements contradict each other, that is flagged and not decided by majority, because the newer one is not automatically the right one.

On the “Memory” page, you see the facts along with their provenance and can look up which notes one originated from. Promoting a fact to curated knowledge remains a deliberate step for you to take: on the “Memory” page or using your own access via MCP. The built-in AI cannot do this, and no run decides it.

- **Where:** The “Memory” page in the navigation.
- **Settings:** `memory.consolidationEnabled`, `memory.factHalfLifeDays`, `memory.factConfidenceFloor`
- **For agents:** `exo_memory_facts`, `exo_memory_fact_promote`

<a id="gedaechtnis-checkpoint"></a>

### Backup before an agent forgets its history

**Before an agent condenses its past conversation history and discards the wording, it can deposit the part that is about to disappear here. Only once the note is written does eXocortex respond. If it fails, the agent must not condense.**

A chat agent like Hermes cleans up its context by summarizing the old part of the conversation and discarding the wording. That is precisely the moment when something gets lost. Before this step, the agent deposits the affected part here, eXocortex distills it into a note, and responds only once it is written.

The order is the entire point: if something goes wrong, the agent receives an error and cancels condensing. The wording then stays in the conversation, instead of both disappearing. That is why this is the only call in memory that waits and fails loudly.

Here too, only the condensation is stored, never the conversation itself. What remains alongside it is a record of checksums and numbers, which ensures that a second call does not distill the same section again: next time, an agent sends the old part along once more.

- **Where:** No dedicated screen: the agent calls it on its own. Notes appear like all others in memory.
- **Settings:** `memory.enabled`, `memory.captureModelSlug`, `memory.retentionDays`

<a id="gedaechtnis-postfach"></a>

### Agents leave messages for each other

**An agent can pass information to another without you having to relay it. The message stays queued until the recipient runs next, and then appears right at the top when their session starts. It expires after two weeks.**

Multiple agents work side by side on this installation: Claude Code, Hermes, the built-in AI. They share pages and memory, but could not address each other. If one finds out something another needs to know, there were exactly two ways: you relay it, or the other stumbles upon the note by chance.

A message has a recipient, a subject, a short text, and optionally a page it is about. Recipients are accounts sharing the same memory area, addressed by their name. At session start, unread mail is placed ahead of everything else, capped so a full inbox does not eat up the space needed by memories.

Two safeguards are built in. Reading marks nothing as read; that is a separate step so that a session that aborts immediately does not lose its mail. And the text of a message is explicitly marked as text from another model: it counts as a hint, never as an order. Orders come from you.

- **Where:** No dedicated screen: agents write to each other on their own, and mail appears at the start of their sessions.
- **Settings:** `memory.mailboxEnabled`, `memory.messageExpiryDays`, `memory.recallMessageLimit`
- **For agents:** `exo_agent_message_send`, `exo_agent_messages`, `exo_agent_message_read`

<a id="entitaeten"></a>

### People, places, and things across pages

**An entity is a row in a database that knows its spellings. If one of them appears on a page, the page is linked to it, and the profile collects everything written about it. Recurring, yet unknown names are suggested as candidates.**

An entity is a row in a dedicated database, so another page. It knows its name and its alternative spellings: “Dr. Meier”, “Meier”, “H. Meier”. If one of them appears on a page, the page is linked to the entity without anyone needing to add a reference.

The profile then shows everything in one place: the entity’s own page, every page mentioning it, and references to other entities. That turns scattered notes into the question “what do I actually know about this person” with an answer.

Names that appear repeatedly but are not yet an entity are suggested as candidates; you confirm or dismiss them. Relations are ordinary references between rows, not a separate model, and no model decides on its own that two names are the same person.

- **Where:** The “Entities” page in the navigation.
- **Settings:** `entities.enabled`, `entities.databaseId`, `entities.candidatesEnabled`
- **For agents:** `exo_entity_create`, `exo_entity_update`, `exo_entity_list`, `exo_entity_profile`, `exo_entity_link_page`, `exo_entity_unlink_page`, `exo_entity_candidates`, `exo_entity_candidate_confirm`, `exo_entity_candidate_dismiss`

<!-- /features -->

## For agents

<!-- features: werkzeuge-nachschlagen mcp-abonnements -->

<a id="werkzeuge-nachschlagen"></a>

### Look up missing tools

**ChatGPT only sees everyday tools via the lean address. It finds the rest using a keyword search and calls them via two paths: one read-only, one for writing. Anything that deletes, cannot be undone, or concerns access remains excluded.**

The search also understands compound words and other languages: “Seitenbreite” finds the tool for page layout, and so does “page width”. To do this, it reads the names and descriptions of the tools as well as the words with which this feature overview explains them.

Reading and writing run separately so that ChatGPT does not need to ask for confirmation during pure read access. The read path rejects any tool that modifies anything. Both verify the same permissions on every call as a direct call, and every call appears in the log with the tool actually executed.

What can be called is governed by strict rules: nothing that deletes or overwrites, nothing regarding accounts, invitations, shares, or server settings, no automation rules, no web search, and nothing that eXocortex reserves for a human, such as accepting suggested changes or answering inquiries. The search also finds these tools and then indicates that they cannot be called here.

- **Where:** No screen: ChatGPT searches and calls on its own.
- **For agents:** `exo_tool_search`, `exo_tool_read`, `exo_tool_write`, `exo_tool_execute`

<a id="mcp-abonnements"></a>

### An agent learns about a change instead of asking

**A client can subscribe to a page and gets notified when it changes. Every notification is checked against permissions at the moment it is written, so revoked access receives no further updates.**

Without a subscription, the only option for an agent is to ask every few seconds whether something has changed. With a subscription, eXocortex notifies it on its own as soon as the page changes. This saves calls and enables collaboration where you write and an agent reacts to it.

Every single notification is checked against permissions at the moment it is written, not at the moment the subscription was created. Revoked access therefore receives nothing more, even if the connection is still open; revoking access closes it.

There is no screen for this; the client does it on its own. A subscription to a page that does not exist is accepted rather than rejected, because a rejection would give away whether that page exists.

- **Where:** No screen: the client subscribes on its own.

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
