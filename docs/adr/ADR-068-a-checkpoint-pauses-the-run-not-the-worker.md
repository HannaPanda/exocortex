# ADR-068: a checkpoint pauses the run, not the worker, and the answer carries it on

- Status: accepted
- Date: 2026-09-26
- Relates to: ADR-066 (work items), ADR-067 (attention items), ADR-022 (agent
  sessions), ADR-016 and issue #120 (page revisions), issue #140, issue #141,
  issue #142

## Context

With ADR-067 an agent could ask a person something about a piece of work and
the work moved to `waiting_for_human`. What happened next was left open: the
answer went into the history and the work back into the queue, and somebody
had to start the next attempt by hand, in a new conversation that knew nothing
of the first. A run that asked also went on running after it asked, so a write
it had planned behind a request for approval could happen before the approval
did. Issue #140 asks for human checkpoints as a protocol: the work pauses
without a process staying open, the answer is tied to exactly that checkpoint,
and the workflow continues with it. An approval has to say what it approves,
and an old approval must never apply to a state that has since changed.

## Decision

**A checkpoint is an attention item, not a second table.** It gains five
columns: `blocking` (the work waits on it), `context`, `action` (what an
approval approves, required for one), `workState` (the asker's account of
where the work stands, handed back verbatim) and `subject` (what an approval
is bound to). Everything else a checkpoint needs (who asked, the options, the
answer, who gave it, when) the row already records once raised and once
settled, which is the audit trail. A new table would have been a second
inbox to keep in step with the first.

**Only work waits.** A question about no work item, and a conflict, are never
blocking. A blocking question moves its work item to `waiting_for_human`
(ADR-067, unchanged); a non-blocking one is recorded and stays open when the
waiting state ends, because it never held anything up. A `review` may be asked
for, but only on a work item, and asking is moving the item into `review`: the
state raises its one review item and the request's context rides on it.

**The run that asked is read from a signed claim, never from a request.** The
worker signs the run's id into every service token its tool loop mints
(`ServiceTokenClaims.runId`); `SessionGuard` puts it into the request context
and clears it for every other credential; `WorkItemActor.runId` carries it
into every item raised in that request, a system item included. A run id a
caller could choose is a conversation a caller could choose to resume in.

**Pausing ends the run.** A tool result may say `pausesRun`; the built-in loop
then ends the run after that turn, as completed, and answers any further call
of the same turn with "not executed" rather than running it, because a write
queued behind a request for approval is exactly the write the approval is
about. Nothing stays open; an answer days later needs no process that waited
for it.

**The answer resumes in the paused conversation.** When the last blocking
answer on work the assistant holds arrives, `WorkItemResumeService` posts it
into the paused run's own conversation as the next user message, as the
conversation's owner, with the work item attached through the internal
parameter of ADR-066. The message names every answer since the pause with who
gave it, the working state, and the rules for reporting back; the model reads
it with its whole transcript still in context. The work moves from `queued` to
`working`, the history says `run_resumed`, and each answered item records the
new run as `resumedRunId`. Work a person or an external agent holds is not
resumed: they pick it up themselves and read the answer where they always did.
A returned review resumes the same way, because a person sending work back is
an answer too; a failed run's retry does not, because it starts a run of its
own.

**A resume that cannot happen never loses the answer.** The answer is
committed before the resume is tried. A spent budget, a conversation that is
gone or busy is written as `resume_failed` with its code and as `resumeError`
on the answered item, and the work stays in the queue for somebody to start.
This is also why the status is still not derived from a run (ADR-066): the
resume makes the same one move a started run makes and no other.

**An approval is bound to page revisions.** `subjectPages` names pages; each is
recorded at `DocumentContent.yjsUpdatedAt`, the one revision a write compares
`expectedYjsUpdatedAt` against (issue #120). A revision the asker sent that is
already stale is refused (`attention_subject_changed`). Answering compares
again: an answer given after a page moved settles the approval as obsolete
with `subject_changed` instead of approving a state nobody saw, and the run
hears that it approved nothing. A resumed run is handed the revisions to send
as `expectedYjsUpdatedAt`, so a change after the answer is refused by the write
itself rather than by a promise. What is compared is the content alone; a
rename or a move does not change what an approval to write a page was about.

## Consequences

- `exo_attention_request` takes `blocking`, `context`, `action`, `workState`
  and `subjectPages`, and `review` on a work item; `exo_attention_list` takes
  `conversationId`. No new tool: the capability is the old one done properly.
- The card in the inbox, on the work item and now under a chat's transcript
  shows the action, the pages with a warning once one moved, and folds away the
  context and the working state. A settled card says whether the work went on.
- An external agent's checkpoint is not resumed by eXocortex: it has no run
  here and no conversation to post into. It reads the answer with
  `exo_attention_get` or `raised_by_me`, as before.
- A person who answers within a second of the pause can find the conversation
  still busy with the paused run's last write; that is recorded as
  `resume_failed` (`ai_conversation_locked`) and the work waits in the queue.
- Notifying the recipient by push or mail is still a separate decision
  (ADR-052); the decision itself stays in eXocortex.
- A changeset is the second member of the subject union since #141 (ADR-070),
  bound by the hash of its changes the way a page is bound by its revision;
  deciding its last change is an answer that carries the paused run on.
  Provider-independent resume from explicit checkpoints came with #142
  (ADR-069) and builds on `workState`.

## Addendum 2026-12-18: an approval is answered by a person only (issue #211)

The resolve route let anybody who may answer an item answer an approval:
the recipient, or a member who manages work, however the request arrived.
That made one class of checkpoint a formality: an approval could be given in
the person's name by a run of the built-in AI or by an agent, for instance
after the person typed "yes" in a chat. ADR-078 already closed this for a
workflow's approval; it now holds for every approval.

**What an approval is.** `isApprovalAttention` in the contracts decides it
once for the API, the worker and the browser: the kinds `approval` and
`budget` (consent to spend beyond the work's budget), any item that names
the `action` it would release, any item bound to a subject (pages or a
changeset, which only an approval and the review of a proposal carry), and a
workflow's approval node. The model does not say on its own whether a
`decision` that names an action is consent, so such an item counts as an
approval; in doubt the line falls on the cautious side. Everything else stays
a question: a decision between options, an answer in words, a chat's own
question (ADR-103), a review without a proposal, a blocked item, a failed
run. A run or an agent answers those as before.

**Who.** `AttentionService.resolve` refuses an approval to a request that
arrived as the built-in AI (a service token, `WorkItemActor.kind`
`assistant`) or as an agent (a named agent session, `agent`) with
`attention_human_only`, before any other check and before anything is
written. A person's own token without an agent session is a person, as in
ADR-078: it is what a script the person wrote looks like, and refusing it
would refuse the person's own tools while an agent that wanted through would
simply announce no session. The tools say so (`exo_attention_resolve`), and
the browser is the place to answer.

**A typed message is not consent.** A message the person types in a chat
while one of its approvals is open no longer settles that approval as
`chat_moved_on`; it lets go of it (`blocking` false, event `released`) the
way ADR-119 lets go of a proposal. The approval stays open in "Wartet auf
dich" and on the chat's card, and answering it later posts nothing into the
chat.

A work item moved out of `waiting_for_human` by a status change still
settles its open blocking questions with the new status (ADR-067); that
records no option and resumes no run.

**Moving on is not consent either (2026-12-19, Johanna's decision).** Until
this date an approval among those questions was settled `resolved` like the
rest, which reads like an approval that was given. Now `syncWorkItemTransition`
settles every open approval (by `isApprovalAttention`) as `obsolete` with the
reason `approval_not_given` whenever the work leaves `waiting_for_human`,
whoever moved it: a run with `exo_work_item_update`, an agent, a person
changing the status by hand. Ordinary questions are resolved as before, and
the approval a person answers on its own card (`resolving`) stays
`resolved`, because that answer is the person's decision. Cancelling is
unchanged: everything ends `obsolete` with `work_item_cancelled`.

## Addendum (2026-12-20, issue #425): an approval takes the person's presence

The addendum of issue #211 counted a person's own token without an agent
session as the person, because a script the person wrote looks like that.
An agent holding the same token looks like that too, and announcing a
session is its own choice, so the line held only for agents that chose to
be seen. It now rests on what the request proves instead of what it says:
`AttentionService.resolve` takes how the answer arrived (`AnswerPath` in
`apps/api/src/work-items/work-item-actor.ts`), and an approval
(`isApprovalAttention`) is answered only with a `human` actor and the path
`browser` (a cookie session, which only our own pages can make a write with)
or `approval_button` (a one-time messenger button, ADR-137). The controller
derives `browser` or `credential` from the credential; only
`ChannelApprovalsService` names `approval_button`, after its own checks.
Everything else gets `attention_human_only` before anything is written.

Questions are unchanged: a run, an agent and a token answer them as before.
Deciding a proposal follows the same line (ADR-070 addendum), and so do a
workflow's approvals (ADR-078). A person's script that used to answer
approvals asks the person at the browser instead.

## Addendum (2026-12-21, issue #438): the person's app, signed

A third path joins `browser` and `approval_button`: `app_signature`, the
person's own signed-in app after they unlocked the phone for this one
decision and its attested key signed a one-time challenge (ADR-140). Only
`AppDecisionsService` names it, after it claimed the challenge and checked
the device, the switch, the key, the signature and the revisions of every
page the challenge bound. The binding to page revisions above holds twice
over: the challenge refuses a page that moved since it was issued
(`app_decision_revision_changed`), and `resolve` still settles an approval
whose pages moved since it was asked as `subject_changed`. The app's token
by itself is a `credential` and decides no approval.

## Addendum (2026-12-21, issue #427): an approval bound to a call

A third member joins the subject union: `call`, a refused call frozen by the
loop, bound by the SHA-256 of its tool and canonical arguments and by a
lifetime of a day (ADR-141). It is answered like every approval, by a
person on `browser`, `approval_button` or `app_signature`. An answer after
the lifetime, or once its chat is deleted, settles it `obsolete` (`expired`,
`conversation_deleted`) instead of approving anything. "Ausführen" marks the
call `pending` in the statement that settles the item, the worker runs it
once, and the chat is carried on with the outcome.
