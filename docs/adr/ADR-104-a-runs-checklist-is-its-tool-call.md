# ADR-104: A run's checklist is its tool call

- Status: accepted
- Date: 2026-11-28
- Relates to: ADR-060 and ADR-089 (which tools a run is offered), ADR-066
  and ADR-069 (a work item's plan and working states), ADR-073 (the run
  timeline holds facts, never content), ADR-059 (identical answers), issue
  #275

## Context

Stefan asked for what other assistants do on a big task: the model writes
a short plan first and ticks it off while it works, so whoever watches sees
where it stands.

Plans already exist in two places, and neither fits an ordinary chat. A
work item's working state (`WorkItemCheckpoint`, ADR-069) carries a plan
and what is done, but it belongs to delegated work, is written to be read
by the next run rather than by the person watching, and an ordinary chat
has no work item. The run timeline (`ai_run_event`, ADR-073) is written
live, but it records ids, sizes and outcomes and deliberately no text, so
the steps of a plan cannot live there without breaking what makes the
timeline safe to keep and to show to an inspector.

The panel already shows what a run did on the way in one folded section
(issue #273). A plan is not a step on the way; it is the outline of the
answer, so it must not disappear into that section.

## Decision

1. **The call is the record.** `exo_chat_checklist` takes the whole list
   (one to twelve steps of up to 200 characters, each `open`, `doing` or
   `done`) and reaches no route. The worker already stores every assistant
   turn's tool calls verbatim in the conversation; the conversation's read
   (`GET /api/ai/conversations/:id`) reads the newest call of each run whose
   arguments parse and hands it back as `runChecklists`
   (`apps/api/src/ai/run-checklists.ts`). No table, no column, no timeline
   row and no model call is added. The list is gone with the chat, which is
   where its words came from.
2. **Every call sends the whole list.** A tick is the list again with one
   status changed, so there is no partial update to merge and no step
   identity to keep: the newest list is the truth. The answer the tool
   gives repeats the list, so two different lists never look identical to
   the ledger of ADR-059.
3. **Visible with the answer, never folded.** The chat draws the list right
   under the run's folded section and above its text (`RunChecklist`), in
   the panel and in `/chats`. It is ticked live because the panel reloads
   the conversation on every `ai.run.tool_call` event, which the call
   already publishes.
4. **Always offered, `ai` only.** The tool is in `core`: whether a task has
   steps is the run's judgement, which no router reading the person's words
   can foresee, and its schema is small. The description asks for it only
   from three steps on and in the same turn as the next piece of work, so a
   tick does not cost a turn of `ai.maxToolIterations`. An external session
   is no run of ours and keeps its own plan; it reads a run's list through
   `exo_chat_read`, which names it.

## Consequences

- A list that stops halfway stays as it was last written; a run that ends
  without ticking its last step shows it open, which is the truth about
  what the run reported.
- A call whose arguments do not parse is skipped, exactly as the tool
  refused it, so the chat never shows a list the run was told it had not
  written.
- Work items keep their own plan in the working state. A run on a work item
  may still draw a checklist in its chat; the two are not synchronised,
  because one is for the person watching and the other for the next run.
