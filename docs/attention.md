# What waits on a person (attention items)

Issue #139, ADR-067. An attention item is one open need for somebody's
action: a decision, an approval, a result to review, a blocked work item, a
failed run, a question from an agent. The inbox is `/wartet` ("Wartet auf
dich"), one list across every workspace.

## Where things are

| Piece         | Location                                                                                                                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Table         | `attention_item` (`schema.prisma`), partial unique index over open `dedupeKey` in the migration                                                                                                                                                                                                   |
| Wire contract | `packages/contracts/src/attention.ts`                                                                                                                                                                                                                                                             |
| Raising       | `packages/database/src/attention.ts` (shared by API and worker: dedupe keys, `raiseAttentionItems`)                                                                                                                                                                                               |
| State sync    | `apps/api/src/attention/attention-sync.ts`, `apps/api/src/work-items/work-item-attention.ts`                                                                                                                                                                                                      |
| Checkpoints   | `attention-subject.ts` (approval binding), `work-item-resume.service.ts` and `work-item-resume-prompt.ts`                                                                                                                                                                                         |
| Carrying on   | `attention-carry-on.service.ts`: after any settlement, the resume (ADR-068) or the chat post (ADR-103)                                                                                                                                                                                            |
| Chat question | `chat-question-answers.service.ts`, `chat-question-answer.ts`, `supersedeChatQuestions` in `attention-sync`                                                                                                                                                                                       |
| Who may see   | `attention-privacy.ts`: a chat's item is the chat's (issue #420, ADR-108 addendum)                                                                                                                                                                                                                |
| Refused calls | worker `call-approvals.ts` (freeze, raise in a chat), `processors/approved-call.ts` (run, announce the end); API `call-approvals.service.ts` (hand over, carry on after the end, sweep), `call-approval-requests.service.ts` (raise on a work item); database `call-approvals.ts` (the one draft) |
| REST          | `apps/api/src/attention/` (controller, service), questions in `work-item-questions.service.ts`                                                                                                                                                                                                    |
| Failed runs   | maintenance task `raise-run-failure-attention` (`apps/worker/src/processors/maintenance-tasks/attention.ts`)                                                                                                                                                                                      |
| Tools         | `packages/mcp-tools/src/tools/attention.ts`, domain `attention`; `exo_chat_ask` in `chat-questions.ts`                                                                                                                                                                                            |
| Browser       | `apps/web/src/components/attention/`, route `/wartet`, top bar button, work item detail, chat, run inspector                                                                                                                                                                                      |
| Words         | `packages/i18n/src/messages/de/attention.json`, feature entry `wartet-auf-dich`                                                                                                                                                                                                                   |

## Routes

| Route                                | What                                                                                                                                                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/attention`                 | list across the caller's workspaces; `scope` (`for_me`, `raised_by_me`, `all`), `status` (`open`, `settled`, `all`), `workspaceId`, `workItemId`, `conversationId`, `runId`, `kind`, `limit`; with `openCounts` per kind                                        |
| `GET /api/attention/:id`             | one item with its resolution                                                                                                                                                                                                                                    |
| `POST /api/workspaces/:id/attention` | ask: `decision`, `approval`, `review`, `budget`, `conflict`, `information`; `blocking`, `context`, `action`, `workState`, `subjectPages`; `key` makes it idempotent                                                                                             |
| `POST /api/attention/:id/resolve`    | answer: `optionId` and/or `note`; a system option changes its work item; an approval from an agent, a bearer token or a run is refused (`attention_human_only`, issue #425); an approval of an undecided changeset is refused (`attention_changeset_undecided`) |
| `POST /api/attention/:id/withdraw`   | the asker takes a request back; system items cannot be withdrawn                                                                                                                                                                                                |

## Lifecycle

| Trigger                                                           | Effect                                                                                                     |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| work item enters `review`, `blocked`, `waiting_for_human`         | one system item (`review`, `blocked`, `information`), unless a question is open                            |
| work item leaves that state                                       | the item is `resolved` with the new status                                                                 |
| ... leaving `waiting_for_human` with an approval open             | the approval is `obsolete` (`approval_not_given`), questions `resolved`                                    |
| work item becomes `done`, `failed`                                | everything open on it is `resolved`                                                                        |
| work item becomes `cancelled` or is deleted                       | everything open on it is `obsolete`                                                                        |
| latest run behind open work fails                                 | one `run_failed` item within a minute (the sweep)                                                          |
| a new run starts                                                  | open `run_failed` items are `resolved` with that run                                                       |
| blocking question asked on a work item                            | the work moves to `waiting_for_human`, the asking run ends after its turn                                  |
| last blocking question answered or withdrawn                      | the work moves to `queued`                                                                                 |
| ... and the assistant holds the work and a run asked              | the answers are posted into that run's conversation, the work moves to working                             |
| review asked for on a work item                                   | the work moves to `review`; the review item carries the context and the run                                |
| approval answered after a subject page moved                      | the item is `obsolete` (`subject_changed`), and the run is told so                                         |
| changeset handed in (issue #141)                                  | on a work item a review (the work moves to `review`), otherwise an approval                                |
| last change of that changeset decided                             | the item is `resolved` with the decision; a review sends the work to `working`                             |
| a chat run asks about no work item (issue #275, ADR-103)          | blocking, addressed to the person chatting; the run ends after its turn                                    |
| ... its last question answered                                    | the answers are posted into the chat as the person's message, the next run                                 |
| ... the person types in that chat instead                         | the open questions are `obsolete` (`chat_moved_on`), approvals only `released`                             |
| a chat run hands a proposal in (issue #400)                       | its approval is blocking, addressed to the person chatting; the run ends                                   |
| ... its last change decided, nothing else of the run open         | the decision is posted into the chat as the person's message, the next run                                 |
| ... the person types in that chat instead                         | the approval stays open, `blocking` false (`released`); deciding posts nothing                             |
| a chat run lays a refused call before the person (#427)           | an approval bound to the call, blocking, addressed to the person chatting                                  |
| ... answered "Ausführen"                                          | `callOutcome: pending` in the same statement, the worker runs it once, the chat goes on once it ended      |
| ... answered "Nicht ausführen"                                    | nothing runs, the chat goes on with the decision                                                           |
| ... unanswered after a day, or its chat deleted                   | `obsolete` (`expired`, `conversation_deleted`), on answering or by the sweep                               |
| a work item's run lays a refused call before the requester (#441) | the same approval on the work item, addressed to the requester; the work moves to `waiting_for_human`      |
| ... answered "Ausführen" or "Nicht ausführen"                     | the work moves to `queued`; once the call ended, the run's conversation gets the outcome, the work goes on |
| ... unanswered after a day                                        | stays open; answering it settles it `obsolete` (`expired`) and the run is told                             |
| workflow approval node runs (issue #163)                          | one system item, `approve`/`reject`, no work item, `workflowExecutionId` set                               |
| ... answered by a person                                          | `resolved`; the workflow wake queues the node's `resume`                                                   |
| ... its workflow run ends first                                   | the item is `obsolete` (`workflow_ended`)                                                                  |

## Rules worth knowing before changing anything

- **Only needs for action.** Something that merely happened belongs to the
  history, the activity or the notifications. A new kind has to name the
  action somebody takes, or it does not belong here.
- **An item never reopens.** A state entered again raises a new item; the
  settled one stays as the record.
- **Everything happens in the transaction of the change.** Raise and settle
  from the functions that take `tx`; never from an event handler afterwards.
- **A chat's question is that chat's** (issue #275, ADR-103). Only a run
  whose token names a conversation (not an eval replay) asks one; the answer
  goes into the chat through `ConversationsService.postMessage` with
  `answer.prelude`, never as a command, and `postMessage` settles the open
  ones when the person types instead. An agent's item with options also
  takes a note alone as a free answer; a system item never does. Once the
  answer is posted, `attention.changed` goes out a second time, because the
  first one left before the next run existed: every open view of the chat
  (another tab, the phone) reads its transcript again on it, and the panel
  follows the conversation's newest run while it is in flight, whoever
  started it (`runToFollow` in `apps/web/src/components/ai/panel-view.ts`,
  issue #345).
- **A chat's item is the chat's own** (issue #420, ADR-108 addendum). An
  item a requester-only run raised about no work item (`privateTo` in
  `attention-privacy.ts`) is read by the person chatting and the person it
  was put to, and by nobody else, whatever their role: everybody else gets
  `not_found`, and the list leaves it out by the same rule. It is answered
  by its recipient alone; a blocking one, whose answer is posted as the
  person chatting, only by them, and `AttentionCarryOnService` posts into a
  chat only an answer that person gave. A chat run's question put to
  somebody else does not hold the chat; one raised before that rule stopped
  holding it in migration `20270109010000_chat_questions_to_others_stop_waiting`.
  Somebody who may read such an item but not answer it is told `forbidden`. `runId` and `conversationId` in the
  list are checked like reading the run or the chat, and a credential
  confined to pages is refused the list, as it is every item.
- **System options have effects, agent options do not.** The effect table is
  `SYSTEM_EFFECTS` in `attention.service.ts`; a new system option needs an
  entry there, a word in `attention.option`, and a line in `OPTION_HELP` in the
  tool file.
- **A checkpoint is this row, not another table** (issue #140, ADR-068).
  `blocking` is true only for a question on a work item; a conflict and a
  question about no work never block. The run that asked comes from the
  signed `runId` claim of the worker's service token via `WorkItemActor.runId`,
  never from a body. The resume runs after the answer is committed and records
  a failure (`resume_failed`, `resumeError`) instead of throwing; the answer is
  never lost to it. A new way to settle an item that a run could be waiting on
  has to call `WorkItemResumeService.afterAnswer` afterwards.
- **An approval's subject** is compared on every answer, content revision
  only. There are two kinds: pages at a revision, and a changeset by the hash
  of its changes (issue #141, ADR-070, `subjectChangesetsFor` shows it to the
  reader). A further kind is a member of `attentionSubjectSchema`, a
  comparison in `attention-subject.ts`, and a line in the resume prompt saying
  what the run has to send back with its write.
- **A changeset settles its own item** (issue #398, ADR-119). Handing one in
  raises the review or approval (`ChangesetReviewService.raise`); deciding its
  last change settles it with the decision in words and, for a review, sends
  the work back to `working`, which carries the paused run on. Answering the
  item without deciding is refused (`attention_changeset_undecided`), so the
  card offers the decision itself: "Übernehmen" and "Ablehnen" call the
  changeset's apply and reject routes, "Ansehen" opens the diffs in the card
  (`attention-changeset.tsx`). The item's `changeset` summary counts
  `applied`, `rejected`, `stale` and `outdated` (pending, page moved) by the
  review page's own `isApplicable`.
- **Carrying on is one path.** Whoever settles an item a run may wait on
  calls `AttentionCarryOnService.afterSettled` afterwards: an answer in the
  inbox and a decided changeset alike.
- **A chat waits for its proposal like for its question** (issue #400,
  ADR-119). `ChangesetReviewService.waitingChat` makes the approval of a
  chat run's proposal blocking and addresses it to the person chatting;
  `ChatQuestionAnswersService` treats it as one more item of the run and,
  for a changeset subject, posts the counts in the system line and the
  decision in the person's language (`attention.chatDecision`) plus their
  notes as the message, never `decisionNote`. `supersedeChatQuestions`
  settles questions but only releases proposals (`blocking` false, event
  action `released`), because a proposal stays worth deciding.
- **Who sees it** is `scopeFilter`: addressed to the reader, or unaddressed in
  a workspace where they may manage work. A GUEST never sees unaddressed items.
- **An approval is answered by a person only** (issue #211, ADR-068
  addendum). `isApprovalAttention` (contracts; `isApprovalRow` in
  `attention-sync.ts` for a row) is the one line between an approval and a
  question: the kinds `approval` and `budget`, an item naming an `action`,
  one bound to a subject (pages or a changeset), and a workflow's approval.
  `assertMayAnswer` refuses such an item to a request that arrived as the
  built-in AI or as an agent with a session (`WorkItemActor.kind`), and since
  issue #425 to every bearer token, with `attention_human_only`, before
  anything else: `resolve` takes how the answer arrived (`AnswerPath` in
  `work-item-actor.ts`), and only `browser` (a cookie session),
  `approval_button` (ADR-137) and `app_signature` (the person's app, signing
  a one-time challenge with its attested key after an unlock, ADR-140) give
  an approval. A person's own token without
  an agent session no longer counts, because an agent holding it would simply
  announce no session. Questions stay answerable
  by a run in the person's name. A typed chat message lets go of an approval
  (`supersedeChatQuestions` puts it in `released`), never settles it, and the
  chat card's hint says so (`attention.chatQuestion.hintApproval`). The
  Telegram notice uses the same predicate and stays a link (ADR-134), unless
  the person switched approval buttons on at the browser (ADR-137).
- **A button in Telegram is the person's click** (issue #211, ADR-137). With
  `channel_binding.approvalButtons` on, the notice about an open approval
  that offers one to six options and needs no words carries one button per
  option (`channelApprovalButtonOptions` in the contracts); a changeset's
  approval never does (ADR-119), it needs its preview. A press is redeemed by
  `ChannelApprovalsService`: the button row is claimed by deleting it, the
  link, sender, chat, lock, switch and expiry are read again, and the item is
  answered by `AttentionService.resolve` with a `human` actor and the path
  `approval_button`, named there and nowhere else (issue #425), so
  `assertMayAnswer`, `validateAnswer` and the revision
  check (`subjectMoved`) decide exactly as in the browser. The route takes a
  `channel-approval` service token only, so a run and an agent still reach
  approvals through `exo_attention_resolve` alone and get
  `attention_human_only`. A new kind of item that should get buttons changes
  `channelApprovalButtonOptions`, nothing else.
- **A decision signed in the app is the person's click** (issue #438,
  ADR-140). `AppDecisionsService` issues a challenge bound to the item, the
  option, the note's hash and every subject page at its revision, claims it
  by deleting it when the signature comes, checks device, switch, key,
  signature and revisions, and answers through `AttentionService.resolve` with
  a `human` actor and the path `app_signature`, named there and nowhere else.
  Everything `resolve` checks holds unchanged; a question is answered the
  same way, an option or words. The app token by itself reaches no answer.
- **An approval of a refused call** (issue #427, ADR-141). When the
  foreign-text lock refuses a write in a person's own chat that no proposal
  carries, or an external tool is set to ask every time (ADR-145), the worker's loop freezes the call (tool, canonical arguments)
  and `exo_chat_call_approval` raises an approval with the subject `call`:
  the SHA-256 over tool and arguments, the call's number, `expiresAt` a day
  on, and an external tool's server and fingerprint. The item answers
  `call` with every value as text; the card warns that foreign text may have
  shaped the values. Options `execute` and `skip`, no words, so Telegram
  buttons apply (`channelApprovalButtonOptions` takes subject kind `call`),
  but only under a notice that carries every value whole
  (`channels/call-notice.ts`); values that do not fit take no buttons. The
  app decides one once it has shown it: it names `call.hash`, and an app that
  names none is sent to the browser (`app_decision_call_in_browser`, in
  `AppDecisionsService`).
  `resolve` settles an expired one or one whose chat is gone as obsolete;
  "Ausführen" writes `callOutcome: pending` in the settling statement, and
  `CallApprovalsService.run` waits on the `approved-call` queue, which
  claims it once and records `executed`, `failed`, `refused` (with
  `callCode`) or, if nobody took it in time, `not_started`. The chat is
  carried on by `ChatQuestionAnswersService` with the outcome and the tool's
  fenced answer as a system message with its origin. Like a released
  proposal, an approval of a call the person typed past (`blocking` false)
  stays open and runs on "Ausführen", but posts nothing into the chat: its
  outcome is on the card only, and a run that lays the same call before the
  person again is told so instead of being promised an answer.
- **An approved call carries on when it ends, not when it is answered**
  (issue #441, ADR-141 addendum). The browser's answer still waits up to
  `CALL_APPROVAL_WAIT_MS` (`CallApprovalsService.run`), so its card says what
  happened; a Telegram press and a signed decision of the app do not wait
  (`CallApprovalsService.start`; `resolve` with `via: app_signature`, or with
  `via: approval_button` and the press's `channelUpdateRowId`). A press is
  answered at once ("läuft"), and the worker queues
  `approval_notice` on `channel-inbound` when the call ends, which draws the
  notice again from the item, with the outcome and never the call's answer.
  `ChatQuestionAnswersService` and `WorkItemResumeService` post nothing while
  one of the run's approved calls is `pending` or `running`; the end carries
  the chat or the work on, noticed by whoever comes first: the answer that
  waited, the worker's `attention.changed` with action `call_ended` on the bus
  (`CallApprovalsService` subscribes), or its sweep every minute. The sweep
  also settles a call nobody took within the wait as `not_started` and one
  `running` past `CALL_APPROVAL_LOST_MS` as `lost`; the worker claims nothing
  older than the wait and records only over its own `running`, so a lost call
  stays lost. Carrying on runs under `withCarryOnLock` (one advisory lock per
  run or work item), so the three never post twice. An end after the wait is
  marked `callLate`, and the chat's line says so. A chat held by a run the
  person started meanwhile (`ai_conversation_locked`) keeps the outcome
  unposted, and the sweep brings it in once that run ended. While an approval
  is on its way or its outcome not yet posted, the same call is not laid
  before the person again (`callApprovalOnItsWay`, answer `on_its_way`), so
  one approval never turns into two runs of the call; on a work item the
  unposted outcome counts only while the assistant still holds the open work,
  because otherwise nothing posts it. The sweep also queues
  `approval_notice` for a press whose call it gave up on (`callNotice` on the
  resolution, never shown to a reader).
- **A work item's run lays its call before the requester** (issue #441).
  Only when the requester (a person, or the person the assistant asked for)
  is the person the run acts for, and never in an eval replay
  (`callApprovalTarget` in the worker's `run-tools.ts`). The worker does not
  raise it: it hands the frozen call to `POST /api/ai/runs/:runId/call-approvals`
  with a `call-approval` service token (the run's id signed into it), and
  `CallApprovalRequestsService` raises it through
  `WorkItemQuestionsService.raiseRequest`, so the work waits in
  `waiting_for_human` with a checkpoint and a history line like for any
  question. Only its recipient answers it, whoever else manages the work
  (`assertMayAnswer`), and none is raised for a person whose account is
  disabled. The worker runs the call under the run's policy read
  again (`resolveRunPolicy`: profile, mode, grant), without needing the run's
  conversation; the resumed run is told the outcome and the fenced answer
  (`work-item-answers.ts`), with the answer's origin on the message. The
  maintenance sweep leaves such an item open when its day runs out: settling
  it is the work item's change, made when somebody answers it.
- **A workflow's approval** (issue #163, ADR-078) is raised by the worker, not
  here, and carries `workflowExecutionId`. Only a person answers it, like
  every approval: an agent, a token or the built-in AI gets
  `attention_human_only`. Its options
  `approve`/`reject` have catalogue words (`CATALOGUED_ATTENTION_OPTIONS`) but
  no entry in `SYSTEM_EFFECTS`: they change no work item, the answer hook
  `onWorkflowAnswer` continues the run. The card names the workflow
  (`item.workflow`) instead of who raised it.

## Adding a capability

Same order as everywhere else (`docs/mcp.md`): contract, service and route,
tool in `attention.ts`, the browser, the feature entry's words, the capability
matrix (`node scripts/check-capability-parity.mjs --write`), and a line here.
