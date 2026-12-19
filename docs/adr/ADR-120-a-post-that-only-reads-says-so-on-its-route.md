# ADR-120: a POST that only reads says so on its route

- Status: accepted
- Date: 2026-12-12
- Relates to: ADR-033 (web research), ADR-070 (proposals and the request
  classes), ADR-118 (scoped autonomy), issue #399

## Context

`requestClassFor` derives a request's class from its method and path: a safe
method is a read, a few listed paths report or propose, the rest writes. That
is deliberate (a forgotten declaration must refuse too much, never too
little), and it holds the API tokens' scopes and the write mode of a run of
the built-in AI (`read_only`, `propose`).

Several reads are `POST`s all the same, because their question travels in the
body: a database query (`exo_database_query`), a saved search's preview, a
parent suggestion. They were writes by class, so every read-only and every
proposing run was refused the moment it asked a database anything, and so was
a token with only `read` or `propose` (reproduced with real runs in both
modes on 2026-12-12). The three reads that had been noticed before sat in a
list of path patterns beside the derivation, and a fourth would have needed a
fifth line nobody would think of.

## Decision

**The route says it only reads.** `@ReadsOnly()` on a handler
(`apps/api/src/auth/request-class.decorator.ts`) is read by
`TokenScopeGuard` and handed to `requestClassFor` as `declared.readsOnly`; the
pattern list is gone. It only ever lowers a request to `read`, and it is read
after the admin API, the credentials and the standing decisions, which stay
`admin` whatever a handler says. A forgotten mark still refuses.

**A route that is close but not quite says that too.** `@CountsAsWrite(reason)`
marks a `POST` that changes no content and is a write by class on purpose:
the short search answer and the icon suggestion (a paid model call on the
workspace's key, recorded as a run), web search and fetch (ADR-033), the
calendar connection test (a password handed to a server outside). It changes
nothing at runtime; it records that a read-only run refused there was a
decision.

**A gate keeps the marks honest.** `scripts/check-mcp-catalog.mjs` goes red
when a tool that is not `mutating` calls a `POST` carrying neither mark, when
a `mutating` tool calls a route marked `@ReadsOnly()`, and when a route
carries both marks or marks a `GET`.

## Consequences

- Read by declaration: the row query, the saved-query preview, the parent
  suggestion, the trash's deletion preview, a workflow graph check, minting a
  download ticket and, until issue #420 (see the addendum), a link's title.
- `exo_search_answer` stays refused to a `read` or `propose` token. It is on
  the MCP surface only, so no run of the built-in AI is offered it.
- `exo_page_icon_suggest` and the web tools stay refused to a read-only or
  proposing run, as before.
- `ai.mutatingToolsEnabled` and the tool switch decide by the tool's own
  `mutating` flag and are untouched.

## Addendum (2026-12-18, issue #211): a class that is neither read nor write

`POST /api/me/notify`, a message to the credential's own owner, has a request
class of its own, `notify`, matched on the whole path. A declaration cannot
reach it and it lowers nothing else. The token scope of the same name stands
outside the line `read` < `propose` < `write` < `admin`: it satisfies only
this class, and of the line only `write` and `admin` satisfy it (ADR-135,
addendum). A run held to `read_only` or `propose` is refused it, as it was
refused `exo_push_send` before.

## Addendum (2026-12-19, issue #420): the route that answers, and a link's title

A request is classified by the route that answers it: the matched route's
pattern with the values the router extracted put back in
(`apps/api/src/auth/request-path.ts`, `routedPathOf`), never the raw request
line. The router decodes a path before it matches it, so a check on the raw
string and the router could disagree about which route a request is. The
other decisions made by path (the webhook's body limit, the session check in
front of `/docs`, the MCP endpoint's CORS and body parser) ask the same
function. Independently, `ApiTokensService.create` never mints a token wider
than the credential asking: a token only scopes it holds itself, a run of
the built-in AI none at all.

A link's title (`POST .../research/link-title`) is no longer read by
declaration. It fetches an address outside the deployment that the caller
chose, which is what `@CountsAsWrite()` is for, as for a web fetch: a
`read` or `propose` token and a run held to `read_only` or `propose` are
refused it, and a scoped run may ask it like the other research routes. The
browser's session is a write anyway, so pasting a link is unchanged.
