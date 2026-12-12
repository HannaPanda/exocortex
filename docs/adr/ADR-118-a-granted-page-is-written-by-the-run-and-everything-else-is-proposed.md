# ADR-118: a granted page is written by the run, and everything else is proposed

- Status: accepted
- Date: 2026-12-12

## Context

ADR-030 closes every content write for the rest of a run once the run has
read foreign text (a web page, an uploaded file that is not the reader's own,
an external MCP answer, a mail). That is the right default and it stays: a
model that holds write tools and reads a stranger's sentences can be told
what to do by them. ADR-070 left proposals open, so a research run can still
put its findings forward, but a person has to apply every one.

That made the most common delegated job impossible to leave alone: "research
X, compare current sources and update my page about it" (issue #208). The
person already knows which page the work is about before the run starts. What
was missing is a way to say so ahead of time, narrowly enough that a poisoned
source cannot turn it into anything else.

## Decision

**A grant is a list of page ids on a work item, written by a person.**
`WorkItem.autonomousPageIds` (at most 20, pages of the item's workspace the
granting person may edit) with `autonomyGrantedById` and `autonomyGrantedAt`.
`PUT /api/work-items/:id/autonomy` is the only way to write it. It refuses
every token, a person's own included, and a cookie request that names an
agent session (`work_item_autonomy_human_only`), like publishing a workflow
(ADR-080); `requestClassFor` classes it `admin` so no run's write mode is ever
what decides. Agents read the grant on the work item; no tool writes it. An
empty list is Strict, the default, and withdrawing is sending one. A grant is
never copied to a child, a duplicate or an eval case.

**A scoped run is a proposing run with one exception, not a new layer.** When
a run on a work item starts, the worker meets the grant with everything
stricter (`resolveRunAutonomy`): `read_only`, `ai.untrustedContentPolicy =
deny`, `ai.mutatingToolsEnabled = false` and an eval replay each leave the
run without a grant; otherwise its write mode becomes the stricter of what it
had and `propose`, and the granted ids are stored on the run as a snapshot
(`AiRun.autonomousPageIds`). The profile takes part the way it always has:
its write mode, its tool domains and its workspace confinement narrow the
run before and after the grant.

**The exception is four content writes on a granted page.** `exo_page_write`,
`exo_page_patch`, `exo_page_section_write` and `exo_page_block_update`
(`AUTONOMOUS_WRITE_TOOLS`), whose routes `autonomousWriteTarget` recognises
(`POST /api/documents/:id/content`, `/content/block`, `/content/patch`,
`/content/section`). Renaming, moving, archiving, deleting, sharing,
comments, settings, keys, automations, workflows, member messages and every
external side effect stay what the proposing mode makes them: a proposal, or
a refusal.

**It is decided twice, and the API is the authority.** In the loop,
`decideMutation` takes the grant as `scope` and allows a content write only
when the tool is one of the four and the `documentId` it names is granted;
everything else in the scoped run is refused with `outside_scope` and the way
out (`exo_changeset_propose`). In the API, `TokenScopeGuard` lets a `write`
request of a proposing service token through only when the route is one of
the four, and the run the token names (a signed claim) is running, belongs to
the token's account, and holds the page in its snapshot _and_ in its work
item's current grant. A grant withdrawn mid-run stops the next write; a page
granted later never reaches a run that started without it. The page's own
permission check, the growth limit (ADR-057), the snapshot before the write,
the agent journal (ADR-022) and the undo of a run (ADR-094) apply unchanged,
because the write goes through the ordinary route.

**Research stays open.** Searching and fetching the web are `write` requests
by class (a fetch spends a browser render and names an address outside), so a
proposing run could not make them. A scoped run may, exactly as a direct run
always could (ADR-033), as long as its grant holds; the grant exists for
research. The per-run fetch budget applies unchanged.

**After foreign text a scoped run keeps its reporting.** The work item's
result and notes, a working state and a question to a person
(`AUTONOMOUS_REPORT_TOOLS`) stay open, so the run can finish or escalate
alone. Delegating and waiting on children do not: they start further runs.

**What the model reads is not a boundary.** The run is told its pages and
asked to cite its sources, and foreign text stays fenced (ADR-030), but
neither the prompt, the fence, the screening of uploads (ADR-096) nor a
second model reviewing the result can grant or widen anything. The only
inputs to the decision are the grant a person wrote and the page id in the
request path.

**No unrestricted mode.** A mode in which a run writes anywhere after
foreign text is not a setting of this design; it would need its own
isolation and its own decision.

## Consequences

- A research work item with a granted page finishes unattended: it reads the
  web, writes that page, and reports. Any other change it wants waits as a
  changeset for a person.
- A work item that was `direct` becomes proposing outside its grant once a
  grant exists. That is the point of the grant and is shown beside it.
- The guard reads the run on every scoped write: one indexed lookup, only
  for proposing runs and only on the four routes.
- The run inspector names the granted pages a run held (`policy.autonomousPages`
  on the inspection), and the refusals are ordinary timeline entries with
  their code.
