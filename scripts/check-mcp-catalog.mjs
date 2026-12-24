#!/usr/bin/env node
/**
 * Gate: the MCP catalogue keeps up with the REST API.
 *
 * CLAUDE.md rule 11 and ADR-014: `packages/mcp-tools` is the one tool
 * catalogue, it serves both the external MCP server and the built-in AI's tool
 * loop, and it reaches the domain only through the REST API. So anything a
 * human can do in the application should be reachable through a tool, and the
 * mechanical shadow of that rule is: every route in `apps/api` is either called
 * by a tool, or listed below with a reason.
 *
 * This is the rule that gets broken most quietly, because nothing fails when a
 * feature ships with a controller and no tool. The UI keeps working and the
 * catalogue simply falls a little further behind, one endpoint at a time.
 *
 * Four ways to go red:
 *
 *   1. a route no tool calls and no exemption covers -- the catalogue fell
 *      behind the API,
 *   2. an exemption that matches no route -- the list is rotting, and a stale
 *      entry is a hole the next endpoint can slip through,
 *   3. a tool calling a route that does not exist -- a rename broke a tool, and
 *      nothing else in the repository would have noticed, because the
 *      catalogue talks to the API over HTTP and the type checker never sees
 *      the join,
 *   4. a reading tool calling a POST that does not say whether it reads
 *      (`@ReadsOnly()`) or stays a write (`@CountsAsWrite`), or a writing tool
 *      calling one that says it reads (issue #399, see the end of the file).
 *
 * Route matching is by method and shape, with every parameter segment
 * flattened to `:x` -- the two sides name their parameters independently, and
 * position is what has to agree. Both sides are read by `lib/api-surface.mjs`,
 * shared with the capability-parity gate so the two cannot come to disagree
 * about what a route is.
 */

import {
  collectApiRoutes,
  collectCatalogueCalls,
  collectRouteClassMarks,
  collectTools,
  matchesRoutePattern,
} from './lib/api-surface.mjs';
import { fail, info, ok, step } from './lib/gate-log.mjs';

/**
 * Routes that are deliberately not tools, each with the reason.
 *
 * A `*` at the end of a path matches the rest of it; everything else is an
 * exact match against `METHOD /path` with parameters written as `:x`.
 *
 * "Covered elsewhere" is a legitimate reason and appears several times: a
 * capability and a route are not the same thing, and the catalogue sometimes
 * reaches one capability through a different endpoint than the browser does.
 */
const EXEMPT = [
  // -- the transport itself ------------------------------------------------
  {
    route: '* /api/mcp*',
    reason:
      'The MCP transport (ADR-018). A tool cannot be its own transport, and a tool that called it would be a loop.',
  },
  {
    route: 'GET /api/ai/runs/:x/events',
    reason:
      "A run's live events as a server-sent event stream for a client holding a token (issue #435, ADR-139): the same envelopes the browser's socket carries, a transport and not a capability. A tool call answers once, so it cannot hold a stream open; what the stream says is reachable through `exo_ai_run_get` (status, the answer so far, the diagnosis) and `exo_chat_read`.",
  },
  {
    route: '* /api/auth*',
    reason:
      'Better Auth, proxied verbatim. Sign-in, sessions and OAuth are browser flows; an MCP client already arrives authenticated with a bearer token.',
  },
  {
    route: '* /.well-known*',
    reason:
      'OAuth discovery at the origin root (RFC 8414 and RFC 9728), the same Better Auth handler under a second mount. A client reads these documents before it has a credential, which is the opposite of a tool call.',
  },
  {
    route: 'GET /api/session',
    reason: 'Who the current cookie belongs to. An MCP caller knows who it is from its own token.',
  },
  {
    route: 'GET /api/legal-links',
    reason:
      "The addresses of the operator's imprint, privacy notice and terms (issue #149), shown to a person before they sign in and in the footers. They are deployment settings an administrator sets, per language, exempt like the rest of `/api/admin/settings*`, and there is nothing an agent does with them.",
  },
  {
    route: 'POST /api/features/seen',
    reason:
      "Moves one person's marker in the feature registry to the newest entry (issue #80). Reading the list is a tool (`exo_features`); marking it read is a statement about a human's attention, and an agent that called it would silently clear somebody else's badge. The read side has full parity.",
  },
  {
    route: '* /api/share/*',
    reason:
      'What a public share link serves (issue #83, ADR-044). Authenticated by a token in the path and by nothing else, so a tool calling it would be an agent reading a page it holds no credential for. Everything behind a link is reachable with a credential through the ordinary page routes, which have full parity.',
  },
  {
    route: 'POST /api/channels/telegram/webhook',
    reason:
      "Telegram's webhook (issue #211, ADR-134). Telegram calls it with the secret it was given, nobody else; a tool that called it would be an agent pretending to be a messenger. What a person does with the channel (reading the link, making a pairing code, choosing the workspace, unlinking) is a tool each.",
  },
  {
    route: 'POST /api/ai/runs/:x/call-approvals',
    reason:
      "A run of a work item lays a call the foreign-text lock refused before the requester (issue #441, ADR-141 addendum). The worker's tool loop calls it with a service token of the purpose `call-approval`, with the run's id signed into it, which no session, no run's `ai-tools` token and no `exo_` token holds and which reaches no other route. The built-in AI reaches the capability as `exo_chat_call_approval`, answered in the loop by the call's number; an external agent has no foreign-text lock to be laid before anybody. Deciding is `exo_attention_resolve`'s ordinary route, which refuses every agent and run (`attention_human_only`).",
  },
  {
    route: 'POST /api/channels/telegram/approvals/:x',
    reason:
      "Redeems a button pressed under a Telegram notice about an approval (issue #211, ADR-137). The worker calls it with a service token of the purpose `channel-approval`, which no session, no run and no `exo_` token holds and which reaches no other route; it names a press the webhook stored, nothing more. A tool that called it would be an agent pretending to be a person's thumb in their messenger. Answering an approval is the ordinary route, `exo_attention_resolve`, which refuses an agent and a run (`attention_human_only`).",
  },
  {
    route: 'PUT /api/me/channels/telegram/approval-buttons',
    reason:
      "Switches the approval buttons in the person's linked Telegram chat on or off (issue #211, ADR-137). The service refuses every bearer token (`channel_approval_buttons_browser_only`), an agent's and a run's alike: a button that answers approvals in the person's name is a door no credential opens on their behalf, the reasoning of the voice consent (ADR-136). Reading the switch is `exo_telegram_status` on both surfaces (`link.approvalButtons`).",
  },
  {
    route: 'POST /api/me/foreign-content/marks',
    reason:
      "Marks one stored foreign text (a file, an appointment, an AI value) as safe for the person's own runs (issue #430, ADR-096 addendum). The service refuses every bearer credential and every run (`foreign_mark_human_only`): the lock it lifts exists so that a document a run has read cannot make the run write, and a tool that lifted it could be asked by that very document, or by whoever holds a token. Reading the list is `exo_foreign_content` on both surfaces, and withdrawing a mark, which only tightens, is `exo_foreign_mark_revoke`.",
  },
  {
    route: 'POST /api/attachments/upload/*',
    reason:
      "Redeems an upload ticket (ADR-064). The agent's script calls it with the file, not the agent: the whole point is that the bytes never pass through a tool call. Minting and reading the ticket are tools (`exo_attachment_upload_ticket`, `exo_attachment_upload_ticket_get`), so the loop is complete on the agent's side.",
  },
  {
    route: 'GET /api/large-uploads/parts/*',
    reason:
      "Signs the address of one part of a large upload (issue #272). The agent's script calls it, not the agent, with the secret `exo_attachment_large_upload_start` returned: the whole point is that the bytes never pass through a tool call. Starting, reading, completing and cancelling are tools.",
  },

  {
    route: 'GET /api/attachments/download/*',
    reason:
      "Redeems a download ticket (issue #204). The agent's script fetches the file, not the agent: the point is that the bytes land on disk without crossing a tool call or the context window. Minting the ticket is a tool (`exo_attachment_download_ticket`), and a picture's pixels have their own tool (`exo_attachment_read_image`).",
  },
  {
    route: '* /health*',
    reason: 'Liveness and readiness for monitoring and for deploy.sh, not a workspace capability.',
  },

  // -- the caller's own credentials ----------------------------------------
  {
    route: '* /api/me/api-tokens*',
    reason:
      'API tokens are minted in the browser, on purpose: a token that could mint further tokens would turn one leaked credential into permanent access.',
  },
  {
    route: 'POST /api/me/push/devices',
    reason:
      "Registers a browser for push notifications (issue #30, ADR-048). A subscription is minted by the browser's own push service, so an agent has nothing to register; listing and retiring a device are tools, and they are what a caller without a browser can meaningfully do.",
  },
  {
    route: 'POST /api/me/push/send',
    reason:
      "The settings page's test button, which asks whether a push reaches the devices (issue #30). An agent saying something on purpose uses `exo_push_send` over `POST /api/me/notify` (issue #211), which reaches the same devices and the linked Telegram chat, so nothing an agent can mean is missing.",
  },
  {
    route: '* /api/me/app-devices*',
    reason:
      "The native apps signed in to the account, and signing one out (issue #434, ADR-138). Same reason as the connections: a client must not be able to see or end the authorization of the others, so these routes are of the admin class and stay in the browser. Since issue #438 (ADR-140) also the switch for deciding approvals in the app, which the service refuses to every token (`app_approvals_browser_only`): a switch that lets a phone decide in the person's name is a door no credential opens on their behalf.",
  },
  {
    route: '* /api/app-device',
    reason:
      "The signed-in app's own device (issue #438, ADR-140): reading whether approvals are on, handing in its attested key, and deciding with a signature of that key over a one-time challenge. Every route answers the app's own access token and nothing else (`app_device_only`), and a decision needs the device key, which lives in the phone's hardware and signs only after the person unlocked it. A tool cannot hold such a key; an agent deciding here would be exactly what the signature rules out. Answering questions stays `exo_attention_resolve`, and approvals and proposals stay a person's.",
  },
  {
    route: '* /api/app-device/*',
    reason:
      "The sub-routes of the app's own device (issue #438, ADR-140), for the reason above: a key handed in with its attestation, and a decision signed with it. Only the app's own token reaches them.",
  },
  {
    route: '* /api/app-auth*',
    reason:
      "A native app's sign-in (issue #434, ADR-138): the consent a person gives at the browser, and the OAuth token and revocation endpoints the app calls before it has a credential. Letting an app in is a person's act; a tool that could do it would mint a credential.",
  },
  {
    route: '* /api/me/connections*',
    reason:
      'The list of OAuth clients a person has connected, and revoking one. Same reason: a client must not be able to manage its own authorization.',
  },

  // -- browser and editor plumbing -----------------------------------------
  {
    route: 'POST /api/documents/:x/collaboration-ticket',
    reason:
      'A short-lived ticket for the collaboration websocket (ADR-008). Only an editor session can use one.',
  },
  {
    route: 'POST /api/ai/transcriptions',
    reason:
      "Turns a person's recorded or attached voice message into text for their composer (issue #211, ADR-136). The API refuses a run's service token (`transcription_from_run`): the built-in AI and an agent have text, and a voice is a person's input, sent as audio by a browser or by Telegram, never by a tool. How every voice message ended is a tool on both surfaces (`exo_transcription_status`, `exo_transcription_get`).",
  },
  {
    route: '* /api/me/transcription/consent',
    reason:
      'Consent to voice messages, given and withdrawn by the person signed in at the browser (issue #211, ADR-136). The service refuses every bearer token for it (`transcription_consent_browser_only`), an agent’s and a run’s alike, because a voice leaving the host for a provider is not a decision any credential makes on somebody’s behalf. Reading the consent and what it covers is `exo_transcription_status` on both surfaces.',
  },
  {
    route: 'POST /api/ai/speech',
    reason:
      "Reads an answer out as sound for the person listening in the browser or the app (issue #436, ADR-143). The API refuses a run's service token (`speech_from_run`): an agent has the text, and nobody hears a tool. Whether it works and why not is `exo_speech_status` on both surfaces.",
  },
  {
    route: '* /api/me/speech/consent',
    reason:
      'Consent to answers being read out, given and withdrawn by the person signed in at the browser (issue #436, ADR-143). The service refuses every bearer token for it (`speech_consent_browser_only`): text leaving the host for a provider is not a decision any credential makes on somebody’s behalf. Reading the consent is `exo_speech_status` on both surfaces.',
  },
  {
    route: 'PUT /api/admin/speech-key',
    reason:
      "The server's ElevenLabs key (issue #436, ADR-143), typed by an admin at the browser or sent by a script with an admin's own token, never through a model: in a chat it would sit in the conversation, the run's context and the provider's logs. The API refuses it from a run's service token as well. That there is a key is `exo_speech_server_key` on both surfaces.",
  },
  {
    route: 'DELETE /api/admin/speech-key',
    reason:
      "Removing the server's ElevenLabs key (issue #436, ADR-143) takes reading out away from every member at once, and only the admin who has the key can bring it back, so it stays where it is entered. That there is a key is `exo_speech_server_key` on both surfaces.",
  },
  {
    route: 'POST /api/me/invitations/*',
    reason:
      'Accepting or declining an invitation into a workspace is the invited person’s consent, given signed in at the browser with the token from the mail (issue #442). The service refuses every bearer token for it (`invitation_browser_only`), an agent’s and a run’s alike: no credential makes somebody a member. Reading the open ones is `exo_invitation_list` with `received`.',
  },
  {
    route: 'POST /api/me/account-deletion',
    reason:
      "A person deletes their own account at the browser, confirmed with their password or a fresh sign-in (issue #150, ADR-131). The service refuses every bearer token for it, an agent's and a run's alike: no credential deletes the account it belongs to. `exo_account_deletion_preview` reads what it would do; an admin's agent asks for another account's deletion with `exo_user_delete`.",
  },
  {
    route: 'GET /api/me/data-exports/:x/download',
    reason:
      'Streams the ZIP archive of a personal data export (issue #150, ADR-128). MCP answers in text; `exo_account_export_get` names this address and its expiry, and an agent fetches the file with the credential it already holds.',
  },
  {
    route: 'GET /api/attachments/:x/download',
    reason:
      'Streams the raw bytes, answering a byte range (ADR-126), or with `?direct=1` redirects the browser to a short-lived signed storage address. MCP answers in text; `exo_attachment_read_text` is the readable half of the same attachment, and `exo_attachment_download_url` hands out the signed address itself.',
  },
  {
    route: 'POST /api/documents/:x/cover',
    reason:
      'Uploads an image and sets it as the cover in one step, for drag-and-drop in the browser. Split in two for the catalogue: `exo_attachment_upload`, then `exo_page_set_cover`.',
  },

  // -- the built-in AI's own state -----------------------------------------
  {
    route: 'POST /api/ai/conversations',
    reason:
      'Starts a conversation. The caller of a tool is itself the assistant in one, so creating another is a loop. Reading the history is not: `exo_chat_list`, `exo_chat_search` and `exo_chat_read` cover that half (issue #69).',
  },
  {
    route: 'PATCH /api/ai/conversations/:x',
    reason:
      'Renames a conversation, switches its model, archives it. Settings of the panel the caller is talking through.',
  },
  {
    route: 'POST /api/ai/conversations/:x/title-suggestion',
    reason:
      'Suggests a title for the rename dialog (issue #233) and stores nothing. It only serves the rename above, which is exempt, so a tool would hand an agent a title it cannot apply. And an agent is itself a model: `exo_chat_read` gives it the transcript to name, without paying a second model for the same words.',
  },
  {
    route: 'DELETE /api/ai/conversations/:x',
    reason: 'Archives a conversation. Same reason: the agent is inside one.',
  },
  {
    route: 'DELETE /api/ai/conversations/:x/permanent',
    reason:
      "Deletes a transcript irreversibly. The one thing no snapshot brings back, and the agent's own history is what it would reach first -- the same reason `exo_page_delete` is not on the AI surface.",
  },
  {
    route: 'POST /api/ai/conversations/:x/messages',
    reason:
      'Posts a message into a conversation. From inside a tool loop this is the assistant writing into its own transcript. Its `selection` (issue #249) is the browser naming a passage by its block ids, which an agent already does directly: `exo_page_block_read` reads exactly those blocks, and `exo_chat_read` shows the selection a person sent.',
  },
  {
    route: 'POST /api/ai/conversations/:x/attachments',
    reason:
      "Uploads a picture for the next message of a conversation (issue #223), so the browser can show it before it is sent. It only exists for the message post above, which an agent does not make: from inside a tool loop that is the assistant writing into its own transcript. An agent's file goes on a page instead (`exo_attachment_upload_ticket`, ADR-064), and a picture a person sent is read with `exo_chat_read` and `exo_attachment_read_image`.",
  },
  {
    route: 'POST /api/ai/conversations/:x/sources',
    reason:
      'Pins a source to a conversation. Deciding what a conversation carries with it is the person saying what leaves their workspace, so a run that could pin a page would be widening its own context from inside itself -- the same argument that keeps `ai.untrustedContentPolicy` out of a request parameter (ADR-030). Reading the list is the opposite and is `exo_chat_context` (issue #75).',
  },
  {
    route: 'PATCH /api/ai/conversations/:x/sources/:x',
    reason:
      'Switches a pinned source between embedded and named-only. Same reason: that is the person choosing what a turn pays for, and `exo_chat_context` reports the answer.',
  },
  {
    route: 'DELETE /api/ai/conversations/:x/sources/:x',
    reason:
      'Unpins a source. Same reason, and the asymmetry is deliberate: a run that could quietly drop a source the person pinned would be editing the context it is being judged on.',
  },
  {
    route: 'POST /api/ai/conversations/:x/to-page',
    reason:
      "Saves a chat as a page. Covered elsewhere: an agent that wants a transcript as a page reads it with `exo_chat_read` and writes it with `exo_page_create`, and deciding that a conversation is worth keeping is the person's call (ADR-021 draws the same line for promoting a fact).",
  },
  {
    route: 'POST /api/ai/runs',
    reason:
      'Starts a run of the built-in AI. A tool that started one would have the AI call itself; `exo_ai_run_get` and `exo_ai_run_cancel` observe runs a human started.',
  },

  // -- deployment administration -------------------------------------------
  {
    route: '* /api/admin/settings*',
    reason:
      'Runtime configuration of the deployment (ADR-013). Deliberately out of reach of an agent: these keys decide what agents may do.',
  },
  {
    route: '* /api/workspaces/:x/settings*',
    reason:
      "One workspace's overrides of the runtime configuration (issue #52, ADR-023). Same reason as the deployment-wide form above, and it bites harder here: `ai.toolsEnabled`, `ai.mutatingToolsEnabled` and `ai.budgetMicroUsdPerRun` are among the overridable keys, so a tool for this would let an agent widen its own permissions and raise its own spending limit. A human sets this in the workspace settings.",
  },
  {
    route: '* /api/workspaces/:x/credentials*',
    reason:
      "A workspace's own provider key (issue #52, ADR-023). Same reason as `/api/me/api-tokens*`: a credential is entered by a human in a browser, and a tool that could store one would let an agent point the deployment's spending at a key nobody chose. Reading is no better -- the route answers with a hint and a date, which is exactly what an agent has no use for and an owner does.",
  },
  {
    route: '* /api/workspaces/:x/mcp-servers*',
    reason:
      "Somebody else's MCP servers, connected for the built-in AI (issue #196, ADR-086). Same reason as the credentials above, twice over: a server carries a secret a person typed, and approving one of its tools decides what an agent may call and where the workspace's data may go. A tool here would let an agent widen its own toolset. The service refuses every token for the changes, and the reads name stored secrets and the server's own text, which an agent has no use for.",
  },
  {
    route: '* /api/admin/ai-models*',
    reason:
      'The model registry. Same reason, and it is edited once in a while by a human in the admin area.',
  },
  { route: 'GET /api/admin/overview', reason: 'Dashboard counters for the admin area.' },
  {
    route: 'PATCH /api/admin/users/:x',
    reason:
      'Grants and revokes the deployment-wide admin role. `exo_user_set_disabled` and `exo_user_delete` cover the two operations an agent has any business performing.',
  },

  // -- invitations ---------------------------------------------------------
  {
    route: 'POST /api/invitations/preview',
    reason:
      'Reads an invitation by its token, unauthenticated, so the sign-up page can name the workspace before anyone has an account.',
  },
  {
    route: 'POST /api/invitations/accept',
    reason: 'Redeems an invitation and creates the account. Unauthenticated by definition.',
  },
  {
    route: '* /api/admin/invitations*',
    reason:
      'The deployment-wide view of the same invitations. `exo_invitation_*` reaches both this and the per-workspace route, picking by whether a workspaceId was given.',
  },
  {
    route: '* /api/workspaces/:x/invitations*',
    reason: 'Covered by `exo_invitation_create`, `_list`, `_resend` and `_revoke`.',
  },

  // -- workspaces and membership -------------------------------------------
  {
    route: 'POST /api/workspaces',
    reason:
      'Creating a workspace is a deliberate human act: it is the unit of sharing and of access, and an agent that could create one could create somewhere unobserved to put things.',
  },
  {
    route: 'GET /api/workspaces/:x',
    reason:
      "One workspace with its members' addresses and roles, which is what the members' settings screen manages. `exo_list_workspaces` gives an agent the ids it needs, and `exo_workspace_members` the names and user ids a PERSON value is written with (issue #314).",
  },
  {
    route: 'PATCH /api/workspaces/:x/members/:x',
    reason: "Changes someone's role. Granting access is not delegated to agents.",
  },
  {
    route: 'DELETE /api/workspaces/:x/members/:x',
    reason:
      "Takes someone's access away, and ends their open sessions while doing it. The same reason as granting a role, read the other way round: an agent that could remove a member could lock a person out of their own workspace.",
  },

  // -- agent provenance ----------------------------------------------------
  {
    route: 'POST /api/agent-sessions/:x/revert',
    reason:
      'Takes back everything one agent session wrote. Listing and reading a session are tools (`exo_agent_session_list`, `exo_agent_session_get`); undoing it is not, because an agent that can revert an afternoon in one call is a new way to lose work, and whether a session was a mistake is not a judgement the agent that made it can make. A person presses this in the admin area (ADR-022).',
  },
  {
    route: 'POST /api/ai/runs/:x/revert',
    reason:
      "Takes one AI run back, block by block, in the chat (issue #248). Reading what the run changed is a tool on both surfaces (`exo_ai_run_changes`), and it names the snapshot and the block ids, so a single change can still be undone with `exo_page_restore_blocks`. Undoing the whole run in one call is not, for ADR-022's reason: whether a run was a mistake is the judgement of the person it ran for, not of an agent, least of all the one that made it.",
  },

  // -- covered through another route ---------------------------------------
  {
    route: 'POST /api/workspaces/:x/trash/deletion-preview',
    reason:
      'Bulk preview for "empty the trash" in the browser. `exo_page_delete` previews one page at a time, which is the granularity a tool call has.',
  },
  {
    route: 'POST /api/workspaces/:x/trash/delete',
    reason: 'Empties the whole trash in one click. Same reason, and irreversible in bulk.',
  },
  {
    route: 'POST /api/documents/:x/snapshots',
    reason:
      'Takes a snapshot by hand. Every write through `exo_page_write` already takes one first, so a tool never needs to ask.',
  },
  {
    route: 'POST /api/memory/capture',
    reason:
      'The SessionEnd hook posts a whole transcript here to be condensed (ADR-019). `remember` is the deliberate half and is a tool; capture is machinery.',
  },
  {
    route: 'GET /api/memory/capture/:x',
    reason:
      "What became of one capture (issue #188): queued, running, a note written or why not. Read by the plugin's setup check and its hooks, which only ever hold the job id `capture` handed them. Machinery like `capture` itself; an agent asking what it remembers asks `recall`.",
  },
  {
    route: 'POST /api/memory/checkpoint',
    reason:
      "The step before an agent compacts its own conversation away (issue #92). Machinery for the same reason `capture` is: it belongs to a client's compaction lifecycle, it is called by a memory provider rather than by anybody's judgement, and the deliberate half of it is `remember`, which is a tool.",
  },
  {
    route: 'GET /api/ai-fills/:x/cells/:x/material',
    reason:
      "What the model may read for one cell of an AI fill (issue #237, ADR-099). Answered only to the worker's service token of that very batch, whose run id is signed into it; any other caller is refused (`ai_fill_worker_only`). Machinery of the batch, like a tool loop's own turns: an agent reads a cell's row with `exo_database_row_get` and a batch with `exo_database_ai_fill_status`.",
  },
  {
    route: 'POST /api/documents/:x/ai-fills/auto',
    reason:
      "The automatic fill of one row (issue #237, ADR-099), started by the worker after the outbox saw a row of a database with a self-filling column created or changed. Answered only to the worker's own service token, as the column's instruction author; a person's session, an `exo_` token and a run's tool loop are refused (`ai_fill_worker_only`). A column fills itself because `autoFill` says so, which an agent sets with `exo_database_property_ai_set`; filling a row on request is `exo_database_ai_fill_start`.",
  },
  {
    route: 'POST /api/ai-fills/:x/cells/:x/result',
    reason:
      "The model's answer for one cell of an AI fill (issue #237, ADR-099), checked and written by the API. Reserved to the worker's service token of that batch for the same reason as the material route: a tool that wrote here would be a way to write a cell under a batch's name. An agent writes a cell with `exo_database_row_update`.",
  },
  {
    route: 'POST /api/entities/database',
    reason:
      'Creates the entity database and writes `entities.databaseId`, a deployment-wide setting that decides what every entity tool then reads (issue #47). Administrator-only and done once, like the rest of `/api/admin/settings`. The nine `exo_entity_*` tools cover everything past that point.',
  },
  {
    route: 'POST /api/memory/facts',
    reason:
      'Applies one nightly consolidation run (issue #46). It rewrites what the memory believes in a single call, for a job that has just read the notes it is judging; a model able to call it directly could rewrite its own past without a note saying so. Reading is `exo_memory_facts`, promoting is `exo_memory_fact_promote`.',
  },
  // -- what a person decides -------------------------------------------------
  {
    route: 'POST /api/workflows/:x/publish',
    reason:
      'Freezes a workflow draft as the version runs will execute (issue #160, ADR-075). Publishing is the review boundary of issue #165 (ADR-080): an agent may write, copy and validate a draft through `exo_workflow_create`, `exo_workflow_update`, `exo_workflow_duplicate` and `exo_workflow_validate`, and a person at the browser decides which reviewed revision becomes a version -- the API refuses the route to an agent session and a service token. Reading versions is a tool (`exo_workflow_versions`).',
  },
  {
    route: 'PUT /api/work-items/:x/autonomy',
    reason:
      'Grants a work item pages its runs may write by themselves, even after reading foreign text (issue #208, ADR-118). The grant is what every scoped run is held to, so an agent able to write it could widen its own authority; the API refuses the route to every token and to an agent session, like publishing a workflow. Reading the grant is `exo_work_item_get`.',
  },
  {
    route: 'POST /api/workflows/:x/activation',
    reason:
      "Switches a published workflow on or off (issue #160, ADR-075). An enabled workflow starts agents by itself on a schedule or on changes, so whether it may is the owner's decision at the browser and never a tool call; the API refuses it to an agent session and a service token (issue #165, ADR-080), and the state is readable through `exo_workflow_get`.",
  },
  {
    route: 'POST /api/changesets/:x/apply',
    reason:
      "Applies a proposal (issue #141, ADR-070), which also settles the approval it raised and carries a waiting run on (ADR-119). Like answering any approval (ADR-068 addendum, issue #425) it is a person's at the browser: the API refuses it to a service token, an agent session and a bearer token without one (`changeset_human_only`), because an agent holding the person's token would simply announce no session. Proposing, handing in, reading and withdrawing are tools; a client asked to decide tells the person where to.",
  },
  {
    route: 'POST /api/changesets/:x/reject',
    reason:
      'Rejects a proposal (issue #141, ADR-070). The same decision as applying it, so the same line: a person at the browser, refused to a service token, an agent session and a bearer token (`changeset_human_only`, issue #425).',
  },
];

// ---------------------------------------------------------------------------
// Comparing them
// ---------------------------------------------------------------------------

step('MCP catalogue completeness (apps/api routes ↔ packages/mcp-tools)');

const apiRoutes = collectApiRoutes();
const catalogueCalls = collectCatalogueCalls();

if (apiRoutes.size === 0) {
  fail(
    'No REST routes found in apps/api',
    [],
    'The controller scan matched nothing, which means this gate is measuring nothing. Check whether the @Controller decorator style changed.',
  );
}

const uncovered = [];
let coveredByTool = 0;
let coveredByExemption = 0;
for (const [route, where] of apiRoutes) {
  if (catalogueCalls.has(route)) {
    coveredByTool += 1;
    continue;
  }
  if (EXEMPT.some((entry) => matchesRoutePattern(route, entry.route))) {
    coveredByExemption += 1;
    continue;
  }
  uncovered.push(`${route}  (${where})`);
}

const stale = EXEMPT.filter(
  (entry) => ![...apiRoutes.keys()].some((route) => matchesRoutePattern(route, entry.route)),
).map((entry) => `${entry.route} — matches no route any more`);

const dangling = [...catalogueCalls]
  .filter(([route]) => !apiRoutes.has(route))
  .map(([route, where]) => `${route}  (called from ${where})`);

if (uncovered.length > 0) {
  fail(
    `${uncovered.length} REST route(s) have no tool in the catalogue`,
    uncovered,
    'Add the tool in packages/mcp-tools in the same commit series (recipe: docs/mcp.md), or add the route to EXEMPT in this script with the reason it is not a tool.',
  );
}

if (stale.length > 0) {
  fail(
    `${stale.length} exemption(s) in this script match nothing`,
    stale,
    'The route was renamed or removed. Delete the entry — an exemption that matches nothing is a hole the next endpoint slips through.',
  );
}

if (dangling.length > 0) {
  fail(
    `${dangling.length} tool call(s) point at a route that does not exist`,
    dangling,
    'The catalogue reaches the API over HTTP, so nothing else in the repository notices a renamed route. Fix the path in the tool.',
  );
}

info(
  `${apiRoutes.size} route(s): ${coveredByTool} called by a tool, ` +
    `${coveredByExemption} exempt through ${EXEMPT.length} documented reason(s)`,
);
ok('Every REST route is a tool or has a documented reason not to be.');

// ---------------------------------------------------------------------------
// Reading tools and the class of the routes they call (issue #399)
// ---------------------------------------------------------------------------

step('Request classes (reading tools ↔ @ReadsOnly / @CountsAsWrite)');

/**
 * A POST is a write by class unless its handler says `@ReadsOnly()`
 * (`requestClassFor`, ADR-070). A tool that is not `mutating` and calls a
 * POST nobody marked is offered to a read-only run and refused by the API,
 * which is how `exo_database_query` came to fail in every read-only and
 * proposing run. So every such route has to say what it is: a read, or a
 * write by class for a reason (`@CountsAsWrite('…')`). And the reverse: a
 * route marked as a read may not be called by a tool that writes, because a
 * tool that writes through a read route is either mislabelled or the route
 * is.
 */
const marks = collectRouteClassMarks();
const tools = collectTools();
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

const unmarked = [];
const writesThroughReads = [];
for (const tool of tools) {
  for (const route of tool.routes) {
    const method = route.split(' ')[0];
    if (SAFE.has(method)) continue;
    const mark = marks.get(route);
    if (!tool.mutating && mark === undefined) {
      unmarked.push(`${route}  (called by ${tool.name}, ${tool.where})`);
    }
    if (tool.mutating && mark?.readsOnly === true) {
      writesThroughReads.push(`${route}  (${mark.where}, called by ${tool.name})`);
    }
  }
}

const contradictory = [...marks]
  .filter(
    ([route, mark]) => (mark.readsOnly && mark.countsAsWrite) || SAFE.has(route.split(' ')[0]),
  )
  .map(([route, mark]) => `${route}  (${mark.where})`);

if (unmarked.length > 0) {
  fail(
    `${unmarked.length} POST(s) a reading tool calls say nothing about their class`,
    unmarked,
    'A run held to read_only or propose, and a token with only read, is refused there. Put @ReadsOnly() on the handler if it writes nothing at all, or @CountsAsWrite(reason) if it stays a write (a paid model call, a render, an address outside); see apps/api/src/auth/request-class.decorator.ts.',
  );
}

if (writesThroughReads.length > 0) {
  fail(
    `${writesThroughReads.length} route(s) marked @ReadsOnly() are called by a tool that writes`,
    writesThroughReads,
    'Either the route writes and must lose the mark, or the tool only reads and is not mutating.',
  );
}

if (contradictory.length > 0) {
  fail(
    `${contradictory.length} route mark(s) contradict themselves`,
    contradictory,
    'A route is either @ReadsOnly() or @CountsAsWrite(), never both, and a GET is a read without saying so.',
  );
}

const readMarks = [...marks.values()].filter((mark) => mark.readsOnly).length;
info(`${readMarks} route(s) read by declaration, ${marks.size - readMarks} write by declaration`);
ok('Every POST a reading tool calls says what class it is, and no writing tool calls a read.');
