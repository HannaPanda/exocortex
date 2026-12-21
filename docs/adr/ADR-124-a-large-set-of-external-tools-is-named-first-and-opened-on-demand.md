# ADR-124: A large set of external tools is named first and opened on demand

Status: accepted
Date: 2026-12-13
Issue: #393
Amends ADR-086 ("Offered whole, not guessed") and extends ADR-060.

## Context

ADR-086 put every approved external tool into every turn of every run the
profile allowed it in: a person chose each tool, so guessing from keywords
seemed wrong. That held while a server had a handful of tools. The first
server that came into real use, a health app, has 64 approved tools whose
definitions weigh 84,848 characters. In the two runs that named issue #393
they were 64 of the 100 tools and 63 % of the first request, before the
question was even read, and every later turn carried them again: about a
quarter of the 2.9 million input tokens of both runs together. Since stage 3
went live on 2026-10-14 they were offered in 46 of 47 runs of that
workspace and called in four.

ADR-060 already answers this for the catalogue: a run is offered the tools
its task needs, and `exo_toolbox` opens the rest in one call. The offer was
never the permission. External tools were left out of that because the
toolbox opens catalogue domains and knows nothing of a workspace's servers.

## Decision

1. **Small stays whole.** When the approved external tools of a run weigh up
   to `EXTERNAL_UPFRONT_CHARS` (8,000 characters of definitions), they are in
   every turn as before: a small server costs less than the turn it would
   take to open it.
2. **Large is named, then opened.** Above that, the run's prompt carries a
   note that names each server and the titles of its tools (about 2,000
   characters for the health app), and `exo_toolbox` with
   `domain: "external"` puts the definitions into the next turn. The worker
   answers that call itself, because only it knows the bindings; the
   catalogue's toolbox only lists the value.
3. **Three ways in without the extra turn.** The task's words name a server
   (its key, or a word of its name of four letters or more that is not
   generic); an earlier run of the conversation used or opened an external
   tool (`external` is carried like any domain); or the toolbox was called.
4. **Nothing about authority moves.** Which tools exist for a run is still
   read once at its start from the approvals, the profile's domain list and
   the write mode; a call still re-reads its approval; the access class is
   still the mutation flag; every answer is still fenced. Opening changes
   what the model is told, never what it may do.
5. **Measured, not assumed.** Each turn records its tool schema by domain
   (`turn.prompt.toolSchemaDomains`, issue #393 stage 1), so the inspector
   shows whether a run opened the external tools and what they cost.

## Consequences

A run that needs the health app either names it or pays one call to open
it; a run that does not need it no longer carries 85,000 characters per
turn. A model can still overlook the note and answer without the tools; the
note says not to claim access is missing, and the inspector makes such a
run visible. Eval replays are unchanged: they never get external tools.

## Addendum (issue #429, 2026-12-21): opened tool by tool, carried tool by tool

Point 3 left a hole that the health app found within a week. Once one run of
a conversation had used or opened its tools, `external` was carried, and
every later run of that conversation started with all 64 definitions again.
A Telegram conversation lasts as long as its messages keep coming, so a meal
entry with two calls carried 102 tools and 145,173 characters of schema into
each of its turns, about 100,000 input tokens. The same happened when a task
named the server.

1. **A large set opens by name.** `exo_toolbox` takes `tools` beside
   `domain: "external"`: the tools the task needs, by the server's tool name
   or the function name, compared without case; a tool name two servers
   share opens both. Only those go into the next turn. Called without names, it opens the rest only while the rest is
   small (`EXTERNAL_UPFRONT_CHARS`); a large rest is listed back, so the next
   call names what it needs. The prompt note now names each tool by name and
   title, which is what the call takes.
2. **A conversation carries tools, not servers.** The external tools the
   last three runs called (`externalToolsFromToolCalls` in
   `carried-domains.ts`) are in the request from the start; the rest stays
   named. Naming the server no longer opens anything by itself: it saved one
   turn and cost 85,000 characters on every turn after it.
3. **A tool that is approved but not open is not called.** The run is told
   how to open it instead (`tools: ["<function name>"]`), so a call never goes out
   with arguments guessed without the schema. An approved call (ADR-141)
   names its frozen tool and finds it whatever the size of its server.
4. **Small stays whole**, exactly as before, and nothing about authority
   moves: approval, profile, write mode and the access class decide every
   call as they did.

Measured with `apps/worker/src/offer-measurement.ts` on the size profile of
the health app: the Telegram meal entry went from 103 tools and 145,069
characters to 43 tools and 67,731 (the external part from 83,959 to 12,770),
the first meal of a new conversation pays the same from its second turn
instead of the whole server. The note grew by about 700 characters, because
it names each tool as well as its title. The test beside the module holds
these numbers as ceilings.
