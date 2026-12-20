# ADR-107: A file's text is foreign on every path that shows it

- Status: accepted
- Date: 2026-12-05
- Relates to: ADR-030 (foreign text closes writing), ADR-050 (attachment
  text in the search projection), ADR-061 (the context compiler hands over a
  page's own text only), ADR-096 (a person's own screened upload is trusted),
  ADR-100 (a keyword hit is located), issue #356

## Context

ADR-030 fences foreign text and closes writing once a run of the built-in AI
has read it, and it decides what is foreign per tool: `untrustedOutput` on
`exo_attachment_read_text` and the web tools. ADR-050 then put a page's
attachment text into its search projection, so a file can be found by a
sentence in it. Everything cut from that projection can therefore be a
stretch of a file: a keyword snippet, a semantic passage (embedded from the
same text), and the opening of a page short enough that it runs on into its
files. The context compiler hands over a page's own text only (ADR-061).
The rule has to be the same wherever such an excerpt reaches a run: a file's
text is foreign whether it was asked for by name or arrived beside a search
hit.

## Decision

**An excerpt shown beside a page says whether it is the page's own text.**
`snippetAttachmentTrust` on `SearchResult`, `SavedQueryHit` and
`RelatedDocument` is `null` for the page's own text and otherwise the trust
of the page's files for the reader (`attachmentTrustFor`, combined by
`combineAttachmentTrust`: trusted only when every file with text is). The API
computes it in `excerptAttachmentTrust` (`apps/api/src/search/excerpt-trust.ts`)
with the test ADR-061 applies to passages: an excerpt is the page's own only
when every fragment of it stands in the page's own text right now. Only pages
that have a file with text are asked at all.

**A tool can report foreign text per answer.** `ToolResult.untrustedOrigin`
is the per-call counterpart of `untrustedOutput`, set by `exo_search`,
`exo_saved_query_run`, `exo_saved_query_preview` and `exo_page_related` from
the API's field (`excerptForeignness`), never from the text. The tool runner
treats it exactly like `untrustedOutput`: the answer is fenced, and the run is
marked unless `ownScreenedSource` says every such file is the reader's own and
screened clean (ADR-096). `decideMutation` is unchanged; it still decides
every write from the origins the run has read.

## Consequences

- A search whose snippets are the pages' own text changes nothing, which is
  almost every search.
- A search that shows a stretch of somebody else's file, or of an own file
  the screening did not pass, closes writing for that run like reading the
  file would; a proposal (ADR-070) stays open.
- What cannot be shown to be the page's own counts as the files': a snippet
  of a page edited since it was indexed, on a page that also has a file, is
  treated as foreign. The mistake in that direction is a refused write.
- The external MCP surfaces get the same field and do not fence anything,
  as before (ADR-030).

## Alternatives considered

- **Declare `exo_search` foreign per tool.** Every run starts with a search,
  so every run would stop writing after its first call.
- **Leave file text out of the snippets.** The browser's search shows where a
  word stands in a PDF, and ADR-025 wants the three clients to see the same
  answer; hiding it from the assistant only would also hide the hit's reason.
- **Locate every fragment through the block map (ADR-100).** The map places
  the first highlighted word only, is missing for pages not mapped yet, and
  says nothing about a semantic passage; comparing with the page's text
  answers all three.

## Addendum 2026-12-20: a pinned saved search (issue #425)

A saved search pinned to a conversation (ADR-043) renders the same snippets
into the system prompt that `exo_saved_query_run` answers. The renderer in
`packages/database/src/conversation-source.ts` now asks the same test for the
conversation's person, fences the block when a snippet is a file's text and
names its origin, so the run is marked before its first turn unless every
such file is the person's own screened upload. `excerptAttachmentTrust` moved
to `packages/database/src/excerpt-trust.ts` for that; the API's
`apps/api/src/search/excerpt-trust.ts` re-exports it.
