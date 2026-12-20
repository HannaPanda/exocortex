import { toolsFor } from './catalog.js';
import {
  COMPACT_ENDPOINT_ALSO_LISTED_NAMES,
  COMPACT_ENDPOINT_DOMAINS,
  COMPACT_ENDPOINT_EVERYDAY,
} from './domains.js';
import { type AnyToolDefinition, type ToolDomain } from './tool.js';

/**
 * Which tools `/api/mcp/compact` may run without listing them (issue #265).
 *
 * The spike of issue #256 named two tools by hand. That does not scale to the
 * rest of the catalogue, and it hides the actual decision: over an OAuth
 * connection the loopback credential carries the person's whole authority, so
 * what the dispatchers can reach *is* what the connector may do. The list is
 * therefore derived from the catalogue's own facts by fixed criteria, and a
 * tool is released when it passes all of them and is not named in
 * `COMPACT_WITHHELD` below.
 *
 * The criteria, each answered by a field every tool already declares:
 *
 * 1. **The built-in AI may use it** (`surfaces` holds `ai`). A tool the
 *    built-in AI is not offered is one the deployment keeps for a person or
 *    an admin token, each with a written reason in `SURFACE_EXEMPT` of
 *    `scripts/check-capability-parity.mjs`: deciding a proposal (ADR-070),
 *    starting or cancelling a workflow run, writing an agent profile or an
 *    eval, cancelling an AI run. A chat model acting for a person through a
 *    connector is an agent like the built-in AI, and gets no more than it.
 *    The few tools kept from a run of the built-in AI for a reason that is
 *    about the run rather than the decision are named in
 *    `COMPACT_RELEASED_OFF_AI` below, each with its sentence.
 * 2. **Nothing is lost** (`destructive` and `irreversible` are false). No
 *    deletion, no overwrite, no trash, nothing a snapshot cannot bring back.
 * 3. **Not about people, access, credentials or the deployment** (`domain`
 *    is not `admin`, `shares` or `calendars`): no accounts, no invitations,
 *    no grants or public links, no deployment settings, no calendar accounts
 *    (issue #401: connecting one takes a password, and listing them names the
 *    servers and logins). API tokens have no tool at all.
 * 4. **No standing instruction** (no write in `automations`). Writing an
 *    automation rule is admin class in `requestClassFor` (ADR-024): it keeps
 *    acting long after the connection that wrote it is gone. Reading the rules
 *    and their runs is an ordinary read and stays released.
 * 5. **Nothing from the open web** (`untrustedOutput` is not `web`). A chat
 *    client has its own web access; through this deployment it would spend
 *    the host's search and browser, and the dispatchers would have to carry
 *    `openWorldHint`, which they can only say of every call, never of one.
 *
 * Whether a call is a read is `mutating`, the same fact the annotations give
 * every directly listed tool as `readOnlyHint`. There is no second list of
 * operation classes; `exo_tool_read` refuses whatever the catalogue says
 * writes.
 *
 * None of this widens what a token may do: every call runs through the
 * connection's own `callTool` with its own credential, so scopes, a page
 * confinement (ADR-044) and the `propose` scope (ADR-070) are checked by the
 * API on every call exactly as on a direct one.
 */

/** Domains no dispatcher reaches, read or write (criterion 3). */
const WITHHELD_DOMAINS: readonly ToolDomain[] = ['admin', 'shares', 'calendars'];

/** Domains whose writes are a standing instruction (criterion 4). */
const STANDING_INSTRUCTION_DOMAINS: readonly ToolDomain[] = ['automations'];

/**
 * Tools that pass every criterion and are still withheld, each with its reason.
 * A new exception belongs here with a sentence, never as a quiet edit of a
 * criterion.
 */
export const COMPACT_WITHHELD: Readonly<Record<string, string>> = {
  exo_attention_resolve:
    'Answers a question or approval addressed to a person (ADR-067, ADR-068); every ' +
    'approval refuses every agent outright (`attention_human_only`, ADR-078, issue #211). A ' +
    'connector is an agent, and the answer is the person’s to give in the browser.',
  exo_push_send:
    'A notification on somebody’s phone or in their Telegram chat cannot be taken back, which ' +
    'is what irreversible means even though no data is lost.',
  exo_ai_connections:
    'Lists the person’s own provider keys (issue #406, ADR-129): which providers they pay, ' +
    'how they are named and when they last paid. Credentials are criterion 3, and a connector ' +
    'reaching them through a dispatcher would be the one way in nobody listed.',
  exo_ai_connection_route_set:
    'Orders the person’s own provider keys (issue #406): which of their accounts pays when ' +
    'another refuses. Who pays is a credential question (criterion 3), decided at the browser ' +
    'or by a directly listed tool.',
  exo_ai_usage_mine:
    'What the person’s own provider keys spent (issue #406, stage 4): which accounts they pay ' +
    'with and how much. A person’s connections and their quota are theirs alone, criterion 3.',
  exo_ai_privacy:
    'Which providers may see the person’s work and a workspace’s content (issue #406, stage 4): ' +
    'a privacy decision beside the credentials, read at the browser or by a directly listed tool.',
  exo_push_device_remove:
    'A push subscription the server has forgotten never comes back (ADR-048): the device has ' +
    'to subscribe again by hand, so removing one is irreversible in effect.',
};

/**
 * Tools off the built-in AI's surface that the dispatchers still run, each
 * with its reason (issue #431). Before that issue they passed every criterion,
 * and the connector is the person's own MCP client, which keeps the MCP
 * surface (ADR-025, issue #425 addendum): what moved them off `ai` is that a
 * run of the built-in AI changes a page acting on later runs only as a
 * proposal, not that the act became a person's decision for every client.
 */
export const COMPACT_RELEASED_OFF_AI: Readonly<Record<string, string>> = {
  exo_page_set_ai_rule:
    'Marks a page as an AI rule or ends that. Off the built-in AI because a run must not ' +
    'make its own later instructions (issue #431); a connector writes as the person and ' +
    'kept it before.',
  exo_template_create:
    'Marks a page as a template. Same reason as exo_page_set_ai_rule (issue #431).',
  exo_template_update:
    'Changes what a template hands on. Same reason as exo_page_set_ai_rule (issue #431).',
  exo_template_delete:
    'Unmarks a template; the page stays. Same reason as exo_page_set_ai_rule (issue #431).',
};

/** Why a tool is not released, or `null` when it is. */
export type CompactWithholding =
  'person_only' | 'irreversible' | 'access' | 'standing_instruction' | 'open_web' | 'withheld';

export function compactWithholding(tool: AnyToolDefinition): CompactWithholding | null {
  if (tool.destructive || tool.irreversible) return 'irreversible';
  if (!tool.surfaces.includes('ai') && !Object.hasOwn(COMPACT_RELEASED_OFF_AI, tool.name)) {
    return 'person_only';
  }
  if (WITHHELD_DOMAINS.includes(tool.domain)) return 'access';
  if (tool.mutating && STANDING_INSTRUCTION_DOMAINS.includes(tool.domain)) {
    return 'standing_instruction';
  }
  if (tool.untrustedOutput === 'web') return 'open_web';
  if (Object.hasOwn(COMPACT_WITHHELD, tool.name)) return 'withheld';
  return null;
}

/**
 * What `/api/mcp/compact` lists directly (issue #401): of its domains the
 * tools its dispatchers cannot run, so no capability is lost, and the
 * everyday ones (`COMPACT_ENDPOINT_EVERYDAY`); beside them the few tools named
 * with a reason (`COMPACT_ENDPOINT_ALSO_LISTED`). A tool withheld for access
 * or credentials (criterion 3) is neither listed nor dispatched.
 */
export function compactEndpointListed(): readonly AnyToolDefinition[] {
  const domains = new Set(COMPACT_ENDPOINT_DOMAINS);
  const everyday = new Set(COMPACT_ENDPOINT_EVERYDAY);
  const also = new Set(COMPACT_ENDPOINT_ALSO_LISTED_NAMES);
  return toolsFor('mcp').filter(
    (tool) =>
      also.has(tool.name) ||
      (domains.has(tool.domain) && (everyday.has(tool.name) || compactWithholding(tool) !== null)),
  );
}

/** The names `compactEndpointListed` answers, for the API's narrowing. */
export const COMPACT_ENDPOINT_LISTED_NAMES: readonly string[] = compactEndpointListed().map(
  (tool) => tool.name,
);

/**
 * The tools of the `mcp` surface the compact endpoint does not list and its
 * dispatchers may run. Computed once from the catalogue; a test pins the
 * result, so a new tool that would be released turns it red until somebody
 * decided it.
 */
export const COMPACT_ENDPOINT_EXECUTABLE: readonly string[] = (() => {
  const listed = new Set(compactEndpointListed().map((tool) => tool.name));
  return toolsFor('mcp')
    .filter((tool) => !listed.has(tool.name) && compactWithholding(tool) === null)
    .map((tool) => tool.name)
    .sort();
})();
