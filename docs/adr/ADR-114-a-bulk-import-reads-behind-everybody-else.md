# ADR-114: a bulk import reads behind everybody else

- Status: accepted
- Date: 2026-12-10

## Context

Stefan's Notion import (issue #272) brings about 3,500 PDFs. Every upload
enqueues an `attachment-text` job, and Docling reads roughly 1.5 s per page
on this host, so the import keeps the queue busy for days. The queue already
ran one job at a time (concurrency 1), but in arrival order: a person who
dropped a single PDF into a page while the import ran would have waited
behind thousands of files. And Docling shared the CPU with the four units on
equal terms.

## Decision

**A person's first few waiting files go to the front; the rest of a batch is
ranked by its own backlog.** `attachmentTextJobOptions` in
`packages/database/src/extraction-priority.ts` counts the uploader's other
attachments still `PENDING`. Below `EXTRACTION_FRONT_SLOTS` (3) the job gets
no BullMQ priority, which BullMQ runs before every prioritized job; from
there on its priority is that count. So a single upload overtakes any
import, and two imports interleave (somebody's tenth file outranks somebody
else's thousandth) instead of the second waiting for the first. An upload
(`upload`, including a large upload and a copied cell file) and an engine
retry (`retry`) are ranked; a request a person is waiting on (`requested`,
`forced`) and the screening question (`screen`, no engine) always go to the
front. The count is read from the rows, not the queue, so it survives a
restart and agrees with the progress readout.

**The queue stays at concurrency 1, and Docling gets a small share of the
CPU.** The container runs with `cpu_shares: 256` (a quarter of the default
weight) and `cpus: 4`, so under contention the units win and an idle host
still lends it the cores it can use (`OMP_NUM_THREADS` is 4 in the image).

**Progress is read from the rows.** The workspace overview carries
`textExtraction: { queued, waiting, readLastHour }`, drawn as a line under
the title while anything is outstanding (with an estimate of the hours left)
and written out by `exo_workspace_overview`. A queued file no longer counts
as "stalled" in the overview's attention list; only a failed one or one
waiting for an unreachable engine (ADR-110) does.

## Consequences

- No new setting: the rule needs no tuning by size, and the front slots are
  a property of "a person is waiting", not of the deployment.
- A person who uploads a batch waits behind their own batch for their next
  single file, unless it is a re-read they ask for. That is the price of not
  telling a batch from a person by anything but its size.
- Progress is per workspace. A deployment-wide view for admins belongs with
  the storage readout of issue #272 step 1b.
