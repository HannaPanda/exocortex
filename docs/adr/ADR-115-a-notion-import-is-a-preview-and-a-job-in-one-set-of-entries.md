# ADR-115: a Notion import is a preview and a job in one set of entries

- Status: accepted
- Date: 2026-12-11

## Context

Stefan wants his Notion workspace in eXocortex (issue #390, step 6 of #272):
an export of about 60,000 files and 55 GB in Notion's "Markdown & CSV" ZIP,
sometimes a ZIP of ZIPs. Not everything should come across, so a person has
to see what is in the export and choose before anything is created. The
host's disk is small and the worker unit may write only its private `/tmp`
(ADR-082), so the archive cannot be unpacked anywhere. Markdown is never the
canonical state (ADR-007): pages have to arrive as Yjs state, the way a
single imported file does. And the import will run for hours, so it has to
survive a cancel, a failure and a restarted worker without creating a page
twice.

The import comes in four stages: pages (stage 1, this decision), databases,
attachments and links, large multi-part exports. The model has to hold all
four without being rebuilt.

## Decision

**The export is an ordinary attachment.** It is uploaded like any file (in
parts above 20 MB, ADR-113), so the storage limit, the upload size limit and
the deletion path apply unchanged. An import is created from its id
(`POST /api/workspaces/:id/notion-imports`) and lands under the page the file
hangs on unless a target is named.

**The archive is read where it lies, by byte ranges.**
`ObjectStorage.readObjectRange` is the one new storage call. The worker reads
the end record and the central directory (ZIP64 included, held up to 64 MiB,
about 400,000 files), and later each page's bytes with one range request,
inflated in memory up to a bound. Nothing is written to a disk.

**One table is both the preview and the job.** `notion_import_entry` holds
one row per page, database, folder, file and inner archive, built from the
file names alone (Notion's `Title <32 hex>` naming, the directory beside a
page for its children, `X.csv` plus `X_all.csv` for a database, a lone
`Export-…` wrapper unwrapped), with sizes and counts per subtree for the
preview. The same row carries the entry's `status`, the `steps` it finished,
the page it became and why it failed. Starting writes the selection into the
rows (`EXCLUDED` for a chosen subtree, `SKIPPED` with `not_supported_yet` for
a kind this version does not bring across, everything else `PENDING`) and the
progress counts from them, in one transaction. A later stage adds kinds to
`NOTION_IMPORTABLE_KINDS` and steps to an entry; it does not add a table.

**The API decides, the worker writes through the API.** The API checks the
export is readable and the target writable, owns the state transitions and
enqueues `analyze` or `run` on the `notion-import` queue. The worker creates
each page through `POST .../import/markdown` (an empty page or a folder
through `POST .../documents`) as the person who started the import, so every
permission and the canonical Yjs path are the ordinary ones (ADR-014). Writes
are paced to stay within half of the API's per-address rate limit, which the
worker shares with every AI run.

**An import belongs to whoever started it.** Like a chat's run (ADR-108),
anybody else is answered `not_found`.

**A run is resumable by construction.** A run only takes `PENDING` entries
and records each one the moment its page exists. Cancel is a flag the run
reads between pages; retry turns `FAILED` back to `PENDING` and queues
another run; a run that dies with the worker is redelivered as a stalled job
and finds its own progress. One failing page never ends the import; a missing
export, an unreadable archive or a target the importer may no longer write
does.

## Consequences

- The browser, the built-in AI and MCP reach the same loop (ADR-025): create,
  list, read, preview by level or by status, start, cancel, retry
  (`exo_notion_import_*`).
- Links into the export and pictures of the export keep their words but lose
  their targets in stage 1; pointing them at the new pages and files is
  stage 3, which will need a second step per entry after every page exists.
- An entry interrupted between "page created" and "entry recorded" can be
  created twice on the redelivered run. Stage 4 closes that window
  (idempotent page creation per entry).
- Pacing makes a 60,000-page import take hours. A dedicated path that does not
  go through the shared rate limit is a later decision, not a hidden one.

## Stage 2: databases (2026-12-11)

A `DATABASE` entry is importable now, with no new table. It becomes a
`COLLECTION` (ADR-011) through the routes `exo_database_create` takes:

- **Types come from the values, and only where they leave no doubt.** The CSV
  carries no types. A column is a number, a date (Notion's `December 11, 2026
3:00 PM`, ISO, or German month names; a `start → end` makes it a span), a
  checkbox (`Yes`/`No`) or a URL only when every non-empty cell is one. Short
  values that repeat make a select, comma-separated parts that repeat a
  multi-select. People, relations, rollups, formulas and anything ambiguous
  (`12/11/2026`) stay text, because a wrong type loses what a cell said. A time
  of day without a zone is read in `Europe/Berlin`.
- **`X_all.csv` wins over `X.csv`** where Notion wrote both: it has every row.
- **A row is its page.** The rows are the PAGE entries under the database
  entry. Before the first row, every row page is read once and matched to a CSV
  row by its `# heading`, then by the `Name: value` lines under it, so two rows
  with one title still find their own values. Those lines are taken off the
  page, which arrives through the Markdown import under the collection; its
  values follow through `PATCH /api/documents/:id/values`. A CSV row Notion
  wrote no page for is created through `POST .../rows` with the database.
- **Early ids make it resumable.** The collection's id is recorded on the
  entry the moment it exists, and so is a row page's, before its values are
  written; a retry reuses both instead of creating them again. Columns are found
  again by name, and a name that is ambiguous or now has another type gets no
  values rather than a guess (issue #383). A row whose database could not be
  created fails with `database_failed`.
