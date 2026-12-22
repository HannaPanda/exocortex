#!/usr/bin/env node
/**
 * Gate: the browser, the built-in AI and MCP can reach the same capabilities.
 *
 * ADR-025 and CLAUDE.md rule 12. The three ways into eXocortex are three
 * clients of one API, not one product with two accessories, so a capability
 * that exists for one of them exists for all three unless there is a reason
 * written down. The reason is usually a good one -- a credential is typed by a
 * human, an agent does not grant itself a role -- and the point of this gate is
 * not to forbid the exception but to make it a sentence somebody wrote rather
 * than an omission nobody noticed.
 *
 * `check-mcp-catalog.mjs` asks the neighbouring question: does every route have
 * a tool at all. This one asks which surfaces that tool is offered on, and
 * whether the browser can reach a route the agents cannot. Two things can go
 * wrong that the other gate is blind to: a tool shipped with
 * `surfaces: ['mcp']` and nothing says why, and a feature that arrives with a
 * controller and a screen while the catalogue stays where it was.
 *
 * Three ways to go red:
 *
 *   1. a tool on `mcp` but not `ai`, or the other way round, with no reason
 *      listed below,
 *   2. a route the browser calls that no `ai` tool and no `mcp` tool reaches,
 *      with no reason in `check-mcp-catalog.mjs`,
 *   3. a query hook in `apps/web/src/lib/api` that calls the API and that no
 *      screen reaches. The UI column is about what a person can do, so a hook
 *      nobody renders is a capability nobody has -- and it used to read as
 *      browser coverage here, which is how a build history and two reorder
 *      routes sat in the client for a day with no way to them. Either render
 *      it or delete it; there is deliberately no exemption list, because
 *      "later" is what this failure mode is made of.
 *   4. `docs/capability-matrix.md` no longer matching the code. It is
 *      generated from this script (`--write`), so the audit the issue asks for
 *      is a file in the repository rather than a spreadsheet that ages.
 *
 * `research` and `memory` are not paritied against anything. They are
 * deliberately tiny catalogues shaped for one foreign client each -- ChatGPT's
 * deep-research connector wants exactly `search` and `fetch` -- so a tool that
 * lives only there is the point, not a gap.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  collectApiRoutes,
  collectTools,
  collectWebCalls,
  deadClientExports,
  matchesRoutePattern,
  repoRoot,
} from './lib/api-surface.mjs';
import { fail, info, ok, step } from './lib/gate-log.mjs';

const MATRIX_PATH = join(repoRoot, 'docs/capability-matrix.md');

/**
 * The owner's and admin's tools a run of the built-in AI no longer holds
 * (issue #425). Trust in ADR-030 means "written inside this deployment", so
 * text another member, a share editor or an external agent wrote is not
 * fenced; a run started by an owner would otherwise hold the owner's rights
 * over access, accounts, limits and standing automations one paragraph away
 * from using them. The API refuses the same routes to a run's service token
 * (`runTokenMayRequest` in `packages/auth`), and the worker refuses the
 * tools as `person_only` when a run names one (ADR-060 addendum). Reading
 * all of it stays on both surfaces.
 */
const OWNER_TOOL =
  "An owner or admin decides this at the browser or with their own token over MCP (issue #425, ADR-025 addendum). A run of the built-in AI reads text other members wrote, which ADR-030 does not fence, so a run started by an owner must not hold the owner's rights";
const OWNER_TOOL_ACCESS = `${OWNER_TOOL} over who may reach a page or a workspace: a share, a public link or an invitation would hand the workspace to whoever the text named, and withdrawing one would lock somebody out. Listing shares and invitations stays on both surfaces.`;
const OWNER_TOOL_ACCOUNTS = `${OWNER_TOOL} over accounts: disabling one ends every session of a person, and taking a deletion back gives a locked account its access again. Listing accounts and deletions stays on both surfaces.`;
const OWNER_TOOL_LIMITS = `${OWNER_TOOL} over the deployment's limits: the storage limit and the switch that decides who chooses a run's tools are an admin's settings, and a run that could set them would set its own conditions. Reading both stays on both surfaces.`;
const OWNER_TOOL_AUTOMATIONS = `${OWNER_TOOL} over standing automations (ADR-024): a rule keeps acting, mailing and spending long after the run that wrote it, and triggering one acts as its owner. Listing rules and their run log stays on both surfaces.`;
const RUN_GUIDANCE_REASON =
  "Makes a page act on every later run of the built-in AI, changes what it hands on, or ends that: an AI rule's mode, trigger or priority, or a template's mark (issue #431, ADR-121 addendum). A run reads text other members wrote, which ADR-030 does not fence, and a run that could set these would write instructions for every run after it; it proposes a change to such a page's text instead (ADR-070). A person decides at the browser or with their own client over MCP, and the API refuses a run's service token on these writes (`run_person_only`). Listing rules and templates and using a template stay on both surfaces.";
const MEMORY_PROMOTE_REASON =
  "Copies a fact from the agents' memory into a curated workspace. Promotion stays a human act (ADR-021): the memory may be swept, a curated workspace may not, and crossing that line is a person's decision, at the browser or with their own client over MCP. The API refuses a run's service token on the route (`run_person_only`, issue #431). Reading the facts stays on both surfaces.";
const WORK_ITEM_DELETE_REASON =
  "Deleting a work item takes its history with it and cuts its children loose from its budget and its subtree (ADR-066, ADR-072), the record of delegated work that ADR-080 keeps out of a run's reach for workflows. A run of the built-in AI cancels work through `exo_work_item_update`, which keeps the record; deleting is a person's or their own token's, and the API refuses it to a run's service token (issue #425).";

/**
 * Tools offered to one kind of agent and not the other, each with the reason.
 *
 * Every entry here is the same shape of argument: the built-in AI is not a
 * client sitting outside the deployment, it is a loop running inside it, and
 * three of these are tools that observe or bill that very loop. The fourth is
 * the one operation nothing undoes.
 */
const SURFACE_EXEMPT = [
  {
    tool: 'exo_user_delete',
    reason:
      "Asks for another account's deletion (issue #150, ADR-131). No run of the built-in AI deletes an account: the API refuses a run's service token on this route, and a model that read one injected sentence must not be one confirmation away from erasing a person's workspaces. An admin's own MCP client may; previewing and listing are on both surfaces, and taking a deletion back, which gives the account its access again, is a person's like the rest of the owner's tools (issue #425).",
  },
  {
    tool: 'exo_calendar_account_test',
    reason:
      "A calendar password (issue #379, ADR-109) may be handed in by a token, but never through a model: typed into a chat it would sit in the conversation, the run's context and the provider's logs. The tool takes one, so it stays off the built-in AI's surface; listing, syncing and disconnecting are on both.",
  },
  {
    tool: 'exo_calendar_account_connect',
    reason:
      "A calendar password (issue #379, ADR-109) may be handed in by a token, but never through a model: typed into a chat it would sit in the conversation, the run's context and the provider's logs. The tool takes one, so it stays off the built-in AI's surface; listing, syncing and disconnecting are on both.",
  },
  {
    tool: 'exo_calendar_account_update',
    reason:
      "A calendar password (issue #379, ADR-109) may be handed in by a token, but never through a model: typed into a chat it would sit in the conversation, the run's context and the provider's logs. The tool takes one, so it stays off the built-in AI's surface; listing, syncing and disconnecting are on both.",
  },
  {
    tool: 'exo_ai_connection_test',
    reason:
      "A provider key (issue #406, ADR-129) may be handed in by a person's own token, but never through a model: typed into a chat it would sit in the conversation, the run's context and the provider's logs, and the API refuses it from a run's service token as well. The tool takes a key or sends one to a provider, so it stays off the built-in AI's surface; listing, deleting and ordering connections are on both.",
  },
  {
    tool: 'exo_ai_connection_create',
    reason:
      "A provider key (issue #406, ADR-129) may be handed in by a person's own token, but never through a model: typed into a chat it would sit in the conversation, the run's context and the provider's logs, and the API refuses it from a run's service token as well. The tool takes a key or sends one to a provider, so it stays off the built-in AI's surface; listing, deleting and ordering connections are on both.",
  },
  {
    tool: 'exo_ai_connection_update',
    reason:
      "A provider key (issue #406, ADR-129) may be handed in by a person's own token, but never through a model: typed into a chat it would sit in the conversation, the run's context and the provider's logs, and the API refuses it from a run's service token as well. The tool takes a key or sends one to a provider, so it stays off the built-in AI's surface; listing, deleting and ordering connections are on both.",
  },
  {
    tool: 'exo_ai_privacy_set',
    reason:
      "Which AI providers may see a person's work (issue #406, stage 4, ADR-129) is that person's decision. A run of the built-in AI reads text other people wrote, and one paragraph could otherwise widen the list to a provider the person had refused, or narrow it behind their back; the API refuses the route from a run's service token as well (`ai_privacy_from_run`). A person sets it in the browser or with their own token over MCP; reading it (`exo_ai_privacy`) is on both surfaces, so a refused run can say why.",
  },
  {
    tool: 'exo_speech_set',
    reason:
      "When Telegram answers with a voice message and with which voice (issue #436, ADR-143) is the person's choice, and `always` spends the paying account's characters on every answer. A run of the built-in AI reads text other people wrote, and one sentence must not be able to switch that on; the API refuses it from a run's service token as well (`speech_from_run`). A person sets it in the browser or with their own token over MCP; reading it (`exo_speech_status`) is on both surfaces.",
  },
  {
    tool: 'exo_telegram_pairing_code',
    reason:
      "A messenger link (issue #211, ADR-134) decides which outside chat may start runs as the person and receive their answers. A run of the built-in AI reads text other people wrote, and one sentence on such a page must not be able to make a code, move the person's Telegram conversations to another workspace or cut the link behind their back; the API refuses these routes from a run's service token as well (`channel_from_run`). A person does it in the browser or with their own token over MCP; reading the link (`exo_telegram_status`) is on both surfaces.",
  },
  {
    tool: 'exo_telegram_workspace_set',
    reason:
      "A messenger link (issue #211, ADR-134) decides which outside chat may start runs as the person and receive their answers. A run of the built-in AI reads text other people wrote, and one sentence on such a page must not be able to make a code, move the person's Telegram conversations to another workspace or cut the link behind their back; the API refuses these routes from a run's service token as well (`channel_from_run`). A person does it in the browser or with their own token over MCP; reading the link (`exo_telegram_status`) is on both surfaces.",
  },
  {
    tool: 'exo_telegram_pause_set',
    reason:
      "How long a pause ends a Telegram conversation (issue #426) is a setting of the person's messenger link, like its workspace, and every change of that link stays the person's (ADR-134). A run of the built-in AI reads text other people wrote, and one sentence on such a page must not be able to keep a conversation, with whatever foreign text it read, open for a week behind the person's back, or end every one at once; the API refuses the route from a run's service token as well (`channel_from_run`). A person does it in the browser or with their own token over MCP; reading it (`exo_telegram_status`, `link.newConversationAfterMinutes`) is on both surfaces.",
  },
  {
    tool: 'exo_telegram_unlink',
    reason:
      "A messenger link (issue #211, ADR-134) decides which outside chat may start runs as the person and receive their answers. A run of the built-in AI reads text other people wrote, and one sentence on such a page must not be able to make a code, move the person's Telegram conversations to another workspace or cut the link behind their back; the API refuses these routes from a run's service token as well (`channel_from_run`). A person does it in the browser or with their own token over MCP; reading the link (`exo_telegram_status`) is on both surfaces.",
  },
  {
    tool: 'exo_member_message_send',
    reason:
      "A message to another member (issue #394, ADR-117) lands on somebody else's phone and cannot be taken back. The built-in AI reads pages other people wrote, and ADR-030 locks its writes only after it read fenced foreign text, not after a shared page somebody else wrote; one sentence on such a page could make it write to a third person without the person chatting ever seeing the words. A person sends from the browser, an agent with the person's own token over MCP; the built-in AI can list who may be written to and draft the words.",
  },
  {
    tool: 'exo_search_answer',
    reason:
      "The search area's short AI answer (issue #298) asks a model to read passages and answer. A run of the built-in AI is that model already: it reads the same passages through exo_context_compile, and a second model call would pay twice for the same reading.",
  },
  {
    tool: 'exo_eval_case_create',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could write the cases it is measured by would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_case_update',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could rewrite the cases it is measured by would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_case_delete',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could delete the cases it is measured by would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_case_from_run',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could turn its own runs into the cases it is measured by would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_suite_import',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could replace the cases it is measured by would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_run_start',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could start paid runs of itself would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_run_cancel',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could stop the measurement of itself would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_run_delete',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could delete the measurement of itself would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_eval_attempt_review',
    reason:
      "An eval measures the built-in AI (issue #146, ADR-074). A run that could judge its own attempts would be grading or funding itself; the API refuses every eval write from a run's service token for the same reason.",
  },
  {
    tool: 'exo_chat_compact',
    reason:
      "Summarises a conversation's history on request (issue #287). The built-in AI only ever acts from inside a run of its own conversation, and a conversation with an open run refuses a requested compaction (`ai_conversation_locked`), so the tool could never succeed there. Inside a run the automatic compaction is the one that applies (ADR-032), and it already compacts whenever a smaller prompt would change who can serve the next turn.",
  },
  {
    tool: 'exo_workflow_delete',
    reason:
      "Deleting takes a workflow's versions and finished runs with it (issue #160, ADR-075), which is the record of what was reviewed and what ran. The built-in AI may draft, revise and copy workflows (issue #165, ADR-080), but removing the record of them is a person's or an admin token's, and the API refuses it from a run's service token.",
  },
  {
    tool: 'exo_workflow_run_start',
    reason:
      "A workflow run starts agents and spends a budget by itself once it is under way (issue #161, ADR-076). Starting one by hand is a person's at the editor or an admin token's; the API refuses it from a run's service token, so the built-in AI cannot start more agent work than its own run. What it may do is draft a workflow (issue #165), which starts nothing until a person publishes and switches it on.",
  },
  {
    tool: 'exo_workflow_run_cancel',
    reason:
      "Cancelling ends a run and everything in flight in it (issue #161, ADR-076). It belongs with starting: a person's or an admin token's, refused from a run's service token, so the built-in AI can neither start nor stop workflow runs.",
  },
  {
    tool: 'exo_agent_profile_create',
    reason:
      'Creates an agent profile (issue #143, ADR-071). A profile is what holds a run of the built-in AI; a run that could write the rules it runs under would not be held by them, so the API refuses it too.',
  },
  {
    tool: 'exo_agent_profile_update',
    reason:
      'Changes an agent profile (issue #143, ADR-071). A profile is what holds a run of the built-in AI; a run that could write the rules it runs under would not be held by them, so the API refuses it too.',
  },
  {
    tool: 'exo_agent_profile_duplicate',
    reason:
      'Copies an agent profile (issue #143, ADR-071). A profile is what holds a run of the built-in AI; a run that could write the rules it runs under would not be held by them, so the API refuses it too.',
  },
  {
    tool: 'exo_agent_profile_delete',
    reason:
      'Deletes an agent profile (issue #143, ADR-071). A profile is what holds a run of the built-in AI; a run that could write the rules it runs under would not be held by them, so the API refuses it too.',
  },
  {
    tool: 'exo_ai_run_inspect',
    reason:
      'Reads the timeline and context composition of an AI run. Same reason as `exo_ai_run_get`: the built-in AI is the thing being inspected.',
  },
  {
    tool: 'exo_ai_run_get',
    reason:
      'Reads the state of an AI run. The built-in AI is the thing being read; a model watching its own run spends tokens on the tokens it is spending.',
  },
  {
    tool: 'exo_ai_run_cancel',
    reason:
      'Cancels an AI run. Same reason, with teeth: the run it would most easily reach is its own.',
  },
  {
    tool: 'exo_ai_usage',
    reason:
      "The deployment's AI cost ledger. Same reason again, and it is an administrator's report rather than a workspace capability.",
  },
  {
    tool: 'exo_toolbox',
    reason:
      "Names the tool domains of the catalogue and opens one (issue #121). It exists because the built-in loop is offered a subset of the catalogue rather than all of it; an MCP client is handed everything at the handshake and has nothing to open, so on that surface the tool's only honest answer would be that it does not apply. It reaches no route and is not a capability: it is how the loop is told what it was not told about.",
  },
  {
    tool: 'exo_tool_search',
    reason:
      'Finds tools the connection was not listed (issue #256). Only `/api/mcp/compact` is listed less than its surface, because ChatGPT refuses the whole catalogue; the full MCP endpoint and stdio list everything and have nothing to find, and the built-in loop opens a missing domain with `exo_toolbox`. It reaches no route and is built per connection, never put in the catalogue.',
  },
  {
    tool: 'exo_tool_read',
    reason:
      "Runs a reading tool `exo_tool_search` found, through the connection's own dispatcher, and only what passes the criteria of `packages/mcp-tools/src/compact-executable.ts` (issue #265). Same reason as the search: a surface that lists everything has nothing to reach indirectly, and the built-in loop calls an opened tool directly. It reaches no route of its own; every call is the target tool's.",
  },
  {
    tool: 'exo_tool_write',
    reason:
      "Runs a writing tool `exo_tool_search` found, through the connection's own dispatcher, and only what passes the criteria of `packages/mcp-tools/src/compact-executable.ts` (issue #265). Same reason as the search and `exo_tool_read`; split from it so a client can tell a read from a write by `readOnlyHint`. It reaches no route of its own; every call is the target tool's.",
  },
  {
    tool: 'exo_tool_execute',
    reason:
      "The spike's single dispatcher (issue #256), kept callable but unlisted for ChatGPT connectors that cached their tool list before issue #265; it is `exo_tool_write` under its old name, with the same checks. Same reason as the pair: nothing to reach indirectly on any other surface.",
  },
  {
    tool: 'exo_attachment_upload_ticket',
    reason:
      'Hands out an address a script POSTs a local file to (ADR-064). The built-in AI runs in the worker with no files of its own and no shell to run a script in, so on that surface the address could not be used by anything. What it would upload, it can already write with `exo_attachment_upload`.',
  },
  {
    tool: 'exo_attachment_upload_ticket_get',
    reason:
      "Reads the state of a ticket from `exo_attachment_upload_ticket`, and only the caller's own. Same reason: the built-in AI can never hold one.",
  },
  {
    tool: 'exo_attachment_large_upload_start',
    reason:
      'Starts a large upload whose parts a script PUTs to signed addresses (issue #272). Same reason as the upload ticket: the built-in AI has no file of its own and no shell, so the part addresses could not be used by anything on that surface. Reading, listing and cancelling an upload are on both surfaces.',
  },
  {
    tool: 'exo_attachment_large_upload_complete',
    reason:
      'Joins the parts a script uploaded after `exo_attachment_large_upload_start` (issue #272). The built-in AI can never have sent any, so on its surface there is nothing to complete.',
  },
  {
    tool: 'exo_attachment_download_ticket',
    reason:
      "Hands out an address a script fetches one file from (issue #204). The built-in AI has no disk and no shell, so the address could not be used by anything on that surface. What it can do with a file, it does through tools: a picture through `exo_attachment_read_image`, a document's text through `exo_attachment_read_text`.",
  },
  {
    tool: 'exo_attachment_download_url',
    reason:
      "A signed storage address a script or player fetches a file from (issue #272, ADR-126). The built-in AI has no disk and no HTTP client, and an address in its answer would be kept in the conversation with its signature. A person saves a file through the page's own link, which redirects to the same kind of address.",
  },
  {
    tool: 'exo_chat_ask',
    reason:
      "The compact form of `exo_attention_request` for the chat a run of the built-in AI belongs to (issue #275, ADR-103): same route, same row, but always offered, because a run decides by itself that it has to ask. An external session has no chat of ours to show the choice in or to pause, and asks the same thing through `exo_attention_request`, which lands in the person's inbox.",
  },
  {
    tool: 'exo_chat_call_approval',
    reason:
      "Lays a call the foreign-text lock refused in a run of the built-in AI before the person in its chat (issue #427, ADR-141), or on a work item before its requester (issue #441), by the call's number: the loop froze the tool and the values at the refusal and answers the tool itself, reaching no route an agent could (a work item's goes to the worker-only `call-approval` route). An external session has no run of ours, no refused call to point at and no chat to wait in; it asks a person through `exo_attention_request`, and its own client asks before a write anyway.",
  },
  {
    tool: 'exo_code_execute',
    reason:
      "A run of the built-in AI executes Python it wrote in a container of the broker (issue #209, ADR-144). The worker's loop answers it, because the API never runs a program (rule 6) and only the loop knows the run whose budget it spends. An external agent brings its own interpreter on its own machine; offering it ours would lend this host's processor to every token. A person has no program to run here: they ask the assistant, and the run inspector shows how it ran.",
  },
  {
    tool: 'exo_chat_checklist',
    reason:
      "A run of the built-in AI shows its plan in its own chat and ticks it off (issue #275, ADR-104). The call is the record: it reaches no route, and the conversation's read hands each run's newest list back. An external session is no run of ours and has no answer in our chat to put a plan above; it keeps its own plan, and reads a run's checklist through `exo_chat_read`.",
  },
  {
    tool: 'exo_page_delete',
    reason:
      "The one operation no snapshot brings back. The built-in AI's loop has no confirmation gate -- it is governed by `ai.mutatingToolsEnabled`, one decision for every write there is -- so this stays with the surfaces that ask twice (`packages/mcp-tools/src/confirm.ts`).",
  },
  {
    tool: 'exo_attachment_purge',
    reason:
      'Takes a file out of the trash for good, and nothing brings it back (issue #413). The same decision as `exo_page_delete`: it stays with the surfaces that ask twice.',
  },
  { tool: 'exo_share_create', reason: OWNER_TOOL_ACCESS },
  { tool: 'exo_share_update', reason: OWNER_TOOL_ACCESS },
  { tool: 'exo_share_revoke', reason: OWNER_TOOL_ACCESS },
  { tool: 'exo_invitation_create', reason: OWNER_TOOL_ACCESS },
  { tool: 'exo_invitation_resend', reason: OWNER_TOOL_ACCESS },
  { tool: 'exo_invitation_revoke', reason: OWNER_TOOL_ACCESS },
  { tool: 'exo_user_set_disabled', reason: OWNER_TOOL_ACCOUNTS },
  { tool: 'exo_account_deletion_cancel', reason: OWNER_TOOL_ACCOUNTS },
  { tool: 'exo_storage_limit_set', reason: OWNER_TOOL_LIMITS },
  { tool: 'exo_tool_routing_set', reason: OWNER_TOOL_LIMITS },
  { tool: 'exo_automation_create', reason: OWNER_TOOL_AUTOMATIONS },
  { tool: 'exo_automation_update', reason: OWNER_TOOL_AUTOMATIONS },
  { tool: 'exo_automation_delete', reason: OWNER_TOOL_AUTOMATIONS },
  { tool: 'exo_automation_trigger', reason: OWNER_TOOL_AUTOMATIONS },
  { tool: 'exo_work_item_delete', reason: WORK_ITEM_DELETE_REASON },
  { tool: 'exo_memory_fact_promote', reason: MEMORY_PROMOTE_REASON },
  { tool: 'exo_page_set_ai_rule', reason: RUN_GUIDANCE_REASON },
  { tool: 'exo_template_create', reason: RUN_GUIDANCE_REASON },
  { tool: 'exo_template_update', reason: RUN_GUIDANCE_REASON },
  { tool: 'exo_template_delete', reason: RUN_GUIDANCE_REASON },
];

/** The surfaces parity is measured across. See the note at the top about the other two. */
const PARITY_SURFACES = ['mcp', 'ai'];

// ---------------------------------------------------------------------------
// Reading the reasons the neighbouring gate already holds
// ---------------------------------------------------------------------------

/**
 * The route exemptions from `check-mcp-catalog.mjs`, read out of its source.
 *
 * Duplicating the list here would mean maintaining the same thirty reasons
 * twice and, eventually, two lists that disagree. Importing the script is not
 * an option either -- it runs its own checks and exits on import -- so the
 * literal is read as text. If the shape of that list changes, this returns
 * nothing, and the count in the matrix header collapses visibly rather than
 * quietly passing everything.
 */
function routeExemptions() {
  const source = readFileSync(join(repoRoot, 'scripts/check-mcp-catalog.mjs'), 'utf8');
  const list = source.slice(source.indexOf('const EXEMPT = ['), source.indexOf('\n];'));
  return [...list.matchAll(/route:\s*'([^']+)'/g)].map((match) => match[1]);
}

// ---------------------------------------------------------------------------
// The matrix
// ---------------------------------------------------------------------------

/** Every route the browser calls, with the surfaces that can reach it. */
function buildRows(tools, webCalls, apiRoutes) {
  const byRoute = new Map();
  for (const tool of tools) {
    for (const route of tool.routes) {
      if (!byRoute.has(route)) byRoute.set(route, []);
      byRoute.get(route).push(tool);
    }
  }

  const rows = [];
  /** @type {Set<string>} */
  const routes = new Set([...webCalls.keys(), ...byRoute.keys()]);
  for (const route of [...routes].sort()) {
    const reaching = byRoute.get(route) ?? [];
    rows.push({
      route,
      ui: webCalls.has(route),
      ai: reaching.some((tool) => tool.surfaces.includes('ai')),
      mcp: reaching.some((tool) => tool.surfaces.includes('mcp')),
      tools: reaching.map((tool) => tool.name).sort(),
      where: apiRoutes.get(route) ?? null,
    });
  }
  return rows;
}

function renderMatrix(rows, exemptions, surfaceGaps) {
  const mark = (value) => (value ? '✓' : '·');
  const full = rows.filter((row) => row.ui && row.ai && row.mcp).length;

  const lines = [
    '<!-- Generated by scripts/check-capability-parity.mjs. Do not edit by hand:',
    '     run `node scripts/check-capability-parity.mjs --write` instead. -->',
    '',
    '# Capability matrix',
    '',
    'Which of the three clients of the API can reach which route: the browser',
    '(`apps/web`), the built-in AI, and an external MCP client. The rule behind it',
    'is ADR-025, and the gate that keeps this file honest is',
    '`scripts/check-capability-parity.mjs`.',
    '',
    'A `·` in the UI column is not a gap. Plenty of capabilities exist for agents',
    'and have no screen: an agent asks for a page as Markdown, a person opens the',
    'editor. A `·` under AI or MCP where the browser has a `✓` is the one that',
    'needs a reason, and every one of them has an entry in the exemption list of',
    '`scripts/check-mcp-catalog.mjs` or in `SURFACE_EXEMPT` here.',
    '',
    'A `✓` in the UI column means a screen reaches the route, not that a hook',
    'exists for it: a query hook in `apps/web/src/lib/api` that nothing imports',
    'counts for nothing here, and the gate goes red until it is rendered or',
    'deleted. It used to count, which is how a project build history and two',
    'reorder routes shipped with no way to them in the browser.',
    '',
    `${rows.length} routes are reachable from at least one client; ${full} from all three.`,
    '',
    '| Route | UI | AI | MCP | Tools |',
    '| --- | :-: | :-: | :-: | --- |',
  ];

  for (const row of rows) {
    const tools = row.tools.length === 0 ? '—' : row.tools.map((name) => `\`${name}\``).join(', ');
    lines.push(
      `| \`${row.route}\` | ${mark(row.ui)} | ${mark(row.ai)} | ${mark(row.mcp)} | ${tools} |`,
    );
  }

  lines.push('', '## Routes the browser reaches and agents do not', '');
  const uiOnly = rows.filter((row) => row.ui && (!row.ai || !row.mcp));
  if (uiOnly.length === 0) {
    lines.push('None.');
  } else {
    lines.push(
      `${uiOnly.length} of them. Each is covered by a documented exemption; the reasons`,
      'are in `scripts/check-mcp-catalog.mjs`, next to the route.',
      '',
    );
    for (const row of uiOnly) {
      const reached = [row.ai ? 'AI' : null, row.mcp ? 'MCP' : null].filter((one) => one !== null);
      const suffix = reached.length === 0 ? '' : ` (reachable from ${reached.join(' and ')})`;
      lines.push(`- \`${row.route}\`${suffix}`);
    }
  }

  lines.push('', '## Tools offered to one kind of agent only', '');
  if (surfaceGaps.length === 0) {
    lines.push('None.');
  } else {
    for (const gap of surfaceGaps) {
      lines.push(`- \`${gap.tool}\` — ${gap.surfaces.join(', ')}: ${gap.reason}`);
    }
  }

  lines.push('', '---', '', `Counted against ${exemptions} documented route exemptions.`, '');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

step('Capability parity (browser ↔ built-in AI ↔ MCP)');

const write = process.argv.includes('--write');
const apiRoutes = collectApiRoutes();
const tools = collectTools();
const webCalls = collectWebCalls();
const exemptions = routeExemptions();

if (tools.length === 0) {
  fail(
    'No tools found in packages/mcp-tools',
    [],
    'The `defineTool` scan matched nothing, which means this gate is measuring nothing. Check whether the shape of a tool definition changed.',
  );
}
if (exemptions.length === 0) {
  fail(
    'Could not read the route exemptions from check-mcp-catalog.mjs',
    [],
    'That list is what tells this gate which UI-only routes are deliberate. Check whether the shape of its EXEMPT literal changed.',
  );
}

// -- 1. a tool on one agent surface and not the other ------------------------

const surfaceGaps = [];
const unexplained = [];
for (const tool of tools) {
  const on = PARITY_SURFACES.filter((surface) => tool.surfaces.includes(surface));
  if (on.length === 0 || on.length === PARITY_SURFACES.length) continue;
  const exemption = SURFACE_EXEMPT.find((entry) => entry.tool === tool.name);
  if (exemption === undefined) {
    unexplained.push(`${tool.name}  (only ${on.join(', ')} — ${tool.where})`);
    continue;
  }
  surfaceGaps.push({ tool: tool.name, surfaces: on, reason: exemption.reason });
}

const staleSurface = SURFACE_EXEMPT.filter(
  (entry) => !surfaceGaps.some((gap) => gap.tool === entry.tool),
).map((entry) => `${entry.tool} — is not a one-surface tool any more`);

// -- 2. a route the browser reaches and no agent does ------------------------

// A route that has a tool but is missing one agent surface belongs to the first
// check, which knows the tool's name and holds the reason; reporting it twice
// would put the same gap under two hints that say different things.
const rows = buildRows(tools, webCalls, apiRoutes);
const uiOnly = rows
  .filter((row) => row.ui && row.tools.length === 0)
  .filter((row) => !exemptions.some((pattern) => matchesRoutePattern(row.route, pattern)))
  .map((row) => `${row.route}  (${row.where ?? 'route not found in apps/api'})`);

// -- 3. a client hook no screen reaches -------------------------------------

const dead = [...deadClientExports().entries()].map(([name, file]) => `${name}  (${file})`);

// -- 4. the matrix in the repository -----------------------------------------

const rendered = renderMatrix(rows, exemptions.length, surfaceGaps);
let current = null;
try {
  current = readFileSync(MATRIX_PATH, 'utf8');
} catch {
  current = null;
}

if (write) {
  writeFileSync(MATRIX_PATH, rendered, 'utf8');
  info(`docs/capability-matrix.md written (${rows.length} routes)`);
}

// -- reporting ---------------------------------------------------------------

if (unexplained.length > 0) {
  fail(
    `${unexplained.length} tool(s) are offered to one kind of agent and not the other`,
    unexplained,
    'Add the missing surface to the tool, or add it to SURFACE_EXEMPT in this script with the reason the built-in AI and an external client should differ here.',
  );
}

if (staleSurface.length > 0) {
  fail(
    `${staleSurface.length} surface exemption(s) in this script match nothing`,
    staleSurface,
    'The tool gained the surface back, or was renamed or removed. Delete the entry — an exemption that explains nothing is a hole the next tool slips through.',
  );
}

if (uiOnly.length > 0) {
  fail(
    `${uiOnly.length} route(s) the browser calls cannot be reached by both kinds of agent`,
    uiOnly,
    'Add the tool in packages/mcp-tools on both surfaces (recipe: docs/mcp.md), or add the route to EXEMPT in scripts/check-mcp-catalog.mjs with the reason a person has to do this by hand.',
  );
}

if (dead.length > 0) {
  fail(
    `${dead.length} client hook(s) call the API and no screen reaches them`,
    dead,
    'Render it where a person would look for it, or delete it. A hook in lib/api that nothing imports is a capability the browser was given and never offered to anybody, and it used to count as browser coverage in the matrix.',
  );
}

if (!write && current !== rendered) {
  fail(
    'docs/capability-matrix.md is out of date',
    current === null ? ['the file is missing'] : ['the generated matrix differs from the file'],
    'Run `node scripts/check-capability-parity.mjs --write` and commit the result. The matrix is the audit ADR-025 asks for, and one nobody regenerates is worse than none.',
  );
}

const full = rows.filter((row) => row.ui && row.ai && row.mcp).length;
info(
  `${tools.length} tool(s), ${rows.length} reachable route(s): ${full} from all three clients, ` +
    `${surfaceGaps.length} tool(s) on one agent surface through a documented reason`,
);
ok('The browser, the built-in AI and MCP reach the same capabilities.');
