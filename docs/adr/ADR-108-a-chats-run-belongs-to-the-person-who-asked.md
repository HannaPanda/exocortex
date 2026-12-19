# ADR-108: A chat's run belongs to the person who asked

- Status: accepted
- Date: 2026-12-05
- Relates to: ADR-025 (one API for the browser, the built-in AI and MCP),
  ADR-066 (work items), ADR-074 (evals), ADR-087 (reasoning goes to the
  person who asked), ADR-092 (a shared page is context for the reader's own
  chat), ADR-094 (a run is taken back block by block), ADR-099 (AI columns),
  issue #220, issue #357

## Context

A conversation with the built-in AI is its owner's alone
(`loadOwnedConversation`): nobody else in the workspace, an admin included,
lists it or reads it. A run is the unit the conversation's answers are made
in, and it is reachable on its own by its id: its status and answer, its
inspection (ADR-073), its changes (ADR-094), cancelling it, and turning its
prompt into an eval case. Those routes asked for membership of the run's
workspace. The live events with the answer's text went to the whole
workspace room, while the reasoning alone was addressed to the requester
(ADR-087). The decision (2026-12-05) is that a run started from a chat
belongs to the person who asked.

Not every run is a chat's. A work item's run serves an item every member
reads, with its result and checkpoints; an eval attempt's run is the
workspace's measurement; a column fill is a batch over a shared database.
Those are shared on purpose and stay so.

## Decision

**One predicate says whose a run is.** `aiRunIsRequesterOnly`
(`packages/contracts/src/ai.ts`) is true unless the run carries a work item,
an eval attempt or is a column fill (`kind: FILL`). So a chat turn, a run
from the old panel without a conversation, a picture and a suggestion are
the requester's; a workflow's agent node is a work item and therefore
shared.

**Every route that takes a run id asks one gate.** `requireRunReader`
(`apps/api/src/ai/run-access.ts`) answers `not_found` for a requester-only
run to anybody but its requester, before membership is asked, so a member,
an admin, a guest and a stranger all get the answer a run that does not
exist gets. The requester still needs their membership; a shared run keeps
asking for membership alone. Reading, inspecting, the changes, the undo,
cancelling and `eval-case` all go through it. MCP tools and the built-in AI
reach these routes with the caller's own credential (ADR-014), so they hold
the same rule without a line of their own.

**The answer's text travels to the requester.** The worker writes
`recipientUserId` (`aiRunRecipient`) on `ai.run.progress`,
`ai.run.completed` and `ai.run.failed`. When it is set, the gateway hands
the whole event to that person's sockets and the rest of the room a copy
that keeps the run id, the status and the error code and drops the delta,
the answer, the usage, the reason and the diagnosis
(`apps/api/src/realtime/run-event-privacy.ts`). Events the worker sends
without any of the run's text (a reaped or abandoned run's fixed reason)
carry `null` and go to the room unchanged.

**A signal without content stays with the room.** The "AI works here" hint
on a page (ADR-094) needs to hear that a run is alive and when it ended, and
it reads nothing but the run id; the knowledge map (ADR-084) and the hint
follow pages through `ai.run.tool_call`, which names a tool and a page and
no text, and `ai.run.phase`, which names a phase. Those keep going to the
room, because the person beside the page is the one who needs to know that
something is writing there.

## Consequences

- An admin cannot read or cancel somebody else's chat run. A runaway run is
  still bounded by its budgets, the reaper and the switch that turns AI off.
- A shared page's chat (ADR-092) is the reader's run in the reader's own
  workspace, so it is already theirs; nothing changes there.
- The audit from issue #220 pins the answer for every caller on the run
  routes, and pins that a shared run still answers its members.
- Who started a run is visible to the room only as the fact that a run
  exists; the copy without content carries `recipientUserId: null`.

## Alternatives considered

- **Look the run up in the gateway.** It needs no field on the event, but
  it puts a query in front of every delta and an ordering problem between
  them; the worker already holds the row.
- **Send nothing about a private run to the room.** The page's hint would
  then not know when a foreign run ended and would linger until its timeout.
- **Make every run requester-only.** It would close work items, evals and
  column fills, which are read together by design.

## Addendum (2026-12-17, issue #181): the conversation answers the same way

A conversation is as personal as its runs, and it now answers like them.
`loadOwnedConversation` (`apps/api/src/ai/conversation-mapping.ts`), the one
gate in front of every route that takes a conversation id, answers
`not_found` to anybody but the person who started it, before membership is
asked. Until now it asked membership first and then answered `forbidden`,
which told a caller that the id was real. The creator still needs their
membership. The lab's `tenant.spec.ts` holds the answer for a member, an
admin and a stranger.

## Addendum (2026-12-19, issue #420): what a chat's run asks is the chat's

An attention item a requester-only run raised about no work item belongs to
that run's chat, so it follows the same rule. `AttentionService` asks one
predicate, `privateTo` (`apps/api/src/attention/attention-privacy.ts`), in
every place it reads or answers an item:

- Anybody but the person chatting and the person the item was put to is
  answered `not_found`, whatever their role, on reading, answering and
  withdrawing; the list leaves such items out by the same rule as a filter.
- Answering is the recipient's alone; no admin answers in their place. An
  answer that carries the chat on (a blocking item) is posted as the person
  chatting, so it is accepted only from them, and `AttentionCarryOnService`
  posts into a chat only an answer the person chatting gave.
- A chat run's question put to somebody else is not a chat question: it
  does not hold the chat, and its answer carries nothing on. Open ones raised
  before this rule stop holding the chat in a data migration.
- The same holds for a proposal such a run hands in (ADR-119 addendum).
- Naming a run (`runId`) or a chat (`conversationId`) in the list is reading
  it: `requireRunReader` and the conversation's owner decide, with the same
  `not_found` as for an id that does not exist.
- A credential confined to pages is refused the list, as it already was
  every single item.
