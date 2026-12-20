# ADR-119: an approval of a proposal is decided as that proposal

- Status: accepted
- Date: 2026-12-12
- Relates to: ADR-067 (attention items), ADR-068 (checkpoints and resume),
  ADR-070 (proposals), ADR-103 (a chat's question), issue #398

## Context

A run hands in a changeset and an approval appears in the chat, under "Wartet
auf dich" and on the work item. The card offered what every approval without
options offers: an answer ("Antworten") and a note. That answer settled the
item and did nothing to the proposal, which stayed open on a page nobody was
looking at; the changeset itself was a small text link with counts. The
person who reported it clicked the highlighted button, believed the proposal
was accepted, and found it lying open (issue #398).

ADR-067 already says what the answer to a system item is: the work item change
it stands for. An approval of a changeset is the same shape with a different
object. Its answer is the decision on the changeset.

## Decision

**The card decides the proposal, through the changeset's own routes.**
"Übernehmen" is `POST /api/changesets/:id/apply`, "Ablehnen" is
`POST /api/changesets/:id/reject`, as the person, each change at the revision
it was proposed on. Deciding the last change settles the approval on the
server inside the same request (`ChangesetReviewService.settle`), so there is
never a browser that decided the set and failed to settle the item, or the
other way round. "Ansehen" opens the changes with their diffs inside the card;
unticking one turns the two buttons into "take these" and "turn these down",
and the card then shows how far it is decided ("2 von 3 übernommen").

**An answer without a decision is refused.** `POST /api/attention/:id/resolve`
on an approval whose changeset still has pending changes answers
`attention_changeset_undecided` and names the changeset. This holds for every
client: the built-in AI calling `exo_attention_resolve` on its own proposal's
approval is refused too, so ADR-070's line (deciding is a person's) cannot be
stepped around through the inbox. An altered set (`intact: false`) still takes
the ordinary answer, which settles it as obsolete.

**Carrying a run on is one path.** `AttentionCarryOnService.afterSettled` is
what an answer in the inbox and a changeset decided from its card both call
after the settlement is committed: the resume of ADR-068 on a work item, the
chat post of ADR-103 for a blocking chat item, nothing for an approval that
stopped nothing.

**A chat waits for its proposal like for its question** (issue #400, added
2026-12-12). A run of a conversation (no work item, no eval replay) that
hands a proposal in raises its approval addressed to the person chatting and
`blocking`, the way ADR-103 raises a chat's question; `exo_changeset_submit`
then answers `pausesRun` and the run ends after its turn. `review: false`
hands it in without waiting, as on a work item. When the last change is
decided, `ChatQuestionAnswersService` posts the decision into the chat once
nothing else the run raised is open: a system line naming the proposal with
what became of its changes ("1 übernommen, 1 abgelehnt", stale ones with the
reason), and as the person's message the decision in a few words of their
own language ("Teilweise übernommen.") plus the notes they gave. The account
for a work item's run (`decisionNote`) is not posted, because it names tool
ids and the person does not speak like that. Several proposals and questions
of one run go on with the last decision. A message the person types instead
does not make the proposal obsolete: its changes are still worth deciding.
It stops holding the chat (`blocking` false, announced as
`attention.changed` with `released`), so deciding it later posts nothing and
starts no run beside the one the typed message started.

**The card knows what the review page knows, without reading the set.** The
item's changeset summary carries `applied`, `rejected`, `stale`, `closed`
and `outdated`, the pending changes whose page moved since they were
proposed, counted by the same `isApplicable` the review page uses. A page that
moved is said on the card before anybody clicks. Taking such a change does not
write it: the write refuses at the old revision and the change is recorded as
stale, and the account the run reads tells it to propose again with
`revisesId`.

**A decision in one call sees its own writes.** An apply over several changes
on one page reads each change's expected revision again before writing it,
because the change before it moved that expectation. Before this, taking
everything at once marked every change after the first on the same page as
stale.

## Consequences

- The run inspector shows the open items a run raised (`GET /api/attention`
  with `runId`, also on `exo_attention_list`), with the same card.
- `exo_attention_get` and `exo_attention_list` name the proposal, its counts
  and that `exo_changeset_apply` or `exo_changeset_reject` is the way to
  settle it. Since issue #425 they say instead that a person decides it at
  the browser: both tools are gone (ADR-070 addendum).
- The settled card shows the progress line instead of the account written for
  the run, which is in German and names tool ids.
- An item that a person could formerly dismiss without deciding now needs a
  decision; rejecting is the way to dismiss a proposal.

## Addendum (2026-12-19, issue #420): a chat's proposal is the chat's

A proposal a chat run handed in about no work item belongs to that chat's
person, like the run that made it (ADR-108) and the approval it raises. Only
they read it, apply it, reject it or discard it: `ChangesetsService` asks
`privateRunOwner` (`apps/api/src/ai/run-access.ts`) when it loads a set, and
everybody else, whatever their role, is answered `not_found`; the list leaves
such sets out by the same rule (`othersPrivateRun`). So the decision that
settles the approval always comes from the person chatting, and
`AttentionCarryOnService` posts into the chat only a decision they made. A
proposal on a work item and an eval attempt's proposal are read and decided
as before.
