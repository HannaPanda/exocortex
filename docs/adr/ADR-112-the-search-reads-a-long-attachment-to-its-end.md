# ADR-112: the search reads a long attachment to its end

- Status: accepted
- Date: 2026-12-10

## Context

Since issue #384 (ADR-110) a file's text is stored up to five million
characters, but the keyword search saw only the first 200,000 characters of
attachment text per page (`ATTACHMENT_SEARCH_TEXT_MAX_CHARS`). The page's
search projection (`document_search_index`, ADR-050) holds the page and its
attachments in one `tsvector`, and PostgreSQL refuses a `tsvector` over one
megabyte; five million characters measured about 3.8 MB. A word on page 400
of a book did not find the page, although the text was stored. Johanna's
decision on issue #387: the whole text has to arrive, so it has to be
searchable.

## Decision

**What the projection has no room for becomes passages of its own.** The
projection is unchanged: the page's text and the first 200,000 characters of
attachment text, shared and spent oldest first. The indexing job hands every
file whose text reaches past that budget to the adapter
(`IndexDocumentInput.attachmentPassages`) with how much of it the projection
holds; `syncAttachmentPassages` cuts the rest into passages of about 20,000
characters (`cutAttachmentPassages`: cuts on whitespace, 400 characters of
overlap so a phrase across a cut still matches) and stores them in
`attachment_search_passage`, each with a generated `tsvector` and one GIN
index over all of them. A passage is about 15 KB of vector, far from the
limit even for text without one repeated word. A page with no long file
writes nothing; the hash of the file's text and the start
(`sourceHash`) makes a re-index of an unchanged file free, which matters
because indexing runs on every materialization of the page.

**A hit in a passage is a hit for the page.** The keyword search asks the
passages once per query (the CTE `passage_hits`) and adds their pages to the
projection's matches. The rank is the projection's own, so a page found only
through a passage carries no text rank and sorts behind every page whose
title or own projection matched; among themselves they sort by the title's
similarity and then by date. All the words of a query have to stand in one
row, the projection or one passage, as before.

**The snippet and the place come from the passage.** For a page the words
did not match in its projection, the first matching passage of the oldest
file is chosen and only then its headline cut, so a search cuts at most one
extra headline per page. The hit names the file (`attachment`), the block
showing it when there is one (stored on the passage), and the PDF page:
`attachment.page` is the page whose start (`textPageStarts`, ADR-101) is the
last at or before the hit. This holds for a hit in the projection's part of
a file too. A hand-corrected text has no pages and names none. The hit's
offset is counted by PostgreSQL in characters and the page starts in UTF-16
units; the two differ only by characters outside the basic plane before the
hit, which can move a hit standing right at a page break to the neighbour.

**Trust and rights are the existing ones.** A passage snippet is not the
page's own text, so `excerptAttachmentTrust` (ADR-107) marks it as the
files' like any other attachment snippet. A passage only ever brings in a
page through the projection's row, so the workspace filter, the archive
filter and the confinement of a scoped credential or a share (ADR-044) apply
unchanged. A passage counts only while its file is on the page it was
written for, not deleted and `READY`, so a deleted, moved or re-extracting
file drops out of the search at once, before any re-index has run.

**One path for every keyword reader.** The search box, the large search and
saved queries (ADR-042, both read `PostgresSearchAdapter.search`) and
`exo_search` all get the passages. The context compiler (ADR-061) does not:
it only ever hands over a page's own text, never attachment text.

**The stock is caught up in small steps.** Deleting a file now re-indexes its
page. `backfill-attachment-search-passages` runs every ten minutes, drops the
passages of files that were deleted or moved, and enqueues ten pages per run
whose live files hold more text than the budget and that have no passage
yet; such a page always gets one, so the sweep runs out of work. Ten, not
200 like the other sweeps, because each re-index reads every file of its page
whole.

## Consequences

- A word anywhere in a five-million-character text finds its page, and the
  hit names the file and the PDF page; `exo_search` prints
  "PDF-Seite N", which `exo_attachment_read_text` can be asked for directly
  with `fromPage`.
- The palette's hit line reads "Anhang X, Seite N".
- Storage: the text past the budget is stored once more, with its vector,
  roughly doubling what a long file costs on disk.
- A query whose words stand partly in the page and partly deep in a file, or
  in two different passages, does not match; the same was true of the
  projection's budget before.
- The semantic half (ADR-020, ADR-034) still embeds only the projection's
  text; a long file's tail has no vector.

## Addendum: a hit opens the PDF at its page (issue #389)

The page a hit names is also where it opens. A hit with a known PDF page
links to its eXocortex page with three query parameters,
`?datei=<attachmentId>&pdfseite=<n>&treffer=<words>`, written and read by one
module (`packages/contracts/src/attachment-place.ts`) so the browser and
`exo_search` cannot drift apart. Query parameters rather than a fragment,
because `#blockId` already means a block of the page. `treffer` is the first
`<mark>` of the snippet, the word as the file spells it rather than the query
it was stemmed from.

The page hands the place to the PDF block showing that file through a
module-wide slot (`apps/web/src/components/pdf/pdf-place.ts`), since the
viewer is a React root of its own inside a Tiptap node view; the block takes
it once, scrolls itself into view, opens at the page and lights the words it
finds in the page's text content (`pdf-words.ts`, positions by share of a
text run, so approximate inside a run). Words not found leave the page open
without a mark; a hit without a known page links exactly as before.
`exo_search` and the saved query tools print the address ("öffnen: …"),
absolute when the client knows the deployment's address, and saved query
hits now carry `attachment` like search hits. A project's files are not
blocks of a page and get no address.
