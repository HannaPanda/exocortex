# ADR-103: A chat's question waits in that chat

- Status: accepted
- Date: 2026-11-28
- Amends: ADR-068 ("`blocking` is true only for a question on a work item"),
  ADR-067 ("with options, answering means choosing one")
- Relates to: ADR-060 and ADR-089 (which tools a run is offered), ADR-092
  (chats on shared pages), issue #275

## Context

Stefan asked for what other assistants do: the model asks a question back
and offers the answers as a choice to click, a small poll in the chat.

Most of it existed. An attention item carries options (ADR-067), a human
checkpoint pauses the run that asked and the answer carries it on in the
same conversation (ADR-068), and the chat already showed the open
checkpoints of its runs under the transcript. All of that only worked on a
work item. In an ordinary chat the question was raised without `blocking`,
the run went on talking past it, the card landed in the inbox of everybody
who manages work, and answering it carried nothing on. The tool that asks
(`exo_attention_request`) was in the `attention` domain, which the router
offers when the person's words are about the inbox, never because the model
itself needs to ask. And an item with options could only be answered by
choosing one, so "none of these" had no way in.

## Decision

1. **A run of a chat asks the person chatting.** A request without a work
   item from a run whose service token names a conversation (and that is no
   eval replay) is that chat's question: the recipient defaults to the run's
   creator, it needs no right to manage work, and `blocking` defaults to true
   as on a work item. The tool result says `pausesRun`, so the loop ends the
   run after the turn, exactly as ADR-068 does.
2. **The answer is the person's next message.** When the last open question
   of that run is answered, `ChatQuestionAnswersService` posts the answers
   into the conversation through the ordinary `postMessage`: a muted system
   line naming the questions (so the transcript keeps them once the card is
   gone) and the answer itself, the chosen option's words and the free text,
   as the person's message. That starts the next run. A post that cannot
   happen is recorded as `resumeError` on the items, a post that did as
   `resumedRunId`; neither happens twice.
3. **Writing on overtakes the question.** A message the person types into
   the chat while one of its questions is open settles those questions as
   obsolete with `chat_moved_on`. The model reads that message after its
   question anyway, and a card left open under a conversation that moved on
   could later post an answer to a question nobody is asking any more.
4. **A free answer beside the options.** An item an agent raised that takes
   a note may be answered with the note alone. A system item's options are
   effects on its work item, so one of them is still always chosen.
5. **A compact tool, always offered.** `exo_chat_ask` (domain `core`, `ai`
   surface only) asks through the same route with nothing but the question,
   up to six answer words and an optional context; it numbers the option ids
   itself. It is in `core` because the run decides by itself that it has to
   ask, which no router reading the person's words can foresee, and its
   schema is small because `core` travels with every turn. No routing
   question changes and no model call is added. MCP asks the same thing
   through `exo_attention_request`.

In the chat the question is drawn as a column of choices with a free answer
one click further (`ChatQuestion`), not as an inbox card; the panel follows
the run the answer started as if the message had been typed there.

## Consequences

- A chat whose run asked stops there until the person answers or writes on.
  An answer within the second before the paused run is marked finished can
  still meet `ai_conversation_locked`, as on a work item; it is recorded,
  and the card's answer stays on record.
- The questions stay in "Wartet auf dich" too, addressed to the person
  chatting, and can be answered there; the answer goes into the chat the
  same way.
- Answer words are posted verbatim, so an option label is part of the
  conversation. An answer is never parsed as a slash command.

## Addendum 2026-12-18: writing on lets go of an approval (issue #211)

Decision 3 settles questions, not approvals. An approval a chat waits on
(`isApprovalAttention`: the kinds `approval` and `budget`, an item naming an
`action`, one bound to pages or a changeset) is only let go of when the
person types on (`blocking` false), like a proposal under ADR-119, and stays
open for the person to answer on its card; a run cannot answer it
(`attention_human_only`, ADR-068 addendum). The chat card says so in its
hint.
