# Work items (delegated work)

Issue #138, ADR-066. A work item is a piece of work somebody handed over: a
person to an agent, an agent to a person, or either to its own kind. It
outlives the runs that attempt it.

## Where things are

| Piece         | Location                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| Tables        | `work_item`, `work_item_event`, `work_item_ref`, `work_item_checkpoint`, `ai_run.workItemId` (`schema.prisma`) |
| Proposals     | `changeset.workItemId`, `work_item.writeMode` (`docs/changesets.md`)                                           |
| Delegation    | `work_item.awaitingChildIds`, `awaitingRunId`, `awaitingSince`; `work-item-delegation.service.ts`, ADR-072     |
| Wire contract | `packages/contracts/src/work-items.ts`                                                                         |
| REST          | `apps/api/src/work-items/` (controller, service, pure update planner, mapper, run prompt)                      |
| Tools         | `packages/mcp-tools/src/tools/work-items.ts`, domain `workItems`                                               |
| Browser       | `apps/web/src/components/work-items/`, routes `/arbeitsbereich/:id/auftraege[/:itemId]`                        |
| Words         | `packages/i18n/src/messages/de/workItems.json`, feature entry `auftraege`                                      |

## Routes

| Route                                      | What                                                                                                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/workspaces/:id/work-items`       | list; `status`, `assignee` (`me`, `assistant`, `nobody`, id), `requester` (`me`, id), `parentId` (`root`, id), `open` (`true` default, `false`, `all`), `limit` |
| `POST /api/workspaces/:id/work-items`      | create; the caller is the requester                                                                                                                             |
| `GET /api/work-items/:id`                  | detail with refs, children, runs, budget and history                                                                                                            |
| `PATCH /api/work-items/:id`                | partial update; `null` clears, the ref lists replace                                                                                                            |
| `POST /api/work-items/:id/notes`           | a note in the history                                                                                                                                           |
| `PUT /api/work-items/:id/autonomy`         | grant pages the runs may write by themselves (`pageIds`, empty is Strict); a person at the browser only (issue #208, ADR-118)                                   |
| `POST /api/work-items/:id/runs`            | an attempt by the built-in AI in a conversation of its own                                                                                                      |
| `DELETE /api/work-items/:id`               | for good; requester or workspace admin; never a run of the built-in AI (`run_person_only`, issue #425), which cancels instead                                   |
| `GET /api/work-items/:id/checkpoints`      | the recorded working states, newest first (`limit`, default 20)                                                                                                 |
| `POST /api/work-items/:id/checkpoints`     | record where the work stands; fields left out carry the previous state forward                                                                                  |
| `POST /api/work-items/:id/delegate`        | hand a part on as a child; starts it when the built-in AI holds it (issue #144)                                                                                 |
| `GET /api/work-items/:id/children/results` | what the children brought back, cut per child (`childIds`, `maxChars`)                                                                                          |
| `POST /api/work-items/:id/await-children`  | wait for named children (all open ones by default); answers at once when none is left                                                                           |

## Rules worth knowing before changing anything

- **The status is never derived from a run.** Only the two moves in
  `startRun` (`queued` → `working`, unassigned → assistant), and the same
  first one when an answer resumes a paused run, happen on their own. Do not add a hook in the worker that closes items when a run
  completes; that is exactly the coupling the unit exists to avoid.
- **The actor kind is provenance.** `workItemActorOf` reads it from the
  credential and the agent session header. Never branch a permission on it.
- **History rows are written in the transaction of the change**, by
  `writeEvents`. A new field means a line in `PLAIN_FIELDS` in
  `work-item-changes.ts` (or its own event kind if a reader acts on it), a
  column, a contract field, the mapper, and the `workItems.labels.event`
  wording if it gets its own kind.
- **The run prompt is German and names the tools.** It is what makes the
  keyword selection (ADR-060) offer the `workItems` domain; renaming the
  tools means changing `work-item-prompt.ts` and the domain keywords together.
- **The assignee's rights** are the set `PROGRESS_FIELDS` in
  `work-item-changes.ts`. A field added there is one a GUEST who was assigned
  the item can change, and one a run of the built-in AI can change too.
- **A run reports on its own work only** (issue #425, ADR-072 addendum).
  Every write route names the run it comes from (`fromRun`, the signed run id,
  set by the controllers only), and `work-item-run-scope.ts` holds such a
  run: progress fields only, criteria ticked but never rewritten
  (`work_item_terms_human_only`); its own item and the parts below it only
  (`work_item_outside_run`; a turn in a work item's conversation reports on
  that item and creates and starts work like a chat turn; a plain chat turn
  has none and reports on no work item, so a person asking the chat to close
  an item does it at the browser instead);
  the same for answering and withdrawing a question about a work item; runs
  started only on
  the parts below it; a new item without a parent becomes a child of its own
  item; and no work under a profile looser than the run's snapshot
  (`work_item_profile_looser_than_run`). An eval attempt's run reaches none
  of it (`eval_replay_refused`). A new write route on work items passes
  `fromRun` from its controller and asks the module; an internal call never
  passes it, so follow-up work is not held to a run it runs inside.
- **A run never deletes work** (issue #425, ADR-025 addendum). Deleting
  takes the history with it and detaches the children from the parent's
  budget and subtree, so `exo_work_item_delete` is off the built-in AI's
  surface and `TokenScopeGuard` refuses the route to a run's service token
  (`run_person_only`). A run that wants work gone sets `cancelled` on its own
  item or a part below it, which keeps the record.
- **An answer can carry a paused run on** (issue #140, ADR-068). The one
  other place the status moves by itself is `WorkItemResumeService`, which
  makes exactly the move `startRun` makes (`queued` to `working`) when it
  posts the answers into the paused run's conversation, or, when that
  conversation is gone, starts a new run from the newest working state
  (issue #142). It only resumes work
  the assistant holds. `run_resumed` and `resume_failed` are its history
  lines; `reportingInstructions` in `work-item-prompt.ts` is shared with the
  resume message, so a change to how a run reports back reaches both.
- **A status that waits on a person raises an attention item** (issue #139,
  ADR-067, `docs/attention.md`). Every status change goes through
  `syncAfterTransition` or `transitionWorkItem` inside its transaction; a new
  path that moves the status without them leaves an item open that should be
  settled, or none where one should be.

## Working states (issue #142, ADR-069)

A checkpoint is where one piece of work stands: summary, plan with each step's
status, assumptions, findings, last action, next step, the pages made and used
(each at its revision), the decisions open at the time, the budget and the
model. The newest row is the state; rows are never edited.

- **Recording carries forward.** `recordWorkCheckpoint` in
  `packages/database/src/work-checkpoints.ts` is the one writer the API and the
  worker share. What a caller leaves out is copied from the previous row, so a
  new field in the state is a member of `workCheckpointStateSchema` with a
  default, a line in `mergeCheckpointState`, and nothing else on the writing
  side.
- **eXocortex writes two kinds itself.** `WorkItemQuestionsService.raiseRequest`
  writes `waiting_for_human` when a question the work waits on is raised, and
  the maintenance task `checkpoint-interrupted-runs` writes `run_interrupted`
  for the latest run of open work that ended failed, timed out or cancelled.
  Both are `system`; neither ever writes a plan of its own.
- **A run starts from the newest by default.** `startRun` asks
  `WorkItemCheckpointsService.resumeSection` for the words and puts them into
  the first message (`work-item-checkpoint-prompt.ts`). Decisions settled since
  are worded by the same `toResumeAnswers` the in-place resume uses, so the two
  paths cannot drift. `fromCheckpoint: 'none'` is the way to start clean.
- **Not memory.** Nothing here goes into the memory workspace and nothing there
  comes back here; a checkpoint is deleted with its work item.

## Write mode (issue #141, ADR-070)

`writeMode` (`read_only`, `propose`, `direct`, or null to inherit) holds every
run of the built-in AI on this work to the stricter of it and the workspace's
`ai.writeMode`. The worker reads both when the run starts
(`resolveRunWriteMode`), records the result on `ai_run.writeMode`, and signs
it into the run's service token. Tightening is anybody's who may change the
item; loosening takes a person or a token with `write`
(`assertWriteModeChange`). A proposing run hands its changes in as a
changeset, which moves the work into `review`; see `docs/changesets.md`.

## Scoped autonomy (issue #208, ADR-118)

`autonomousPageIds` lists pages a person granted this work's runs to write by
themselves, even after reading the web or a foreign file. Empty is Strict and
the default. Only `PUT /api/work-items/:id/autonomy` writes it, and only from
a browser session of a person (`work_item_autonomy_human_only` for every
token and agent session); each page must be an ordinary page of the item's
workspace that the granting person may edit (`work_item_autonomy_page_invalid`).
The change is an `updated` event with `fields: ['autonomy']`. The detail
answers with `autonomy`: the pages by title, who granted them and when, and
`blockedBy` when something stricter keeps a run from using them (`read_only`,
`policy_deny`, `mutations_disabled`). A grant is never copied to a child, a
duplicate or an eval case.

When a run starts, `resolveRunAutonomyFor` meets the grant with the run's
write mode, `ai.untrustedContentPolicy`, `ai.mutatingToolsEnabled` and an eval
replay. A run that keeps it is a proposing run (`writeMode` at most `propose`)
with the granted ids on `ai_run.autonomousPageIds`. The loop (`decideMutation`
with `scope`) and the API (`TokenScopeGuard`) then let exactly four content
writes through on a granted page (`AUTONOMOUS_WRITE_TOOLS`,
`autonomousWriteTarget`); the API also wants the page in the work item's
current grant and the run still running. Everything else is a proposal or a
refusal (`outside_scope`). After foreign text the scoped run keeps its
reporting tools (`AUTONOMOUS_REPORT_TOOLS`) so it can finish alone, but not
delegation. The run inspector shows the grant a run held under "Befugnis".

`autonomousSubtreeIds` (issue #397, ADR-121) grants roots with everything
under them, through the same request (`subtreeIds`, at most five) and the same
checks. Under a root a run may change the text of every page and create
ordinary pages with `exo_page_create` (`AUTONOMOUS_CREATE_TOOLS`,
`autonomousCreateParent`), at most `MAX_AUTONOMOUS_NEW_PAGES_PER_RUN` per run,
reserved on `ai_run.autonomousPagesCreated` by the API before each creation
(`autonomy_new_page_limit`, in the loop `new_page_limit`). Whether a page is
under a root is `loadAncestorChain` at each call, in the loop and the guard,
never a stored list. Moving, renaming and deleting stay proposals; a page
granted on its own gets no new pages beside it. A page that acts on later
runs is never a grant's to write, whether granted on its own or under a root
(issue #425, ADR-121 addendum): an AI rule page of either mode, a template,
or a page an agent profile of the workspace adds to its role.
`pageGuidesRuns` in `packages/database` asks at each write, in the loop
(`guides_runs`) and the guard (`autonomy_guides_runs`), and the run proposes
the change instead. Making a page one of these, or taking that away, was
never a granted write: it is a `PATCH` of the page or a template route, and
since issue #431 no run's at all (`run_person_only`). The same rule holds a
run in the direct mode, without a grant: it proposes a change to such a page
(`guides_runs` in the loop, `run_guides_runs` in the guard, ADR-121 addendum
of issue #431). The detail answers
`autonomy.subtrees` and `autonomy.newPagesPerRun`, beside `autonomy.blockedBy`
(what keeps the grant from holding right now: `read_only`, `policy_deny`,
`mutations_disabled`, `tools_off`) and `autonomy.review`, the workspace's
`ai.autonomyReview`, which says what a granted write after foreign text meets
(ADR-121).

A work item remembers foreign text in its reports (`foreignOrigins`, issue
#397, ADR-121): when a run that had read foreign text writes its result, a
note, a working state or a part's goal, the origins are added to the item, and
they are never taken away. The detail, the child results, the checkpoint list
and an attention item's `workItem` answer them; a run started from the item,
resumed on it or handed its parts' results reads those words as foreign.

## Agent profile (issue #143, ADR-071)

`agentProfileId` names the role the item's runs work in; null uses the
workspace's default profile. The detail answers with `agentProfile` (its
`inherited` flag says which) and `effectiveBudgetMicroUsd`, the stricter of the
item's budget and the profile's per-task budget, which is the one `startRun`
and the resume check hold to. Choosing a profile takes a person or a writing
token (`assertMayChooseProfile`), or an automation rule that names exactly that
profile; a child created without one inherits its parent's. A run under a
`review_before_done` profile cannot set the item to `done`
(`assertRunMayClose`). Everything else is in `docs/agent-profiles.md`.

## Delegation (issue #144, ADR-072)

A subtask is an ordinary child work item. `WorkItemDelegationService` adds the
three moves a parent makes with its children and the one thing that happens
by itself.

- **Delegating** creates the child through the ordinary `create` (so every
  rule of a work item holds) with `delegated: true`, which writes `delegated`
  on the parent in the same transaction. The child's budget is
  `childBudget`: what was asked, never more than `budgetRemainingMicroUsd`.
  Its write mode is `childWriteMode`: the stricter of the request, the
  parent's own and the caller's ceiling (`callerWriteCeiling` in the
  controller). A profile may be chosen by anybody when `profileNoLooser`
  holds against the parent's effective profile, and only by a person or a
  writing token otherwise; for a run it has to hold against the run's own
  snapshot as well. Both routes are `report` requests, so a proposing run may
  delegate and its children stay proposing; a run delegates only from its
  own work (issue #425).
- **The budget holds for the subtree.** `budgetStanding` in
  `work-item-budget.ts` sums the runs below an item with a recursive query
  and takes the smallest remainder over the item and every ancestor. The
  detail answers with `subtreeSpentMicroUsd`, `budgetRemainingMicroUsd` and
  `budgetLimitedBy`; `startRun` and both resume paths refuse at zero.
- **Siblings.** `assertSiblingsAllowRun` refuses a run on a child that writes
  directly (null counts as direct) while another directly writing child of
  the same parent has a run pending or running. Read-only and proposing
  children run together.
- **Waiting.** `await-children` stores the child ids, the run from the
  signed claim and the moment. Every path that can move a child into a
  returned status (review, done, failed, cancelled) or delete it calls
  `afterTransition` after its transaction: `update`, `remove` and the
  review request in `WorkItemQuestionsService`. A new path that moves a
  status must call it too; it tells the parent (`afterChildChange`) and
  every status listener, which is how a workflow node waiting on the item
  wakes (issue #162). The listener claims the wait by clearing
  `awaitingSince` with a conditional update, so two children returning at
  once resume the parent once; while the paused run is still finishing its
  turn it retries in-process for a minute. Only work the assistant holds in
  `queued` or `working` is carried on; otherwise `children_returned` is the
  whole of it. A new run started on the parent clears the wait.
- **What comes back** is `readResults`: status, the result cut to a budget,
  result pages, criteria and cost, never a transcript.
  `buildChildrenReturnedPrompt` words it for the parent's run.
- **Done means the parts are done.** `assertChildrenClosed` refuses `done`
  while a child is open; cancelling and failing stay possible.

## Structured result (issue #162, ADR-077)

`resultFields` (the `workflowOutputFieldSchema` list, fixed at creation) is
what the result promises beside its text; `structuredResult` holds the
values. `assertStructuredResult` in `work-item-result.ts` checks every write
against the fields (no undeclared name, the right type, an allowed enum
value) and asks for every required field when the status moves to `review`
or `done`. The assignee may write it, like `result`. The run prompt lists the
fields (`resultFieldsSection`), and the history writes
`structured_result_recorded` with the names, never the values.

A workflow's agent node creates its work item with the origin header:
`workflowExecutionId` records the attempt (unique, so a retried create
answers with the existing item), the node's fields and the stricter write
mode hold, and the profile the version names is accepted. The detail
answers with `workflow` (`workflowId`, `runId`, `nodeId`) while the attempt
exists. See `docs/workflows.md`.

## Adding a capability

Same order as everywhere else (`docs/mcp.md`): contract, service method and
route, tool in `work-items.ts`, the browser, the feature entry's words, the
capability matrix (`node scripts/check-capability-parity.mjs --write`), and a
line in this document.
