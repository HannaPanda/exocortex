# Rendering pages into files

An existing page published as a PDF, without turning it into a LaTeX document
first. Issue #44, and the reasoning is in
[ADR-026](adr/ADR-026-rendering-is-a-derived-view.md).

A `RenderTemplate` here is a Pandoc template: the LaTeX scaffolding a page is
poured into. The page templates of [`docs/templates.md`](templates.md) are a
different thing entirely -- those are pages a new page is copied from.

```text
Document (Yjs)
  → materialized Markdown
    → Pandoc
      → RenderTemplate (Pandoc template)
        → xelatex, in a container
          → PDF, stored as an ordinary attachment
```

The page is never touched. A PDF is a derived view like Markdown or the search
projection, and may be thrown away and rebuilt at any time.

## What the machine needs

One container image, and nothing else installed on the host:

```bash
docker pull pandoc/extra:latest
```

It carries Pandoc, TeX Live, the fonts and the Eisvogel template. The worker
starts it per build with `--network none`, hands it a tar archive on stdin and
reads the PDF back from stdout.

The container runs as `nobody` (uid 65534) with every capability dropped, a
read-only root filesystem and a size-limited tmpfs at `/tmp` as its only
writable place (`packages/sandbox/src/policy.ts`, issue #180). The worker does
not start it: it asks the container broker `exocortex-sandbox`, which chooses
every flag and pulls nothing, so the image has to be on the machine already
(issue #183, ADR-081).
An image of your own has to build there: anything it wants to write, caches
included, goes below `/tmp`, which is also `$HOME`.

A template that names a font the image does not have cannot fetch it -- the
container has no network. `deploy/render-image` derives an image with the faces
this deployment's templates use; build it, then point `render.image` at the tag.
A template that wants to survive either image asks with `\IfFileExists` and
falls back to what the base image has.

Four settings, all deployment-wide except the first:

| Setting                   | Scope      | Default               | Why                                                                         |
| ------------------------- | ---------- | --------------------- | --------------------------------------------------------------------------- |
| `render.enabled`          | workspace  | `true`                | A workspace may switch it off for itself, never on against the deployment.  |
| `render.image`            | deployment | `pandoc/extra:latest` | Which images exist is a fact about the machine.                             |
| `render.timeoutSeconds`   | deployment | `180`                 | After that the container is killed and the job fails with the log attached. |
| `render.maxArtifactBytes` | deployment | `50000000`            | Larger output fails the build instead of filling the disk.                  |
| `render.jobRetentionDays` | deployment | `30`                  | How long finished builds and their logs are kept. `0` means for ever.       |

Without the image, a build fails with `renderer_unavailable` and says so in the
dialog. Nothing else breaks.

## Publishing a page

In the browser: the page's ⋯ menu, **Als PDF veröffentlichen**. Pick a template,
fill in what it asks for, press the button; the dialog shows the status, the
finished file and, when it failed, the log.

Through an agent, the same loop:

```text
exo_render_template_list    → which templates exist
exo_render_start            → queue a build
exo_render_status           → PENDING | RUNNING | COMPLETED | FAILED | CANCELLED
exo_render_log              → what Pandoc and LaTeX said
exo_render_artifact         → attachment id and download path
exo_attachment_read_text    → read back what the PDF actually says
```

An MCP client that declares the tasks extension on the call gets a handle from
`exo_render_start` instead, asks for itself and hands the model the finished file
(issue #446, [ADR-152](adr/ADR-152-a-pdf-export-as-a-task.md)).

`exo_render_cancel` stops a build; `exo_render_jobs` lists what a workspace has
built; `exo_render_delete` removes a finished build and its PDF.

The list is also where a person gets back to a PDF. The publish dialog shows
every build this page has had under **Bisherige PDFs**: a row opens its file,
loads the build back into the panel above, or deletes it. Nothing about a
finished PDF lives only in the dialog that made it.

**Scope.** `DOCUMENT` is the page alone. `SUBTREE` takes the descendants with
it, each one a heading level deeper than its parent, and adds a table of
contents -- that is how a project with sub-pages becomes one PDF with chapters.
A single page gets the same table of contents when it carries the table of
contents block (`:::toc`, issue #228): `takeTableOfContents` in
`apps/worker/src/processors/render/prepare.ts` removes the marker and sets
`--toc`. It then stands where the template puts `$toc$` (after the title in
Pandoc's default), not where the block stood, because placing it exactly would
take raw LaTeX from the page; a template without `$toc$` prints none.

**Blocks Markdown has no notation for.** `flattenContainers`
(`containers.ts`, issue #416) turns every `:::` block, and the heading line of a
callout, into ordinary Markdown before Pandoc sees it:

| Block                         | In the PDF                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------- |
| toggle                        | opened: the title in bold, the content below                                    |
| columns                       | the columns one below the other, in their order                                 |
| callout                       | a quote, its heading in bold (plain in a table cell), without symbol and colour |
| page, transclusion            | one line naming the page (the embedded text is not fetched)                     |
| database, saved search        | one line naming it; a table that changes daily is not printed                   |
| file, PDF, video, audio       | one line with the file name                                                     |
| embed, bookmark               | one line with the web address, as a link                                        |
| path (breadcrumb)             | left out: it is navigation                                                      |
| table of contents             | Pandoc's own, see above                                                         |
| anything else in the notation | its words, without the colons                                                   |

A new block needs an entry in `PDF_CONTAINERS`; a test compares the list with
the editor's. An image keeps its size (33, 50 or 75 percent of the text width)
and its frame: `layOutImages` leaves both in the image's title and a small Lua
filter of ours (`IMAGE_FILTER`) reads them inside the container. No LaTeX is
ever built from page text.

**Diagrams and figures.** `drawCodeBlocks` (`drawings.ts`, issue #462) turns a
`mermaid` block into a picture and a `figure` block into its texts, its settings
and its drawing, the way a reader finds it on opening the page. The pictures are
drawn in the worker, because the build image has no fonts an SVG could use, and
travel as PNG files in the archive like any other image. The worker's host
therefore needs a sans-serif font. A source that cannot be drawn stays a code
block, and the log says why; so does everything after the fiftieth drawing.

**The cache.** Asking twice for the same page, template and values hands back
the PDF that already exists. A page or template that has changed since makes the
old build _stale_, which the dialog shows and which `stale: true` reports.
`force: true` builds anyway -- use it after changing `render.image`, which the
hash cannot see. When the worker prepares a page differently, raise
`RENDER_PREPARATION_VERSION` in `render-source.ts`: it is part of the hash, so
older PDFs count as stale.

## Writing a template

`/arbeitsbereich/<workspaceId>/vorlagen`, or `exo_render_template_create`.
Writing needs **ADMIN**; starting a build needs **MEMBER**.

A template with no source uses Eisvogel and needs no LaTeX at all. A template
with a source is a **Pandoc template**, not a syntax of ours:

```latex
\documentclass[11pt,a4paper]{scrartcl}
\usepackage{fontspec}
\begin{document}
\title{$title$}
\author{$author$}
\date{$date$}
\maketitle

Kunde: $customer$

$body$
\end{document}
```

`$body$` is the page. `$title$`, `$date$` and `$author$` are always provided.
Everything else comes from the template's declared variables.

### Variables

Each variable has a name (what the template says: `$customer$`), a label (what a
person reads in the form) and an origin, which decides where the value comes
from when nobody types one:

| Origin     | Value                                                         |
| ---------- | ------------------------------------------------------------- |
| `MANUAL`   | Typed before the build. The only one that shows a form field. |
| `TITLE`    | The page title.                                               |
| `PATH`     | The page's path, joined with `/`.                             |
| `AUTHOR`   | Whoever started the build.                                    |
| `TODAY`    | Today, `YYYY-MM-DD`.                                          |
| `PROPERTY` | A database property of the page, named in `property`.         |

A `required` variable that ends up empty refuses the build. That is deliberate:
LaTeX does not fail on an unset `$customer$`, it silently prints nothing, and a
letter addressed to nobody is worse than an error message.

Values are resolved by the API when the request is accepted, so the job records
what it was built from and the input hash covers it.

### What a template can rely on

Whatever is in the image. eXocortex validates nothing about the source: a
missing `\usepackage` is a build failure with a log next to it, and a form that
guessed in advance which packages exist would be wrong the first time
`render.image` changes. Read `exo_render_log` and fix the template.

## Adding a renderer

`Renderer` has one member today. A second (Typst, DOCX, EPUB) is:

1. a value in the `Renderer` enum (`packages/database/prisma/schema.prisma`,
   a migration) and in `rendererSchema` (`packages/contracts/src/render.ts`)
2. a runner beside `apps/worker/src/processors/render/latex-runner.ts` with the
   same shape: input on stdin, artifact on stdout, diagnostics on stderr,
   every failure a returned value rather than a throw
3. a branch in `createRenderProcessor` choosing the runner by
   `job.renderer`

Nothing about the job, the template, the cache, the API or the tools is specific
to LaTeX; that is what ADR-026 buys.

## Where the pieces are

| Path                                     | What                                                    |
| ---------------------------------------- | ------------------------------------------------------- |
| `packages/contracts/src/render.ts`       | DTOs, variable resolution, the failure codes            |
| `packages/database/src/render-source.ts` | What goes into a build, and the input hash              |
| `apps/api/src/render/`                   | Templates, jobs, the cache and the staleness comparison |
| `apps/worker/src/processors/render.ts`   | One build, start to terminal status                     |
| `apps/worker/src/processors/render/`     | The container call, the tar writer, the Markdown fixes  |
| `packages/mcp-tools/src/tools/render.ts` | The eleven tools                                        |
| `apps/web/src/components/render/`        | The page dialog and the template page                   |
