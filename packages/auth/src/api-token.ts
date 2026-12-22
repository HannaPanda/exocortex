import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { type ApiTokenScope } from '@exocortex/contracts';

import { setsRunGuidance } from './run-guidance';

/** Prefix of a persistent user token. */
export const API_TOKEN_PREFIX = 'exo_';
/** Prefix of a short-lived, HMAC-signed service token (see service-token.ts). */
export const SERVICE_TOKEN_PREFIX = 'exos_';

export interface GeneratedApiToken {
  secret: string;
  tokenHash: string;
  prefix: string;
}

/**
 * Creates a token. The raw secret is returned once; only its SHA-256 is stored.
 * A plain hash (not a password KDF) is correct here: the secret is 256 bits of
 * entropy, so there is nothing to brute-force, and lookup must stay a single
 * indexed query.
 */
export function generateApiToken(): GeneratedApiToken {
  const secret = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {
    secret,
    tokenHash: hashApiToken(secret),
    prefix: secret.slice(0, 12),
  };
}

export function hashApiToken(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Constant-time comparison for two hex hashes. */
export function apiTokenHashesMatch(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, 'utf8');
  const bufferB = Buffer.from(b, 'utf8');
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

/**
 * What a request does, derived from the request itself (issue #141).
 *
 * `read` changes nothing. `report` tells eXocortex how delegated work is
 * going: a work item's progress and notes, a checkpoint, a question to a
 * person and taking it back. `propose` puts forward a change without making
 * it: a changeset, its changes, handing it in, throwing a draft away. `write`
 * is everything else that changes state, deciding a changeset included,
 * because applying one is writing the pages. `admin` is the deployment and
 * the credentials themselves.
 *
 * The two middle classes are what a proposing agent needs and nothing more:
 * an API token with the `propose` scope, and the built-in AI in the propose
 * or read-only mode (which the worker signs into its service token), are
 * held to them here, on the server, whatever the tool loop decides.
 */
export type RequestClass = 'read' | 'report' | 'propose' | 'write' | 'admin' | 'notify';

/**
 * The one route of the `notify` class (issue #211, ADR-135 addendum): a
 * message to the credential's own owner on their own channels. Matched whole,
 * so nothing beside or below it is lowered with it.
 */
const NOTIFY_ROUTE = '/api/me/notify';

/**
 * What became of one such message (issue #211): an ordinary read of the
 * sender's own data, which every ranked scope reaches as a read, and the one
 * read a `notify` token may make beside sending (`tokenMayRequest`). One path
 * segment, matched whole, so nothing below it comes with it.
 */
const NOTIFY_STATUS_ROUTE = /^\/api\/me\/notify\/[A-Za-z0-9_-]{1,64}$/;

/**
 * A route of this class is a report on delegated work, which is why a reading
 * or proposing run reaches it. Some of them could also change what the work
 * is (the PATCH carries the terms beside the progress) or which work is meant
 * (any item id), so the class alone is not the whole answer for a run of the
 * built-in AI: the work item and attention services hold such a run to
 * progress on its own work (`apps/api/src/work-items/work-item-run-scope.ts`, issue #425). An
 * agent's own token is held by its scope as before.
 */
const REPORT_ROUTES: readonly [string, RegExp][] = [
  ['PATCH', /^\/api\/work-items\/[^/]+$/],
  ['POST', /^\/api\/work-items\/[^/]+\/(notes|checkpoints)$/],
  // Handing a part on and waiting for it (issue #144): organising delegated
  // work rather than writing content. A child is held to the caller's mode.
  ['POST', /^\/api\/work-items\/[^/]+\/(delegate|await-children)$/],
  ['POST', /^\/api\/workspaces\/[^/]+\/attention$/],
  ['POST', /^\/api\/attention\/[^/]+\/withdraw$/],
];

const PROPOSE_ROUTES: readonly [string, RegExp][] = [
  ['POST', /^\/api\/workspaces\/[^/]+\/changesets$/],
  ['DELETE', /^\/api\/changesets\/[^/]+$/],
  ['POST', /^\/api\/changesets\/[^/]+\/(changes|submit)$/],
  ['DELETE', /^\/api\/changesets\/[^/]+\/changes\/[^/]+$/],
];

/** The draft writes of issue #165: create, revise, duplicate. */
const WORKFLOW_DRAFT_ROUTES: readonly [string, RegExp][] = [
  ['POST', /^\/api\/workspaces\/[^/]+\/workflows$/],
  ['PATCH', /^\/api\/workflows\/[^/]+$/],
  ['POST', /^\/api\/workflows\/[^/]+\/duplicate$/],
];

function matches(routes: readonly [string, RegExp][], method: string, path: string): boolean {
  return routes.some(([verb, pattern]) => verb === method && pattern.test(path));
}

/**
 * What the route itself declares about its class (issue #399). Only one thing
 * can be declared: that a POST changes nothing, because its question travels
 * in the body (a database query, a search preview, a graph to check) or it
 * stores no more than the hash of a ticket for a read. The API reads it off
 * the handler (`@ReadsOnly()` in `apps/api/src/auth/request-class.decorator.ts`)
 * and hands it in here; nothing else may set it.
 */
export interface DeclaredRequestClass {
  readsOnly?: boolean;
}

/**
 * Derived rather than declared on purpose. A `@RequiredScope()` decorator would
 * have to be remembered on every new route, and the one that gets forgotten is
 * the one that ends up reachable by a read-only token. Deriving it means a route
 * added tomorrow is covered today, and the worst a mistake can do is demand too
 * much authority instead of too little.
 *
 * The one declaration (`declared.readsOnly`) keeps that property: it can only
 * lower a route to a read, so forgetting it refuses too much and never too
 * little, and it is read after the credentials, the admin API and the
 * standing decisions, which stay `admin` whatever a handler says. A
 * workflow's routes come after it on purpose: checking a graph is a read.
 * Whether a declaration is honest is held by `scripts/check-mcp-catalog.mjs`:
 * a reading tool's POST has to declare itself, and a writing tool may never
 * call a route that does.
 *
 * `path` is the request path without the query string.
 */
export function requestClassFor(
  method: string,
  path: string,
  declared: DeclaredRequestClass = {},
): RequestClass {
  const verb = method.toUpperCase();
  // Managing credentials with a credential is how a narrow one widens itself
  // into a broad one, so it sits at the top level together with the admin API.
  // `/api/me/connections` belongs here for the mirror image of that reason: it
  // can cut off *other* clients, and an agent that can disconnect the connector
  // watching it is an agent that can work unobserved.
  // The signed-in apps (issue #434) are the same kind of list as the
  // connections: a device that could see or end the others could sign the
  // person out everywhere but on itself.
  if (
    path.startsWith('/api/admin') ||
    path.startsWith('/api/me/api-tokens') ||
    path.startsWith('/api/me/connections') ||
    path.startsWith('/api/me/app-devices')
  ) {
    return 'admin';
  }
  if (!SAFE_METHODS.has(verb) && STANDING_DECISIONS.some((pattern) => pattern.test(path))) {
    return 'admin';
  }
  if (declared.readsOnly === true) return 'read';
  // A message to oneself (issue #211): its own class, so a token that may do
  // nothing else may do this, and a token that may do this may do nothing
  // else. Not a read, because it makes a phone buzz; not an ordinary write,
  // because it changes no content anybody else could see.
  if (verb === 'POST' && path === NOTIFY_ROUTE) return 'notify';
  // Counting a tool call the token has already made (issue #402, ADR-125):
  // the stdio MCP bin reports each one here. It adds to a number and stores
  // nothing a person reads as content, and a read-only token's calls are
  // calls too, so refusing it would leave exactly those uncounted. It is no
  // `@ReadsOnly()` route, which promises no counter at all, and it lowers
  // nothing else: the path is matched whole.
  if (verb === 'POST' && path === '/api/tool-usage') return 'read';
  // A workflow is a standing instruction too (issue #160, ADR-075): once
  // enabled it starts agents by itself. Checking a graph is a POST only
  // because the graph travels in the body; it stores nothing, so its route
  // declares itself a read (above) and a read-only client can still find out
  // why a draft would not publish. Writing a draft is an ordinary write
  // (issue #165, ADR-080): a draft starts nothing until a person publishes it
  // and switches it on, so an agent with a writing token may author one. Publishing, switching on,
  // deleting and starting or cancelling a run (issue #161) stay admin: a
  // run spends what the workflow's agents spend.
  if (
    (path.includes('/workflows') || path.startsWith('/api/workflow-runs/')) &&
    !SAFE_METHODS.has(verb)
  ) {
    if (WORKFLOW_DRAFT_ROUTES.some(([method, pattern]) => method === verb && pattern.test(path))) {
      return 'write';
    }
    return 'admin';
  }
  if (SAFE_METHODS.has(verb)) return 'read';
  if (matches(REPORT_ROUTES, verb, path)) return 'report';
  if (matches(PROPOSE_ROUTES, verb, path)) return 'propose';
  return 'write';
}

/**
 * Which scope a request needs: its class, with reporting counted as proposing.
 * A `notify` request needs `notify`, which `tokenHasScope` also finds in
 * `write` and `admin`.
 */
export function requiredScopeForRequest(
  method: string,
  path: string,
  declared: DeclaredRequestClass = {},
): ApiTokenScope {
  const requestClass = requestClassFor(method, path, declared);
  return requestClass === 'report' ? 'propose' : requestClass;
}

/**
 * Writes that are standing decisions rather than ordinary writes, so no
 * token below `admin` may make them, and no run's write mode decides them.
 *
 * - An automation rule (issue #50, ADR-024) keeps sending this workspace's
 *   data outward, or keeps spending money on a model, long after the token
 *   that created it has been forgotten about. Reading the rules and their run
 *   log stays an ordinary read: what an automation has been doing is exactly
 *   what the people it acts on should be able to check.
 * - An agent profile (issue #143, ADR-071) says what every run under it may
 *   use, write and spend, so a token that may merely write pages must not be
 *   able to loosen it.
 * - A work item's grant of pages to write by itself (issue #208, ADR-118) is
 *   what every scoped run is held to; the service refuses every token anyway.
 * - An external MCP server (issue #196, ADR-086) is where the workspace's
 *   data may go and what an agent may call there; the service refuses every
 *   token for these writes too.
 */
const STANDING_DECISIONS: readonly RegExp[] = [
  /\/automations/u,
  /\/agent-profiles/u,
  /^\/api\/work-items\/[^/]+\/autonomy$/u,
  /\/mcp-servers/u,
];

/** Safe methods in the HTTP sense: they do not change server state. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Writes that are not of the admin class and still a person's (issue #425):
 * who may reach a page or a workspace (a share, an invitation, accepting
 * one), deleting delegated work with the record of it (ADR-066), deciding
 * a proposal (ADR-070), and since issue #431 promoting a memory fact into a
 * curated workspace (ADR-021) and the template routes. A run's service
 * token never makes them; a person's own token is held by its scope as
 * before. Making a page an AI rule is the same decision, read from the body
 * (`setsRunGuidance`).
 */
const PERSON_ONLY_ROUTES: readonly [string, RegExp][] = [
  ['POST', /^\/api\/documents\/[^/]+\/shares$/u],
  ['PATCH', /^\/api\/shares\/[^/]+$/u],
  ['DELETE', /^\/api\/shares\/[^/]+$/u],
  ['POST', /^\/api\/workspaces\/[^/]+\/invitations$/u],
  ['POST', /^\/api\/workspaces\/[^/]+\/invitations\/[^/]+\/resend$/u],
  ['DELETE', /^\/api\/workspaces\/[^/]+\/invitations\/[^/]+$/u],
  ['POST', /^\/api\/invitations\/accept$/u],
  ['DELETE', /^\/api\/work-items\/[^/]+$/u],
  ['POST', /^\/api\/changesets\/[^/]+\/(?:apply|reject)$/u],
  // The app's signed decisions and its key (issue #438): a person's phone,
  // never the worker.
  ['POST', /^\/api\/app-device\/(?:key\/challenge|decision-challenges|decisions)$/u],
  ['PUT', /^\/api\/app-device\/key$/u],
  // Promotion into a curated workspace stays a human act (issue #431,
  // ADR-021): the memory may be swept, the brain may not.
  ['POST', /^\/api\/memory\/facts\/[^/]+\/promote$/u],
  // Making a page a template, changing what it hands on, or taking that
  // away (issue #431): every page made from it later starts as its copy.
  ['POST', /^\/api\/workspaces\/[^/]+\/templates$/u],
  ['PATCH', /^\/api\/templates\/[^/]+$/u],
  ['DELETE', /^\/api\/templates\/[^/]+$/u],
];

/**
 * Whether the worker's `ai-tools` service token may make this request at all
 * (issue #425), whatever its write mode. That token acts inside the
 * deployment for a run of the built-in AI (or a job the worker runs as the
 * person), and such a run reads text other members wrote, which ADR-030 does
 * not fence. So it never makes a write of the admin class (the deployment,
 * the credentials, the standing decisions) and never one of
 * `PERSON_ONLY_ROUTES`: an owner's run would otherwise hold an owner's
 * rights over access and limits, one paragraph away from using them.
 * Reading stays open, the admin reports included. The tools behind these
 * routes are off the built-in AI's surface too; this is the server's half of
 * the same decision. The `mcp-tools` loopback token of an OAuth connector is
 * the person's own MCP client and is not asked: what it may do is the MCP
 * surface (ADR-025).
 */
export function runTokenMayRequest(
  method: string,
  path: string,
  declared: DeclaredRequestClass = {},
  body?: unknown,
): boolean {
  const verb = method.toUpperCase();
  if (SAFE_METHODS.has(verb)) return true;
  if (requestClassFor(verb, path, declared) === 'admin') return false;
  if (setsRunGuidance(verb, path, body)) return false;
  return !matches(PERSON_ONLY_ROUTES, verb, path);
}

/** The scopes that stand in a line, each implying every one below it. */
type RankedScope = Exclude<ApiTokenScope, 'notify'>;

/** Rank of each ranked scope; a scope implies every scope below it. */
const SCOPE_RANK: Record<RankedScope, number> = { read: 0, propose: 1, write: 2, admin: 3 };

/**
 * Whether a token carrying `granted` may perform something that needs
 * `required`. Scopes are cumulative, so `admin` satisfies `write` and `read`.
 *
 * `notify` stands outside that line (issue #211): it satisfies `notify` and
 * nothing else, not even `read`, and among the ranked scopes only `write` and
 * `admin` satisfy it -- the two that reached a message to oneself before the
 * scope existed. A token with `notify` and `read` may do both, and no more.
 *
 * An empty list grants nothing. Tokens issued before scopes existed have an
 * empty array in the database, and "no scopes recorded" must not be read as
 * "every scope": that would make the whole mechanism decorative. Those rows are
 * migrated explicitly; anything left over fails closed.
 */
export function tokenHasScope(granted: readonly string[], required: ApiTokenScope): boolean {
  if (required === 'notify') {
    return granted.some(
      (scope) =>
        scope === 'notify' || (isRankedScope(scope) && SCOPE_RANK[scope] >= SCOPE_RANK.write),
    );
  }
  const needed = SCOPE_RANK[required];
  return granted.some((scope) => isRankedScope(scope) && SCOPE_RANK[scope] >= needed);
}

function isRankedScope(value: string): value is RankedScope {
  return Object.hasOwn(SCOPE_RANK, value);
}

/**
 * Whether a token carrying `granted` may make this request: the scope its
 * class needs (`requiredScopeForRequest`), or, for a `notify` token, asking
 * what became of a message it may send (issue #211). That route stays a
 * read for every other purpose, a run's write mode included; the exception
 * is the token's, not the route's class.
 */
export function tokenMayRequest(
  granted: readonly string[],
  method: string,
  path: string,
  declared: DeclaredRequestClass = {},
): boolean {
  if (tokenHasScope(granted, requiredScopeForRequest(method, path, declared))) return true;
  return (
    method.toUpperCase() === 'GET' &&
    NOTIFY_STATUS_ROUTE.test(path) &&
    granted.includes('notify' satisfies ApiTokenScope)
  );
}

/**
 * What a signed-in app may never reach, read or write (issue #434,
 * ADR-138): the account's credentials and keys (one's own provider keys,
 * calendar logins, the messenger link, the workspace's provider key), the
 * account's deletion and data export, the transcription consent, push
 * devices and messages to oneself, every route that mints a further
 * credential (upload and download tickets, a storage address signed for
 * minutes; the download route's `?direct=1` refuses an app token itself),
 * and every share route, read or write, whose answer can carry a public
 * link. The admin class (the admin API, the API tokens, the connections,
 * the apps themselves) is refused before this list is asked.
 */
const APP_TOKEN_DENIED: readonly RegExp[] = [
  /^\/api\/me\/(?:account-deletion|ai-connections|calendars|channels|data-exports|transcription|push|notify)(?:\/|$)/u,
  /^\/api\/workspaces\/[^/]+\/credentials(?:\/|$)/u,
  /^\/api\/workspaces\/[^/]+\/attachments\/upload-tickets(?:\/|$)/u,
  /^\/api\/attachments\/[^/]+\/(?:download-url|download-tickets)$/u,
  // Every share route, each named whole (issue #437), so an id that happens
  // to contain the word is no share route: a page's shares and the shares
  // above it, one share, a workspace's shares, one's own both ways, and the
  // anonymous routes of a public link. A new share route is a route nobody
  // listed here; the integration test of the app sign-in lists every route
  // whose path names shares and goes red for one that is not refused.
  /^\/api\/documents\/[^/]+\/(?:shares|inherited-shares)$/u,
  /^\/api\/shares\/[^/]+$/u,
  /^\/api\/workspaces\/[^/]+\/shares$/u,
  /^\/api\/me\/(?:shares|outgoing-shares)$/u,
  /^\/api\/share\/[^/]+(?:\/(?:pages|attachments)\/[^/]+)?$/u,
];

/**
 * The writes a signed-in app may make (issue #434, ADR-138), and nothing
 * else: start and rename or archive a conversation of its own, put a file
 * into one, send a message, stop a run, and since issue #438 hand in its
 * key and sign a decision. Each route still asks the services whether the
 * conversation, the run or the device belongs to the caller.
 */
const APP_TOKEN_WRITES: readonly [string, RegExp][] = [
  ['POST', /^\/api\/ai\/conversations$/u],
  ['PATCH', /^\/api\/ai\/conversations\/[^/]+$/u],
  ['DELETE', /^\/api\/ai\/conversations\/[^/]+$/u],
  ['POST', /^\/api\/ai\/conversations\/[^/]+\/attachments$/u],
  ['POST', /^\/api\/ai\/conversations\/[^/]+\/messages$/u],
  ['POST', /^\/api\/ai\/runs\/[^/]+\/cancel$/u],
  // Reading an answer out (issue #436, ADR-143): changes nothing here, spends
  // the characters of the key the person consented to.
  ['POST', /^\/api\/ai\/speech$/u],
  // The app's own device (issue #438, ADR-140): a challenge for the key it
  // is about to generate, the key's attestation, and a decision's challenge
  // and its signature. Each route answers the app's own device only, and a
  // decision is made only on a valid signature of the attested key over a
  // one-time challenge: these writes are the way to a decision, never one.
  ['POST', /^\/api\/app-device\/key\/challenge$/u],
  ['PUT', /^\/api\/app-device\/key$/u],
  ['POST', /^\/api\/app-device\/decision-challenges$/u],
  ['POST', /^\/api\/app-device\/decisions$/u],
];

/**
 * Whether the access token of a signed-in app may make this request (issue
 * #434, ADR-138). The class comes from `requestClassFor`, so a route keeps
 * the class it has for every other credential: the admin class is refused,
 * a read (a `@ReadsOnly()` POST included) is allowed outside
 * `APP_TOKEN_DENIED`, and of the writes only `APP_TOKEN_WRITES`. A route
 * added tomorrow is a write nobody listed, so it is refused until somebody
 * decides the app needs it.
 */
export function appTokenMayRequest(
  method: string,
  path: string,
  declared: DeclaredRequestClass = {},
): boolean {
  const verb = method.toUpperCase();
  const requestClass = requestClassFor(verb, path, declared);
  if (requestClass === 'admin') return false;
  if (APP_TOKEN_DENIED.some((pattern) => pattern.test(path))) return false;
  if (requestClass === 'read') return true;
  return matches(APP_TOKEN_WRITES, verb, path);
}

/**
 * Whether the built-in AI in a restricted write mode may make this request
 * (issue #141). `read_only` may read and report on its work; `propose` may
 * also propose. `direct` is not restricted here.
 */
export function writeModeAllows(
  mode: 'read_only' | 'propose',
  requestClass: RequestClass,
): boolean {
  if (requestClass === 'read' || requestClass === 'report') return true;
  return mode === 'propose' && requestClass === 'propose';
}

/**
 * The routes a scoped run may use on a granted page beyond what proposing
 * allows (issue #208, ADR-118): the four ways of changing a page's text.
 * Nothing that renames, moves, trashes, shares, comments or reaches outside.
 */
const AUTONOMOUS_WRITE_ROUTE =
  /^\/api\/documents\/([^/]+)\/content(?:\/(?:block|patch|section))?$/u;

/**
 * The page a request would change, when it is one of the content writes
 * scoped autonomy can let through; `null` for every other request. Whether
 * the page is granted is the caller's question, asked of the database.
 */
export function autonomousWriteTarget(method: string, path: string): string | null {
  if (method.toUpperCase() !== 'POST') return null;
  const match = AUTONOMOUS_WRITE_ROUTE.exec(path);
  const id = match?.[1];
  if (id === undefined) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

/**
 * The two routes `exo_page_create` uses (issue #397, ADR-121): an empty
 * page, or one created from Markdown. A scoped run may use them under a
 * parent inside a granted subtree, for an ordinary page only.
 */
const AUTONOMOUS_CREATE_ROUTE = /^\/api\/workspaces\/([^/]+)\/(?:documents|import\/markdown)$/u;

/**
 * The parent a request would create a page under, when it is one of the
 * creations scoped autonomy can let through; `null` for every other request,
 * for a page at the top of the workspace, and for anything but an ordinary
 * page. Read from the body before the route's own validation, so anything
 * that is not plainly a string is refused here rather than guessed at.
 * Whether the parent lies in a granted subtree is the caller's question,
 * asked of the hierarchy.
 */
export function autonomousCreateParent(method: string, path: string, body: unknown): string | null {
  if (method.toUpperCase() !== 'POST' || !AUTONOMOUS_CREATE_ROUTE.test(path)) return null;
  if (typeof body !== 'object' || body === null) return null;
  const fields = body as { parentId?: unknown; type?: unknown };
  if (fields.type !== undefined && fields.type !== 'PAGE') return null;
  return typeof fields.parentId === 'string' && fields.parentId.length > 0 ? fields.parentId : null;
}

/**
 * Searching and fetching the web (issue #26, ADR-033), and reading a link's
 * title (issue #420): writes by class, because each names an address outside,
 * so a read-only token or run may not make one. A scoped run (issue #208)
 * may, as a direct run always could; the grant exists for research.
 */
const AUTONOMOUS_RESEARCH_ROUTE =
  /^\/api\/workspaces\/[^/]+\/research\/(?:search|fetch|link-title)$/u;

export function isAutonomousResearchRoute(method: string, path: string): boolean {
  return method.toUpperCase() === 'POST' && AUTONOMOUS_RESEARCH_ROUTE.test(path);
}

/** Extracts a bearer credential from raw Node headers. Returns null when absent. */
export function readBearerToken(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  const raw = headers.authorization ?? headers.Authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return null;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  if (match === null) return null;
  const token = match[1]?.trim();
  return token !== undefined && token.length > 0 ? token : null;
}
