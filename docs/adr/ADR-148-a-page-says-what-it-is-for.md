# ADR-148: a page says what it is for, in one field the search reads

- Status: accepted
- Date: 2026-12-22

## Context

A page had a title and nothing else that says what belongs under it. "Passenden
Ort vorschlagen" ranks the parents of the most similar pages, so an empty
collecting page was hardly ever suggested, and a rule like "recipes go here"
could not be written down. Only a database carried a description (issue #341).
Issue #451 asks for one on every page and for the suggestion to use it.

## Decision

**One field, `Document.description`, for pages, databases and projects.** The
field of the databases became the field of every page. The columns keep their
old names behind Prisma's `@map`: a rename would break the running API between
the migration and its restart, and would buy nothing. The inbox starts out with
a description instead of an introduction in its body.

**The description is part of the search projection, as its last stretch.**
`projectedText` puts it behind the page's text and its files' text, and the
block map gives it a unit without a block, so a hit in it names the page and no
block. It leads the vector of the whole page and goes into no passage, because
a passage is a stretch of the page's own text and the context compiler checks
exactly that. `excerptAttachmentTrust` counts it as the page's own words.

**A described page argues for itself in the suggestion.** A neighbour that says
what it is for is a candidate at full weight, even with nothing under it, and
the level it stands on gets a little less than that. No model is asked. The
answer carries the description as the reason.

**A database is a place too, and the answer says so.** `parentType` is
`COLLECTION`, and the browser asks before the move because the page becomes a
row (ADR-011). Only a page is offered a database. Saving a chat leaves
databases out. The inbox is never offered: things leave it.

**A run may write a description where it may write a title.** Both say what a
page is, and the suggestion reads both. So the ordinary rules hold: the write
mode, the lock after foreign text (ADR-030), and on a page that acts on later
runs a refusal (`guidedPageWrite`, ADR-121). No proposal carries a description,
so there the person writes it. A suggestion moves nothing.

**A public link does not show it.** A description often tells the people of the
workspace what to put there, and whoever publishes a page has not been asked
about that text. Somebody a page is shared with by account sees it.

## Consequences

- Pages that already had a description are indexed again: the migration clears
  their block map, and `backfill-search-block-map` comes back for them.
- An inbox made before this keeps its introduction in its text.
- A description is not part of the Markdown export's text and has no history of
  its own; the undo of an AI run does not take it back.
