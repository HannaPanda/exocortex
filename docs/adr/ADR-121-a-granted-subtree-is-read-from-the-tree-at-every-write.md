# ADR-121: a granted subtree is read from the tree at every write

- Status: accepted
- Date: 2026-12-12
- Extends: ADR-118 (scoped autonomy), ADR-044 (a `SUBTREE` share is resolved
  against the hierarchy), ADR-094 (a run is taken back block by block)
- Issue: #397

## Context

ADR-118 lets a person grant a work item up to twenty pages that its runs may
write by themselves after reading foreign text. A research job often needs
more than the pages that exist: "collect what the vendors say about X, one
page per vendor, under my page about X". With single pages the run had to
propose every new page, and a person had to apply it before the run could
write into it.

## Decision

**A grant may name subtrees beside pages.** `WorkItem.autonomousSubtreeIds`
(at most `MAX_AUTONOMOUS_SUBTREES` = 5) is written by the same request as the
pages (`PUT /api/work-items/:id/autonomy` with `pageIds` and `subtreeIds`), by
the same person at the browser, under the same checks: an ordinary page of the
item's workspace the granting person may edit. The request is the whole grant;
leaving `subtreeIds` out withdraws them. A run snapshots the subtrees it
starts with on `AiRun.autonomousSubtreeIds`, exactly as it does the pages.

**Under a root, a run may change text and create ordinary pages, nothing
else.** The four content writes of ADR-118 are allowed on the root and on
every page under it. `exo_page_create` (`AUTONOMOUS_CREATE_TOOLS`) is allowed
with a `parentId` in the subtree, through its two routes
(`POST /api/workspaces/:id/documents` for an ordinary page,
`POST /api/workspaces/:id/import/markdown`), which `autonomousCreateParent`
recognises from the path and the body: anything but an ordinary page, or a
page at the top of the workspace, is not a creation the grant covers. Moving
a page into or out of the subtree, renaming, archiving and deleting stay
proposals, as does creating a database, a project, a page from a template or
a page extracted from another.

**The tree is asked at every call, never a stored list.** Whether a page lies
under a granted root is `loadAncestorChain` at the moment of the write, in the
tool loop and again in `TokenScopeGuard`, the way a `SUBTREE` share is
resolved (ADR-044). A page moved out of the subtree is outside it from the
next call on; a page a person moves in is inside. The page's own permission
check still runs, because the write goes through the ordinary route.

**New pages are counted per run, by the API.** `AiRun.autonomousPagesCreated`
is reserved by one conditional update before the guard lets a creation
through (`MAX_AUTONOMOUS_NEW_PAGES_PER_RUN` = 10), so two calls in parallel
cannot both take the last one; a creation that fails afterwards still spent
it. The loop keeps its own count to refuse early with `new_page_limit`; the
API refuses with `autonomy_new_page_limit`. The pages a run created are in its
agent journal and go to the trash when the run is taken back (ADR-094).

**A single page is not a subtree.** A page granted on its own still allows
its text only: no page is created beside or under it. Granting a branch is a
different decision, and it has its own list.

## Consequences

- The work item's detail answers `autonomy.subtrees` and
  `autonomy.newPagesPerRun`; `exo_work_item_get` names both. The run inspector
  shows the subtrees a run held and how many pages it created.
- The guard asks the hierarchy once for a scoped write under a subtree: a
  recursive query bounded at 64 levels, only for proposing runs and only on
  the content and creation routes.
- A subtree grows by the run's own pages, so its reach after a run is larger
  than before it. That is the point, and why the list is short and each new
  page is in the journal.

## Foreign text stays foreign past the run that read it

A grant is only as strong as the mark it depends on: a run that has read
foreign text may write only inside its grant, and that holds only while every
path by which foreign text reaches a run marks the run. Within one run this
was already true (ADR-030, ADR-096, ADR-107). Across runs it was not: words a
run took in or wrote after reading foreign text reached the next run as if
they were the deployment's own.

**What is in a conversation carries its mark.** A tool answer is stored with
the conversation as a `TOOL` message; `AiConversationMessage.untrustedOrigin`
now keeps the origin it was fenced under (never set for the person's own
screened file, ADR-096). A compaction summary inherits the first origin of
what it took in. Before its first turn a run reads the origins of every
message still in its context (`noteForeignBeforeFirstTurn`) and starts as a
run that has read them; the context record names them
(`carriedForeignOrigins`), and the inspector shows them as "Schon im Chat".
`/clear` and a compaction retire messages, and their marks leave with them.

**What a run reports on its work carries its mark.** The worker's loop sends
`x-exocortex-foreign-origins` with every request once its run has read
foreign text. `SessionGuard` takes it from a service token only, which only
the worker holds, and forgets it for every other credential. When such a
request changes a work item as the assistant (a result, a note, a working
state, a question's state, the goal of a part it hands on), the change adds
the origins to `WorkItem.foreignOrigins` in its own transaction. The list
only grows: nothing a run sends can take a mark away.

**Whoever is handed a report reads it as foreign.** A run started from a work
item gets its goal, previous result and working state in its first message,
which is marked with the item's first origin; so is the message that carries
a paused run on with the answers, and the one that posts returned parts into
their parent's conversation. The tools that read reports
(`exo_work_item_get`, `exo_work_item_child_results`,
`exo_work_item_await_children`, `exo_work_item_checkpoints`,
`exo_attention_get`, `exo_attention_list`) answer with `untrustedOrigin` read
from the API's `foreignOrigins`, never from the text, and the tool runner
fences and counts them like any other foreign answer (ADR-107).

**The inventory.** Every origin the policy knows reaches a run through a path
that marks it:

| Origin         | Where it enters a run                                                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web`          | the web tools (`untrustedOutput`), and carried on in the conversation and in reports                                                                            |
| `attachment`   | reading a file's text or picture, search excerpts cut from a file (ADR-107), the page's and the chat's pictures before the first turn (ADR-102), and carried on |
| `external-mcp` | every answer of an external server, unless an owner marked the server `trusted` (ADR-086: a person's decision, kept)                                            |
| `mail`         | no tool reads mail today; the origin exists so that the first one is marked from its first line                                                                 |

Text a run writes into a page is not marked: a page is the deployment's own
by definition, and a write after foreign text is exactly what the grant, the
proposal mode and the second reviewer decide.

## A change names the sources read before it

The inspector says which foreign source a change followed, as facts. A tool
that returns foreign text fills `ToolResult.source` from the API's answer: the
address after redirects (`exo_web_fetch`), the first ten result addresses
(`exo_web_search`), the file and the page and character range the API
answered (`exo_attachment_read_text`, `exo_attachment_read_image`), the server
(an external MCP tool). The worker numbers each foreign source in the order
the run read it (`RunProvenance`), keeps the facts on the call's `tool_call`
event with the read time the event already has, and gives every later
successful mutating call `afterSources`, the numbers read before it.

It is deliberately the set read before, not a claim. Which sentence rests on
which source is something only the model knows, and asking it would add one
more field that a source can fill in. A change with no numbers rests on
nothing foreign; one with numbers rests on at most those. No text, title or
quote of a source is stored (ADR-073); a file's name is looked up when the
inspection is read, and only inside the run's workspace.

## A second reviewer looks at a granted write after foreign text

A grant was a person's decision before the run read anything, which is why
foreign text does not close it (ADR-118). It does not follow that every write
inside it is what the person wanted: a page the run read can still steer what
it writes into the granted pages. So before a granted content write after
foreign text, one separate model call looks at it
(`apps/worker/src/autonomy-review.ts`). It is Jev's Decisions call, as for the
tool routing and the upload screening (ADR-089, ADR-096): no tools, no prose
to talk into, two yes/no questions about the task, the target, the tool and
the planned text. Only "carries out the task" at 0.6 or above together with
"follows foreign instructions" below 0.4 writes.

Anything else becomes a proposal, never a direct write: a doubt, an error, a
timeout of ten seconds, no decision model, and more than twenty reviews in one
run, which is the cost frame. The write is mapped onto the proposal kind that
says the same (`page`, `block`, `section`, `patch`, `create`), filed with the
run's own client on its work item and submitted with `review: false`, so the
work goes on while the approval card (ADR-119) asks the person. A write no
proposal can say (`exo_page_write` with `prepend`) or a proposal the API
refuses is refused instead. Reports, questions and proposals are not
reviewed; the gate in `tool-gate.ts` asks only about calls the grant let
through, after the scope was resolved against the tree.

`ai.autonomyReview` decides it: `review` (default), `propose` (every such
write is proposed and nobody is asked) and `off` (Phase A). It is ranked
strictest first in `SETTING_VALUE_RANKS`, so a workspace can tighten it and
never loosen it, and like every other trust setting no tool writes it. The
verdict, its reported cost and the proposal's id are facts on the call's
`tool_call` event (`review`); the reviewer's question and the planned text are
not kept.

## Addendum (2026-12-20, issue #425): a grant writes ordinary pages only

Some pages act on every later run: an AI rule page (`ALWAYS` puts its text
into every system prompt of the workspace, `ON_DEMAND` its trigger), a
template (every page made from it starts as its copy, ADR-039), and a page an
agent profile adds to its role (ADR-071). A write there outlasts the run and
speaks to all that follow, so it is a decision for a person to review, not a
grant's to make.

Such pages are outside every grant. `pageGuidesRuns` in
`packages/database` answers from the page as it is at the write (its
`aiRuleMode`, its `DocumentTemplate` row, any `AgentProfile.ruleDocumentIds`
of its workspace), like `loadAncestorChain` and never from a stored list.
The loop asks it for the page a content write names (`targetGuidesRuns` on
the `MutationScope`) and refuses with `guides_runs`, naming
`exo_changeset_propose` as the way; `TokenScopeGuard.grantsPage` asks it
again and refuses with `autonomy_guides_runs`. This holds for a page granted
on its own and for one under a granted root, before foreign text and after.
A new page created under such a page is an ordinary page and is written as
before. Making a page a rule or a template, or taking that away, was never a
granted write (a `PATCH` of the page, the template routes) and stays a
proposal or a refusal; profiles are a person's anyway (ADR-071).

## Addendum (2026-12-20, issue #431): in every write mode

The addendum above held a granted run. A run in the direct mode could still
change such a page by itself, so the same rule now holds in every mode: a run
of the built-in AI changes a page that acts on later runs only as a proposal
(ADR-070), before foreign text and after.

The loop decides before the call. `GUIDED_PAGE_TOOLS` in
`packages/contracts` names every tool that changes a page a run names, with
the argument naming it: the four text writes, taking a section out, renaming,
writing the description, moving, archiving, restoring from the trash or a snapshot, embedding pictures,
and a row's values (single and batch, because a template row hands them on).
In the direct mode the gate asks `pageGuidesRuns` of each named page and
`decideMutation` refuses a content write with `guides_runs`, naming
`exo_changeset_propose`; a report and a proposal pass, and the other modes
refuse such a write with their own words as before. That is how the proposing
mode already routes a write: refused, with the proposal as the way.

What happens to a page's standing happens to every page under it: archiving
or restoring a page, trashing rows, and moving a page into another workspace
take its subtree along. For those calls the question is
`subtreeGuidesRuns` (`packages/database`), asked of the page and everything
below it, in the loop and in the guard (`subtreeRootIds` of
`guidedPageWrite`). A move within the workspace asks the page alone, because
it changes no run's instructions.

The API is the backstop. For the worker's `ai-tools` token of a run in the
direct mode, `TokenScopeGuard` reads the pages a write names
(`guidedPageWrite` in `packages/auth`: the same routes, a title or a description in a `PATCH`,
the rows of a batch from the body, and for a snapshot restore the page the
snapshot belongs to, whatever the path says) and refuses with
`run_guides_runs` when any of them acts on later runs. Proposing reaches no
such route, and a person applies the proposal at the browser. A new page under
such a page is ordinary, and so is a page's look (cover, layout, icon).

Making a page a rule or a template, changing a rule's trigger or priority or a
template's settings, or taking that away is a person's act for every run: the
tools left the `ai` surface (`person_only`) and the API refuses a run's token
with `run_person_only` (ADR-025 addendum).

People are not affected, and neither are external agents with their own
credentials: a person's token, an OAuth connector's loopback token and a job
of the worker that carries no run (an automation writes as the person who set
it up) are held as before.
