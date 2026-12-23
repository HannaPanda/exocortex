# Background jobs

BullMQ 6 on Redis. Expensive work never happens inside an API request handler.

## Queues

| Queue                      | Producer                                                                                                                                                                                                                                                                                 | Consumer                                                      | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document-materialization` | collaboration server (debounced), API (import, snapshot restore)                                                                                                                                                                                                                         | `createMaterializeDocumentProcessor`                          | real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `search-indexing`          | materialization, document mutations, outbox dispatch                                                                                                                                                                                                                                     | `createIndexDocumentProcessor`                                | real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ai`                       | `AiService.createRun`, `ConversationsService.postMessage`                                                                                                                                                                                                                                | `createAiRunProcessor`                                        | real, mock provider                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `maintenance`              | repeatable schedulers, outbox dispatch                                                                                                                                                                                                                                                   | `createMaintenanceProcessor`                                  | real (`dispatch-outbox`, `prune-snapshots`, `collect-orphaned-covers`, `reap-stale-ai-runs`, `send-comment-digests`, `sync-ai-model-routes`, `resolve-document-links`, `backfill-document-links`, `snapshot-active-documents`, `backfill-embeddings`, `backfill-attachment-search-text`, `screen-attachments`, `retry-waiting-attachments`, `describe-pictures`, `notify-operations`, `send-operations-digest`, `prune-operations`, `prune-tool-usage`, `prune-decision-records`, `prune-account-exports`, `run-account-deletions`, `sweep-channels`, `notify-channel-attention`, `backfill-passage-anchors`, `backfill-search-block-map`, `backfill-attachment-search-passages`, `prune-memories`, `prune-invitations`, `prune-oauth-clients`, `prune-app-sign-ins`, `prune-upload-tickets`, `prune-agent-messages`, `consolidate-memories`, `decay-memory-facts`, `prune-ai-run-payloads`, `prune-agent-journal`, `prune-automation-runs`, `run-due-automations`, `sweep-workflow-runs`, `reap-render-jobs`, `reap-project-builds`, `raise-run-failure-attention`, `checkpoint-interrupted-runs`, `expire-call-approvals`, `rematerialize-stale-content`, `refresh-stale-overviews`, `repair-document-links`), documented placeholder (`vacuum-search-index`) |
| `embedding-backfill`       | repeatable scheduler, every two minutes                                                                                                                                                                                                                                                  | `createMaintenanceProcessor`                                  | real (the one maintenance task `backfill-embeddings`, on a lane of its own because it waits for a model and the maintenance queue dispatches the outbox; concurrency 1, one attempt; issue #156)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `attachment-text`          | attachment upload, `GET /api/attachments/:id/text` (on demand)                                                                                                                                                                                                                           | `createAttachmentTextProcessor`                               | real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `document-cover`           | `POST /api/documents/:id/cover/generate`                                                                                                                                                                                                                                                 | `createDocumentCoverProcessor`                                | real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `document-overview`        | outbox dispatch (debounced per page), `POST /api/documents/:id/overview/refresh`, `refresh-stale-overviews`                                                                                                                                                                              | `createDocumentOverviewProcessor`                             | real (one model call per page, writes the `document_digest` sidecar; ADR-028)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `memory-capture`           | `POST /api/memory/capture` (Claude Code hook, Hermes, any client)                                                                                                                                                                                                                        | `createMemoryCaptureProcessor`                                | real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `memory-consolidate`       | `consolidate-memories` (nightly fan-out, one job per project)                                                                                                                                                                                                                            | `createMemoryConsolidateProcessor`                            | real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `calendar-sync`            | repeatable schedulers (`calendar-pull` every 5 min, `calendar-remind` every minute, `calendar-discover` daily 05:15)                                                                                                                                                                     | `createCalendarSyncProcessor`                                 | real (mailbox.org CalDAV); writes outward only for a `PUSH`/`BOTH` link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `automation`               | outbox dispatch (debounced per rule and page), `POST /api/automations/:id/trigger`                                                                                                                                                                                                       | `createAutomationProcessor`                                   | real (signed webhook, AI run written back as a comment or a child page)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `entity-rescan`            | `EntitiesService` after an entity is created or its names change                                                                                                                                                                                                                         | `createEntityRescanProcessor`                                 | real (one name against every existing page, 2 000 pages per run; issue #47)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `render`                   | `POST /api/documents/:id/render`                                                                                                                                                                                                                                                         | `createRenderProcessor`                                       | real (Pandoc and xelatex in a container, artifact stored as an attachment)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `project-build`            | `POST /api/projects/:id/builds`                                                                                                                                                                                                                                                          | `createProjectBuildProcessor`                                 | real (`latexmk` in a container, PDF plus SyncTeX map plus parsed diagnostics; ADR-027)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `push`                     | outbox dispatch (`comment.created`), the reminder sweep, `POST /api/me/push/send`, `POST /api/me/notify`                                                                                                                                                                                 | `createPushDeliveryProcessor`                                 | real (one encrypted POST per device, 3 attempts; a 404/410 deletes the subscription; ADR-048)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mail`                     | share notifications (#103) and stopped automations (#107) out of the outbox, the comment digests (#106), `EMAIL_SELF` rules (#104)                                                                                                                                                       | `createMailDeliveryProcessor`                                 | real (one SMTP hop, 5 attempts over ~8 min; a 5xx fails unrecoverably; issue #102)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `workflow`                 | `POST /api/workflows/:id/runs`, outbox dispatch (debounced event triggers), the runtime itself, `sweep-workflow-runs`                                                                                                                                                                    | `createWorkflowProcessor`                                     | real (advance, execute, resume, start-event; one transition per job, issue #161, ADR-076)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `conversation-compaction`  | `/compact`, `POST /api/ai/conversations/:id/compact` (`exo_chat_compact`)                                                                                                                                                                                                                | `createConversationCompactionProcessor`                       | real (one summariser call per request, the key a run would use; one attempt, the outcome is written onto the conversation; ADR-093)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `conversation-title`       | `POST /api/ai/conversations/:id/title-suggestion` (the rename dialog's button), which waits for the answer                                                                                                                                                                               | `createConversationTitleProcessor`                            | real (one short model call, the key a run would use; one attempt, returns the suggestion and writes nothing; issue #233)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `page-icon-suggestion`     | `POST /api/documents/:id/icon/suggestions` (the symbol picker's button, `exo_page_icon_suggest`), which waits for the answer                                                                                                                                                             | `createPageIconSuggestionProcessor`                           | real (one short model call, the key a cover would use; one attempt, writes one `ai_run` of kind SUGGESTION and returns the symbols; issue #351)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `search-answer`            | `POST /api/workspaces/:id/search/answer` (the search area's "KI-Kurzantwort" switch, `exo_search_answer`), which waits for the answer                                                                                                                                                    | `createSearchAnswerProcessor`                                 | real (one short model call without tools on the searched workspace's key; one attempt, writes one `ai_run` of kind SUGGESTION and returns the answer; issue #298)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `image-generation`         | `POST /api/ai/images` (`exo_image_generate`: the chat's assistant drawing into its chat, an agent drawing onto a page), which waits for the answer                                                                                                                                       | `createImageGenerationProcessor`                              | real (one image model call on the key a cover would use; one attempt, uploads the picture through the API as the asker, writes one `ai_run` of kind IMAGE and returns its attachment id; issue #350, ADR-106)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `approved-call`            | `POST /api/attention/:id/resolve` with `execute` on an approval of a refused call (browser or Telegram button; the app is refused), which waits for the outcome                                                                                                                          | `createApprovedCallProcessor`                                 | real (claims the call `pending` to `running` once, checks hash and external approval, runs it through a fresh tool loop as the person, records the outcome and answer on the item; one attempt; issue #427, ADR-141)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `database-ai-fill`         | `POST /api/documents/:id/ai-fills` and `POST /api/ai-fills/:id/retry` (`exo_database_ai_fill_start`, `exo_database_ai_fill_retry`); the outbox dispatcher for a column that fills itself                                                                                                 | `createDatabaseAiFillProcessor`                               | real (one batch of an AI column, an `ai_run` of kind FILL on the workspace key; one model call per cell, every answer handed back to the API; one attempt, the batch settles its own cells; ADR-099)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `notion-import`            | `POST /api/workspaces/:id/notion-imports` (`analyze`), `POST /api/notion-imports/:id/start` and `/retry` (`run`); the matching `exo_notion_import_*` tools                                                                                                                               | `createNotionImportProcessor`                                 | real (a Notion export read by byte ranges from the storage; `analyze` writes the preview entries, `run` creates the chosen pages through the API as the importer; one attempt, a stalled run continues where its entries stopped; ADR-115)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `decision-shadow`          | `GET /api/workspaces/:id/search` (the search box, `exo_search`) after it has answered, only while `search.rerankShadow` and `ai.decisionsEnabled` are on; debounced per person and workspace                                                                                             | `createDecisionShadowProcessor`                               | real (one Decisions API call to Jev on the deployment's key, one `decision_record` of ids and numbers, nothing sent back; one attempt; issue #108, ADR-127)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `account-export`           | `POST /api/me/data-exports` (the settings dialog's "Meine Daten", `exo_account_export_start`), with the row's id as job id                                                                                                                                                               | `createAccountExportProcessor` (concurrency 1, one attempt)   | writes its own outcome onto `account_export` (`READY` with an expiry, or `FAILED` with `too_large`/`failed`); the browser and `exo_account_export_get` read the row (issue #150, ADR-128)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `account-deletion`         | `run-account-deletions` (every ten minutes) for every due row; `POST /api/admin/users/:id/deletion` with `immediate`                                                                                                                                                                     | `createAccountDeletionProcessor` (concurrency 1, one attempt) | claims its `account_deletion` row with a lease, runs the steps not yet recorded on it and writes `DONE`, `BLOCKED` (sole owner) or `FAILED` with a retry wait; the admin list and `exo_account_deletion_list` read the row (issue #150, ADR-131)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `channel-inbound`          | `POST /api/channels/telegram/webhook` (one job per stored update), the end of a run in a linked conversation and `sweep-channels` (`drain`), a posted message and `notify-channel-attention` (`typing`), the end of an approved call pressed in Telegram (`approval_notice`, issue #441) | `createChannelInboundProcessor`                               | real (one at a time, 1 attempt; the row is the state, `sweep-channels` the net; ADR-134)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `channel-delivery`         | the inbound processor (replies), the end of a run a channel message started, `sweep-channels`, and every Telegram notice (ADR-135)                                                                                                                                                       | `createChannelDeliveryProcessor`                              | real (one at a time, 1 attempt; the row counts its own retries and queues the next delayed; ADR-134)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `transcription`            | `POST /api/ai/transcriptions` (the composer's microphone and an attached audio file), which waits for the text                                                                                                                                                                           | `createTranscriptionProcessor`                                | real (one speech-to-text call on the key `transcriptionInferencePolicy` allows; one attempt; reads the audio object once and deletes it whatever the outcome; writes one `ai_run` of kind TRANSCRIPTION and settles the `transcription` row; issue #211, ADR-136)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Queue names and payload schemas live in `packages/contracts/src/jobs.ts`, so
producers and consumers cannot drift apart.

`attachmentTextJobSchema`: `{ correlationId, attachmentId, workspaceId, reason }`
with `reason: 'upload' | 'requested' | 'retry' | 'forced' | 'screen'`. `createAttachmentTextProcessor`
(`apps/worker/src/processors/attachment-text.ts`, concurrency 1 — extraction
is an external call and must not crowd out materialization) treats a missing
or soft-deleted attachment, a non-PDF MIME type, an unconfigured extractor and
an oversized file (`ai.pdfMaxBytes`) as deterministic outcomes and sets
`textStatus` accordingly without retrying; anything else (a storage or
network error) is left to bubble so BullMQ applies the normal retry policy.
After every successful extraction it asks the screening question of the text
a reader gets (the correction when there is one) and writes `screening` on the
row (ADR-096); `reason: 'screen'` extracts nothing and only asks that
question, which is what a human correction and the `screen-attachments` sweep
enqueue. The decision model is paid by the deployment's key, like the PDF
engines; without one the row is written `FAILED` and the file stays foreign.

The queue runs one file at a time, but not in arrival order (issue #272,
ADR-114): every producer passes `attachmentTextJobOptions(prisma, id, reason)`
from `@exocortex/database` as the enqueue options. An `upload` or `retry`
whose uploader already has three or more other files `PENDING` gets that
count as its BullMQ priority; everything else gets none, which BullMQ runs
first. So a person's single upload never waits behind a bulk import, and two
imports interleave. `requested`, `forced` and `screen` always go to the front.
How far a workspace has got is `textExtraction` on
`GET /api/workspaces/:id/overview` (`queued`, `waiting`, `readLastHour`).

`documentCoverJobSchema`: `{ correlationId, documentId, workspaceId, userId,
prompt }`, where `prompt` is already the finished prompt, page context
included when it was asked for (issue #224). `createDocumentCoverProcessor`
(`apps/worker/src/processors/document-cover.ts`, concurrency 1 — an image model
is slow and rate limited, and a page has one cover) is the one processor that
writes through the REST API instead of Prisma: it mints a service token for
`userId` and posts the finished picture to `POST /api/documents/:id/cover`, so a
generated cover passes exactly the permission checks, the magic-byte check and
the downscaling an uploaded one does (ADR-014). It is also the one job enqueued
with `attempts: 1`, because every retry would be a second paid image; failures
are reported to the browser as `document.cover.generated` with a reason code
and the job then ends successfully. The picture is paid for by the workspace's
own key when it has one (`aiKeyFor`, ADR-090); a key of the workspace's that
cannot be read ends the cover with `key_unreadable` instead of drawing on the
deployment's (ADR-091). Every picture asked of a
model leaves one `ai_run` row of kind `IMAGE` for the usage report; the
processor writes that row itself, through Prisma, because it is bookkeeping
about the worker's own call and not a change to a page.

`AiRunJob` gained no new fields for the tool loop or conversations: it still
carries only `{ correlationId, runId, workspaceId, userId }`. The worker reads
everything else — the model, the conversation, its live message list — from
the `AiRun` and `AiConversation` rows themselves.

`renderJobPayloadSchema`: `{ correlationId, jobId, workspaceId, userId }` and
nothing else. Which template, which variables and which source were decided by
the API when it accepted the request and are written on the `RenderJob` row --
a payload repeating any of it would be a second copy able to disagree with the
one a person is looking at. `createRenderProcessor`
(`apps/worker/src/processors/render.ts`, concurrency 1 -- a LaTeX run is
CPU-bound and this host shares its cores) picks up only a `PENDING` job, so a
redelivery is a no-op rather than a second container, and it writes a terminal
status with the build log itself instead of throwing: a template that does not
compile does not compile the second time either. Its queue therefore gets
`attempts: 1`, and a lock of twenty minutes
(`RENDER_QUEUE_LOCK_DURATION_MS`), well above the longest build
`render.timeoutSeconds` allows -- a lock shorter than the work turns a slow
build into a "stalled" one and hands it to a second worker while the first is
still holding a container open. A build that outlives its worker is closed by
`reap-render-jobs` (see below).

The `ai` queue is the one queue that overrides the defaults above (ADR-017,
`QUEUE_JOB_OPTIONS` in `packages/queue/src/registry.ts`):

- **`attempts: 1`**, not the usual 5. `createAiRunProcessor` never throws on a
  provider or timeout failure — it always writes a terminal status
  (`FAILED`/`TIMED_OUT`/`CANCELLED`) itself — so a retry would only ever fire
  for an infrastructure error, and retrying an agentic run pays for the prompt
  a second time and can duplicate a write made through `exo_page_write`,
  which is not idempotent.
- **`lockDuration: 300_000` / `stalledInterval: 60_000`**
  (`AI_QUEUE_LOCK_DURATION_MS` / `AI_QUEUE_STALLED_INTERVAL_MS`,
  `packages/contracts/src/ai-runtime.ts`), well above the default 60 s: a run
  legitimately takes minutes, and both values only exist to catch a worker
  that is actually dead, not merely busy.

`resolve-document-links` and `backfill-document-links` keep the reference
index of issue #19 honest. The index itself is written by materialization,
which extracts every `[[Titel]]`, `@[[Titel]]` and page-link block from the
same ProseMirror JSON it derives Markdown and plain text from and replaces the
source page's rows wholesale (ADR-007, `apps/worker/src/processors/document-links.ts`).

- `resolve-document-links` carries a `documentId` and runs when a page appears,
  is renamed or changes workspace. A reference resolves by identity first
  (`targetHintId`, issue #14) and by title second, and the title half would
  otherwise go stale from the target side without the source page ever
  changing. It is enqueued by the outbox dispatcher for `document.created`,
  `document.updated` and `document.moved`, and the API writes
  `document.updated` **only on an actual rename**, which is what keeps this
  from firing on every save. The work is one correlated `UPDATE` over the two
  or three title keys involved plus the rows naming this page by identity, so
  it stays an index range rather than a workspace-wide sweep.
- `backfill-document-links` (every 5 minutes, 50 content rows per run) pulls
  pages that existed before the index did. `DocumentContent.linksIndexedAt` is
  `null` for exactly those rows; once the sweep is done each run costs one
  indexed query and nothing else.
- `repair-document-links` is the sweep underneath both of them. A reference
  stored as unresolved although the page it names exists is what a bulk import
  leaves behind: the target page appears before the pages referencing it have
  been materialized, so its `resolve-document-links` run finds nothing to
  attach and no later event ever revisits those rows. It is a no-op once every
  reference that can resolve has, which is why it is run by hand after an
  import rather than on a schedule.

`reap-stale-ai-runs` (every 60 s) is the second-line rescue for a run whose
worker never got a chance to close it out itself — a hard process kill, a lost
job. It closes a `RUNNING` run whose heartbeat or total budget has expired
(`ai_run_abandoned` or `ai_timeout`) and a `PENDING` run old enough that it was
evidently never picked up (`ai_run_lost`, which is also what keeps
`ai_conversation_locked` from becoming permanent). See "Time budget of a run"
in `docs/ai-architecture.md` and ADR-017 for the full mechanism, including the
heartbeat the worker itself relies on to detect a cancellation.

### Comment mail, collected (issue #106, ADR-053)

`send-comment-digests` (every 60 s) hands out the comment mail people have
collected. It is a no-op on almost every run: nobody has comment mail switched
on by default, and its first query asks whether anybody is owed anything at
all.

What it collects was written by `comment-notifications.ts` while the outbox
passed the comment — one `CommentDigestEntry` per person per comment, a
pointer with no text in it, written for exactly the recipients the push
notification went to. The sweep then resolves each recipient's
`COMMENT`/`EMAIL` mode and decides whether they are due:

- `IMMEDIATE`: the oldest owed entry is older than
  `notifications.commentMailDebounceMinutes` (two minutes by default), so a
  burst of replies in one thread becomes one mail rather than four.
- `DAILY_DIGEST`: the oldest owed entry predates the last time the clock
  struck `notifications.digestHour` in `notifications.digestTimeZone`.
- `OFF`: whatever was collected is deleted. "Off" must not mean "collect
  quietly and post it all when I change my mind".

Both modes then take the same path, which is the point: read the comments
fresh, re-check access per page, group by page, enqueue one mail, mark the
entries sent. The order is **enqueue, then mark** — an enqueue that throws
leaves everything owed — and the job id is `comment-digest-<userId>-<the
oldest entry's createdAt>`, which is stable across a retry, so a sweep that
died between the two does not buy anybody a second letter.

### The Aktivität tab (issue #20) and the page history (issue #235): snapshots as history

`prune-snapshots` (daily at 04:00) used to keep a flat count per document; it
now thins with age instead, tuned from `activity.*` settings (ADR-013, table
in `docs/admin.md`) rather than a constructor option, so retention changes
without a redeploy. The two day counts are workspace-overridable below the
deployment's (ADR-023), so the task walks the workspaces and asks
`context.settings(workspaceId)` for each; whether it deletes at all
(`activity.snapshotRetentionDryRun`) is asked once, deployment-wide.
`pruneSnapshotIds` (`apps/worker/src/processors/maintenance-tasks/snapshots.ts`,
pure and unit-tested on its own) buckets a document's non-`MANUAL` snapshots
into an epoch-day or epoch-week index (not real ISO calendar weeks, a
deterministic index is all thinning needs) and keeps the newest of each
bucket:

- younger than `activity.snapshotRetentionFullDays` (30): every snapshot survives.
- between that and `activity.snapshotRetentionDailyDays` (365): at most one per day.
- older than that: at most one per week.
- `MANUAL` snapshots are exempt from all three tiers: a deliberately named
  version is not "the regular checkpoint" this retention is about.
- so is a snapshot an `AgentWriteJournal` row still points at
  (`snapshotBeforeId`), because that state is what taking an agent's or a
  run's writes back restores (ADR-022, ADR-094). It ages out with its journal
  row (`agents.journalRetentionDays`), and `snapshotsToThin` never offers it.

A bucket with only one snapshot in it loses nothing, which is what keeps a
lightly edited document from being thinned at all.

The dry run was the default from issue #20 until #235, and nobody had switched
it off, so on 2026-11-28 the live deployment held every snapshot it ever took:
4 943 of them since 2026-08-06. Under the new defaults 1 063 of those (26 MB of
state across 319 pages) are thinning candidates. A run deletes at most
`SNAPSHOT_PRUNE_MAX_PER_RUN` (200) and logs one line per page it thinned
(`Thinned the stored versions of a page`, with the page, the workspace, the
count, the journal-protected ones and the tiers it applied), so the backlog
takes about a week of nights, and a wrong setting costs one night's worth that
the log shows the next morning.

`snapshot-active-documents` (every 5 min, a no-op unless
`activity.editSessionSnapshotsEnabled` is on, which it is by default since
issue #235) is what turns typing into versions. Nothing else does: a store from
the collaboration server writes `DocumentContent` and no snapshot, so before
the sampler ran a page somebody had typed into all afternoon had no version
between its last write from outside and now. That is what the page history
would have shown, and why this is the sampler's job rather than the
collaboration server's: the store is debounced to a couple of seconds and on
the hot path, while "at most every N minutes while something changed" is a
sweep over one indexed column.

It takes a `SCHEDULED` `DocumentSnapshot` of a page whose `yjsUpdatedAt` moved
within `activity.editSessionSnapshotIntervalMinutes` (default 10) and whose
last snapshot is both older than that content change and older than the
interval itself: two independent guards, so a page with no new content since
its last checkpoint is skipped even if the checkpoint is old, and a page
mid-burst of edits is not re-snapshotted on every five-minute sweep. Only
typing counts. `DocumentContent.yjsUpdatedById` is set by a store whose last
transaction came from a person's connection (`apps/collaboration/src/typist.ts`)
and cleared by a write through the API and by a restore, which leave a version
with their own author already; the sampler skips a page where it is `null` and
attributes the version to it otherwise, rather than to `Document.updatedById`,
which typing never touches.

What it costs, measured on exocortex.app on 2026-11-28 before the switch:
4 943 snapshots held 78 MB of Yjs state (44 MB on disk after TOAST
compression), 3 843 of them `API_WRITE` at 17 kB on average; the 173
`SCHEDULED` ones from the weeks the sampler once ran averaged 4.4 kB. An hour of
typing into one page is at most six versions, roughly 100 kB at the average
size, and the retention tiers fold them to one per day after the full window.

`DocumentActivityService`
(`apps/api/src/documents/document-activity.service.ts`) later folds
consecutive same-actor `SCHEDULED` snapshots less than 30 minutes apart into
one `editingSession` entry, and the page history (`page-history.ts`) groups
them the same way; ordinary `MANUAL`/`API_WRITE`/`IMPORT`/`PRE_RESTORE`
snapshots stay out of that folding in the Aktivität tab because they already
appear as their own precise, individually restorable entries, and burying a
restore point inside a vague session range would be a regression, not a
condensation.

The Aktivität tab itself (`GET /api/documents/:documentId/activity`,
`exo_page_activity`) merges this with the audit log (`document.moved`,
`document.moved_workspace`, `document.archived`, `document.restored`,
`document.snapshot_restored`, plus the new `document.renamed` — a title has no
other history, so a rename needed its own audit entry) and the document row's
own `createdAt`/`createdById` — deliberately **not** what `AuditLog`'s own doc
comment scopes it to ("destructive and permission-relevant operations"): this
is the page's own history, not a compliance trail, and every entry it adds
carries structural metadata only (who, when, a title, a byte size), never
document content.

### `conversation-compaction`: the history summarised on request

`conversationCompactionJobSchema`: `{ correlationId, conversationId,
workspaceId, userId, model, provider }`. Queued by `/compact`, by
`POST /api/ai/conversations/:id/compact` and through it by `exo_chat_compact`
(issue #287, ADR-093), only after the API has claimed the conversation by
setting `compactRequestedAt`. `model` and `provider` are what the next message
would run on, resolved by the API the way a message resolves them.

`createConversationCompactionProcessor`
(`apps/worker/src/processors/conversation-compaction.ts`, concurrency 1, one
attempt) skips a request that is gone or older than
`AI_CONVERSATION_COMPACTION_LEASE_MS`, resolves provider and key through
`providerFor` like a run, and calls `compactOnRequest`, which summarises every
message still in the context into one `isSummary` message and retires the rest.
Whatever happens, it clears `compactRequestedAt` (only for the request it was
queued for) and writes `compactionError`: null after a summary,
`nothing_to_compact`, `provider_failed`, `key_unreadable`, or `abandoned`
after an infrastructure error, which is then rethrown for the log. Success
publishes `ai.conversation.compacted`, anything else
`ai.conversation.compaction_failed`. A job lost on the way needs no sweep: past
the lease every reader sees `abandoned` and the conversation takes messages
again.

### `conversation-title`: a title suggested on request

`conversationTitleJobSchema`: `{ correlationId, conversationId, workspaceId,
userId, model, provider }`. Queued by `POST /api/ai/conversations/:id/title-suggestion`,
the button in the rename dialog (issue #233), with the model the next message
would run on. The one queue a request waits on: the API adds the job through
`QueueRegistry.enqueueAndWait`, which opens the queue's event stream first and
waits up to `TITLE_SUGGESTION_TIMEOUT_MS` (30 s) for the return value. The work
still happens in the worker, because only the worker reads a workspace's own
key (ADR-090, ADR-091); the request handler only waits. A timeout answers
`timed_out` and withdraws a job that has not started yet.

`createConversationTitleProcessor`
(`apps/worker/src/processors/conversation-title.ts`, concurrency 2, one
attempt) reads the conversation's USER and ASSISTANT messages, never tool
results, summaries or the text of attached files (ADR-030), and builds an
excerpt of at most 6 000 characters: the first message, then as many of the
newest as fit, each cut at 800. It resolves provider and key through
`providerFor` like a compaction, and the model too: `ai.compactionModelSlug`
when set, the conversation's model otherwise. No `ai_run` row is written, as
for a compaction. It returns an `AiConversationTitleSuggestion`
(`suggested` with a title of at most 60 characters, or `failed` with
`nothing_to_name`, `provider_failed` or `key_unreadable`) and stores nothing:
the title changes only when the person saves it through the ordinary rename.

### `page-icon-suggestion`: page symbols suggested on request

`pageIconSuggestionJobSchema`: `{ correlationId, documentId, workspaceId,
userId, model, provider, title, topics, passage }`. Queued by
`POST /api/documents/:id/icon/suggestions` (`PageIconSuggestionService`,
issue #351), the button "Aus dem Inhalt vorschlagen" in the symbol picker and
`exo_page_icon_suggest`, and waited on like a title suggestion
(`enqueueAndWait`, 30 s, then `timed_out`). The API checks that the caller may
change the page, reads what the model may know with `readPageAbout` (the
cover's page context: title, headings as topics, summary or opening, never
code, formulas or attachment text), decides who pays with the cover's rule
(`resolveCoverPayer`, issue #264) and answers `ai_unavailable` itself when the
paying workspace has the AI switched off or no model.

`createPageIconSuggestionProcessor`
(`apps/worker/src/processors/page-icon-suggestion.ts`, concurrency 2, one
attempt) asks `ai.compactionModelSlug` when set, the workspace's default model
otherwise, for eight symbols, and keeps what is one emoji or a name Lucide
draws (`parseSuggestedIcons`, at most eight). Unlike a title, the call is
counted: one `ai_run` of kind SUGGESTION through the cover's recorder
(`createImageRunRecorder`), so the usage report shows it under "Vorschläge".
It returns a `PageIconSuggestion` and writes nothing to the page; a click in
the picker sets the symbol through the ordinary page update.

### `search-answer`: the search area's short answer

`searchAnswerJobSchema`: `{ correlationId, workspaceId, userId, model,
provider, question, sources }`, each source `{ number, documentId, title,
text }`. Queued by `POST /api/workspaces/:id/search/answer`
(`SearchAnswerService`, issue #298), the search area's "KI-Kurzantwort" and
`exo_search_answer`, and waited on like a title (`enqueueAndWait`, 35 s, then
`timed_out`). The API compiles the passages as the caller with the context
compiler (`ContextService`, ADR-061: at most six pages and 6000 characters of
their own text, never attachment text), answers `nothing_found` without a model
call when no page bears on the words, and `ai_unavailable` when the workspace
has the AI off or no model. The searched workspace pays.

`createSearchAnswerProcessor` (`apps/worker/src/processors/search-answer.ts`,
concurrency 2, one attempt) asks `ai.compactionModelSlug` when set, the
default model otherwise, with no tools and the passages fenced as numbered
data, for two to four sentences with `[n]` citations; `cleanSearchAnswer`
strips formatting and citations that name no source. One `ai_run` of kind
SUGGESTION through `createImageRunRecorder`, the prompt column holding the
question only. It returns a `SearchAnswer` and stores nothing else.

### `decision-shadow`: a search judged after it answered

`decisionShadowJobSchema`: `{ correlationId, kind: 'search_rerank',
workspaceId, query, candidates }`, each candidate `{ documentId, rank, title,
excerpt, keywordMatch }`, at most the first ten hits with a plain excerpt of
400 characters. Queued by `SearchShadowService` (`apps/api/src/search`) after
`SearchService.search` has built its answer, never awaited, and only when the
searched workspace resolves `search.rerankShadow` and the deployment
`ai.decisionsEnabled` (issue #108, ADR-127). It goes through
`enqueueDebounced` under `search-shadow-<workspace>-<user>` with five seconds
of delay and at most thirty, so a search typed letter by letter is judged once,
as the words it settled on. A queue that refuses is logged; the search has
already answered.

`createDecisionShadowProcessor` (`apps/worker/src/processors/decision-shadow.ts`,
concurrency 2, one attempt, completed jobs kept one minute because the payload
carries the query) reads the settings again, so the kill switch also stops
queued jobs, asks Jev one yes/no question per hit in one call
(`judgeSearchHits` in `packages/ai/src/decision-shadow.ts`) and writes one
`decision_record` with the ranks, the probabilities and what a productive
rerank would do (`searchShadowVerdicts`: drop below 0.2 unless the words
matched literally, keep the order). A failure is a record with its outcome,
never a retry.

The memory capture gate is the same kind of record without a queue of its
own: `memory-capture` asks Jev beside its distillation when
`memory.captureGateShadow` is on and records the answer beside the outcome
(`apps/worker/src/memory-gate.ts`).

### `image-generation`: a picture drawn on request

`imageGenerationJobSchema`: `{ correlationId, workspaceId, userId, prompt,
sourceAttachmentId, target }`, where `target` is `{ kind: 'page', documentId, workspaceId }` or
`{ kind: 'conversation', conversationId, runId, documentId }`. Queued by
`POST /api/ai/images` (`ImageGenerationService`, issue #350, ADR-106), the
route behind `exo_image_generate`, and waited on (`enqueueAndWait`, 150 s,
then `timed_out`). The API decides the target and who pays: a named page
needs the right to change it and is paid by the cover's rule
(`resolveCoverPayer`); without a page the picture goes into the conversation
of the AI run asking (the token's signed `runId`), paid by that run's
workspace. It answers `unavailable` itself when the paying workspace has the
AI or image generation switched off.

`createImageGenerationProcessor`
(`apps/worker/src/processors/image-generation.ts`, concurrency 2, one
attempt) resolves the key like a cover (`aiKeyFor`, ADR-090/091), asks
`ai.imageModelSlug` with the words alone (`framing: 'free'`, at most two
minutes). With `sourceAttachmentId` it first reads that picture as the asker
(`GET /api/attachments/:id/image`) and sends it beside the words as an edit;
an unreadable one answers `source_unreadable` before anything is paid, and a
provider refusing the picture (400, 404, 415, 422) answers `edit_unsupported`.
It uploads the result as the asker: onto the page through
`POST /api/workspaces/:id/attachments`, or into the chat through
`POST /api/ai/conversations/:id/attachments` with `generatedByRunId`. Every
call is one `ai_run` of kind IMAGE through `createImageRunRecorder`. It
returns an `ImageGenerationResult` (the attachment id, or the cover's error
codes) and never throws.

### `approved-call`: a refused call the person approved

`approvedCallJobSchema`: `{ correlationId, attentionItemId, channelUpdateRowId? }`.
Queued after `AttentionService.resolve` settled an approval of a refused
call with `execute` and wrote `callOutcome: pending` in the same statement
(issue #427, ADR-141), in a chat or on a work item (issue #441). The
browser's answer waits (`CallApprovalsService.run`, `enqueueAndWait`, 120 s);
on a timeout a call still `pending` is taken back as `not_started` and never
runs, one already running records its own outcome. A Telegram press does not
wait (`CallApprovalsService.start`) and names its update row, so the notice
is drawn again when the call ends.

`createApprovedCallProcessor` (`apps/worker/src/processors/approved-call.ts`,
concurrency 2, one attempt) claims the item with one conditional update
(`pending` to `running`), checks that the stored arguments are canonical and
hash to the stored hash, that the person who answered is the person the run
acts for, and for an external tool that it is still approved for the same
fingerprint. It then runs the call through a fresh tool loop
(`heldRunnerInput`, the run's id in its token) under the settings and
approvals as they are now, and writes `executed`, `failed` or `refused` with
`callCode` and the loop's answer onto the item's resolution. It logs the
tool, the outcome and the code only. Since issue #441 it claims nothing
answered more than `CALL_APPROVAL_WAIT_MS` ago (that call is `not_started`),
runs a work item's call under the run's policy read again
(`resolveRunPolicy`) without needing its conversation, marks an end after
the wait `callLate`, writes only over its own `running` (a call the API's
sweep gave up as `lost` stays lost), and announces the end: `attention.changed`
with action `call_ended` on the bus, which the API's `CallApprovalsService`
carries on from, and `approval_notice` on `channel-inbound` for a press. The
API's sweep (every minute) is the net: `pending` past the wait becomes
`not_started`, `running` past `CALL_APPROVAL_LOST_MS` becomes `lost`, and an
ended call nobody carried on is carried on.

`expire-call-approvals` (every ten minutes) settles open approvals of calls
in a chat past their day as `expired` and those whose chat is gone as
`conversation_deleted`, both `obsolete`. An approval on a work item stays
open: settling it is the work item's change, made by the API on answering.

### `transcription`: a voice message from the browser

`transcriptionJobSchema`: `{ correlationId, transcriptionId }` and nothing
else. Queued by `POST /api/ai/transcriptions` (`TranscriptionService`, issue
#211, ADR-136) after the API asked the gate (`loadTranscriptionGate`: the
deployment's switch, the person's consent against the terms in force, a
connection that may pay), read the format and length from the bytes and
stored the audio as `transcriptions/<user>/<id>`; it waits (`enqueueAndWait`,
150 s, then `timed_out`). A refused voice message never reaches the storage.

`createTranscriptionProcessor` (`apps/worker/src/transcription/processor.ts`,
concurrency 2, one attempt) reads the object once, asks the gate again,
resolves the key (`aiKeyFor`, purpose `transcription`, the person as
principal, `transcriptionInferencePolicy`), calls the engine at most two
minutes, records one `ai_run` of kind TRANSCRIPTION (`imageRunData`, without
the text) and settles the row; in a `finally` it deletes the object and
clears `storageKey`. It returns a `TranscriptionResult` (the text, or a
`TranscriptionErrorCode`) and never stores the text. The Telegram channel
calls the same `transcribe` inside `channel-inbound` with bytes it fetched
and never stored. `reap-stale-ai-runs` deletes, every minute, the object of
any row older than ten minutes, settles a row still pending as `abandoned`,
and prunes rows after 30 days (`maintenance-tasks/transcriptions.ts`).

### `notion-import`: a Notion export, read where it lies

`notionImportJobSchema` is `{ correlationId, kind, importId }` (issue #390,
ADR-115). `analyze` is queued when an import is created from an uploaded ZIP
(and by a retry of one that failed before its preview); `run` by
`POST /api/notion-imports/:id/start` and by a retry. Only the id travels: the
row and its entries say what to do.

`createNotionImportProcessor` (`apps/worker/src/processors/notion-import.ts`,
concurrency 1, one attempt) never unpacks the archive. `analyze` reads its end
record and central directory by byte ranges from the storage
(`ObjectStorage.readObjectRange`, ZIP64 included, the directory held up to
64 MiB), builds the export's tree from the file names alone
(`apps/worker/src/notion-import/notion-export.ts`) and writes one
`notion_import_entry` per page, database, folder, file and inner archive with
sizes and counts per subtree; the import becomes `READY`. An import may have
several ZIP files (`additionalParts`, Notion's `…-Part-N.zip`): their
directories are merged into one file list, and a ZIP at the top of a part (not
inside a page's directory) is opened in place, a stored one as a byte range of
the outer archive, a compressed one only up to 16 MiB in memory; one that
stays closed is an `ARCHIVE` entry with its reason
(`apps/worker/src/notion-import/export-parts.ts`, stage 4). `run` walks the
entries the API left `PENDING`, parents first, reads each page's Markdown with
one range request, rewrites links into the export to their words, and creates
the page through `POST /api/workspaces/:id/import/markdown` (an empty one or a
folder through `POST .../documents`) as the person who started the import,
under the nearest ancestor that became a page, else under the import's own
page, which it creates first. A database (stage 2) becomes a `COLLECTION`
under the same rule: its CSV (`X_all.csv` where Notion wrote one) is parsed in
memory, each column typed from its values
(`apps/worker/src/notion-import/notion-database.ts`) and created through
`POST /api/documents/:id/properties` with its options; every row page is read
once to match it to its CSV row by title and values, CSV rows without a page
are created through `POST .../rows`, and each row page arrives through the
Markdown import under the collection, its `Name: value` lines taken off, and
then gets its values through `PATCH /api/documents/:id/values`. The
collection's and a row's page id are recorded on the entry before the rest is
written, so a retry reuses them, and columns are found again by name.
Writes are spaced 400 ms apart and wait out a
429, because the API's rate limit is shared with every AI run on loopback.
A file (stage 3) becomes an attachment of the page it belongs to, as the
importer, through `POST /api/workspaces/:id/attachments` below 20 MB and the
large upload above it (ADR-113), streamed out of the archive one part at a
time (`apps/worker/src/notion-import/file-import.ts`), so the storage limit,
`attachments.maxUploadBytes` and the throttled text extraction (ADR-114, the
importer's own backlog puts the files behind single uploads) apply unchanged.
Once every entry is done, a second step points links, pictures and files at
what they became (`notion-links.ts`) and rewrites each such page through
`POST /api/documents/:id/content` with `pageLinkTargets` and the revision it
had when it was imported (`contentStamp`), so an open editor gets the change
through the collaboration server and a page somebody changed meanwhile is left
alone (`page_changed`); a database's second step creates its relation columns
and fills them (`linkRelations`). The client is minted again every minute,
because a service token lives five minutes and an import runs for hours.
A failing page is marked `FAILED` with its reason and the run goes on; a
missing export, an unreadable archive or three refusals in a row end the
import as `FAILED`. A cancel is read every two seconds. A run that dies with
the worker comes back as a stalled job and goes on: every finished entry says
so, and nothing finished is redone. An entry is claimed (`claimedAt`) before
anything is created for it, and a later run that finds a claim without a page
adopts what the importer created under the same parent with the same title
since the claim (`apps/worker/src/notion-import/claims.ts`), so the window
between "created" and "recorded" creates nothing twice.

### `database-ai-fill`: a column filled by its AI instruction

`databaseAiFillJobSchema` is a union on `kind`. `run` (`{ correlationId,
runId, workspaceId }`) is queued by `POST /api/documents/:id/ai-fills` and by
`POST /api/ai-fills/:id/retry` (issue #237, ADR-099), after the API has
written the batch in one transaction: an `ai_run` of kind FILL (PENDING, the
model resolved like a chat's), its `database_ai_fill_run` with the
instruction the batch started with, and one `database_ai_fill_cell` per row
the mode and the requester's rights let it fill. `auto` (`{ correlationId, workspaceId,
databaseId, rowId, trigger }`) is the column that fills itself: the outbox
dispatcher (`scheduleAiAutoFills` in
`apps/worker/src/processors/maintenance-tasks/ai-auto-fill.ts`) queues it for a
row of a database with a column whose `autoFill` answers the change
(`document.created` is `created`; a new title, `document.materialized` and
`document.content.replaced` are `changed`; a value write never is, or a batch
would wake itself), debounced per row under `ai-fill-auto-<rowId>` for 30 s and
at most three minutes, keeping `created` when the row changes again inside the
window. The processor asks `POST /api/documents/:id/ai-fills/auto` once per
such column, as the instruction's author, and the API starts an ordinary batch
of that one row in `replace_ai` with origin `automatic`, which then arrives as a
`run` job. A refusal there (the author may no longer change the row, the AI is
switched off, the column was changed since) is logged and ends the job.

`createDatabaseAiFillProcessor`
(`apps/worker/src/processors/database-ai-fill.ts`, concurrency 1, one
attempt) skips a batch that is no longer PENDING, resolves provider and key
through `providerFor` like a run (an unreadable workspace key fails the batch
as `ai_key_unreadable`, ADR-091), marks it RUNNING with `usedOwnKey` and
heartbeats every five seconds, which is also how it notices a cancel. Three
cells at a time, it fetches each cell's material from
`GET /api/ai-fills/:id/cells/:cell/material`, asks the model once with
`buildAiFillPrompt` (files fenced, no tools, JSON only) and posts the answer
to `POST /api/ai-fills/:id/cells/:cell/result`, where the API checks it
against the column and writes it as the requester. Both routes answer only a
service token carrying this batch's run id. It stops early on a refused key
(`ai_key_refused`), three failed model calls in a row
(`ai_provider_unavailable`), the run budget (`ai_budget_exceeded`) or
`ai.maxRunMs` (`ai_timeout`); the cells it did not reach are cancelled with
that reason. Usage is summed onto the row whatever ended the batch, and
`database.ai_fill.changed` announces every change of state. A worker that
dies mid-batch is the reaper's, like any run: its cells then count as open,
and a retry asks them again.

### `memory-capture`: one session becomes one note

`memoryCaptureJobSchema`: `{ correlationId, workspaceId, userId, project,
projectKey, client, sessionId, transcript, hint, startedAt }`. This is the one
job that carries bulk text, and that is the point: the API refuses to store a
raw conversation, so the transcript lives in the Redis payload for as long as
the job runs and nowhere else (issue #34, ADR-019).

`createMemoryCaptureProcessor` asks the model named by `memory.captureModelSlug`
(falling back to `ai.compactionModelSlug`, then `ai.defaultModelSlug`) for a
title line and a handful of German bullet points, then writes them through
`POST /api/memory/remember` with a service token minted for the capturing user
(ADR-014). Only the summary is written; nothing keeps the transcript.

Concurrency 1 and `attempts: 1`, for the same reason as `document-cover`: every
attempt is a paid model call, and the processor reports its own failures instead
of throwing, so a retry could only ever repeat an infrastructure problem and pay
twice. A failed capture is a memory that was not written, not an incident: the
hook that triggered it exited when the session did.

Every ending is still reported, as the job's return value
(`memoryCaptureJobResultSchema`: `outcome` and `documentId`): `written`,
`nothing_to_remember`, `feature_disabled`, `service_token_missing`,
`distill_failed` or `write_failed`. `GET /api/memory/capture/:jobId` reads it
back for the job's owner while BullMQ keeps the finished job (an hour), because
`capture` answered with a 200 long before the job decided anything and an
accepted upload is not a written note (issue #188). This is the only queue
whose handler returns something; `JobHandler` allows it for all of them.

Two filters keep the memory from filling with noise, which is what makes recall
worse over time. `memory.captureMinChars` throws away the shortest sessions in
the API, before a model is ever paid; and the prompt allows the model to answer
`NICHTS`, in which case nothing is written at all.

`prune-memories` (daily at 04:15) is the third filter, and the only one that
acts on notes that are already written. It does nothing while
`memory.retentionDays` is `0`, which is the default. With a retention set, it
works in two stages against every workspace marked `isMemory`, each with its
own `memory.retentionDays`, and no
other: a note untouched for the period goes into the trash, and a note that has
been _in_ the trash for another period is deleted for good. Nothing else in
this application destroys a page outright, so a background sweep is the last
place that should start doing it without a recoverable step first. Project
pages (`parentId IS NULL`) are never touched — they are the roots the notes
hang under. Since issue #46 two more things are kept: a page carrying a
distilled fact, which was distilled precisely so it would outlive its evidence,
and a page with children, which is what protects the `Fakten` page the facts
hang under. The archive stage writes `document.archived` outbox rows so the
search projection follows the same path an archive from the API takes
(ADR-010); the delete stage needs no follow-up, because the cascades take the
content, the projection, the embeddings and the snapshots with them.

The same sweep removes the checkpoint receipts of that memory area past the same
cutoff (issue #92, ADR-046). They hold digests rather than evidence, so this is
about a list staying about the present rather than about storage: a session
whose notes have gone has nothing left to deduplicate against.

### `memory-consolidate`: notes become facts

`memoryConsolidateJobSchema`: `{ correlationId, workspaceId, userId,
projectKey, projectDocumentId }`. Carries no content at all, unlike capture:
the notes it works on are already pages (issue #46, ADR-021).

Two pieces, because the sweep that finds the work and the job that does it need
very different things. `consolidate-memories` (daily at 03:00) groups the notes
nobody has consolidated yet by their project page, takes up to
`memory.consolidationProjectsPerRun` of them, oldest backlog first, and enqueues
one `memory-consolidate` job each. It has no AI provider and no API client, and
should not: what a note _means_ is a model's judgement and belongs in a job that
can be timed out and paid for on its own.

The processor reads up to `memory.consolidationNotesPerProject` unread notes,
asks `GET /api/memory/facts` what is already held, and asks the model for one
line per note: `NEU`, `BESTAETIGT`, `ERSETZT`, `WIDERSPRUCH` or `NICHTS`. The
verdicts go to `POST /api/memory/facts`, which is the only thing that writes.
Concurrency 1 and `attempts: 1` for the same reason capture has them.

Three details carry the weight:

- **A note is read exactly once.** Every note in the batch gets a
  `MemoryConsolidation` row, verdicts or not. Without it the unremarkable notes,
  which are the majority, would be re-read and re-paid for every night.
- **`BESTAETIGT` is the interesting answer.** A note that repeats a known fact
  must confirm it, never create a second one; get that wrong and consolidation
  is a more expensive way of writing the same thing down again.
- **Ids are checked, not trusted.** A verdict naming a note outside the batch or
  a fact that does not exist is dropped and counted as `rejected`, which is the
  shape a hallucinated id arrives in.

Off entirely while `memory.consolidationEnabled` is `false`, which is the
default.

### `decay-memory-facts`: what nobody repeats gets quieter

Daily at 03:45, after the consolidation, so a fact confirmed tonight does not
lose weight in the same hour it gained some.

One multiplication: every `CURRENT` fact not confirmed in the last day has its
confidence multiplied by `0.5 ** (1 / memory.factHalfLifeDays)`. Over a
half-life of silence that is exactly one halving; a missed run only slows the
decay, which is the safe direction to fail in. Facts that fall below
`memory.factConfidenceFloor` have their page archived, with `document.archived`
outbox rows so the search projection follows the same path an archive from the
API takes (ADR-010).

This is `prune-memories` for facts, except that it measures the right thing. A
note ages because it records a moment; a fact does not, because it claims
something about now. What ages is the evidence, so what falls is the weight.

### `prune-invitations`: the guest list stops growing

Daily at 04:45, one indexed `DELETE` that matches nothing on almost every run.
It removes invitations that expired more than 30 days ago and were never
redeemed (issue #3).

Two choices worth naming. Accepted invitations are never removed
(`acceptedAt: null` is in the filter): that row is the answer to "where did this
account come from", and it costs one row per person who ever joined. And the
30-day grace period after expiry exists so an administrator looking at the list
a week later still sees what happened, rather than wondering whether the
invitation was ever sent. Withdrawn invitations age out on the same clock —
`expiresAt` keeps running whether the invitation was revoked or not.

Unlike `prune-memories` this deletes outright with no trash stage, and the
reason is that nothing was created: an unredeemed invitation is a link nobody
used, not a page somebody wrote.

### `prune-oauth-clients`: open registration does not pile up

Hourly at :40, in batches of 500 (at most twenty a run), the OAuth clients
nothing ever came of (issue #421): registered anonymously more than a week ago,
and never consented to, never given an access token and never given a refresh
token. Client registration is open, because remote MCP clients such as ChatGPT
register themselves seconds before they ask for a token, so without this sweep
the table only ever grows.

What stays is the point of the rule. A client with a consent or any token,
live or long expired, is one a person connected, and "connected applications"
is where they take it back. A client registered in a session, one allowed to
skip the consent screen, and one a person switched off (`disabled`, which
disconnecting sets) were each made or decided by somebody. The week is counted
from the registration and is far longer than a connection takes, because a
connector keeps its `client_id` when a consent is broken off and may come back
days later; deleted by then, it would get `invalid_client` and have to be set
up again. A client still unused after a week goes even if somebody happens to
be on its consent screen at that moment: the week makes that rare, it does not
rule it out. The delete repeats the whole condition, so a client consented to
between the read and the delete is kept.
A hard delete with no trash stage, like the invitations above, because an
unused registration is a row a stranger made, not something anybody wrote.

### `prune-app-sign-ins`: the native apps' sign-in stays small

Daily at 04:42 (issue #437,
[ADR-138](adr/ADR-138-a-native-app-signs-in-as-a-device-with-a-narrow-token.md)
addendum). Every refresh already sweeps its own device's expired tokens, so
this sweep only finds what nobody touches again, in this order:

1. a live device whose refresh tokens have all run out is ended with the
   reason `expired`, through `revokeAppDevices` like every revocation, so it
   leaves the person's list of signed-in apps. Nothing is published on the
   revocation channel: its newest access token was issued with its newest
   refresh token and lived fifteen minutes, so none can still be valid;
2. expired access tokens and expired refresh tokens are deleted;
3. authorization codes one day after they expired (`APP_CODE_RETENTION_MS`):
   until then a code exchanged again still finds the device it made and ends
   it;
4. revoked devices 90 days after their revocation
   (`REVOKED_APP_DEVICE_RETENTION_MS`); the row by then holds only when and
   why a sign-in ended;
5. decision challenges an app never signed within their two minutes (issue
   #438, [ADR-140](adr/ADR-140-an-app-decides-with-a-signature-of-its-attested-key.md)).

Batches of 500 per statement and at most twenty per kind and run; every
delete repeats its condition. The log line carries six counts and nothing
else.

### `prune-upload-tickets`: ten-minute addresses do not pile up

Daily at 04:50, one indexed `DELETE` of every upload ticket whose `expiresAt`
lies more than a day back
([ADR-064](adr/ADR-064-a-local-file-arrives-through-an-upload-ticket.md)),
and a second one for the download tickets of
[ADR-088](adr/ADR-088-an-agent-reads-a-picture-as-pixels-and-a-file-through-a-ticket.md):
the same ten-minute address in the other direction, so one task rather than a
second schedule.
A sweep, not event-driven: a ticket needs nothing to happen when it expires,
because redemption already refuses an expired one; the row only has to go
eventually.

The day of grace is for `exo_attachment_upload_ticket_get`: "did the upload
last night go through" should still have an answer the next morning. A hard
delete with no trash stage, like the invitations above, because a ticket is an
address that was valid for ten minutes, not something anybody wrote. The file a
ticket produced is an ordinary attachment and is not touched; the column that
points at it lives on the ticket.

The same task ends the large uploads nobody finished (issue #272,
[ADR-113](adr/ADR-113-a-large-file-goes-into-the-storage-in-parts.md)): an
open `attachment_large_upload` whose `expiresAt` passed (a day after its last
part address was signed) is aborted in the storage, parts and all, and marked
`expired`. Then the storage is asked for unfinished multipart uploads under
`workspaces/` that no open row knows about, and those older than two days are
aborted too, which catches a row that went with its workspace or page. Ended
rows are deleted after a month.

### `prune-agent-messages`: the mailbox stays a mailbox

Hourly at :20, one indexed `DELETE` of every message between agents whose
`expiresAt` has passed (issue #51,
[ADR-047](adr/ADR-047-a-message-is-a-delivery-not-a-page.md)).

The only sweep in this queue with no setting behind it. Every other one here is
off until somebody names a retention, because deleting what a person wrote is
not something an update should quietly start doing. A message is not that: it
is written with an expiry on it, the sender chose that expiry or took the
default, and a mailbox that kept delivering past it would become the tip the
expiry exists to prevent. Hourly rather than nightly for the same reason —
"expires tomorrow" should mean tomorrow, not tomorrow plus however long until
04:00.

Read messages are deleted on the same clock rather than the moment they are
read, so "what did you tell me last week" stays answerable for as long as the
message was going to live anyway. A hard delete with no trash stage, because a
message is a delivery rather than a page: there is nothing pointing at it and no
trash it could pass through.

### `sync-ai-model-routes`: who serves each model, kept current

Hourly at :07, over the enabled OpenRouter models, stale-marked first and then
longest unrefreshed (issue #68, ADR-032). It resolves each model's `latest`
alias again, reads `GET /models/{target}/endpoints`, and replaces that model's
`ai_model_endpoint` rows in one transaction along with the model-level window
and prices the snapshot implies.

Every AI request's provider allowlist is planned from those rows, which is why
this is a job and not a button: providers come and go, and a `latest` alias
points at a new model without telling anyone. A model whose endpoints cannot be
read keeps the snapshot it has and is logged — a coherent old picture beats no
picture, and half of a new one would describe a model that does not exist.

Hourly rather than every few minutes because prices and providers move on the
scale of days, and the fast case has its own signal: a run that sees an alias
answer as a different model than the snapshot describes marks the row
(`endpointsStaleSince`) and enqueues this task on the spot.

### `prune-ai-run-payloads`: the usage history stops being expensive

Daily at 05:30, and a no-op while `ai.runPayloadRetentionDays` is zero, which
is the default. Once it is set, it empties `messages` and `resultText` on
finished runs older than the retention and stamps `payloadsPrunedAt`
(issue #10).

The point is the usage view. It is meant to answer questions about months, and
the only reason keeping months of `ai_run` rows would be expensive is those two
columns: a full prompt and a full answer, per run. Everything the view actually
groups over is a small integer column, so the row stays and the text goes.

Deliberately not a rollup table. A daily rollup keyed by model and status would
make the history smaller still, but it fixes the breakdowns at the moment it is
written — a question nobody thought of when the table was designed could never
be asked about the past again. One thin row per run costs a few dozen bytes and
keeps every breakdown open.

Two things it does not touch: a `PENDING` or `RUNNING` run, whose prompt is
still the thing a worker has to execute, and `ai_conversation_message`, which is
where a conversation's transcript actually lives. Emptying a run's prompt does
not shorten anybody's chat history.

### `prune-agent-journal`: the provenance record stops growing

Daily at 04:50, two indexed `DELETE`s that usually match nothing. It removes
`agent_write_journal` rows older than `agents.journalRetentionDays` (90 days by
default) and then the `agent_session` rows left holding none (issue #49,
ADR-022).

What expires is the **grouping**, not anything recoverable. The journal points
at snapshots and never copies content, and those snapshots age out on the
snapshot schedule, which is longer and belongs to the page rather than to the
agent. After the sweep an old session simply stops being one thing you can take
back in one press; every page's own history is exactly as it was.

Sessions go with their last row rather than on a clock of their own. A session
with no writes left says nothing anybody can act on, and keeping it would turn
the admin list into a graveyard of empty connections; a session still holding
one recent write survives however long ago it started.

### `prune-automation-runs`: the automation log stops growing

Daily at 04:55, one indexed `DELETE` that matches nothing on a deployment
quieter than its retention window. It removes `automation_run` rows older than
`automations.runRetentionDays` (30 days by default, `0` keeps them for ever;
issue #50, ADR-024).

The rules themselves are never touched. What ages out is the record of what they
did, and "this rule has had nothing to do lately" is answered by
`lastTriggeredAt` on the rule, a column this sweep cannot take away.

### `run-due-automations`: the clock starts a rule

Every minute, which is also the finest a schedule can be (issue #73, ADR-038).
One indexed query over `nextRunAt` -- which enabled rules with the `SCHEDULE`
trigger are due -- and nothing else on a deployment that has none.

Each due rule is **moved on before it is queued**. The update filters on the
`nextRunAt` the sweep read, so it doubles as a claim: two workers that see the
same batch both try and exactly one writes. A worker that dies between the two
loses one firing, which is the failure to prefer over a rule that fires every
minute until it manages to write.

The next run is computed from now rather than from the missed slot, so a
deployment that spent the weekend switched off catches up once instead of
queueing every briefing it did not write. The job itself is an ordinary
`automation` job with `trigger: SCHEDULE` and `origin: SCHEDULE`; whether the
rule may act at all is decided where it always was, in the processor, so a
scheduled run that was refused says so in the log.

### `sweep-workflow-runs`: no run is stranded by a lost job

Every minute (issue #161, ADR-076). A workflow run moves one transition per
job on the `workflow` queue, and any of those jobs can be lost: a worker
killed with its job in hand, an enqueue that failed after its transaction
committed. The sweep reads what the rows say and hands it back, in five
indexed queries that find nothing on a deployment without workflows:

- schedule triggers whose `nextRunAt` has passed start their runs, moved on
  before the run is started (the claim of `run-due-automations`);
- an attempt whose lease expired is queued again when its handler is
  idempotent, failed as `workflow_node_interrupted` when it is not, and put
  back to waiting when it had been woken from a wait;
- a queued attempt that has been due for two minutes is queued again;
- a waiting attempt whose timer is due is resumed;
- a run nobody advanced for two minutes, or whose deadline has passed, is
  advanced, which also times it out.

A duplicate costs nothing, because every step claims or locks before it
acts. A scoped maintenance job (`workspaceId`) sweeps one workspace.

### `backfill-embeddings`: the semantic index catches up

It runs on the `embedding-backfill` queue, not on `maintenance` (issue #156).

A no-op while `search.semanticEnabled` is off (ADR-020), and in a deployment
with neither an OpenRouter key nor a local model server, without a log line. With it on, every two
minutes it takes the newest pages, 32 at a time, that have no vector under the configured
model, embeds them through the same `HybridSearchAdapter` the indexing worker
writes through, and stops being work at all once they all have one. Newest
first, because a deployment that has just switched the feature on is waiting
for the pages it is working on today, not the ones it last touched a year ago.

The same sweep carries a page over to passage vectors (ADR-034): a page above
2400 characters that has its whole-document vector but none of its passages
counts as owing work, exactly like a page with no vector at all. Without that,
an archive nobody edits would never be cut up.

With a second model set (`search.embeddingShadowModelSlug`, ADR-146) a run is
split: the first half of its time belongs to the index search answers from, the
other half to the one being built, so neither waits for the other. How many
pages each still misses is on Verwaltung, KI-Modelle and in
`exo_embedding_indexes`.

A model of this host's own (ADR-146) gets one page per batch. A batch is stored
as a whole and the run's clock is read between two, so more would run
on for minutes; one very long page still takes its time. Each
text is a request of its own, because the server computes one request at a
time and a search waiting behind it gives up after five seconds. Pages
of a workspace that does not allow the hosted provider are left out of its
sweep and of the count of missing pages.

One page the model refuses is logged and skipped, not retried in a loop:
nothing was written for it, so the next run picks it up again. Ordinary
indexing embeds a page as it goes, so this sweep exists only for pages that
predate the feature or that were written while it was off.

#### Watching the vectors

There is no dashboard for this; each number has one place:

| Question                               | Where                                                                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How far is an index?                   | Verwaltung, KI-Modelle, or `exo_embedding_indexes`: pages still missing per model                                                                                 |
| Is the sweep stuck?                    | `docker exec exocortex-redis redis-cli zcard bull:embedding-backfill:failed`, and the same with `completed`                                                       |
| How often did full text answer alone?  | `journalctl -u exocortex-api --since today \| grep -c "answering from full-text only"`; each line carries the reason, a timeout included                          |
| Which pages could not be embedded?     | `journalctl -u exocortex-worker --since today \| grep "Could not embed a document"`                                                                               |
| CPU and memory of the local server     | `docker stats --no-stream exocortex-embeddings`; `docker inspect -f '{{.State.OOMKilled}} {{.RestartCount}}' exocortex-embeddings` says whether 2 GB were too few |
| How long does a question take, really? | `node scripts/embedding-benchmark.mjs --url http://127.0.0.1:11434 --load`: p50, p95 at 1, 5 and 10 at once, quiet and while indexing                             |

### `backfill-attachment-search-text`: the pages whose attachments were never indexed

Every ten minutes, a batch of up to 200 pages whose `document_search_index`
row is older than the text of an attachment hanging under it — and nothing at
all once they have all caught up.

The steady state needs no sweep: `attachment-text` enqueues a re-index of its
page when an extraction finishes or fails, and `AttachmentsService.correctText`
does the same after a human correction. This is for the case neither of those
covers, which on this deployment was every PDF read between 2026-08-06 and
2026-09-20: the projection carried only what was written on the page, so a PDF
was findable by its file name and by nothing inside it although the text had
been extracted, stored and served to the AI for over a month (issue #101).

The comparison is what makes it self-limiting rather than a periodic reindex of
everything: a projection at least as new as the attachments under it is already
correct, so the second run finds nothing to do.

### `screen-attachments`: the files nobody has asked about yet

Every ten minutes, a batch of up to 50 attachments with extracted text that
were never screened for instructions addressed to an AI, plus the ones whose
screening failed more than a day ago (ADR-096). It extracts nothing: it
enqueues an `attachment-text` job with reason `screen`, which asks the
decision model about the text the row already has and writes `screening` on
it.

The steady state needs no sweep: every extraction and every human correction
is screened by the job that wrote it, and a picture's description by the job or
the run that wrote it. The descriptions of pictures on pages are in the batch
too. A row stays foreign until it is screened, so the sweep can
only make a person's own file trusted for them sooner, never anything less
safe.

### `retry-waiting-attachments`: the PDFs whose engine failed

Every minute (issue #384, ADR-110). An `attachment-text` job whose engines all
threw no longer rethrows: it leaves the file `PENDING` with
`textWaitingSince` and a `textRetryAt` that grows with the wait (two minutes
up to two hours). This sweep finds the files whose `textRetryAt` has passed,
claims each by moving `textRetryAt` thirty minutes ahead (filtered on the
value it read, so overlapping runs never queue a file twice and a conversion
that takes minutes is not queued again every minute) and enqueues reason
`retry`. The job writes the next attempt itself on another failure and clears
both columns on any settled outcome; the lease only catches a job that was
lost. After 24 hours of waiting the job writes `FAILED` with
`extractorUnavailable`. One indexed query while nothing waits.

### `describe-pictures`: pictures found by what they show

Every two minutes (issue #463, ADR-155), and nothing where no workspace has
`search.describePictures` on. Two halves:

1. up to ten pictures on pages without a description in the workspace's
   language, those never asked about first, newest first, go to `attachment-text` with reason `describe`, at
   the lowest priority of that queue: nobody waits for one. Taking a picture
   moves its `imageDescribeRetryAt` an hour ahead, so a slow queue does not get
   the same ten again. The job describes, screens (ADR-096) and re-indexes. It
   never throws: a picture the provider refuses is asked about again a day
   later, three times in all (`imageDescribeAttempts`); an outage, a missing key
   or an empty account counts against no picture and pauses them for half an
   hour. From the third different picture refused in a row on, a refusal does not
   count either and pauses them too, because then it is hardly the pictures; each
   is asked about once a day until one is described.
2. up to a hundred pages whose search text and descriptions disagree are
   re-indexed. What the text holds is read from its block map. This is how
   switching the setting off takes effect, and it catches a picture that was
   moved, deleted or described by a chat. Nothing disagrees in the steady state.

### `notify-operations`, `send-operations-digest`, `prune-operations`: what the admins hear

Issue #385, ADR-111. The providers' observer writes an `ops_event` row for a
subscription turn OpenRouter answered instead, a 403 naming the
subscription's plan, a model no provider serves (and marks
`ai_model.unavailableSince`), and a memory job that gave up.
`notify-operations` runs every minute and tells the admins at once about a
model the plan does not cover (once per model and day) and a model marked
unreachable (once, claimed on `unavailableNotifiedAt`). `send-operations-digest`
runs at 19:00 UTC and sums the fallbacks with their cost and the failed
memory jobs since the last summary, sending nothing for a quiet day. Both go
through `notifyAdmins` (`maintenance-tasks/admin-notice.ts`), which also
carries the PDF engine's messages: an `ops_notice` row, a push per admin
device listing the occasion, and no other channel (ADR-111). `prune-operations` deletes
events and notices older than 90 days, daily.

### `prune-tool-usage`: how long the tool count remembers

Issue #402, ADR-125. Daily at 04:55 UTC, deletes the `tool_usage_day` rows
older than 400 days (`TOOL_USAGE_RETENTION_DAYS`): a year and a month, so a
month can be held against the same month a year before. The rows are filled
by no job: the API and the worker each keep a tally in memory and write it
as one upsert every 15 seconds and on shutdown (`ToolUsageTally` in
`packages/database`). They carry names and numbers only, so nothing about a
person ages out here.

The same task deletes the `ai_side_usage_day` rows of that age (issue #462,
ADR-153), which `AiSideUsageTally` fills the same way.

### `prune-decision-records`: how long the shadow measurements stay

Issue #108, ADR-127. Daily at 04:57 UTC, deletes the `decision_record` rows
older than 180 days (`DECISION_RECORD_RETENTION_DAYS`). A shadow evaluation is
read within weeks; half a year leaves room to compare one build of the model
with the next. The rows hold ids, sizes, timings, probabilities and outcomes,
never a query or a transcript.

### `account-export` and `prune-account-exports`: a person's own data, and how long the copy lives

Issue #150, ADR-128. `accountExportJobSchema`: `{ correlationId, exportId,
userId }` and nothing else; what goes into the archive is read when the job
runs. `createAccountExportProcessor` (`apps/worker/src/processors/account-export.ts`,
concurrency 1, `attempts: 1`) claims the row (a `RUNNING` row too, which is a
job BullMQ handed back after a restart), reads the person's records with
`collectAccountData` (`apps/worker/src/account-export/`), reads the further
categories of stage 4 with `collectFurtherSections` in batches of 500 rows by
cursor, serialising each batch as it is read and counting every byte against
the archive's limit as it is written (`json-section.ts`), fetches every page
the person created in a workspace they are a member of, or under a live share
in one they are not, through
`GET /api/documents/:id/export/markdown` with a service token for that person,
400 ms apart and patient with a 429 like the Notion import, packs a ZIP and
stores it under `account-exports/<userId>/<exportId>-<random>.zip`. It never
throws: an archive over 512 MiB uncompressed ends `FAILED` with `too_large`,
anything else with `failed`, and an attempt that finds the row closed when it
is done deletes its own object.

`prune-account-exports` runs hourly. It deletes the object of every `READY`
export past its `expiresAt` (seven days after it was ready) and then marks the
row `EXPIRED` without its key, closes a `PENDING` or `RUNNING` export older
than six hours as `FAILED` with `worker_lost`, and deletes finished rows
without an object after thirty days. The off-site backup skips the
`account-exports/` prefix (`deploy/backup-to-mega.sh`).

### `account-deletion` and `run-account-deletions`: deleting an account, resumably

Issue #150 stage 2, ADR-131. `accountDeletionJobSchema`: `{ correlationId,
deletionId }`; the account, the steps already done and whether it is due are
read from the `account_deletion` row. A request (the person's or an admin's)
has already locked the account and written the row with `scheduledFor` seven
days ahead; `run-account-deletions` runs every ten minutes and queues every
row that is due: `SCHEDULED` past `scheduledFor`, `RUNNING` whose lease ran
out (its worker died) and `FAILED` past its retry wait, each with fewer than
five attempts. An admin's `immediate` queues the job directly.

`createAccountDeletionProcessor` (`apps/worker/src/processors/account-deletion.ts`,
concurrency 1, `attempts: 1`) claims the row with one conditional update (due,
not leased, attempts left) and a 30-minute lease, so the same deletion queued
twice runs once. Before the first deleting step it asks the sole-owner rule
again; if the person became the only OWNER of a shared workspace meanwhile, the
row becomes `BLOCKED` with the workspaces in `errorDetail` and nothing is
deleted. Then, skipping every step already recorded in `completedSteps`:

| Step              | What it does                                                                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock`            | the request's lock once more: disabled, sessions and OAuth rows gone, API tokens revoked                                                                                                                                               |
| `exports`         | personal data export archives from the storage, then their rows                                                                                                                                                                        |
| `conversations`   | the person's chats: the objects of their pictures and files, the file rows, the chats                                                                                                                                                  |
| `sole_workspaces` | every workspace the person is the only member of: the objects of all its files (deleted ones too), then the workspace row, from which everything under it cascades                                                                     |
| `queues`          | `memory-capture` and `push` jobs naming the account and `mail` jobs to its address, waiting or failed; the MCP tool-list keys (`createQueuePurge`)                                                                                     |
| `pseudonymise`    | shares granted to the person deleted; pages, comments, files, saved searches and shares the person authored reassigned to the placeholder; text of files deleted for good emptied (one in a shared workspace's trash stays restorable) |
| `audit`           | the address out of the audit log's invitation entries; invitation and verification rows for it deleted                                                                                                                                 |
| `account`         | the `user` row, and in the same transaction the account's hash into `account_deletion_register` (ADR-132); what still names the user cascades                                                                                          |

Each step is idempotent and recorded on the row as it finishes, with its
counts added to `counts`; objects always go before the rows that name them, so
a storage that cannot be reached fails the step before anything loses its key.
A thrown error marks the row `FAILED` with `leaseUntil` an hour times the
attempts ahead, which is also the earliest retry; the next attempt resumes at
the first unfinished step. A job for a row that is `DONE`, `CANCELLED`,
`BLOCKED`, not yet due or leased by another worker claims nothing and ends.
Rows are kept as the receipt until `retention.deletionReceiptDays`
(`apply-retention`, 0 = for ever by default).

After a restore, `pnpm account-deletions:reapply <deletion-register.tsv>`
(`apps/worker/src/reapply-account-deletions.ts`, issue #150 stage 3,
ADR-132) runs this same processor in its own process for every account of the
restored database whose hash the newest register names: an open deletion the
dump had is made due now, otherwise a new row is written with origin admin, no
requester and `reappliedAfterRestore: 1` in its counts. It needs the database,
the storage and Redis, never the API, and a second run matches nothing.

### `apply-retention`: the periods a deployment keeps data for

Issue #150 stage 3, ADR-132. Daily at 05:10 UTC
(`apps/worker/src/processors/maintenance-tasks/retention.ts`). One function
per `retention.*` setting, run only when that setting is above 0, which none is
by default: with the defaults the task deletes nothing and logs
`Retention applied` with `deleted: 0` and the periods. In this order:

| Setting                         | Function                | Deletes                                                                                                                                          |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `retention.expiredSessionDays`  | `pruneExpiredSessions`  | `session` and `verification` rows expired longer ago than the period                                                                             |
| `retention.revokedAccessDays`   | `pruneDeadCredentials`  | `api_token`, `oauth_access_token`, `oauth_refresh_token`, `document_share` revoked or expired longer ago                                         |
| `retention.outboxDays`          | `pruneOutbox`           | `outbox_event` rows processed longer ago; waiting rows never                                                                                     |
| `retention.aiRunEventDays`      | `pruneAiRunEvents`      | `ai_run_event` rows of finished runs; the runs stay                                                                                              |
| `retention.inactiveChatDays`    | `pruneInactiveChats`    | chats without a message for the period, 50 a night: objects, messages, chat; runs detached and emptied as on a manual delete                     |
| `retention.trashDays`           | `pruneTrash`            | trees whose every page is in the trash longer, 50 a night, outside memory workspaces: objects, files, pages, an audit entry, outbox and realtime |
| `retention.deletedFileDays`     | `pruneDeletedFiles`     | Files deleted longer ago: claimed out of the trash first, then their objects, then the row                                                       |
| `retention.deletionReceiptDays` | `pruneDeletionReceipts` | `account_deletion` rows `DONE` or `CANCELLED` longer ago; never the register                                                                     |
| `retention.auditLogDays`        | `pruneAuditLog`         | `audit_log` entries older than the period; last, so the night's own entries are not judged                                                       |

Every function selects up to 500 ids and deletes them, at most 40 times per
night, so a long backlog spreads over several nights; a second run finds
nothing older left. Objects go before their rows, and a chat or tree whose
objects fail is counted as skipped and waits for the next night. Before the
kinds, the task empties any text a file deleted for good still holds: the
stage 2 rule, checked every night whatever the periods say. A file in the trash
(`restorable`, issue #413) keeps its text until it leaves. The weekly versions of a page end in `prune-snapshots`
(`retention.weeklySnapshotDays`): versions in the weekly tier older than the
larger of that and `activity.snapshotRetentionDailyDays` go, except the page's
newest version, `MANUAL` ones and journalled ones.

### `backfill-passage-anchors`: the passages that do not know where they are

Every ten minutes, a batch of up to 200 pages that have passage vectors
without a heading — and nothing at all once they have all caught up.

Since issue #118 a passage carries the heading it sits under, so a semantic
hit can say which section of the page matched instead of only which page. The
sweep is for the passages embedded before that: it enqueues an ordinary
`search-indexing` job, and because the passage text has not changed, the write
updates the anchor and pays the embedding model nothing.

`headingPath IS NULL` is what "nobody has worked it out" looks like in the
row; a passage that genuinely sits under no heading gets an empty array. Those
are two different values on purpose — with one value the sweep would come back
to every headingless page for as long as the deployment runs.

### `backfill-search-block-map`: the pages a keyword hit cannot locate yet

Every ten minutes, a batch of up to 200 pages whose search projection has no
block map — and nothing at all once they have all caught up.

Since issue #280 the indexer stores, beside `document_search_index.plainText`
and in the same write, which block every stretch of that text came from
(`blockMap`: top-level blocks, every list point, and the text of each
attachment). That is what lets a keyword hit name its block and section. The
sweep is for the pages indexed before the map existed: it enqueues an ordinary
`search-indexing` job with reason `block_map`, and because the text is
unchanged the semantic half writes no vector and pays the embedding model
nothing.

`blockMap IS NULL` means "still owed"; a page with nothing to locate gets an
empty map, so the sweep runs out of work. A page with text but no materialized
JSON is left out, because the indexer cannot build its map without it and the
materialization re-indexes the page anyway.

### `backfill-attachment-search-passages`: the rest of long attachments

Every ten minutes, up to ten pages, and one indexed query once they have all
caught up (issue #387, ADR-112).

The page's search projection carries the first 200,000 characters of its
attachments' text; since ADR-112 the indexer writes the rest of every longer
file into `attachment_search_passage`, cut into passages of about 20,000
characters with a vector each. The sweep is for the files read before that:
it enqueues an ordinary `search-indexing` job (reason `attachment_text`) for
each page whose live files hold more text than the budget and that has no
passage yet. Such a page always gets one, so the sweep runs out of work. The
byte length is asked first because PostgreSQL answers it without unpacking
the text; only those pages are counted in characters.

Ten pages rather than 200 like the sweeps above, because each re-index reads
every file of its page whole, up to five million characters apiece. The
sweep also deletes the passages of files that were deleted or moved off their
page; the search leaves them out already, so this only keeps them from piling
up. Deleting a file re-indexes its page itself.

### `rematerialize-stale-content`: the net under the enqueue

`yjsState` is canonical and everything else about a page is derived from it by
`document-materialization` (ADR-005) — which is enqueued by whoever wrote the
state: the collaboration server on autosave, the content endpoint, an import, a
snapshot restore. That enqueue was the single point of failure. A debounce id
that a finished job still held, a flushed Redis, a job out of retries: the
write survives, the projection does not, and nothing ever looked again. The
page then serves its old Markdown and plain text to the search index, the
memory facts, the entity scan and the built-in AI's page context, while the
editor shows the real content — the one place the two never disagree, because
the editor reads the canonical state.

Hourly at :25, this takes the hundred oldest content rows whose
`materializedAt` is `null` or older than their `yjsUpdatedAt` and enqueues an
ordinary materialization job for each. The job compares those same two
timestamps before it does any work, so a row that caught up in between costs
one query, and a duplicate enqueue costs nothing. `documents` in the log line
staying above zero run after run is the signal that the jobs are being made and
not finishing, which is otherwise invisible.

A page created and never edited is in this set once: its state is the empty
document, and deriving nothing from it is what gives it a `materializedAt` and
takes it back out.

### `refresh-stale-overviews`: the same net, one layer out

Hourly at :45, twenty minutes after the materialization sweep so the two never
run together. An overview is composed from digests that materialization
produces, and a sweep that ran first would compose from yesterday's text.

It hands up to fifty overview pages back to the `document-overview` queue,
never-composed ones first and then the oldest composition, so a deployment with
more overview pages than one batch rotates through them. Nothing is compared
here: the job's own input hash is the authority on whether there is work, and a
page that is current costs two indexed reads.

Besides a lost enqueue it covers the one case no event can: a permanently
deleted page takes its `parentId` with it, so nothing can name the overview it
hung under (issue #53, ADR-028).

### `calendar-sync`: mirroring a remote calendar

`calendarSyncJobSchema`: `{ correlationId, accountId, mode: 'discover' | 'pull',
full }`. There is no `userId`: a repeatable schedule has no user context, so it
sits on the `CalendarAccount` row, and every row the mirror writes goes through
the REST API with a service token minted for that person (ADR-014, ADR-016).
`createCalendarSyncProcessor` runs at concurrency 1 and isolates failures per
account and per link, because one calendar with a revoked password must not stop
the other two from staying current; the message lands in `lastError` on the row
that caused it.

`discover` lists the collections and provisions one COLLECTION document per
calendar (ADR-011) with the columns the sync writes. The `CalendarLink` row is
written **before** the columns, with an empty property map: a run that created the
document and then failed on a column used to leave an orphan database behind, and
the next run, finding no link, created a second one next to it.

`pull` reads changed objects. It costs one REPORT per calendar when nothing
happened, which is what makes a five-minute cadence affordable: a `sync-token`
(RFC 6578) reports only what moved, and an unchanged `getetag` means the body is
never fetched. A rejected token is data, not an error, and forces a full re-read
rather than being mistaken for "nothing changed".

Recurring appointments are the one thing that goes stale without anything
changing remotely. A series is mirrored at the occurrence that is **current or
next** (`resolveOccurrence` in `packages/calendar/src/recurrence.ts`), never at
its DTSTART, which for a yearly appointment is the one date it will not happen
again. Because that occurrence moves with the clock and not with the object,
`CalendarObjectState.recurrenceIcs` caches the raw body of recurring objects
only, and every pass re-expands the rule locally and moves the row forward
(`refreshed` in the log line). No network is involved. RECURRENCE-ID overrides are
applied to the occurrence they belong to instead of becoming rows of their own,
so a moved instance shows its new time and a series stays one appointment. The
`Wiederholung` column holds a German phrase (`describeRecurrence`), not the raw
RRULE, which is still in the cached body when a write-back needs it.

`push` writes local changes back, and only for a link whose `direction` is `PUSH`
or `BOTH`. A link is `PULL` until somebody says otherwise, so an untouched
deployment makes no request here at all. The order inside a pass is fixed: read
first, then write. The pull settles what the remote side currently says and
records it on every state, so the push has only genuinely local changes left to
send; the other order would decide what changed locally against a picture of the
remote side that is one pass old.

Loop prevention is a hash, not a timestamp. `CalendarObjectState.lastPushedHash`
holds a fingerprint of the fields eXocortex owns (title, span, location,
description; `hashCalendarEventPayload`), and **both** directions write it: a pull
records what it put into the row, a push records what it sent outward. A row whose
fingerprint still matches is silent. With a modification time instead, our own push
would change the remote object, the next pull would rewrite the row, and that echo
would look like a fresh local edit: one write per pass, forever.

Four things the push will never do, and each of them is load-bearing:

- **Touch an object with an ORGANIZER.** It arrived as an invitation, the
  organizer owns the appointment, and rewriting the time would put an ITIP
  counter-proposal on the wire that nobody asked for.
- **Touch a recurring object.** The row holds _one occurrence_ of the series (see
  above), so writing the row back would flatten the whole rule onto that date.
- **Write unconditionally.** A create sends `If-None-Match: *`, a replace and a
  delete send `If-Match` with the etag just read. A refused precondition (412) is
  counted as a conflict and left to the next pull, never retried with the same
  stale body: the calendar is open in a phone and in a mail client too.
- **Delete an object it did not create.** Only `origin: LOCAL` is removed, and only
  after the row was confirmed archived or gone by a direct lookup rather than
  inferred from its absence in a listing. Archiving a mirrored row is tidying a
  table; cancelling somebody's appointment because of it is not what they asked
  for.

An existing object is **patched**, never rebuilt: its body is parsed, the owned
fields are replaced and everything else is written back untouched
(`patchEventIcs`). Rebuilding it from the mirrored columns would delete its
VALARM, which is to say the reminder someone's phone depends on. The times are
removed and re-added rather than updated in place, because ical.js keeps a
property's existing parameters and an event authored in a zone came out as
`DTSTART;TZID=Europe/Berlin:…Z`: a zone and a UTC marker on one value.

`remind` touches no calendar server at all and runs **every minute**, which is the
point: a reminder is a promise about a time, and one that arrives four minutes late
has broken it. It costs one indexed query per tick while nothing is due.

The same tick also announces the dates of database columns (issue #372,
`calendar/date-reminders.ts`), so there is no second clock. A
`database_date_reminder` row names one person and one DATE column, with a lead
time for a date with a time of day and a local hour for an all-day one, the
two rules below; the zone is the person's own, else `calendar.timeZone`. The
row is read through the API as that person before the push is queued (kind
`CALENDAR`), so a withdrawn grant silences it, and
`database_date_reminder_delivery.remindedFor` holds the cell's start that was
announced: equal means done, a moved date is announced again.

It is a sweep, not a delayed job per appointment, and that is a decision rather
than a shortcut. A delayed job has to be found and cancelled whenever an
appointment moves, and a mirrored series moves _by itself_ as the clock passes each
occurrence, so the queue would fill with jobs for times that no longer exist while
the one job that mattered got lost in a restart. A sweep holds no state that can
rot: it asks what is due and derives the answer from the mirror every time.

Idempotence is `remindedFor` compared against `occurrenceStart`, not a flag. Equal
means announced; an appointment that moved gets a fresh reminder because its start
no longer matches, which is right — a new time is news. A delivery that fails is
left unmarked and logged, so the next minute retries it while the appointment is
still ahead.

The due moment comes from the span, in the configured zone
(`calendar.timeZone`). A timed appointment is announced
`calendar.reminderLeadMinutes` before it starts and stays worth sending for 15
minutes after ("you are late"), never an hour. An all-day appointment has no start
time to count back from, so it is announced at `calendar.reminderAllDayHour` local
time on its own date and stays valid until that local day is over: a birthday
announced at 23:00 is late, announced the next morning it is wrong.
`reminder-time.ts` resolves the local hour through `Intl` with a two-pass offset
correction, because on the day the clocks change a single pass can land on the
wrong side of the transition.

Delivery goes to the calendar's owner on the channels they chose
(`calendar/remind-via.ts`): push to their devices as kind `CALENDAR` (issue
#30, ADR-048), tagged per appointment so a reminder re-sent after an edit
replaces the first one, and, when they switched `CALENDAR`/`TELEGRAM` on, a
`notice` delivery to their linked Telegram chat (issue #211, ADR-135), keyed by
the tag and the words so a retried sweep writes it once. Without a VAPID pair
and without a bot token the sweep does nothing, however
`calendar.remindersEnabled` is switched. The deployment-wide command sender
that once handed the same text to one fixed messenger target (Telegram through
Hermes) was removed in issue #385: the worker's `ProtectHome=true` kept it from
starting a sender under `/home` at all. The Telegram path now is the owner's
own, through the catalogue.

Deliberate gaps: VTODO is never written outward (its own shape, with STATUS and
PERCENT-COMPLETE, is a separate step) and never announced (a deadline is not an
appointment), a repeating VTODO keeps its plain DUE date, a written event is stored
in UTC rather than in its authored zone, reminders are all-or-nothing rather than
per calendar, and there are still no REST endpoints or MCP tools for calendar
accounts and links, so an account row is created by hand and `direction` is flipped
by hand.

### `channel-inbound`, `channel-delivery` and `sweep-channels`: a messenger as a way into the chat

Issue #211, ADR-134. The webhook (`TelegramWebhookService`) checks the secret,
caps the body, stores the update in `channel_inbound_update` under a unique
`(channel, updateId)` and queues `channelInboundJobSchema`
(`{ kind: 'update', updateRowId }`). Nothing personal travels in Redis: the
job names the row.

`createChannelInboundProcessor` (`apps/worker/src/channels/inbound.ts`) runs
at concurrency one and does nothing for a row that is no longer `PENDING`, so
a job that runs twice processes once. It refuses anything but a private chat,
pairs a `/start CODE`, answers a sender without a link once an hour, handles
`/help`, `/status`, `/cancel` and `/new`, refuses forwards and media, and posts
a text through `POST /api/ai/conversations/:id/messages` as the person
(`inbound-post.ts`). A message that arrives while a run of the conversation is
open becomes `WAITING`; `{ kind: 'drain', bindingId }` posts everything that
waited as one message once no run is open. It is queued by the end of a run in
a linked conversation (`announceRunToChannel`, after the push in `endRun`) and
by the sweep. A row is `PROCESSING` while it is handed to the API.

A photo or document (phase C, ADR-134 addendum, `inbound-media.ts`) is fetched
from Telegram right before its message is posted (`getFile`, then the file
route, 60 s and 20 MB at most, `TelegramClient.downloadFile`) and uploaded as
the person through `POST /api/ai/conversations/:id/attachments`; the post
names it in `attachmentIds`, and the row keeps `attachmentId` so a later try
reuses the upload. A photo of an album (`mediaGroupId`) waits as `WAITING`
(`album`) while another photo of it is still `PENDING` or until 1.5 s after
the newest arrived; the last one queues a delayed `drain`, which posts the
album as one message.

`createChannelDeliveryProcessor` (`delivery.ts`) sends one `channel_delivery`
row (`channelDeliveryJobSchema`: `{ deliveryId }`). It reads the person's link
and, for a run's answer, the run itself when it sends, so an unlinked chat or a
locked account gets nothing (`DROPPED`) and no answer text waits in Redis.
A run's answer is Telegram HTML built from its Markdown (`telegram-html.ts`,
ADR-135), cut by `splitTelegramHtml` so every part closes the tags it opened
and the next opens them again; a part Telegram refuses with "can't parse
entities" goes once more as plain text (`telegram_parse`). The bot's own
sentences are plain text. At most eight parts under 4096 characters, each part
recorded as it goes out. Pictures the run drew into its chat (ADR-106, at most
four) follow as further parts, each read from the storage when its turn comes
and sent with `sendPhoto` (JPEG, PNG) or `sendDocument`; one Telegram refuses is
skipped. A 429 waits Telegram's `retry_after`, a 5xx or network error a
doubling backoff (2 s up to 5 min); the row counts six attempts, then
`FAILED`. Both queues have `attempts: 1`: the row is the retry clock, and a
BullMQ retry of an inbound job could post a message twice.

`sweep-channels` (every two minutes) queues `PENDING` updates older than two
minutes again, settles `PROCESSING` ones older than five minutes from the
conversation (a run of the person's started after it: `DONE`; otherwise back
to `WAITING`), queues a `drain` for every link with waiting messages (and drops
those of a link that is gone), answers a channel-started run that ended
without its answer being queued, queues a `PENDING` delivery older than 15
minutes again and gives one up after a day, and deletes processed updates and
finished deliveries after 30 days, expired pairing codes, and `channel_event`
rows after 400 days.

### Telegram notices, `notify-channel-attention` and the typing indicator

Issue #211, ADR-135. A notice is a `channel_delivery` like an answer, queued by
`queueTelegramNotices` (`apps/worker/src/channels/notices.ts`) only for people
`telegramNoticeRecipients` names: a live link, an unlocked account, the
occasion's `TELEGRAM` pair on (ADR-052). Five kinds: `notice_run` (a finished
chat, from the run's end in `done-notification.ts`, never for a run asked
over Telegram), `notice_attention` (from `notify-channel-attention`), `notice`
(a calendar reminder, from `remind-via.ts`), `notice_admin` (an operational
notice from `notifyAdmins`) and `notice_self` (a message to oneself, written
by the API's `POST /api/me/notify` with its words as JSON, ADR-135 addendum).
The first two are written when they are sent, from their subject as it stands
then, and `notice_self` is escaped then; a `notice` older than 30 minutes is
dropped as `stale`, a `notice_self` older than a day too, a `notice_admin` for
somebody no longer admin as `not_admin`.

`notify-channel-attention` runs every minute. It announces every open
attention item addressed to one person and raised in the last hour, once per
item (`notice-attention-<itemId>`), and skips an item whose run was asked over
Telegram, because that run's answer says a question waits. It then starts the
typing indicator again for every open run a channel message started whose link
has not been claimed for 20 seconds.

The typing indicator is `{ kind: 'typing', bindingId, runId }` on
`channel-inbound`: one beat sends `sendChatAction` and queues the next 4.5
seconds later. A beat claims the link (`typingRunId`, `typingAt`) before it
sends, so of two chains one ends; it stops when the run is no longer open,
after 30 minutes, or for a locked account, and waits Telegram's `retry_after`
after a 429. A failed action is counted (`typingFailures`) and otherwise
ignored. The first beat is queued when the message is posted.

### `push`: one notification reaches the devices that asked for it

`pushDeliveryJobSchema`: `{ correlationId, userId, kind, notification: { title,
body, url, tag } }`. It names a **person**, never a subscription, and that is
the point: which of their devices hears about it is read at send time, so a
switch flipped between the enqueue and the send is obeyed and a device
registered in that window is included (ADR-048).

`createPushDeliveryProcessor` runs at concurrency 4 -- a job is a small HTTPS
POST per device and spends its life waiting for a push service, so a slow one
must not hold up somebody else's appointment reminder. Three things enqueue it:
the outbox dispatcher on `comment.created`, the reminder sweep inside
`calendar-sync`, `POST /api/me/push/send` and `POST /api/me/notify`.

Delivery is classified per device rather than per job. A push service
answering 404 or 410 means the subscription is over (RFC 8030 section 7.3) and
the row is **deleted**: the browser mints a new endpoint when it asks again, so
keeping the old one would keep a device nobody owns. Any other failure is
counted on the row, and ten consecutive failures retire it. The job itself only
throws when _every_ device failed retryably -- throwing on a partial failure
would notify the devices that already heard a second time. `QUEUE_JOB_OPTIONS`
gives this queue three attempts instead of five, because the fourth would
arrive after the appointment it was about.

The payload is encrypted to each device in `apps/worker/src/push/encrypt.ts`
(RFC 8291 over RFC 8188, `node:crypto` only) and signed with the deployment's
VAPID pair in `vapid.ts` (RFC 8292). Both halves of the pair come from the
environment; without them `runtime.pushSender` is null and every job is a
silent no-op, which is the state of a deployment that never ran
`scripts/generate-vapid-keys.mjs`.

### `mail`: the mails nobody is waiting on

`mailDeliveryJobSchema`: `{ correlationId, recipient, mail }`, where `mail` is
a **named template** and its values (`packages/contracts/src/mail.ts`), never a
subject and a body. That shape is the security decision in this queue: the
things that will enqueue mail next -- a share, an automation, a digest of
somebody's comments -- all carry text a person or a model wrote, and a queue
that accepts prose is a relay for whatever reached it. A template cannot be
talked into saying something else.

It follows that a mail payload is small. A page's text never travels in one; a
title, a name and a link do.

**Which half sends what.** The API sends the mails a request waits on, straight
through `MAILER` and synchronously: e-mail verification and password reset
(Better Auth's own callbacks) and the invitation, whose response carries
`emailSent` and therefore cannot be answered by a queued job. Everything else
belongs here, where a relay having a bad five minutes delays a mail instead of
failing the request that caused it. Both processes build their transport with
`createMailerFromEnv` from the same `SMTP_*` variables, so there is one relay
and one place it is configured.

**Retry.** `QUEUE_JOB_OPTIONS` gives this queue five attempts with a 30-second
base, which spreads them over roughly eight minutes: what a mail usually waits
for is a relay that is busy, throttling us or briefly down, and retrying faster
than it recovers is how a deployment gets itself throttled. A refusal is not
retried at all -- `createMailTransport` turns a 5xx reply, and a relay that
accepted no recipient, into a `PermanentMailError`, and the processor turns
that into an `UnrecoverableError`. The job then stays in the failed set where
somebody can see it instead of looking busy for eight minutes first.

**Who enqueues one so far.** `scheduleShareNotifications`, out of the outbox
dispatcher, when a grant on a page is handed out, altered or withdrawn
(issue #103). The address is read from the grantee's account at that moment
rather than taken from the request that changed the grant, a switched-off
account is skipped, and a public link enqueues nothing because it names nobody.
Since issue #105 the grantee's own preference is read there too, before the
`enqueue` call rather than inside the job: `OFF` has to mean that no job
exists, because a job that runs and throws the mail away is a retry queue full
of mail nobody wanted (`docs/notifications.md`). `docs/sharing.md` lists
exactly which changes send which mail.

**Deduplication** is the producer's `jobId`, not a field in the payload. A
domain event that may be dispatched twice enqueues under an id derived from the
event and BullMQ ignores the second add -- for as long as the first job is
still in Redis, which is `removeOnComplete` (an hour) rather than for ever.
That is the right window for the case it exists for: an outbox row redelivered
seconds later.

**Acceptance is not delivery.** `MailAcceptance` carries what the relay said:
it has the message and owes us the next hop. Nothing in this process can know
whether an inbox ever shows it, so no log line and no UI string may call it
`zugestellt`.

**What is logged**: the template name, the recipient's _domain_, and the
relay's message id. Not the address, not the subject, not a line of the body.
The payload's `recipient` and `mail` fields are in the logger's redaction list
as well, so a future `logger.error(..., { payload })` cannot quietly turn a log
file into somebody's post.

A deployment with no relay is not a failure state: `createMailerFromEnv` hands
back a mailer that logs what it would have sent, so every job succeeds and says
so. See `docs/mail.md`.

## Without a key: what rests where the deployment's may not pay

Issue #418, ADR-156. With `ai.deploymentKeyAllowed` off, work nobody asked for
in person is paid by the workspace's own key and never by a person's. Where the
workspace has none, each job ends quietly, logs one `info` line and is not
retried; nobody is notified, because nothing broke. Once a key is stored, the
sweeps and the next change pick the work up.

| Work                                                        | Without a key                                                                                                                             | Picked up again                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Vectors (`search-indexing`, `backfill-embeddings`, a query) | No vector is written or asked for; the search answers from full text. A `local/…` model goes on.                                          | `backfill-embeddings`                 |
| Screening a file (`attachment-text`, `screen-attachments`)  | The text is read and stored, the file stays unscreened and therefore foreign                                                              | `screen-attachments`                  |
| Hosted PDF reader                                           | Left out of the chain. With Docling the file is read as usual; where the hosted reader is the only engine, the file says `ownKeyRequired` | Read the file again by hand           |
| Pictures described (`describe-pictures`)                    | Not described, not counted as a refusal                                                                                                   | The same sweep                        |
| Overview pages (`document-overview`)                        | The plain list of children, and the page says why (`own_key_required`)                                                                    | The next change, or a refresh by hand |
| Cover of an overview page                                   | Not drawn                                                                                                                                 | The next refresh                      |
| Memory capture                                              | The session is not kept; the outcome is `own_key_required`                                                                                | Not: a session is captured once       |
| Memory consolidation                                        | That memory area is skipped                                                                                                               | The next night                        |
| Memory checkpoint (API)                                     | Refused with `ai_own_key_required`, so the agent knows nothing was stored                                                                 | The agent's next call                 |
| Automation with `AI_RUN`, automatic AI column               | The run ends with the diagnosis                                                                                                           | The rule's next firing                |
| Search and memory shadows                                   | Nothing is asked, nothing recorded                                                                                                        | The next search or session            |

What a person asks for (a chat, a title, a picture, a voice message) runs on
their own connection or the workspace's and answers at once when neither exists.

## Guarantees

- **Runtime-validated payloads.** `QueueRegistry.enqueue` parses with zod before
  writing to Redis; `createTypedWorker` parses again before running. A structurally
  invalid payload throws `UnrecoverableError`, so it is not retried but stays in the
  failed set for inspection.
- **Retries with explicit backoff.** `attempts: 5`, exponential from 1 s —
  except the `ai` queue, which gets `attempts: 1` (see above).
- **Idempotent handlers.**
  - materialization compares `materializedAt` with `yjsUpdatedAt` and skips when the
    derived data is already fresh
  - search indexing is a full upsert of the current state
  - AI runs process a `PENDING` record, or a `RUNNING` one whose heartbeat has
    gone stale (closed as abandoned rather than resumed); a `RUNNING` record
    with a fresh heartbeat is left alone, and every other status is skipped
  - outbox dispatch sets `processedAt` and increments `attempts`
  - attachment text extraction returns immediately once `textStatus` is
    `READY`, so a retried job never re-extracts
- **Progress reporting.** `reportProgress(percent, step)` updates the BullMQ
  job and, for the materialization, publishes a `job.progress` event. The step
  is an English code, never a sentence: the browser words it in its reader's
  language from `shell.jobProgress.steps` (ADR-062). A queue that starts
  forwarding progress to the browser adds its steps to `JOB_PROGRESS_STEPS`
  in `packages/contracts/src/events.ts` and narrows its handler to
  `JobContext<Queue, JobProgressStep>`, so a code without words cannot compile.
- **Correlation ids.** Every payload carries one; it flows from the HTTP request
  through the queue into the worker log lines.
- **Graceful shutdown.** `SIGTERM` closes all five workers (waiting for
  in-flight jobs), then the Redis connections, the event bus, the queues and
  Prisma.
- **No silently ignored failures.** Every handler either succeeds or throws;
  `worker.on('failed')` logs with the attempt count and publishes `job.failed`.
- **Failed-job inspection.** `removeOnFail: { age: 7 days, count: 5000 }` keeps
  failures. Inspect with `Queue.getFailed()` or any BullMQ dashboard against
  `REDIS_URL`.

## Retention

| Setting                                  | Value                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| completed jobs                           | 1 hour / 1000 jobs                                                                                                                                                                                                                                                                                                                            |
| failed jobs                              | 7 days / 5000 jobs                                                                                                                                                                                                                                                                                                                            |
| snapshots per document                   | tiered by age, not a flat count: full for `activity.snapshotRetentionFullDays` (default 30d), then one/day until `activity.snapshotRetentionDailyDays` (default 365d), then one/week until `retention.weeklySnapshotDays` (default 0, for ever); a page's newest, `MANUAL` and journalled versions exempt (`prune-snapshots`, daily at 04:00) |
| active-document snapshot interval        | `activity.editSessionSnapshotIntervalMinutes` (default 10 min), on by default (`activity.editSessionSnapshotsEnabled`)                                                                                                                                                                                                                        |
| replaced page covers                     | deleted 1 hour after they stop being a cover (`collect-orphaned-covers`, daily at 04:30)                                                                                                                                                                                                                                                      |
| chat pictures never sent                 | deleted 1 day after their upload when no message names them (`collect-orphaned-covers`, daily at 04:30; issue #223, ADR-095)                                                                                                                                                                                                                  |
| files of a database cell no longer named | deleted when no FILES value of their column names them and they are older than 1 day (`collect-orphaned-covers`, daily at 04:30; issue #245, ADR-098)                                                                                                                                                                                         |
| render jobs and their logs               | `render.jobRetentionDays` (default 30d, `0` keeps them); the PDFs they produced are ordinary attachments and are never swept                                                                                                                                                                                                                  |
| abandoned render jobs                    | closed 25 s after the last heartbeat (`reap-render-jobs`, every 2 minutes)                                                                                                                                                                                                                                                                    |
| project builds and their logs            | `projects.buildRetentionDays` (default 30d, `0` keeps them); the PDFs and SyncTeX maps they produced are ordinary attachments and are never swept                                                                                                                                                                                             |
| abandoned project builds                 | closed 25 s after the last heartbeat (`reap-project-builds`, every 2 minutes), with `errorCode: worker_lost`                                                                                                                                                                                                                                  |
| failed runs behind open work             | one attention item per latest failed run within a minute (`raise-run-failure-attention`, every minute, a sweep deduplicated by the run's id; issue #139, ADR-067)                                                                                                                                                                             |
| approvals of refused calls               | settled `obsolete` once their day ran out (`expired`) or their chat is gone (`conversation_deleted`) (`expire-call-approvals`, every ten minutes; issue #427, ADR-141)                                                                                                                                                                        |
| unfinished runs behind open work         | one `run_interrupted` working state per latest failed, timed-out or cancelled run within a minute (`checkpoint-interrupted-runs`, every minute, a sweep deduplicated by a partial unique index over the run's id; issue #142, ADR-069)                                                                                                        |
| OAuth clients nobody used                | deleted a week after an anonymous registration that was never consented to and never given a token (`prune-oauth-clients`, hourly; issue #421)                                                                                                                                                                                                |
| native app sign-ins                      | a device that can no longer refresh ended; expired access and refresh tokens deleted; codes a day after expiry; revoked devices after 90 days; unsigned decision challenges (`prune-app-sign-ins`, daily at 04:42; issues #437, #438)                                                                                                         |
| personal data export archives            | 7 days after they are ready, then deleted from the storage; the row stays a receipt for 30 days, and an export unfinished 6 h after the request is closed as `worker_lost` (`prune-account-exports`, hourly; issue #150, ADR-128)                                                                                                             |
| account deletions                        | locked at the request, deleted 7 days later within ten minutes (`run-account-deletions`); a failed attempt retried after 1 h × attempts, at most 5; the `account_deletion` row stays as a receipt without an address until `retention.deletionReceiptDays` (default 0, for ever); the register stays always (issue #150, ADR-131, ADR-132)    |
| retention periods                        | every `retention.*` setting, default 0 (for ever), applied by `apply-retention` daily at 05:10 (issue #150 stage 3, ADR-132)                                                                                                                                                                                                                  |
| outbox dispatch interval                 | 5 seconds, 100 rows per run                                                                                                                                                                                                                                                                                                                   |
| stale AI run reap interval               | 60 seconds, 100 runs per pass                                                                                                                                                                                                                                                                                                                 |
| reference backfill interval              | 5 minutes, 50 documents per run                                                                                                                                                                                                                                                                                                               |
| snapshot-active-documents interval       | 5 minutes (scheduler cadence; see `activity.editSessionSnapshotIntervalMinutes` for the per-document minimum)                                                                                                                                                                                                                                 |

## Adding a background job

1. **Define the payload** in `packages/contracts/src/jobs.ts`: add the queue name to
   `QUEUE_NAMES`, a zod schema, an entry in `JOB_SCHEMAS` and one in `JobPayloadMap`.
   Every payload needs `correlationId`.
2. **Write the processor** in `apps/worker/src/processors/<name>.ts` as a factory
   that takes its dependencies and returns
   `(context: JobContext<typeof QUEUE_NAMES.x>) => Promise<void>`. Make it
   idempotent and report progress.
3. **Register the worker** in `apps/worker/src/main.ts` with `createTypedWorker`,
   including `onProgress` / `onCompleted` / `onFailed` if the UI should see it.
4. **Enqueue** with `queues.enqueue(QUEUE_NAMES.x, payload)` or
   `queues.enqueueDebounced(...)` for edit-driven work. Job ids must not contain
   `:`.
5. **Test** it in `apps/worker/src/processors/processors.integration.test.ts`,
   including a "running it twice changes nothing" case.

## Tests

### The queue prefix keeps a test run out of the deployment

Every queue lives under a Redis key prefix: `DEFAULT_QUEUE_PREFIX` (`bull`,
BullMQ's own default) for the deployment, and `testQueuePrefix('<suite>')` for a
test suite. Redis is shared with the running deployment on this machine, so a
queue _name_ is not a boundary — whichever worker polls that name gets the job.
Before the prefixes existed, a test's enqueued job was executed by the live
`exocortex-worker` and then failed there (the run's user is deleted again in
`afterAll`, so its service token resolved to nobody), and the queue test's
`obliterate` erased the live materialization queue.

So: any test that builds a `QueueRegistry` passes its own prefix, and tears down
with `await queues.obliterateAll()` before `close()` — nothing consumes a test
namespace, so its jobs would otherwise stay in Redis for good. `obliterateAll`
refuses to run on any prefix that is not a test namespace, which is what keeps
that teardown from ever reaching the deployment's jobs.

A worker under a test prefix is safe to construct, which is how
`packages/queue/src/queue.integration.test.ts` covers `createTypedWorker`
end-to-end; a mismatch between producer and consumer prefix shows up there as a
handler that is never called.

### What the processor tests cover

`apps/worker/src/processors/processors.integration.test.ts` runs the
processors against the real PostgreSQL and Redis:

- materialization derives JSON, plain text and Markdown
- "is idempotent: a repeated job does not change the derived data"
- re-materializes when the canonical state changed again
- skips a missing document instead of failing
- search indexing finds the text and does not duplicate the projection
- removes the projection of a deleted document
- excludes archived documents by default
- "dispatches outbox events exactly once"
- tiered snapshot pruning: keeps everything inside the full-retention window,
  thins to one/day then one/week outside it, never touches `MANUAL` snapshots,
  and — the edge case that matters most — deletes nothing from a bucket that
  only has one snapshot in it; `activity.snapshotRetentionDryRun` computes the
  same deletions but leaves every row in place
- `snapshot-active-documents` is a no-op with the setting off, takes exactly
  one `SCHEDULED` snapshot for a page that changed since its last checkpoint,
  and skips a page whose last checkpoint is still inside the configured
  interval even though its content changed again since
- AI runs: describes a document image and prepends it as context, leaves
  messages untouched without images, completes even when an attachment
  cannot be resolved
- a conversation-backed run executes a tool call through a stub `ToolRunner`
  and completes with the follow-up turn's text; `ai.maxToolIterations: 0`
  fails with `ai_tool_limit_exceeded`
- `compactIfNeeded` summarizes older messages and leaves the recent tail
  active; does nothing when already within budget
- `compactOnRequest` and the `conversation-compaction` processor
  (`conversation-compaction.integration.test.ts`): a request summarises every
  message however small the context, an empty summary retires nothing, an
  unreadable key sends nothing and says so, and an expired request is left
  alone
- `titleTranscript`, `cleanSuggestedTitle` and the `conversation-title`
  processor (`conversation-title.test.ts`): the excerpt keeps the first and
  the newest messages within its budget, a model's lead-in, quotes and full
  stop are removed, only the person's and the assistant's messages are read,
  and an empty conversation, an unreadable key and a failing model each come
  back as a reason rather than a throw
- attachment text extraction: `NOT_APPLICABLE` for a non-PDF, `FAILED` with a
  clear reason when no extractor is configured
- references: all three notations are extracted on materialization, a second
  materialization replaces them instead of adding to them, a reference to a
  page created later is resolved, a rename releases the old binding and hands
  it to a new namesake, the backfill picks up a content row the index never
  saw, and the outbox dispatcher turns `document.updated` into a resolution job
