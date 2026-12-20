# ADR-033: Web research is two REST calls, and the address check is ours

- Status: accepted
- Date: 2026-09-18

## Context

The built-in AI could read everything in this deployment and nothing outside
it. Forty-six tools, all `exo_`, all behind `/api/…`. That is not a gap in the
coverage of a capability; the capability did not exist.

Two things had to be decided to change that, and both are the kind that are
cheap now and expensive later.

**How the browser is reached.** Steel runs on this host already. The obvious
route is [`steel-dev/steel-mcp-server`](https://github.com/steel-dev/steel-mcp-server),
which would make the worker an MCP _client_ for the first time. That server is
built on the Web-Voyager pattern: click, scroll, type, screenshot with numbered
marks. Every step is a round through the model loop and every screenshot is a
vision call, so the driver model must have vision and "read me this page" costs
a dozen images for something that is text.

The round count is not the argument -- a cheap model may take twenty rounds. The
shape is. Agentic clicking answers "operate this interface"; it does not answer
"read this".

**Where search comes from.** Steel fetches a page it is handed. It has no index.
Without a search source, a run needs an address it already knows, which is
looking something up rather than researching. DuckDuckGo has no web-search API:
`api.duckduckgo.com` returns instant answers, and everything calling itself a
"DuckDuckGo API" scrapes `html.duckduckgo.com` against the terms of service,
gets rate-limited hard, and breaks regularly -- worse from a datacentre address
than from a home line. Brave's free tier ended in February 2026.

## Decision

**1. Steel is reached over its REST API, from `apps/api`.**

`POST /v1/scrape` renders a page and returns it cleaned up in one call.
`packages/ai/src/steel.ts` is a typed client over it, built like `docling.ts`:
zod-parsed answer, unknown keys dropped, and no client at all without a base
URL, so an unconfigured deployment says "not set up" instead of failing at
request time.

The architectural half matters more than the protocol half. Going through REST
is what keeps rule 11 and ADR-014 true: the catalogue reaches the domain through
the API, authorization stays in `apps/api`, and external MCP clients get the
capability for free. An MCP client inside the worker would have given the
built-in AI something Hermes and Claude Code never see -- the first drift
between the two surfaces that one catalogue exists to prevent.

**2. Search is a self-hosted SearXNG, and it is a second client.**

`packages/ai/src/searxng.ts`, behind `SEARXNG_BASE_URL`, container in
`docker-compose.yml`. Metasearch means DuckDuckGo's results without us scraping
DuckDuckGo, and it means every query stays on this host instead of handing a
search vendor the full record of what this deployment wondered about.

The honest cost is written into the code rather than discovered later: SearXNG
scrapes the engines itself, and from this address some of them answer with a
CAPTCHA (DuckDuckGo does, measured 2026-09-18). So `unresponsiveEngines` travels
all the way to the caller. Without it, a throttled engine and a genuinely rare
topic produce the same short list.

**3. Two tools, not one.** `exo_web_search` finds addresses, `exo_web_fetch`
reads one. A merged "research this" would fetch every hit it found. Split, the
model reads eight snippets and fetches the two that look like answers, and that
decision is most of what research costs.

**4. The address check is ours, it runs before the browser, and it judges the
resolved address.**

Steel sits in this host's Docker network. A fetch it performs starts _inside_
the perimeter: nginx never sees it, fail2ban never sees it. An internal
service on the same Docker network answered it (measured when this was written). So `packages/ai/src/public-address.ts` refuses
anything that is not `http`/`https`, and anything whose **resolved** addresses
are not globally routable -- including a name that does not resolve out here at
all, which is the ordinary shape of an internal one. The check runs again on the
address Steel says it ended up at, because a redirect is the cheapest way past a
check that only reads what was typed.

Two limits are stated rather than implied. DNS rebinding is not covered: we
resolve, approve, and Steel resolves again. Closing it needs an egress firewall
around the container, which is host configuration. And our own back ends are
deliberately outside this rule -- SearXNG and Steel are on loopback and would
fail every part of it. The check guards a parameter a model supplied, not the
outgoing HTTP layer; putting it in the HTTP layer would make the feature block
itself.

**5. The budget is a per-run count in the worker, and the switch defaults to
off.** `ai.webResearchEnabled` is `false` because outgoing traffic to addresses
a model chooses is not something an update may quietly start doing on somebody's
server. `ai.webResearchMaxFetchesPerRun` is counted in `tool-runner.ts` and
nowhere else, because only the loop knows what a run is; at zero the fetch tool
leaves the catalogue rather than refusing every call (since issue #425 every
tool that reaches an address the run chose, see the addendum below). The count is spent on the
attempt, not on the page, so a run cannot retry a broken address for ever.

## Consequences

- A fetched page is foreign text. ADR-030 already named `web` as an origin, so
  `untrustedOutput: 'web'` on both tools fences the result as data and closes
  mutating tools for the rest of that run. Turning research on does not widen
  what a poisoned page can ask for.
- `steel-mcp-server` stays possible later as a second, explicitly agentic mode
  for "fill in this form". That needs the worker as an MCP client and is its own
  decision, not this one.
- An engine SearXNG cannot reach is maintenance, not a bug. The repair is the
  engine list in `deploy/searxng/settings.yml` or Steel's proxy support, and the
  symptom is visible in `unresponsiveEngines` rather than silent.

## Addendum 2026-10-11: a fetch this process makes binds the check to the socket

The rebinding limit above is about Steel, which resolves the name itself. The
URL attachment fetch (`attachments/from-url`, issue #117) is a request the API
makes on its own, and it had the same gap without needing to: it judged the
name, then `fetch` resolved it again for the connection (issue #178). It now
goes through `node:http` with `publicOnlyLookup` as the socket's `lookup`, so
the addresses judged are the only ones the connection is given, at the moment
it connects, on every redirect hop. `checkPublicAddress` stays in front of it
as the early refusal with a reason; the binding one is the lookup. The same
change judges every spelling of an IPv4 address inside IPv6 (mapped in hex,
compatible, SIIT, 6to4), which the dotted-text test had let through, and strips
the brackets the URL parser leaves on an IPv6 literal.

## Addendum 2026-10-14: the host closes the rebinding gap around Steel

The first limit in section 4 is closed, outside this repository, because only
the host can close it: Steel resolves the name itself, so no check of ours can
be bound to its socket. Steel now has a Docker bridge of its own instead of
sharing one with the rest of the automation stack, the host firewall drops
every new connection from that bridge to a non-public address, and the host
itself refuses it. The address check stays in front as the refusal with a
reason; the firewall is the binding one, the same split as `publicOnlyLookup`
in the addendum above. Where the rules live is in `deploy/README.md` (issue
#185).

## Addendum 2026-12-20: every request to an address a run chose is web research (issue #425)

Section 5 named one budgeted tool, the fetch, and said the table of budgeted
tools would be built when a second one needed it. Several had been on the
built-in AI's surface for a while by then without being counted: the title of
a pasted link (`exo_link_title`, issue #322), importing a file, pictures or a
cover from an address (`exo_attachment_upload_url`,
`exo_attachment_embed_urls`, `exo_page_cover_from_url`, issues #117, #212 and
#335), and a clip that reads its article (`exo_clip` with `fetchPage`). For a
run each of them is the same thing seen from outside: this host requests an
address the run named. So for a run they are web research, all of them:

- **The worker counts them.** `WEB_REACH_TOOLS` (`apps/worker/src/tool-gate.ts`)
  says how many requests one call makes (one per address, the clip only when
  it fetches) and spends `ai.webResearchMaxFetchesPerRun` on each, before the
  call is sent. A call that does not fit is refused as a whole with
  `budget_exhausted`. At zero, which is what a run gets while
  `ai.webResearchEnabled` is off, the tools that always reach out leave the
  catalogue; the clip stays, because writing a link down reaches nothing. A
  test holds the table against every tool on the `ai` surface fenced as web
  content, so a new one cannot arrive without saying what it costs.
- **The API refuses them while the switch is off.** The worker is the half
  that knows the run, the API the half the loop cannot skip:
  `assertRunMayReachTheWeb` (`apps/api/src/research/web-reach.ts`) answers
  `web_research_unavailable`, the refusal the fetch and the search get, to a
  request carrying a run (the signed `runId` claim of the worker's service
  token) in a workspace with the switch off. The clip's fetch goes through the
  research service and had that answer already.
- **People and external agents keep their behaviour.** A person pasting a
  link, importing a picture or setting a cover is not asking the AI anything
  (issues #322 and #212), and an external MCP client acts with its own
  credential, whose per-run count does not exist; neither is asked about the
  switch. Searching keeps its own rule: it asks this host's search instance,
  not an address.

What a run read stays fenced as before (ADR-030): this changes whether a run
may make the request, not what its answer is worth.
