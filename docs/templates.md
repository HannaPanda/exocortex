# Page templates

Issue #79, [ADR-039](adr/ADR-039-a-template-is-a-page-you-copy.md).

Not the render templates of [`docs/render.md`](render.md). Those turn a page
into a PDF; these turn nothing into a page.

## What a template is

An ordinary page with a row in `document_template`. The page is the content,
the icon, the cover and -- when it sits in a database -- the row properties.
The sidecar holds the four things a copy needs and a page has nowhere to keep:

| Column                   | Meaning                                                                 |
| ------------------------ | ----------------------------------------------------------------------- |
| `description`            | One line, shown under the title in the picker                           |
| `titlePattern`           | What the copy is called, with `{{...}}` placeholders                    |
| `targetParentId`         | Where a copy lands when the caller names no parent; `SetNull` on delete |
| `useCount`, `lastUsedAt` | What the picker sorts by                                                |

There is no template id. Everything addresses a template by the `documentId`
of the page it is.

## Using one

`POST /api/templates/:documentId/pages` →
`TemplatesService.instantiate`:

1. The title comes from `titleForCopy` (in `@exocortex/contracts`) with the
   workspace's `calendar.timeZone`. A `title` in the request wins over the
   pattern, unless the pattern has a `{{titel}}` for it, in which case it is
   substituted there.
2. The content is read as canonical Yjs state, turned into ProseMirror JSON and
   run through `copyDocumentForNewPage` (in `@exocortex/editor`), which
   regenerates every block id and leaves every outward reference alone. The
   files its text and cover show are copied first (`PageFileCopyService`, issue
   #414), as attachments on no page yet, and `renameAttachments` points the copy
   at them; they go onto the page once it exists.
3. `DocumentsService.create` makes the page with that state as
   `initialYjsState`, which is only sound for a page that does not exist yet.
4. The cover is set with a second `documents.update`, because that is the one
   place an attachment is checked for being usable as one.
5. Row properties are copied when -- and only when -- the new page's parent is
   the same collection the template sits in.
   The files of a FILES cell are copied with them as files of the new row
   (`CellFileCopyService`, issue #316): same column mark, the object copied
   inside the bucket, extracted text, correction and screening carried over,
   the uploader unchanged (ADR-096). The response lists them in `copiedFiles`.
6. `useCount` goes up and `lastUsedAt` moves.

The response names what could not be copied exactly: a file that is gone, or that
the person may not download themselves, stays a reference, and an embedded
database is now shown twice. Every other file is the new page's own, and the
storage limit is asked for all of them before anything is made.

Pages made before issue #414 still point at their template's files.
`pnpm --filter @exocortex/api documents:repair-shared-files` finds them (a dry
run) and `-- --apply` gives them their own, right after a deploy and only while
nobody has them open.

## Adding a placeholder

1. Add it to `TEMPLATE_TITLE_PLACEHOLDERS` in
   `packages/contracts/src/template-title.ts`, with the German description the
   UI and the MCP tool description both read from it.
2. Produce its value in `partsIn`, from `Intl` in the caller's zone. Never from
   `Date` getters: the server runs in UTC.
3. Add a case to `packages/contracts/src/template-title.test.ts`.

Nothing else changes: the browser's preview, the settings dialog's hint line
and `exo_template_create`'s description are all generated from the same map.

## Who may mark a template

A person, at the browser or with their own client over MCP. Marking a page,
changing its settings and unmarking it are off the built-in AI's surface, and
the API refuses the template routes to a run's token (`run_person_only`,
issue #431): every page made from a template starts as its copy, so a run
that could mark one would write what later pages begin with. A run changes a
template's content only as a proposal (ADR-121 addendum) and may still use a
template (`exo_template_use`).

## Where it is in the UI

- **Sidebar, `+` menu → "Seite aus Vorlage"** opens
  `components/shell/template-picker-dialog.tsx`.
- **Page menu → "Vorlage …"** opens
  `components/shell/template-settings-dialog.tsx`, which marks the open page,
  edits the two fields or unmarks it again.

Both talk to `lib/api/template-queries.ts`.

## What this deliberately does not do

A page made from a template keeps no link back, so there is no way to ask which
pages came from a template and no way to push a change into them. Adding either
means adding that link, and ADR-039 explains why it is not there.
