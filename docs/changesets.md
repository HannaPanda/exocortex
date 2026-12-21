# Proposed changes (changesets)

Issue #141, ADR-070. A changeset is what an agent hands in instead of
writing: page changes, each resolved against the page and shown as a diff,
that reach a page only when a person applies them. The proposal mode holds
the built-in AI, or an external agent's token, to proposing.

## Where things are

| Piece         | Location                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| Tables        | `changeset`, `changeset_change`, `work_item.writeMode`, `ai_run.writeMode` (`schema.prisma`)                |
| Wire contract | `packages/contracts/src/changesets.ts`; modes and the decision in `ai-trust.ts`                             |
| REST          | `apps/api/src/changesets/` (controller, service, proposal, apply, review, mapper)                           |
| Previews      | `preview` on `DocumentEditService` and `DocumentContentService`, sharing everything a write does but commit |
| Route classes | `requestClassFor` in `packages/auth/src/api-token.ts`; `@ReadsOnly()` on a reading POST; `TokenScopeGuard`  |
| Worker        | `apps/worker/src/processors/ai-run/write-mode.ts`, `decideMutation` in the tool runner                      |
| Tools         | `packages/mcp-tools/src/tools/changesets.ts`, domain `changesets`                                           |
| Browser       | `apps/web/src/components/changesets/`, routes `/arbeitsbereich/:id/vorschlaege[/:changesetId]`              |
| Words         | `packages/i18n/src/messages/de/changesets.json`, feature entry `aenderungsvorschlaege`                      |

## Routes

| Route                                          | Class   | What                                                                            |
| ---------------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `GET /api/workspaces/:id/changesets`           | read    | list; `state` (`open` default, `closed`, `all`), `workItemId`, `proposedBy=me`  |
| `POST /api/workspaces/:id/changesets`          | propose | a draft; `title`, `message`, `workItemId`, `revisesId`, optional first `change` |
| `GET /api/changesets/:id`                      | read    | every change with its diff, applicability and decision                          |
| `POST /api/changesets/:id/changes`             | propose | add a change to one's own draft                                                 |
| `DELETE /api/changesets/:id/changes/:changeId` | propose | take a change out of one's own draft                                            |
| `POST /api/changesets/:id/submit`              | propose | hand in; `review` (default true on a work item), `context`                      |
| `DELETE /api/changesets/:id`                   | propose | discard one's own draft                                                         |
| `POST /api/changesets/:id/apply`               | write   | `changeIds` (default all pending), `note`; a person at the browser only         |
| `POST /api/changesets/:id/reject`              | write   | the same, as a rejection                                                        |

A change is one of `block`, `section`, `patch` (the narrow write requests of
ADR-055 without their revision), `page` (`replace` or `append`) or `create`
(`parentId`, `title`, `markdown`), each with an optional `message` and the
`expectedYjsUpdatedAt` the proposer read.

## Rules worth knowing before changing anything

- **A chat's proposal is the chat's** (issue #420, ADR-119 addendum). A set
  a requester-only run handed in about no work item is read and decided by
  the person chatting alone; `loadReadable` answers everybody else
  `not_found`, and the list leaves it out.

- **Nothing here writes a page.** Proposing previews through the write
  services; applying replays the stored request through `writeByKind` or
  `DocumentContentService.write` as the person applying, with the change's
  `expectedRevision`. A change to the write path is a change to both halves
  at once, which is the point of the shared `prepare`.
- **Stale is decided by the write's answer.** `STALE_CODES` in
  `changeset-apply.service.ts` lists the refusals that mean the change no
  longer fits; anything else leaves the change pending. A new refusal a
  narrow write can give belongs in one list or the other.
- **The set's own writes move its siblings.** After an apply, the pending
  changes of the same set on the same page expect the new revision. Nothing
  else ever moves `expectedRevision`. `applyOne` reads the expectation again
  before each write, because an earlier change of the same call may have
  moved it (issue #398).
- **The status is derived.** `changesetStatusOf` in the contract is the rule;
  the service stores its answer after every decision, in the transaction that
  closes the set.
- **Handing in raises one attention item, deciding the last change settles
  it** (`ChangesetReviewService`). The item is decided from its card by
  these same routes, and answering it without a decision is refused (issue
  #398, ADR-119); after settling, `AttentionCarryOnService` carries a waiting
  run on, on a work item or in its chat. A chat run's proposal waits like
  the chat's question (issue #400): the approval blocks, `exo_changeset_submit`
  answers `pausesRun`, and the decision comes back as the person's message;
  `review: false` hands it in without waiting. A review sends the work back to `working`
  with the decision as its answer, which is what resumes a paused run
  (ADR-068). The German sentence it carries is `decisionNote`, because the run
  reads it.
- **The mode is enforced twice.** A tool that writes names its `writeClass`
  (`report` or `proposal`; absent is `content`), and the route it calls has to
  be of the same class in `requestClassFor`, or the loop offers a call the API
  refuses. A new report or proposal route is a line in `REPORT_ROUTES` or
  `PROPOSE_ROUTES` and a test in `api-token.test.ts`.
- **A read that is a POST says so on its route** (issue #399). A tool that
  does not write is offered to every run, the read-only and proposing ones
  included, so the route it calls has to be a read by class. A `GET` is; a
  `POST` whose question travels in the body (`exo_database_query`,
  `exo_saved_query_preview`, `exo_page_suggest_parent`,
  `exo_workflow_validate`) carries `@ReadsOnly()` on its handler, which the
  guard passes to `requestClassFor`. A `POST` that stays a write although the
  tool changes nothing (a paid model call, web research, a calendar sign-in)
  carries `@CountsAsWrite(reason)` and is refused to such a run on purpose.
  `scripts/check-mcp-catalog.mjs` goes red for a reading tool's `POST`
  without either mark and for a writing tool calling a route marked as a
  read. `ai.mutatingToolsEnabled` decides by the tool's own `mutating` flag
  and is not touched by any of this.
- **Only a person or a writing token loosens a work item's mode**
  (`assertWriteModeChange`, fed by the controller from the credential).
- **Deciding is a person's at the browser** (issue #425, ADR-070 addendum),
  **or signed in their app** (issue #438, ADR-140).
  `ChangesetsService.apply` and `reject` take how the decision arrived
  (`AnswerPath`) and refuse anything but a `human` actor with a cookie
  session or the path `app_signature`, which only `AppDecisionsService`
  names after checking the device key's signature over a one-time challenge
  bound to the set, the decision, the changes and every page's revision
  (`changeset_human_only`): a run, an agent session and a bearer
  token without one alike, because an agent holding the person's token
  would simply announce no session. `TokenScopeGuard` refuses the routes to
  a run's service token as well (`run_person_only`). There are no apply and
  reject tools; the routes carry that reason in `EXEMPT` of
  `check-mcp-catalog.mjs`. The one internal decision is the eval
  settlement rejecting an ended attempt's proposals (`settlement`).

- **A page that acts on later runs takes a proposal from every run**
  (issue #431, ADR-121 addendum). An AI rule page, a template and an agent
  profile's rule page are changed by a run of the built-in AI only through a
  changeset, in the direct mode too: the loop refuses the write with
  `guides_runs` and names `exo_changeset_propose`, and `TokenScopeGuard`
  refuses a direct run's token with `run_guides_runs`. Applying stays a
  person's at the browser, as above, and the write it replays is the
  person's own.
- **A write no proposal carries is approved as a call, not proposed**
  (issue #427, ADR-141). After foreign text in a person's own chat, or on a
  work item whose requester the run acts for (issue #441), the five
  page writes a changeset knows (`AUTONOMOUS_WRITE_TOOLS`,
  `AUTONOMOUS_CREATE_TOOLS`) keep the proposal, which shows the diff, and
  never get the other way. Every other writing tool (an external tool, a
  row, a comment) can be laid before the person as that one frozen call with
  `exo_chat_call_approval`; the person runs it with "Ausführen". That is
  not a changeset: nothing is previewed, the values are shown as they would
  be sent, and the call runs once through a fresh loop under every other
  check. `docs/attention.md` has the approval's side.

## Adding a kind of change

A member of `proposeChangeSchema` and `ChangesetChangeKind` (contract and
Prisma enum), a branch in `ChangesetProposalService.prepare` that previews it
through the service that will write it, a branch in
`ChangesetApplyService.write` that replays it, its stale codes, the words in
`changesets.labels.kind`, and a line in `CHANGE_HELP` in the tool file.

## Scoped autonomy (issue #208, ADR-118)

A work item with granted pages runs in the proposing mode everywhere except
on those pages, whose text its runs may change directly, also after foreign
text. A granted subtree (issue #397, ADR-121) adds the text of every page
under its root and new ordinary pages there; moving a page in or out stays a
proposal. Every other change of such a run is a changeset as described above;
see `docs/work-items.md`.

After foreign text a granted write passes the second reviewer first
(`ai.autonomyReview`, ADR-121). When the reviewer is not sure, does not answer
or the workspace says `propose`, the worker files the write as a changeset of
the matching kind on the run's work item and submits it with `review: false`:
the approval card asks the person, the run carries on, and the `tool_call`
event names the proposal in `review.changesetId`.
