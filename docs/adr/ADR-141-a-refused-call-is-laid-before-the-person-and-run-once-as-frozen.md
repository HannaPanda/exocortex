# ADR-141: A refused call is laid before the person and run once, as frozen

Status: accepted
Date: 2026-12-21
Issue: #427 (a write locked after foreign text, laid before the person, also with a Telegram button)
Builds on ADR-030 (and its addendum of issue #428), ADR-060, ADR-068, ADR-070,
ADR-073, ADR-086, ADR-103, ADR-107, ADR-108, ADR-119, ADR-121, ADR-137, ADR-140.

## Context

Once a run of the built-in AI has read foreign text, ADR-030 refuses every
call that changes something. For a page there is a way through: the run
proposes the change and the person applies it (ADR-070), with the diff in
front of them. For every other writing tool there was none: an entry on an
external MCP server (the health server, say), a database row, a comment. Since
#428 the refusal says so honestly, and the person's only ways were a new
conversation or doing it by hand.

The lock is right: a paragraph in a document must not be able to make a run
write. What is missing is a way for the person to say "yes, this one" to
exactly the call the run wanted to make, without that word becoming a right
the run, a document or anybody holding a token could use.

## Decision

1. **The loop freezes the refused call, at the refusal.** When
   `decideMutation` refuses a call with `untrusted_context` in a person's own
   chat (no work item, no eval replay), and the call is presentable, the tool
   runner keeps it under its number in the run: the tool's name and the
   arguments as canonical JSON (keys sorted, `canonicalJson`), exactly as the
   model sent them. Presentable means: not one of the five page writes a
   proposal carries (they keep the proposal, which shows the diff), a writing
   tool of the `ai` surface or an external tool approved for `write`, and
   arguments that are one JSON object of at most 16,000 characters. The
   refusal then names a fourth way out, `approve_call`, in
   `MUTATION_WAYS_OUT` and `mutationWaysOut` and nowhere else, together with
   the call's number (`args.call`). Every other refusal (switched off, a
   person's tool, a page that guides runs, the profile, the write mode, the
   web budget) never offers it. The frozen calls live in the run's memory
   and end with it.

2. **The run points at the call by its number, and nothing else.**
   `exo_chat_call_approval` (`ai` only, domain `core`, class `proposal`)
   takes `{ call }`. The loop answers it itself and reaches no route: it
   looks the number up among the calls it froze and raises one attention
   item. A different value is a different call, refused again and frozen
   under its own number; the model cannot reword a value on the way to the
   person. Class `proposal`, because it changes nothing until a person runs
   it: so it stays open after foreign text, and `ai.mutatingToolsEnabled`
   off closes it with every write. A run lays at most three calls open
   (`MAX_OPEN_CALL_APPROVALS_PER_RUN`, counted and raised under an advisory
   lock per run); the same call (same hash) is open once per person and
   workspace (`dedupeKey`), because two open approvals could run it twice.
   The run ends after the turn (`pausesRun`), like a chat's question; when
   the same call already waits in another chat, the run is told so, that
   the decision arrives there, and goes on.

3. **The item is an approval bound to the call.** Kind `approval`, addressed
   to the person chatting and private to them (ADR-108, issue #420),
   blocking like a chat's question (ADR-103), options `execute` and `skip`
   worded by the reader's catalogue, no words. Its subject is a third member
   of `attentionSubjectSchema`, `call`: the tool, the canonical arguments,
   the SHA-256 over both (`callApprovalHash`), the number, `expiresAt`
   (24 hours, `CALL_APPROVAL_LIFETIME_MS`, the lifetime of a Telegram
   button), and for an external tool the server, the tool and the
   fingerprint of its approval at that moment. Nothing writes the subject
   after it was raised.

4. **The person sees the call as text.** The item answers `call`: the tool,
   for an external one the server and the tool, every value as plain text
   (React escapes it, never markup), whether the time ran out. The card
   (`attention-call.tsx`, inside the existing checkpoint section of the inbox
   card and the chat's card) shows a warning that the values arose after
   foreign text, and long values shortened with the whole value one click
   away.

   **A decision is made where the values are seen.** That holds for every
   way to decide. A Telegram notice (ADR-135) names only a title; a button
   under it would decide values the person never saw, and those values are
   exactly what the lock exists for. So, a narrow exception to ADR-135's
   rule that a notice carries no content: while the person has approval
   buttons switched on (ADR-137), the notice of an approval of a call carries
   the tool and every value whole, escaped as text, under the same warning
   (`apps/worker/src/channels/call-notice.ts`); a call whose values do not
   fit whole (500 characters a value, 1,500 together) gets no buttons and is
   decided in the browser. Without buttons the notice stays a title and a
   link. The Android app shows an item's title and not the call, so it
   decides none: `AppDecisionsService` refuses to issue a challenge for one
   and `resolve` refuses the path `app_signature` for one, both with
   `app_decision_call_in_browser`.

5. **Only a person answers it, as for every approval.** `isApprovalAttention`
   counts it (kind and subject), so `AttentionService.resolve` takes it only
   from a `human` actor on the path `browser` or `approval_button` (ADR-137,
   when the person switched the buttons on and the notice shows the values);
   `app_signature` is refused for it until the app shows the call. A
   run, an agent session and every bearer token get `attention_human_only`.
   A message the person types lets it go (`released`, ADR-068 addendum) and
   runs nothing. An answer after `expiresAt`, or once the chat is deleted
   (the run's `conversationId` is null), settles it `obsolete` with
   `expired` or `conversation_deleted` and runs nothing; the
   `expire-call-approvals` sweep does the same every ten minutes for the
   ones nobody answers.

6. **"Ausführen" claims the call in the statement that settles the item.**
   The settlement writes `callOutcome: pending` into the resolution in the
   same conditional update that moves the item from open to resolved, so of
   two answers exactly one settles and claims. The API then hands the item's
   id to the `approved-call` queue and waits up to two minutes
   (`enqueueAndWait`); the API never runs a tool beside its own routes, and
   the client for an external server is the worker's (ADR-086). The worker
   claims `pending` to `running` with one more conditional update, so a
   second job finds nothing, and a wait that runs out takes a call nobody
   claimed back as `not_started`, never to run.

7. **It runs as frozen, as the person, under every check but one.** The
   worker checks the stored text is its own canonical form and hashes to the
   stored hash; that the person who answered is the person the run acts
   for; for an external tool, that it is still approved and for the same
   fingerprint (`tool_revoked`, `tool_changed`). Then it runs the call
   through a fresh tool loop built like the refused run's (`heldRunnerInput`)
   with the settings, the write mode and the external approvals as they are
   now, and the run's id in its service token, so the API holds it to the
   run's rules as well. A fresh loop has read nothing: the foreign-text lock
   is the one check the person's decision replaces. Every other refusal is
   final and is recorded as `refused` with its code. An external tool's
   answer is fenced and marked as always (ADR-030, ADR-086).

8. **What happened goes back into the chat.** The outcome (`executed`,
   `failed`, `refused`, `not_started`, or still `running`) and its code are
   on the item's resolution; the tool's answer, as the loop hands it to a
   model, is kept beside them for the chat and read by nobody else.
   `AttentionCarryOnService` carries the chat on as after any answer
   (ADR-119): a system line says what became of the call, the person's
   message is their decision ("Ausführen." or "Nicht ausführen."), and the
   tool's answer is a system message of its own with its origin
   (`untrustedOrigin`), so every later run reads it as foreign. "Nicht
   ausführen" runs nothing and says so. Logs name the tool, the outcome and
   the code, never values or answers.

## Consequences

- An entry on an external server after foreign text is one click instead
  of a new chat, and the click covers exactly the values on the card.
- A work item's run offers no such approval yet: it has no chat to wait in
  and its approvals go to the requester, who may not be the run's person.
  The run still names the other ways out. A later decision can extend this.
- The Android app does not decide such an approval yet. Once it shows the
  call's values, its signed challenge (ADR-140) can bind them and the
  refusal can go.
- A call that ran into the API's wait (two minutes) is reported in the chat
  as still running, with the instruction not to lay it before the person
  again; its real outcome lands on the item and the card only.
- `docs/attention.md`, `docs/changesets.md` and the ADR-030 and ADR-068
  addenda point here.

## Addendum: nobody waits for the call, and a work item lays one too (issue #441)

Three points stayed open in #427 and are decided here.

1. **A Telegram press does not wait for the call.** The press used to wait
   inside the `channel-inbound` job until the call ended, up to about 140
   seconds, and every other message of the messenger waited behind it. Now
   `AttentionService.resolve` with the path `approval_button` hands the call
   to the `approved-call` queue without waiting (`CallApprovalsService.start`,
   the press's update id in the job as `channelUpdateRowId`), the press is
   answered at once ("läuft"), and the worker that ran the call queues
   `approval_notice` on `channel-inbound` when it ends. That job draws the
   notice again from the item as it is then: what was chosen and what became
   of the call, never its answer (ADR-135). The queue runs one job after the
   other, so the last edit says the newest state. The browser's answer still
   waits up to `CALL_APPROVAL_WAIT_MS`, so its card says what happened.

2. **A run of a work item lays its call before the requester.** The approval
   goes to the work item's requester, and only when the requester is the
   person the run acts for: the call runs in that person's name, so nobody
   decides about somebody else's. A work item an agent asked for, or whose
   runs act for another person, gets no approval, and the run keeps naming
   its other ways out. An eval replay still lays nothing before anybody
   (ADR-074). The approval is the work item's question (ADR-067, ADR-068):
   the worker cannot raise it, because the `waiting_for_human` state, its
   checkpoint and its history line are written in the work item's
   transaction. So the loop hands the frozen call to
   `POST /api/ai/runs/:runId/call-approvals`, on a service token of the new
   purpose `call-approval` with the run's id signed into it, which
   `SessionGuard` never accepts and which reaches no other route. The API
   checks the arguments are their own canonical form, builds the same draft
   the worker builds in a chat (`callApprovalDraft` in `packages/database`),
   counts the run's open approvals under the same lock and raises it through
   `WorkItemQuestionsService.raiseRequest`. Only its recipient answers it,
   whoever else manages the work. The worker runs the call under the run's
   policy read again (profile, work item mode and grant: `resolveRunPolicy`),
   and the run's conversation is no condition: the work goes on from its
   working state without one (ADR-069). The resumed run is told the decision,
   what became of the call and its fenced answer, and the message carries the
   answer's origin. An approval whose day ran out stays open on the work
   item, because settling it is the work item's change; answering it settles
   it `obsolete` (`expired`) and tells the run.

3. **The outcome arrives whenever the call ends.** The chat or the work no
   longer goes on with "still running": `ChatQuestionAnswersService` and
   `WorkItemResumeService` post nothing while one of the run's approved calls
   is `pending` or `running`. When it ends, the worker records the outcome,
   marks it `callLate` if the end came after `CALL_APPROVAL_WAIT_MS`, and
   publishes `attention.changed` with the action `call_ended`. Three things
   carry on, because each alone can miss: the answer that waited, the API's
   subscriber to that event, and a sweep every minute
   (`CallApprovalsService.sweep`). The sweep also settles a call nobody took
   within the wait as `not_started` and a call `running` past
   `CALL_APPROVAL_LOST_MS` (30 minutes) as the new outcome `lost`; the worker
   claims no call older than the wait and records only over its own
   `running`, so a lost call stays lost. Carrying on is serialized by one
   advisory lock per run or work item (`withCarryOnLock`), so the three never
   post twice. A late outcome is carried like a timely one, and its line says
   it came after the wait.

Two guards keep the end from being lost or doubled. A chat that a run the
person started meanwhile holds (`ai_conversation_locked`) keeps the outcome
unposted, and the sweep brings it in after that run. And while an approval
of a call is on its way, or its outcome not yet posted, the same call is not
laid before the person again (`on_its_way`), because a second approval could
run it twice; on a work item an unposted outcome counts only while the
assistant still holds the open work, because otherwise nothing posts it. A call the sweep gives up on still redraws its Telegram notice
(`callNotice`, kept on the resolution and never shown to a reader).

The consequences above change accordingly: a work item's run offers the
approval, and no call is reported as still running.

## Addendum (2026-12-24, issue #438): the app decides a call it has shown

Points 4 and 5 refused the app because it showed a title and not the call. The
rule behind that stays: a decision is made where the values are seen. What is
new is a way for the app to say it showed them. The item's `call` carries the
subject's `hash`, and the app sends it back as `callSha256` when it asks for
the challenge. Without it the refusal stays `app_decision_call_in_browser`, so
an app version that knows nothing of calls cannot have one approved blind, and
nobody has to keep a list of versions. Another hash is
`app_decision_revision_changed`.

The hash is a line of the signed text (`call-sha256`, only where there is a
call, so every other challenge reads as before), is stored with the challenge
and is compared with the item again when the signature comes back. The worker
still checks the hash against tool and arguments before it runs anything.

The server cannot see a screen, so this is a statement of the attested app and
no proof. It is the same trust ADR-140 already puts in that app when it shows
an option or a proposal.

The app's answer does not wait for the call, like a Telegram press (issue
#441): a phone that gives up on a slow request would find its challenge spent
and not know what happened.
