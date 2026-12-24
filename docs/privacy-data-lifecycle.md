# Personal data lifecycle

This document is the inventory of personal and derived data in an eXocortex
deployment: which table, queue, log or backup holds it, where it comes from,
how long the code keeps it today and what deletes it. It is stage 1 of
[issue #150](https://github.com/HannaPanda/exocortex/issues/150) (GDPR data
lifecycle), together with the personal data export described
[below](#personal-data-export), completed in stage 4 with every category in
[Export coverage by category](#export-coverage-by-category). Stage 2 is [account deletion](#account-deletion)
(ADR-131), stage 3 the [retention periods](#retention-periods) and the
[deletion register that survives a restore](#restoring-a-backup-and-deleting-again)
(ADR-132). The AI data flows are under
[What goes to which AI provider](#what-goes-to-which-ai-provider-issue-406-adr-129).

It records today's **technical** behaviour, read from the source: the Prisma
schema, the worker's maintenance tasks, the queue registry, the logger and the
backup scripts. It does not decide legal retention periods. Since stage 3
every period is a setting (ADR-132) whose default is what the code did before,
so the decision is a value somebody enters, not code. Wherever a business or
legal decision is missing, the text says **decision pending (#150)**, and the
list under [Open decisions](#open-decisions) collects every one of them with
the value the code implements today and the setting that changes it.

Retention values that come from a setting are the defaults in
`packages/contracts/src/settings.ts`. A deployment can change them in the admin
area (ADR-013), and some per workspace (ADR-023); this document does not read a
live database.

## How to read the tables

| Column                         | Meaning                                                                                                                                                                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data                           | The tables (`snake_case`, as in `@@map`), Redis keys, objects or log streams.                                                                                                                                                                              |
| Purpose                        | Why the system keeps it.                                                                                                                                                                                                                                   |
| Source                         | Who or what writes it: the person, other members, an agent, the worker, a third party.                                                                                                                                                                     |
| Exportable                     | Whether the personal data export carries it: `yes`, `no`, or `metadata only`. See [Personal data export](#personal-data-export).                                                                                                                           |
| Technical retention today      | What the code implements: a sweep with its age, a setting with its default, or "no automatic deletion".                                                                                                                                                    |
| Deletion / anonymisation today | What happens when the owning row, the person or the workspace goes. `Cascade` and `SetNull` are the foreign key actions in `packages/database/prisma/schema.prisma`; `Restrict` means the database refuses to delete the user row while such a row exists. |
| Dependencies                   | Rows or systems that hold a copy or a reference and have to move with it.                                                                                                                                                                                  |

"Kept until the owning row is deleted" means no sweep touches the table, and it
goes only by a cascade from its parent (a page, a workspace, a user).

### What deleting a person can do today

Three things, kept apart in the interface, the API, the tools and this
document (`apps/api/src/admin/`):

- **Disable** (`setUserDisabled`, "Deaktivieren", `exo_user_set_disabled`):
  sets `user.disabledAt`, deletes every `session` row, revokes every
  `api_token` (`revokedAt`), deletes the person's `oauth_access_token` and
  `oauth_refresh_token` rows, revokes every signed-in app (`app_device`,
  issue #434) and publishes a revocation so open WebSocket and
  collaboration connections close (issue #62, ADR-029). Nothing the person
  wrote is touched, and it is reversible.
- **Delete** (issue #150 stage 2, ADR-131): asked for by the person under
  "Meine Daten" or by an admin ("Löschen", `exo_user_delete`). The account is
  locked at once exactly as disabling does, and the `account-deletion` job
  deletes it after a grace period of seven days. See
  [Account deletion](#account-deletion) for what goes and what stays.
- **Take a deletion back** (admin only, "Zurücknehmen",
  `exo_account_deletion_cancel`) while nothing has been deleted yet.

The four required author references (`document.createdById`,
`document.updatedById`, `comment.createdById`, `attachment.createdById`) and
`saved_query.createdById`/`updatedById` stay `ON DELETE RESTRICT`. The job
reassigns them to the placeholder account before it deletes the `user` row,
so nothing is cascaded away by accident and nothing refuses the deletion.

Operator scripts beside the API delete whole workspaces or pages for good
(`apps/api/scripts/delete-workspaces.ts`, `delete-documents.ts`); a workspace
has no deletion route in the product.

## Inventory

### Accounts

| Data                                                                                                                                                                               | Purpose                                                       | Source                                         | Exportable                 | Technical retention today                                                                                                                                                             | Deletion / anonymisation today                                              | Dependencies                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------- |
| `user` (name, email, image, role, `disabledAt`, `locale`, `timeZone`)                                                                                                              | Identity, sign-in, addressing mail and push                   | Person at sign-up or invitation; admins (role) | yes                        | No automatic deletion                                                                                                                                                                 | Account deletion (ADR-131) after the grace period; disabling keeps it       | Every table below that names a user; audit log; backups |
| `user` preference columns (`chatScroll`, `outline*`, `motion`, `accent`, `overviewLayout`, `homeWorkspaceId`, `chatModels`, `spellcheck*`, `knowledgeMapAppearance`, and the rest) | The person's interface habits                                 | Person                                         | yes                        | Kept with the row                                                                                                                                                                     | With the `user` row                                                         | None                                                    |
| `account` (Better Auth credential rows: provider, `password` hash, provider tokens)                                                                                                | Sign-in                                                       | Better Auth                                    | metadata only              | Kept with the user                                                                                                                                                                    | `Cascade` on user                                                           | None                                                    |
| `verification` (identifier, value, `expiresAt`)                                                                                                                                    | Password reset and e-mail verification values                 | Better Auth                                    | no                         | Better Auth deletes every expired value whenever it looks one up (sign-in, reset); `retention.expiredSessionDays` deletes the rest after expiry (`apply-retention`, default 0: never) | No user reference; outlives the account until used                          | None                                                    |
| `user_feature_seen`                                                                                                                                                                | Up to which date the person has seen "new" features (ADR-040) | Browser                                        | yes (`features-seen.json`) | Kept with the user                                                                                                                                                                    | `Cascade` on user                                                           | None                                                    |
| `account_export` (issue #150, ADR-128)                                                                                                                                             | Record of a personal data export and the key of its archive   | Person                                         | no                         | Archive deleted a week after it is ready, row kept a month longer as a receipt (`prune-account-exports`, hourly)                                                                      | Account deletion deletes the archive first, then the row                    | Object storage                                          |
| `account_deletion` (issue #150, ADR-131)                                                                                                                                           | Receipt of an account deletion and the job's progress         | Person, admin                                  | no                         | Kept for ever by default; ended ones deleted `retention.deletionReceiptDays` after they ended (`apply-retention`)                                                                     | No foreign key: outlives the account. Ids, dates, steps, counts, no address | None                                                    |
| `account_deletion_register` (issue #150 stage 3, ADR-132)                                                                                                                          | Deleting an account again after a restore                     | Account deletion job                           | no                         | Never deleted; copied into every backup as `deletion-register.tsv.gpg`                                                                                                                | SHA-256 of the account id and the time; no id, name or address              | Backups                                                 |

### Sessions

| Data                                                     | Purpose             | Source      | Exportable    | Technical retention today                                                                                                                                                                        | Deletion / anonymisation today                                     | Dependencies                       |
| -------------------------------------------------------- | ------------------- | ----------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------- |
| `session` (token, `expiresAt`, `ipAddress`, `userAgent`) | A signed-in browser | Better Auth | metadata only | Expires 30 days after issue, renewed at most daily (`packages/auth/src/auth.ts`); expired rows kept for ever by default, deleted `retention.expiredSessionDays` after expiry (`apply-retention`) | Sign-out deletes the row; disabling deletes all; `Cascade` on user | `oauth_*` rows that name a session |

### OAuth and API tokens

| Data                                                                                                                                              | Purpose                                                                                                                                                                                     | Source                        | Exportable               | Technical retention today                                                                                                                                                                                                                                                                                                                                     | Deletion / anonymisation today                                                                        | Dependencies                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------ |
| `api_token`, `api_token_page_scope`                                                                                                               | Personal bearer tokens (hash and prefix only), page confinement                                                                                                                             | Person                        | metadata only            | Kept after expiry or revocation (`revokedAt`) for ever by default; deleted `retention.revokedAccessDays` after it (`apply-retention`)                                                                                                                                                                                                                         | Revoked on disable; `Cascade` on user                                                                 | Upload tickets, agent sessions |
| `oauth_client`, `oauth_access_token`, `oauth_refresh_token`, `oauth_consent`, `oauth_client_assertion`, `oauth_resource`, `oauth_client_resource` | The MCP endpoint's OAuth server (ChatGPT and other connectors)                                                                                                                              | Person, connector             | metadata only            | Access and refresh tokens kept after expiry or revocation for ever by default; deleted `retention.revokedAccessDays` after it (`apply-retention`); a client registered anonymously and never consented to nor given a token deleted a week after registration (`prune-oauth-clients`, hourly)                                                                 | Disconnecting a connector deletes its token rows; disabling deletes all token rows; `Cascade` on user | `jwks`                         |
| `jwks`                                                                                                                                            | Signing keys of MCP access tokens                                                                                                                                                           | Better Auth                   | no                       | No sweep                                                                                                                                                                                                                                                                                                                                                      | Not personal                                                                                          | None                           |
| `app_device`, `app_authorization_code`, `app_access_token`, `app_refresh_token`                                                                   | Sign-in of the native apps (ADR-138): one device per sign-in, its name as the app sent it, when it signed in and was last used; codes and tokens as hashes only                             | Person                        | metadata only            | Codes deleted after their two minutes at the person's next sign-in, and a day after expiry by `prune-app-sign-ins` (daily 04:42); access and refresh tokens deleted when their device is revoked, swept after expiry when it refreshes and by that task; a device that can no longer refresh ended; a revoked device row deleted 90 days after its revocation | Revoking a device deletes its tokens; disabling or locking revokes every device; `Cascade` on user    | none                           |
| `app_device_key` (public key, security level, package, boot state)                                                                                | The key a device signs decisions with (ADR-140): the public half only, as the attestation proved it; whether the bootloader is locked and the verified-boot state, recorded, never required | Person                        | metadata only            | Deleted when approvals are switched off, when the device is revoked, and when the development switch goes off for a debug build's key                                                                                                                                                                                                                         | `Cascade` on the device                                                                               | none                           |
| `app_decision_challenge` (SHA-256 of the challenge, item, option, note, changes, page revisions)                                                  | A decision the app is about to sign (ADR-140); the note the person typed travels to the decision                                                                                            | Person                        | the note, until redeemed | Deleted when redeemed (first, whatever follows), after two minutes by `prune-app-sign-ins`, and with the device's key                                                                                                                                                                                                                                         | `Cascade` on the device                                                                               | none                           |
| `attachment_upload_ticket`, `attachment_download_ticket`                                                                                          | Ten-minute addresses for a file in or out (ADR-064, ADR-088)                                                                                                                                | Agent with the person's token | no                       | Deleted a day after expiry (`prune-upload-tickets`, daily 04:50)                                                                                                                                                                                                                                                                                              | `Cascade` on user and token                                                                           | The attachment, which stays    |
| `agent_session`                                                                                                                                   | Groups an agent's writes (ADR-022): client label, transport                                                                                                                                 | MCP client                    | metadata only            | Deleted with its last journal row once `lastSeenAt` is older than `agents.journalRetentionDays` (90) (`prune-agent-journal`)                                                                                                                                                                                                                                  | `Cascade` on user                                                                                     | `agent_write_journal`          |

### Memberships, invitations and shares

| Data                                                                                        | Purpose                                                                     | Source                                                   | Exportable                                       | Technical retention today                                                                                                                  | Deletion / anonymisation today                                          | Dependencies                                                                    |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `workspace_member`                                                                          | Who belongs to which workspace with which role                              | Admins, invitations                                      | yes                                              | Kept while the membership lasts                                                                                                            | Removing a member deletes the row; `Cascade` on user and workspace      | Audit log (`workspace.member_*`)                                                |
| `invitation` (invitee email, inviter, role, accepted or declined when)                      | Invite-only sign-up (issue #3)                                              | Admins                                                   | own sent and accepted ones, without the address  | Unaccepted and declined invitations deleted 30 days after `expiresAt` (`prune-invitations`, daily 04:45); accepted ones kept with no limit | `Cascade` on the inviter; `acceptedById` set null when the invitee goes | Audit log keeps the invitee's email                                             |
| `document_share` (grantee, kind, permission, encrypted link token)                          | Page shares and public links (issue #83, ADR-044)                           | Members                                                  | yes, without the link token                      | Kept after `revokedAt` or `expiresAt` for ever by default; deleted `retention.revokedAccessDays` after it (`apply-retention`)              | `Cascade` on grantee, creator, page and workspace                       | Audit log (`document.shared`)                                                   |
| `member_message` (sender, recipient, time; no text)                                         | Rate limit of member-to-member push messages (issue #394)                   | Member                                                   | yes, who and when                                | A sender's receipts older than 24 hours are deleted when that sender sends the next message; no sweep otherwise                            | `Cascade` on sender and recipient                                       | The text travels only in a push job                                             |
| `self_notice` (person, credential, time; no text)                                           | Rate limit of messages to oneself, `POST /api/me/notify` (issue #211)       | Person or their token                                    | yes, when and through which credential           | A person's receipts older than 24 hours are deleted when that person sends the next message; no sweep otherwise                            | `Cascade` on user                                                       | The text travels only in a push job and a `channel_delivery`, cleared once sent |
| `self_notice_target` (message, channel, device id or delivery, status, error code; no text) | Whether a message to oneself arrived, `GET /api/me/notify/:id` (issue #211) | The API when it sends, the push worker when it delivered | yes, which device or chat and whether it arrived | With its `self_notice` receipt                                                                                                             | `Cascade` on `self_notice`; `SetNull` on `channel_delivery`             | Codes only, never the words or a push service's answer                          |

### Documents and Yjs state

| Data                                                                                                                | Purpose                                                        | Source                       | Exportable                                    | Technical retention today                                                                                                                                                                                                                         | Deletion / anonymisation today                                                                                                                     | Dependencies                                                                   |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `document` (title, icon, cover, tree position, `createdById`, `updatedById`)                                        | Pages, databases, database rows, projects                      | Members, agents, built-in AI | own pages as Markdown                         | No automatic deletion. Trash (`archivedAt`) is kept until somebody deletes for good, by default; `retention.trashDays` empties it (`apply-retention`, audited like "Endgültig löschen"); memory workspaces empty theirs by `memory.retentionDays` | Permanent deletion takes the subtree, its files and every derived row by cascade; author columns reassigned to the placeholder on account deletion | Snapshots, search index, embeddings, links, audit log, backups                 |
| `document_content` (`yjsState` canonical; `proseMirrorJson`, `plainText`, `markdown` derived; `yjsUpdatedById`)     | Page content (ADR-004/005, ADR-007)                            | Collaboration server, worker | own pages as Markdown                         | Kept with the page                                                                                                                                                                                                                                | `Cascade` on page; `yjsUpdatedById` set null                                                                                                       | The browser's `y-indexeddb` copy on each device that opened the page (ADR-085) |
| `document_property_value`, `database_property`, `database_property_option`, `database_view`, `database_property_ai` | Database cells, columns, views, AI column instructions         | Members, agents              | structure of own databases, cells of own rows | Kept with the database                                                                                                                                                                                                                            | `Cascade` on the database or row                                                                                                                   | Person cells name users by id                                                  |
| `document_favorite`                                                                                                 | The person's favourites                                        | Person                       | yes                                           | Kept with the user                                                                                                                                                                                                                                | `Cascade` on user and page                                                                                                                         | None                                                                           |
| `document_template`, `saved_query`                                                                                  | Templates (ADR-039), saved searches and smart views (ADR-042)  | Members                      | own ones                                      | Kept until deleted                                                                                                                                                                                                                                | `saved_query` author columns reassigned to the placeholder on account deletion                                                                     | None                                                                           |
| `project`, `project_file`                                                                                           | LaTeX projects (ADR-027): file tree derived from the Yjs state | Members, agents              | no (`exo_project_export`)                     | Kept with the page                                                                                                                                                                                                                                | `Cascade` on page                                                                                                                                  | Builds, attachments                                                            |
| `document_digest`                                                                                                   | Derived summaries for overview pages (ADR-028)                 | Worker (model)               | no                                            | Rebuilt on change                                                                                                                                                                                                                                 | `Cascade` on page                                                                                                                                  | AI provider saw the text when it was written                                   |

Shared content is everybody's data at once: a page a person wrote in a
workspace with other members is also those members' working material, and
`document_content.yjsState` keeps every author's edits in one history.
Deleting or anonymising one author's contributions inside it is not possible
without rewriting the canonical state (ADR-004). An account deletion therefore
keeps such pages and reassigns their author columns to the placeholder
"Gelöschtes Konto" ([Account deletion](#account-deletion)); the default is
recorded in `ACCOUNT_DELETION_RULES` and awaits confirmation (#150).

### Versions and snapshots

| Data                                                                             | Purpose                                                     | Source                           | Exportable                                       | Technical retention today                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Deletion / anonymisation today                  | Dependencies                     |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------- |
| `document_snapshot` (full `yjsState`, reason, `createdById`)                     | Page history and restore (issue #20, #235)                  | Editing sessions, writes, agents | no                                               | Thinned daily at 04:00 (`prune-snapshots`): all kept for `activity.snapshotRetentionFullDays` (30), one per day until `activity.snapshotRetentionDailyDays` (365), then one per week, **for ever** by default or until `retention.weeklySnapshotDays` (stage 3; never below the daily tier, and a page's newest version always stays). `MANUAL` snapshots and those a journal row still points at are exempt. Taken every `activity.editSessionSnapshotIntervalMinutes` (10) while a page is edited | `Cascade` on page; `createdById` set null       | Agent journal; backups           |
| `agent_write_journal` (page title, block fingerprints, structure, actor)         | Taking an agent's or a run's writes back (ADR-022, ADR-094) | API on every agent write         | no                                               | Deleted after `agents.journalRetentionDays` (90) (`prune-agent-journal`, daily 04:50)                                                                                                                                                                                                                                                                                                                                                                                                               | `actorId` set null; `Cascade` on workspace      | Pinned snapshots age out with it |
| `changeset`, `changeset_change` (proposed page writes with diff, decision, note) | Proposals an agent makes for a person to apply (ADR-070)    | Agents, built-in AI, persons     | own proposals with their requests; own decisions | No automatic deletion                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Person columns set null; `Cascade` on workspace | Attention items                  |

### Comments, activity and audit

| Data                                                                               | Purpose                                                              | Source          | Exportable                            | Technical retention today                                                                                                                                                   | Deletion / anonymisation today                                                                                                                             | Dependencies           |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `comment` (body, anchor text, author, resolver)                                    | Discussion on pages                                                  | Members, agents | own comments                          | No automatic deletion                                                                                                                                                       | Deleting a comment removes the row (hard delete); `Cascade` on page; author reassigned to the placeholder on account deletion                              | Comment digests, mails |
| `comment_digest_entry`                                                             | Which comments a person is still owed a mail about                   | Worker          | no                                    | Sent entries stay marked `sentAt`; owed ones are dropped when the person switched comment mail off or is disabled                                                           | `Cascade` on user, comment, page                                                                                                                           | Mail queue             |
| `audit_log` (actor, action, target, metadata, correlation id)                      | Permission-relevant history; the only record that a page was deleted | API             | own entries, without metadata         | Kept for ever by default; deleted after `retention.auditLogDays` (`apply-retention`). Metadata holds e.g. a deleted page's title, a deleted file's name, an invitee's email | `actorId` set null when the user goes; an account deletion removes that account's address from invitation entries (`emailRemoved`); `Cascade` on workspace | None                   |
| `outbox_event` (type, payload of ids, correlation id)                              | Reliable follow-up work (ADR-010)                                    | API, worker     | no                                    | Processed rows kept for ever by default; deleted `retention.outboxDays` after processing (`apply-retention`); waiting rows never                                            | `Cascade` on workspace                                                                                                                                     | Automations, workflows |
| `automation_run` (page title, trigger, error)                                      | What an automation did                                               | Worker          | no                                    | Deleted after `automations.runRetentionDays` (30) (`prune-automation-runs`, daily 04:55)                                                                                    | `Cascade` on rule and workspace                                                                                                                            | None                   |
| `work_item_event`, `workflow_run`, `workflow_node_execution`, `workflow_run_event` | History of delegated work and workflow runs (ADR-066, ADR-076)       | API, worker     | own notes; runs started by the person | No automatic deletion                                                                                                                                                       | Person columns set null; workflow runs go with their workflow                                                                                              | None                   |

`ai_run_event` is listed under Chats, memory and AI.

### Uploads and extracted text

| Data                                                                                                                         | Purpose                                         | Source                  | Exportable                         | Technical retention today                                                                                                                                                             | Deletion / anonymisation today                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Dependencies                                 |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `attachment` (filename, size, `extractedText`, `correctedText`, `imageDescription`, `screening`, `fetchedFromUrl`, uploader) | Files on pages, in chats and in database cells  | Members, agents, worker | metadata only, with download route | No automatic deletion for files on pages. Unsent chat files after 1 day, replaced covers after 1 hour, cell files no value names after 1 day (`collect-orphaned-covers`, daily 04:30) | Deleting a file puts it into the trash (`deletedAt`, `restorable`, `deletedById`; issue #413): no reader, search or run reaches it, objects and text stay. They go when somebody deletes it for good, when its page is deleted for good, or `retention.deletedFileDays` after the deletion (`apply-retention`). A chat's file, a build's artifact and a swept file skip the trash and lose objects and text at once. Uploader reassigned to the placeholder on account deletion | Search index, passages, audit log (filename) |
| Objects in the S3 bucket (file, downscaled preview; object metadata carries the uploader's id)                               | The bytes                                       | API                     | no (download route)                | As the row                                                                                                                                                                            | Deleted with the row's deletion; a failed delete is logged and left                                                                                                                                                                                                                                                                                                                                                                                                             | Object backup increments                     |
| `attachment_large_upload`                                                                                                    | Multipart uploads above 20 MB (ADR-113)         | Person, agent           | no                                 | Open uploads end a day after the last signed part; ended rows deleted after 30 days; unfinished parts no row knows are aborted after 2 days (`prune-upload-tickets`)                  | `Cascade` on user                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Object storage                               |
| `render_job`, `render_template`                                                                                              | Markdown to PDF builds and their logs (ADR-026) | Members                 | own templates                      | Finished jobs deleted after `render.jobRetentionDays` (30) (`reap-render-jobs`); the produced PDF is an ordinary attachment                                                           | `createdById` set null                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Attachments                                  |
| `project_build`                                                                                                              | LaTeX builds and their logs (ADR-027)           | Members, agents         | no                                 | Finished builds deleted after `projects.buildRetentionDays` (30) (`reap-project-builds`); outputs are attachments                                                                     | `createdById` set null                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Attachments                                  |
| `notion_import`, `notion_import_entry` (paths, titles of the export)                                                         | Notion imports (ADR-115)                        | Person                  | own imports, metadata only         | No automatic deletion                                                                                                                                                                 | `Cascade` on user and workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The export ZIP is an attachment              |

### Search index, embeddings and passages

| Data                                                                                                  | Purpose                                                       | Source                   | Exportable | Technical retention today                                                           | Deletion / anonymisation today   | Dependencies                                 |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------ | ---------- | ----------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------- |
| `document_search_index` (title, plain text with attachment text and picture descriptions, `blockMap`) | Full-text search (ADR-100)                                    | Worker                   | no         | Rebuilt on change; rows of deleted pages removed by the indexing job                | `Cascade` on page                | Derived from content and attachments         |
| `attachment_search_passage`                                                                           | Full-text search beyond 200,000 characters per page (ADR-112) | Worker                   | no         | Passages of deleted or moved files dropped by `backfill-attachment-search-passages` | `Cascade` on attachment and page | Derived                                      |
| `document_embedding` (vector and `chunkText`, the passage text)                                       | Semantic search (ADR-020, ADR-034)                            | Worker (embedding model) | no         | Rewritten on change                                                                 | `Cascade` on page                | The embedding provider saw the text          |
| `document_link`                                                                                       | Backlinks and the knowledge map                               | Worker                   | no         | Rewritten on change                                                                 | `Cascade` on page                | Derived                                      |
| `entity_mention`, `entity_candidate`, `entity_candidate_sighting` (alias, context excerpt)            | The entity layer: which pages name a person, place or thing   | Worker                   | no         | Rewritten on rescan; dismissed candidates kept                                      | `Cascade` on the pages they name | Excerpts of page text, often names of people |

Derived rows are rebuilt from content and are never the canonical state. When
the source goes, they go by cascade; nothing here needs a separate deletion.

### Chats, memory and AI

| Data                                                                                                                                      | Purpose                                                                                                                                              | Source                                  | Exportable                            | Technical retention today                                                                                                                                                                                                                                      | Deletion / anonymisation today                                                                                  | Dependencies                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai_conversation`, `ai_conversation_message` (full text, tool calls, `searchVector`), `ai_conversation_source`                            | The AI chat                                                                                                                                          | Person, model                           | own chats: own and assistant text     | Kept for ever by default; deleted for good `retention.inactiveChatDays` after the last message, archived or not (`apply-retention`)                                                                                                                            | The person deletes a chat for good: messages and files go, runs are emptied and detached. `Cascade` on user     | Chat files, `ai_run`                                                                                                                                                                                                                                        |
| `ai_run` (`messages` prompt, `resultText`, tokens, cost, error detail)                                                                    | Executing a run; usage and cost ledger                                                                                                               | Worker                                  | metadata only                         | Rows kept with no limit. Payloads emptied after `ai.runPayloadRetentionDays`, **default 0: kept for ever** (`prune-ai-run-payloads`, daily 05:30)                                                                                                              | `Cascade` on user and workspace; payloads emptied when its chat is deleted                                      | Prompts went to the AI provider                                                                                                                                                                                                                             |
| `ai_run_event`                                                                                                                            | Run timeline: ids, sizes, names, durations, outcomes, never content (ADR-073)                                                                        | Worker                                  | no                                    | Kept for ever by default; finished runs' events deleted after `retention.aiRunEventDays` (`apply-retention`)                                                                                                                                                   | `Cascade` on run                                                                                                | None                                                                                                                                                                                                                                                        |
| `tool_usage_day`                                                                                                                          | Count of tool calls per day, tool, surface, outcome; no person (ADR-125)                                                                             | API, worker, stdio bin                  | no                                    | Deleted after 400 days (`TOOL_USAGE_RETENTION_DAYS`, `prune-tool-usage`, daily 04:55)                                                                                                                                                                          | Not personal                                                                                                    | None                                                                                                                                                                                                                                                        |
| `ai_side_usage_day`                                                                                                                       | Cost and tokens of model calls without a run per day, purpose, model, payer class; no person (ADR-153)                                               | API, worker                             | no                                    | Deleted after 400 days (`AI_SIDE_USAGE_RETENTION_DAYS`, `prune-tool-usage`, daily 04:55)                                                                                                                                                                       | Not personal                                                                                                    | None                                                                                                                                                                                                                                                        |
| `decision_record`                                                                                                                         | Shadow measurements of Jev's decisions: ids, sizes, timings, probabilities, never a query or transcript (ADR-127)                                    | Worker                                  | no                                    | Deleted after 180 days (`DECISION_RECORD_RETENTION_DAYS`, `prune-decision-records`, daily 04:57)                                                                                                                                                               | Not personal by user id; names workspaces and pages                                                             | None                                                                                                                                                                                                                                                        |
| Memory workspace pages (session notes, facts) and `memory_fact`, `memory_fact_source`, `memory_consolidation`                             | The agents' memory (ADR-019, ADR-021)                                                                                                                | Agents, worker (model)                  | pages the person created, as Markdown | Notes: trash after `memory.retentionDays` without change, deleted after the same span in the trash, **default 0: never** (`prune-memories`, daily 04:15). Facts fade with `memory.factHalfLifeDays` (90) and are archived below a floor (`decay-memory-facts`) | Ordinary page deletion                                                                                          | Search index, embeddings, snapshots                                                                                                                                                                                                                         |
| `memory_checkpoint` (digests and counts, never message text)                                                                              | Receipt that a conversation was saved before compaction (ADR-046)                                                                                    | Hermes, Claude Code hooks               | metadata only                         | On the memory notes' clock (`prune-memories`), so never by default                                                                                                                                                                                             | `Cascade` on user                                                                                               | None                                                                                                                                                                                                                                                        |
| `agent_message` (subject, body)                                                                                                           | Messages between agents (ADR-047)                                                                                                                    | Agents                                  | sent and received                     | Deleted at `expiresAt`, by default 14 days after sending (`memory.messageExpiryDays`, at most 90 per message; `prune-agent-messages`, hourly)                                                                                                                  | `Cascade` on sender and recipient                                                                               | None                                                                                                                                                                                                                                                        |
| `work_item`, `work_item_checkpoint`, `work_item_ref`, `attention_item`                                                                    | Delegated work, working states, questions waiting on a person (ADR-066 to ADR-069)                                                                   | Persons, agents                         | own and assigned, see below           | No automatic deletion                                                                                                                                                                                                                                          | Person columns set null; deleting a work item is a route                                                        | Runs, changesets                                                                                                                                                                                                                                            |
| `eval_case`, `eval_run`, `eval_attempt` (prompts, fixtures, answers, review notes)                                                        | Agent evals (ADR-074)                                                                                                                                | Persons, worker                         | own cases, runs, reviews              | No automatic deletion                                                                                                                                                                                                                                          | Person columns set null; runs deleted on request                                                                | Runs                                                                                                                                                                                                                                                        |
| `workflow`, `workflow_version`, `workflow_trigger`, `agent_profile`                                                                       | Workflows and agent profiles                                                                                                                         | Admins, agents                          | own, graphs the person wrote          | No automatic deletion                                                                                                                                                                                                                                          | Person columns set null                                                                                         | Audit log                                                                                                                                                                                                                                                   |
| `ai_provider_connection` (scope, owner, provider, label, encrypted secret or environment reference, hint, status, purposes, `lastUsedAt`) | Credentials for AI providers: a person's, a workspace's, the deployment's (ADR-129)                                                                  | Person, workspace OWNER, migration      | no                                    | Kept until removed                                                                                                                                                                                                                                             | `Cascade` on user (a person's) and on workspace (a workspace's); `createdById` set null                         | A run records the connection that paid, its scope and the routing reason (`ai_run.connectionId`, `billingScope`, `routingReason`, stage 4 of #406); never the key                                                                                           |
| `ai_connection_route` (person, purpose, ordered connection ids)                                                                           | A person's order of their own connections: which answers first, which step in (#406)                                                                 | Person                                  | no                                    | Kept until changed                                                                                                                                                                                                                                             | `Cascade` on user; a deleted connection is taken out of every order                                             | Ids only, never a key                                                                                                                                                                                                                                       |
| `transcription_consent` (person, provider, model, `noRetention`, `grantedAt`)                                                             | Consent to voice messages, bound to where the audio goes (ADR-136)                                                                                   | Person, at the browser only             | yes (`voice-consent.json`)            | Kept until withdrawn; covers a voice message only while provider, model and retention match the terms in force                                                                                                                                                 | The person withdraws it in the settings (row deleted). `Cascade` on user                                        | None                                                                                                                                                                                                                                                        |
| `speech_profile` (person, voice id and name, when Telegram speaks, consent: provider, model, paying account, time)                        | Reading answers out: the choices and the consent (ADR-143)                                                                                           | Person; the consent at the browser only | yes (`reading-out.json`)              | Kept until changed; the consent covers a call only while provider, model and paying account match                                                                                                                                                              | The person withdraws the consent in the settings (its columns are emptied, the choices stay). `Cascade` on user |
| `transcription` (source, format, size, length, outcome code, `ai_run` id; never audio, never text)                                        | Receipt and diagnosis of a voice message (ADR-136)                                                                                                   | API, worker                             | no                                    | Rows 30 days (`reap-stale-ai-runs`)                                                                                                                                                                                                                            | `Cascade` on user and workspace                                                                                 | The browser's audio is one object `transcriptions/<user>/<id>` from upload to the end of the call, deleted then whatever the outcome and by the minute sweep at the latest ten minutes after; Telegram's audio is never stored; the backup skips the prefix |
| `foreign_content_mark` (person, workspace, kind, subject id, column id, fingerprint, `createdAt`; never content)                          | A person's mark that one stored foreign text (a file, a calendar appointment, an AI value) is safe for their own runs (issue #430, ADR-096 addendum) | Person, at the browser only             | yes (`foreign-content-marks.json`)    | Kept until the person takes it back; a mark whose content changed stops counting but stays until then                                                                                                                                                          | The person withdraws it in the settings or with `exo_foreign_mark_revoke`. `Cascade` on user and on workspace   | None                                                                                                                                                                                                                                                        |

Reasoning text is shown live to the person who asked and stored nowhere
(ADR-087). What leaves the deployment to an AI provider (prompts, page text
when `ai.pageContextEnabled` is on, embeddings input) is governed by the
provider's terms, not by this inventory; listing processors is issue #149.
`user.aiProviderAllowlist` (the providers a person allows to see their work,
issue #406 stage 4) is a column of `user`: in `preferences.json`, gone with
the account.

### What goes to which AI provider (issue #406, ADR-129)

Every model call names a purpose, and the resolver picks the connection that
pays (`docs/ai-architecture.md`, "Inference entry points"). What leaves the
deployment, and to whom:

| Purpose                                                         | What is sent                                                                                                                                                         | To which provider                                                                                                                                                 | Paid by                                                                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `chat` (a run and its companions)                               | The conversation, the system prompt, the open page's title and path (its text only with `ai.pageContextEnabled`), tool answers, pictures and file text the run reads | The provider of the chosen model: OpenRouter (which forwards to one of the model's providers), Synthetic or Cline                                                 | The person's own connection, else the workspace's, else the deployment's                                             |
| `title`, `icon`, `search_answer`, `compaction`, `image`, `fill` | The chat's opening, the page's title and opening, the search hits' snippets, the conversation, the picture prompt, a row's cells                                     | As for `chat`                                                                                                                                                     | As for `chat`                                                                                                        |
| `automation`                                                    | The rule's prompt and the page it names                                                                                                                              | The model's provider                                                                                                                                              | The owner's own in their personal workspace, else workspace, else deployment                                         |
| `overview`, `memory`, `checkpoint`                              | Page digests and child summaries; a session's transcript tail                                                                                                        | The configured model's provider                                                                                                                                   | The deployment                                                                                                       |
| `decision`                                                      | A file's extracted text (screening); a query and its hits (shadow)                                                                                                   | OpenRouter                                                                                                                                                        | The deployment                                                                                                       |
| `extraction`                                                    | A PDF file, when the hosted reader is configured; a picture on a page, where the workspace has `search.describePictures` on                                          | OpenRouter                                                                                                                                                        | The deployment                                                                                                       |
| `transcription`                                                 | The audio of a voice message (browser recording or file, Telegram voice note, audio or round video), once, as `input_audio`; nothing else                            | OpenRouter, model `ai.transcriptionModel`, routed with `ai.transcriptionProviderRouting` (default: `data_collection: "deny"`, zero-data-retention endpoints only) | The person's own connection; the workspace's or the deployment's only where the workspace switched voice messages on |
| `speech`                                                        | The words of one finished answer, without code blocks and formatting, in parts; the voice id                                                                         | ElevenLabs, model `ai.speechModel`; it keeps text and audio in the history of the paying account                                                                  | The person's own connection, else the server's stored key; never a workspace's                                       |
| `embedding`                                                     | Page text in passages, and a search query                                                                                                                            | OpenRouter, or nobody with a `local/…` model                                                                                                                      | The deployment                                                                                                       |

The limits that apply to every row:

- **Two lists decide which provider may see what.** A person's own list
  (`user.aiProviderAllowlist`, Einstellungen → KI-Anbieter) for what runs on
  their behalf, and a workspace's switches (`ai.provider*Allowed`, set by its
  owner or admin; a deployment's switch off holds everywhere) for its
  content. Nothing set means every provider. A call to a provider either list
  refuses is not made, and it is never moved to another provider; embeddings
  then write nothing and the search answers from full text.
- **A person's key pays only for that person.** No role, share or admin reach
  uses it, background work never does, and an automation does only in the
  owner's personal workspace.
- **The deployment's keys can be taken out altogether.** With
  `ai.deploymentKeyAllowed` off (issue #418, ADR-156), every row above is sent
  on a person's or the workspace's own contract with the provider, or not at
  all. The operator is then no party to it. The table below is not affected:
  the mail relay, push services and the rest stay the operator's.
- **What a provider does with the data is its own terms.** The settings show
  what a provider says (land, retention, training, the day it was read, from
  `AI_PROVIDER_DATA_PROCESSING`); for Synthetic, read on 2026-12-16: API
  prompts deleted after the request, no training, processed in the United
  States. eXocortex cannot verify or enforce deletion at a provider, makes no
  such promise, and deleting a run, a chat or an account here deletes nothing
  a provider already received. OpenRouter forwards to the model's providers,
  whose terms apply; ADR-063's `ai.providerRouting` narrows which ones.
- **Nothing here is about the key.** No answer, log line, job payload, run
  timeline or export carries a key; a person's connection and its quota are
  visible to that person alone.
- **A local embedding model is no recipient.** With `search.embeddingModelSlug`
  set to `local/…` the text goes to a container on this host and to nobody
  else (ADR-146), and the two lists do not apply to it. While a hosted second
  model is still set, page text keeps going there too: remove it to end that.
  Personal embedding models do not exist.

### Notifications, push subscriptions, calendar accounts and messenger links

| Data                                                                                                                                                                                                                                  | Purpose                                                                                                                          | Source                          | Exportable                                         | Technical retention today                                                                                     | Deletion / anonymisation today                                    | Dependencies                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------- |
| `notification_preference`                                                                                                                                                                                                             | Per occasion and channel choice (ADR-052)                                                                                        | Person                          | yes                                                | Kept with the user; choosing the default deletes the row                                                      | `Cascade` on user                                                 | None                                                       |
| `push_subscription` (endpoint, keys, label, last error)                                                                                                                                                                               | Web push devices (ADR-048)                                                                                                       | Browser                         | metadata only                                      | Deleted when the push service answers 404 or 410, or after 10 consecutive failures; otherwise kept            | The person removes a device; `Cascade` on user                    | Push queue                                                 |
| `channel_binding` (Telegram user id and chat id, chosen workspace, current conversation, the approval-button switch)                                                                                                                  | A linked Telegram chat as a way into the chat (ADR-134)                                                                          | Person (pairing code)           | no                                                 | Kept until unlinked                                                                                           | The person unlinks; an account lock deletes it; `Cascade` on user | Inbound and delivery queues                                |
| `channel_pairing_code` (SHA-256 of the code)                                                                                                                                                                                          | One-time code that links a chat, ten minutes                                                                                     | Person                          | no                                                 | Deleted when redeemed or replaced; expired ones by `sweep-channels`                                           | `Cascade` on user                                                 | none                                                       |
| `channel_approval_button` (SHA-256 of a button's value, item, option, person, link, expiry)                                                                                                                                           | A one-time button under a Telegram notice about an approval (ADR-137)                                                            | System, when the notice is sent | no                                                 | Deleted when pressed, when the switch goes off, after 24 hours or once the item is settled (`sweep-channels`) | `Cascade` on the link and the attention item                      | none                                                       |
| `channel_inbound_update` (Telegram ids, message text and a document's name until it is posted or refused, a file's Telegram handle and size, its album, the chat attachment it became, a button press's id and the hash of its value) | What the webhook received, deduplicated by update id; a file itself is never stored here, it becomes a chat attachment (ADR-095) | Telegram                        | no (the text and the file are in the conversation) | Text and file name dropped once posted or refused; rows deleted 30 days after processing (`sweep-channels`)   | Unlinking drops waiting text; no foreign key                      | `channel-inbound` queue (ids only)                         |
| `channel_delivery` (the bot's own sentence or a notice until sent, never a run's answer)                                                                                                                                              | Messages to a linked chat, with idempotency key and retry count                                                                  | System                          | no                                                 | Sentence dropped once sent or given up; rows deleted after 30 days                                            | `Cascade` on user                                                 | `channel-delivery` queue (ids only)                        |
| `channel_event` (ids, codes, counts)                                                                                                                                                                                                  | The channel's audit trail: codes issued, links made and removed, refused senders and codes                                       | System                          | no                                                 | 400 days (`sweep-channels`)                                                                                   | `SetNull` on user                                                 | none                                                       |
| `calendar_account` (username, server, encrypted secret)                                                                                                                                                                               | The person's own CalDAV calendar (ADR-109)                                                                                       | Person                          | metadata only                                      | Kept until disconnected                                                                                       | `Cascade` on user and workspace                                   | Calendar links                                             |
| `calendar_link`, `calendar_object_state` (remote ids, `organizer`, `partStat`, recurrence)                                                                                                                                            | Sync state between a calendar and a database                                                                                     | Worker                          | no                                                 | Kept with the link; removed events marked `deletedAt`                                                         | `Cascade` on account and link                                     | Event rows are ordinary pages and hold third parties' data |
| `database_date_reminder`, `database_date_reminder_delivery`                                                                                                                                                                           | Reminders on a date column (issue #372)                                                                                          | Person, worker                  | yes                                                | No automatic deletion of deliveries                                                                           | `Cascade` on user, column, row                                    | Push queue                                                 |
| `ops_notice`, `ops_event`, `extraction_outage`                                                                                                                                                                                        | Operations notices to admins (ADR-110, ADR-111): counts and models, never a file or person                                       | Worker                          | no                                                 | Notices and events deleted after 90 days (`prune-operations`, daily 04:50); outages: no sweep found           | Not personal                                                      | Push queue                                                 |

### Mail and push queues

Mail and push are BullMQ queues in Redis (ADR-051, ADR-048). A job lives in
Redis until the worker finishes it, then for as long as `removeOnComplete`
or `removeOnFail` keeps it (`packages/queue/src/registry.ts`).

| Data                       | What a payload contains                                                                                                                       | Technical retention today                                                                                                                                                                                                                                                                                                                                               | Deletion / anonymisation today |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `mail` queue               | Recipient address, locale, a template name and its values (titles, excerpts; `EMAIL_SELF` carries up to 10,000 characters of a page, ADR-054) | Completed: 1 hour or 1,000 jobs. Failed: 7 days or 5,000 jobs                                                                                                                                                                                                                                                                                                           | Not tied to the account        |
| `push` queue               | User id, kind, title (200), body (500), URL                                                                                                   | Default: completed 1 hour, failed 7 days                                                                                                                                                                                                                                                                                                                                | Not tied to the account        |
| Other queues carrying text | `memory-capture` carries a whole session transcript; `decision-shadow` a search query with excerpts; `search-answer` a question               | `memory-capture`: default, so a failed capture keeps its transcript in Redis for 7 days; an account deletion removes the account's waiting and failed `memory-capture`, `push` and `mail` jobs. `decision-shadow`: 60 s completed, 1 hour failed. `search-answer`, `conversation-title`, `page-icon-suggestion`, `image-generation`: 5 minutes completed, 1 hour failed | Not tied to the account        |
| `account-export` queue     | The export's id only                                                                                                                          | Completed 1 hour, failed 1 day                                                                                                                                                                                                                                                                                                                                          | Not tied to the account        |

Every other queue carries ids and is kept on the defaults (completed 1 hour,
failed 7 days).

### Logs

| Data                                                                                              | Purpose                  | Source        | Exportable | Technical retention today                                                                                            | Deletion / anonymisation today | Dependencies |
| ------------------------------------------------------------------------------------------------- | ------------------------ | ------------- | ---------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------ |
| journald of `exocortex-web`, `-api`, `-collaboration`, `-worker`, `-sandbox` and the backup units | Operating the deployment | pino, systemd | no         | No journald limit in the repository: the host's journald configuration decides. Decision pending (#150)              | Not per person                 | None         |
| nginx access and error logs (client IP, path, user agent)                                         | Operating, fail2ban      | nginx         | no         | The host's nginx and logrotate configuration; only `/health/` is excluded in the repository. Decision pending (#150) | Not per person                 | fail2ban     |

`packages/logger` writes structured JSON and replaces these fields with
`[redacted]` (`packages/logger/src/redaction.ts`): passwords, every kind of
token, tickets, secrets, API keys, authorization and cookie headers, the
document payloads (`yjsState`, `proseMirrorJson`, `markdown`, `plainText`,
`content`), assembled prompts (`prompt`, `systemPrompt`, `messages`) and a mail
job's `recipient` and `mail`. The rule behind the list is that a log line
carries identifiers, sizes and counts: user ids, page ids and correlation ids
do appear, page text and addresses do not (the mailer logs the recipient's
domain only, ADR-051). Spans, when tracing is on, follow a stricter rule
(`docs/observability.md`).

### Redis

Redis runs with an append-only file on a volume, so its content survives a
restart. It is not in the backup.

| Data                                                | Purpose                                                   | Technical retention today |
| --------------------------------------------------- | --------------------------------------------------------- | ------------------------- |
| BullMQ queues                                       | See [Mail and push queues](#mail-and-push-queues)         | As above                  |
| `exocortex:events` channel                          | Application event bus between API, worker and gateway     | Pub/sub: nothing stored   |
| `exocortex:revocations` channel                     | Withdrawn access reaching open connections (ADR-029)      | Pub/sub: nothing stored   |
| `exocortex:mcp:tool-list:<userId>:<sessionId>` keys | Last tool catalogue fingerprint per MCP session (ADR-122) | Expires after 30 days     |

Rate limits (Better Auth per IP, the API's throttler) are held in the
processes' memory, not in Redis, and are lost on restart.

### Backups

| Data                                                                                           | Purpose                                 | Technical retention today                                                                                                                                                                                                         | Deletion / anonymisation today |
| ---------------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Off-site snapshot: whole database dump, object index, configuration; GPG AES256 encrypted      | Disaster recovery                       | Every 6 hours (`exocortex-backup.timer`). Pruned on every run: the last 8 snapshots plus the newest of each of the last 14 days, 8 weeks and 6 months, about 29 snapshots reaching back about six months (`deploy/backup-lib.sh`) | None per person                |
| Off-site object increments                                                                     | The files                               | Uploaded once; an increment is kept while any retained snapshot names it, so a deleted file stays restorable for up to the same six months. Personal data export archives are excluded                                            | None per person                |
| Local copies on the host                                                                       | Fast restore                            | The newest 4 snapshots                                                                                                                                                                                                            | None per person                |
| `deletion-register.tsv.gpg` in every snapshot; `deletion-register.tsv` beside the local copies | Deleting accounts again after a restore | Never pruned: every snapshot carries the whole register, merged with the host's plain copy                                                                                                                                        | Hashes and times only          |

A weekly restore test (`exocortex-backup-verify.timer`) restores the newest
snapshot into a scratch database and checks that its register names every
entry of its own dump. Deleting a person or a page does not reach a backup:
restoring an older snapshot brings the deleted data back, and for accounts the
register deletes them again ([below](#restoring-a-backup-and-deleting-again)).
A page or a file deleted on its own comes back with the restore and is not
deleted again. Whether six months is also the legal backup retention is a
decision pending (#150).

## What a browser stores (issue #149)

Read out of the code on 2026-12-22. Everything is set by this deployment itself;
there is no third-party cookie, no analytics and no advertising. Fonts and
scripts come from the deployment, and the content security policy in
`apps/web/next.config.ts` allows no foreign ones.

### Cookies

| Name                                                               | Purpose                                                  | Lives                               | Set when                     |
| ------------------------------------------------------------------ | -------------------------------------------------------- | ----------------------------------- | ---------------------------- |
| `exocortex.session_token` (with the prefix `__Secure-` over HTTPS) | The sign-in. `httpOnly`, `sameSite=lax`                  | 30 days, renewed daily while in use | Signing in                   |
| `exocortex.locale`                                                 | The interface language                                   | One year                            | Choosing a language          |
| `exocortex.tz`                                                     | The time zone the server writes times in                 | One year                            | Any page, signed out as well |
| `exocortex.motion`, `exocortex.accent`                             | Less motion, accent colour, without a flash on page load | One year                            | Choosing them                |

### Local storage, session storage, IndexedDB

| Keys                                                                                                          | Purpose                                                   | Contains page content                                  |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------ |
| `exocortex:<documentId>` (IndexedDB)                                                                          | A page's own copy, so that typing survives a lost network | **Yes**, the pages opened for editing on this device   |
| `exocortex.cover.draft.*`                                                                                     | The unsent wish for a cover picture                       | What the person typed                                  |
| `exocortex.search.area:*`, `exocortex.search.saved:*` (session storage)                                       | The last search, for the way back                         | The words searched for                                 |
| `exocortex.search.preview`, `exocortex.search.aiAnswer`                                                       | Whether the search shows a preview and an AI answer       | No                                                     |
| `exocortex.largeUpload.*`                                                                                     | Continuing an interrupted upload                          | The file's name and size, and the upload's own address |
| `exocortex.ai.*`, `exocortex.workspace.last`                                                                  | The chat, model and workspace last used                   | Ids only                                               |
| `exocortex.sidebar`, `.context`, `.outline.pinned`, `.rowPeek`, `.rowHeader.*`, `.tree.*`, `.shared.expanded` | Which panels are open and how wide                        | No                                                     |
| `exocortex.symbols.recent.*`, `.knowledgeMap.screensaver`                                                     | Symbols used last, the map's screensaver                  | No                                                     |
| `exocortex.debug.connection`                                                                                  | A log of the connection on this device, for a fault       | No: ids, times and error messages                      |

Deleting an account reaches none of this: it is on the person's device and goes
with the browser's own "clear site data".

**Is a consent banner needed?** Technically nothing here serves anything but the
function a person uses, and nothing leaves for a third party, which is why none is
built. `exocortex.tz` is the one that is set without a choice, on the first page;
it makes the server write times correctly. Whether that is enough is a legal
question for whoever runs the deployment. A new cookie or key is entered here in
the commit that adds it, and one that measures or advertises needs consent
**before** it is set.

## Who receives data

What goes to which model provider is the table under "Chats, memory and AI". The
other recipients, each of them only where the operator or a person configured it:

| Recipient                                        | What it gets                                                                         | Configured in                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Hosting of the server                            | Everything stored                                                                    | The operator's choice                                    |
| S3-compatible object storage                     | Every file, picture and export archive; the reader's IP address on a direct download | `S3_*` in the environment                                |
| Backup target                                    | Encrypted snapshots                                                                  | `deploy/`, see "Backups"                                 |
| SMTP relay                                       | Address, name and text of every mail                                                 | `SMTP_*` in the environment                              |
| Push service of the browser (Google, Mozilla, …) | An encrypted message and its time                                                    | Each person, per device                                  |
| Telegram                                         | What is sent to and from the linked chat                                             | `TELEGRAM_*`, and each person who links a chat           |
| CalDAV server                                    | Appointments, both ways                                                              | Each person, per calendar                                |
| Web search and page fetching                     | Search words and addresses; the pages asked for see the server                       | `ai.webResearchEnabled`                                  |
| External MCP servers                             | The arguments of each approved tool call                                             | A workspace's owner                                      |
| Webhook hosts                                    | What the automation rule sends                                                       | `automations.webhookAllowedHosts`, empty refuses         |
| Trace collector                                  | Ids, durations and outcomes, never content                                           | `OTEL_*`; off without it                                 |
| MCP clients and apps a person connects           | What that person may read                                                            | Each person, under "Verbundene Anwendungen" and "Geräte" |

For each recipient the operator has to know the contract (data processing
agreement), the sub-processors and the country. The repository cannot: it is
different for every deployment. **A change that adds a recipient adds a row here in
the same commit**, and the operator's privacy notice is checked against it.

An OAuth consent (`/verbinden`) is a permission for one application and no consent
in the sense of data protection.

## The operator's legal pages

Imprint, privacy notice and terms are the operator's own texts. Three settings name
where they are: `legal.imprintUrl`, `legal.privacyUrl`, `legal.termsUrl` (group
"Rechtliches"; an https address or a path such as `/freigabe/…`, empty by default),
and `legal.translations` names the same pages in other languages.
The links are shown signed out below the sign-in, below every shared page, and
inside in the help, the settings and the command palette. `GET /api/legal-links`
answers them without a session. No text is shipped: one that does not match the
operation would be worse than none.

## Retention periods

Issue #150 stage 3, ADR-132. Every period is a deployment-wide setting in
days under Verwaltung → Einstellungen → Aufbewahrung
(`/admin/einstellungen?gruppe=retention`, `PATCH /api/admin/settings`).
**The default of every one is 0, keep for ever**: the deployment deletes
exactly what it deleted before stage 3 until somebody enters a value. The
nightly `apply-retention` task (05:10 UTC) applies them, 500 rows a statement
and at most 40 statements per kind and night, and logs one line of counts
(`Retention applied`, with `deleted` and the periods), also when everything is
off. Agents cannot read or change them: deployment settings are not in the
tool catalogue (ADR-013).

| Data                                                                       | Setting                                        | Default       | What goes                                                                                                                                     | What always stays, and why                                                                                                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session`, `verification`                                                  | `retention.expiredSessionDays`                 | 0 (for ever)  | Rows whose `expiresAt` is older than the period (Better Auth already drops expired verification values when it looks one up)                  | Valid sessions; OAuth rows naming a session keep their row (`SetNull`)                                                                           |
| `api_token`, `oauth_access_token`, `oauth_refresh_token`, `document_share` | `retention.revokedAccessDays`                  | 0 (for ever)  | Rows revoked or expired longer ago than the period; a token's tickets and ended large uploads by cascade                                      | Every credential and share still in force                                                                                                        |
| `audit_log`                                                                | `retention.auditLogDays`                       | 0 (for ever)  | Entries older than the period, run last so tonight's entries are never judged                                                                 | Nothing older: the period is the whole rule. With it, the record that a page was deleted ends too                                                |
| `account_deletion` (the receipt)                                           | `retention.deletionReceiptDays`                | 0 (for ever)  | Deletions finished or cancelled longer ago than the period                                                                                    | Open deletions; the register, which is a table of its own                                                                                        |
| `outbox_event`                                                             | `retention.outboxDays`                         | 0 (for ever)  | Rows processed longer ago than the period                                                                                                     | Rows still waiting to be dispatched                                                                                                              |
| `ai_run_event`                                                             | `retention.aiRunEventDays`                     | 0 (for ever)  | Timeline rows of finished runs older than the period                                                                                          | The `ai_run` row with model, tokens and cost; events of a running run                                                                            |
| `ai_run.messages`, `ai_run.resultText`                                     | `ai.runPayloadRetentionDays` (since issue #10) | 0 (for ever)  | Prompt and answer of finished runs, emptied (`prune-ai-run-payloads`)                                                                         | The run row and its figures                                                                                                                      |
| `ai_conversation` with messages, sources and files                         | `retention.inactiveChatDays`                   | 0 (for ever)  | Chats whose last message is older than the period, archived or not, deleted as their owner deletes one: objects, messages, chat               | Their runs, detached and without text (the cost ledger); a chat with a run still going waits                                                     |
| `document_snapshot`                                                        | `retention.weeklySnapshotDays`                 | 0 (for ever)  | Versions in the weekly tier older than the period (`prune-snapshots`); a value below `activity.snapshotRetentionDailyDays` acts as that value | A page's newest version, `MANUAL` versions, versions a write journal points at (needed to take an agent's write back); each is a whole Yjs state |
| `document` in the trash, with sub-pages, files and their objects           | `retention.trashDays`                          | 0 (for ever)  | Trees whose every page has been in the trash longer than the period, as "Endgültig löschen": audit entry, outbox and realtime event           | Memory workspaces (their own clock below); a tree with a page not due yet waits whole                                                            |
| Files in the trash (`attachment`)                                          | `retention.deletedFileDays`                    | 0 (for ever)  | Files deleted longer ago than the period: claimed, then objects, then the row                                                                 | Live files. Until the period ends a deleted file can be restored with its text (issue #413); every run empties the text of one deleted for good  |
| Memory notes and checkpoints                                               | `memory.retentionDays` (since issue #34)       | 0 (for ever)  | Notes untouched for the period into the trash, and after the same span out of it (`prune-memories`)                                           | Facts and the pages carrying them (ADR-021), pages with children                                                                                 |
| `account_deletion_register`                                                | none                                           | kept for ever | Nothing                                                                                                                                       | It has to outlive every backup a restore could start from                                                                                        |

What was left out, and why:

- **Accepted invitations, work items, changesets, evals, workflow runs, Notion
  imports, reminder deliveries:** no setting yet. They are working records
  other features read back (a work item's history, a workflow's run), and
  deleting them by age would break those screens rather than end a copy.
  They stay pending decisions (#150).
- **Failed jobs in Redis** keep the queue's own limits (7 days); an account
  deletion removes the account's own.
- **Pages and files deleted on their own** are not in the register; a restore
  brings them back, and only the trash period removes them again.

### Limits no setting reaches

- **Backups.** Off-site snapshots and object increments keep everything they
  hold until they age out, about six months (`deploy/backup-lib.sh`). A
  retention period deletes nothing inside a backup; restoring one brings the
  data back as it was, and only accounts are deleted again by the register.
- **Logs of the host.** journald (the units' structured logs, with ids but
  no content) and nginx (addresses, paths, user agents) are configured on the
  host, not by the application, and keep what their own rotation keeps.
- **External AI providers.** What a provider already received stays under
  its terms ([What goes to which AI provider](#what-goes-to-which-ai-provider-issue-406-adr-129));
  no period here reaches it.

## Restoring a backup and deleting again

Issue #150 stage 3, ADR-132. The job that deletes an account writes a SHA-256
of the account's id (`accountDeletionRegisterHash`, with a fixed prefix) and
the time into `account_deletion_register`, in the transaction that deletes
the `user` row. The backup copies the register into every snapshot as
`deletion-register.tsv.gpg`, merged with the plain copy on the host
(`/var/backups/exocortex/deletion-register.tsv`), so the newest snapshot always
names every account any older snapshot could bring back. One line per account:
the hash, a tab, the time. No id, no name, no address.

After a restore, before the units start again (the full steps are in
`deploy/README.md`, "Restoring"):

1. Stop `exocortex-backup.timer`, so no backup is taken of the half-restored
   state.
2. Restore the database and the objects as usual.
3. Apply the migrations (`pnpm db:migrate`), so an older dump has the table.
4. Take `deletion-register.tsv.gpg` from the **newest** snapshot (or the
   plain copy on the host), decrypt it, and run
   `pnpm account-deletions:reapply deletion-register.tsv` (first with
   `--dry-run` to see the count).
5. Start the units and the timer again.

The command writes the entries back into the restored register, hashes every
account id of the restored database, and runs the ordinary `account-deletion`
job (ADR-131) for every match, in its own process: objects before rows, the
same steps, the same receipt, marked `reappliedAfterRestore`. A deletion the
dump already had open is made due at once. It prints counts (`matched`,
`deleted`, `blocked`, `failed`) and exits with 2 when one is blocked (the
account was the only owner of a shared workspace in the restored state) or
failed; those wait in the admin list "Kontolöschungen" as usual. A second run
matches nothing.

What it cannot do: a deletion still in its grace period when the newest
snapshot was taken is that snapshot's open row, not a register entry, so
restoring an older snapshot loses the request; an account deleted after the
newest snapshot is in no snapshot's register, only in the host's plain copy.

## Personal data export

A person exports their own data from the settings dialog ("Meine Daten",
`?einstellungen=data`) or with `exo_account_export_start`, and reads its
status with `exo_account_export_get` or `exo_account_export_list` (issue
#150, ADR-128). The REST routes are `POST /api/me/data-exports`,
`GET /api/me/data-exports[/:id]` and `GET /api/me/data-exports/:id/download`.
The job runs in the worker (`account-export` queue), the archive is a ZIP in
the object storage under `account-exports/`, downloadable by its owner for
seven days, and the hourly `prune-account-exports` deletes it afterwards. At
most five exports per person in 24 hours; asking while one runs answers that
one. A credential confined to pages or to one workspace is refused.

### What the archive holds

| File                                | Content                                                                                                                                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`                     | Format (`exocortex-account-export`, `version: 2`), export and account id, time, counts per file, `index` (every JSON file with its number of records), notes                                               |
| `account.json`                      | Name, email, verification, role, disabled, created, updated                                                                                                                                                |
| `preferences.json`                  | Every other column of `user`: language, time zone, editor, appearance, chat habits                                                                                                                         |
| `sessions.json`                     | Each session's creation, last activity, expiry, IP address and user agent; never its token                                                                                                                 |
| `login-methods.json`                | Provider and whether a password exists; never the hash or a provider token                                                                                                                                 |
| `api-tokens.json`                   | Name, scopes, page confinement, created, last used, expiry, revocation; never the hash or the prefix                                                                                                       |
| `oauth-consents.json`               | The applications the person let sign in, with their scopes                                                                                                                                                 |
| `memberships.json`                  | Workspace, role, since when; whether it is an agent memory workspace                                                                                                                                       |
| `shares-granted.json`               | Shares the person made: page, kind, permission, scope, the grantee's id; never a link token                                                                                                                |
| `shares-received.json`              | Shares the person holds: page, permission, scope; never who granted them                                                                                                                                   |
| `comments.json`                     | The person's own comments, with the comment they answer by id                                                                                                                                              |
| `conversations.json`                | The person's own AI chats: their messages and the assistant's answers; a tool message is named by its tool and empty                                                                                       |
| `ai-runs.json`                      | Each run the person started: kind, status, model, times, tokens, cost, who paid and why (the connection id only for their own); never the prompt, the answer or reasoning                                  |
| `push-devices.json`                 | Label, accepted kinds, push service host, times; never the push address or its keys                                                                                                                        |
| `notification-preferences.json`     | Occasion, channel and mode                                                                                                                                                                                 |
| `calendar-accounts.json`            | Name, login name, server, whether it uses its own password; never the secret or the deployment's credential reference                                                                                      |
| `ai-connections.json`               | The person's own AI provider connections: name, provider, the four-character hint, status, purposes, place in the chat order; never the key                                                                |
| `uploads.json`                      | Every file the person uploaded and has not deleted: name, type, size, page or chat, and the download route                                                                                                 |
| `features-seen.json`                | Up to which date the person has seen the "new" marks of `/hilfe` (ADR-040)                                                                                                                                 |
| `voice-consent.json`                | The person's consent to voice messages: provider, model, whether it promised no retention, when it was given; `null` without one (ADR-136)                                                                 |
| `reading-out.json`                  | The person's choices for reading out: voice, when Telegram speaks, the consent with provider, model and paying account; `null` without any (ADR-143)                                                       |
| `foreign-content-marks.json`        | The person's marks on foreign text (issue #430): kind, subject id, column id, workspace and when it was marked; never the content or its fingerprint                                                       |
| `favorites.json`                    | Favourites in their order; the title while the page can be read                                                                                                                                            |
| `start-page-pins.json`              | Boxes pinned to a start page: what each points at, by id only, and where it stands                                                                                                                         |
| `saved-queries.json`                | Saved searches, smart views and query blocks the person created: name, icon, the question (`definition`) and its layout; never an answer                                                                   |
| `templates.json`                    | Templates on pages the person created: description, title pattern, target, use count                                                                                                                       |
| `databases.json`                    | Databases among the exported pages: columns with options, views with filters and sorts                                                                                                                     |
| `database-rows.json`                | Cells of the exported pages that are database rows, by column; a choice with its label, a person, relation or file cell by id                                                                              |
| `date-reminders.json`               | Reminders the person set on a date column: database, column, lead, how often it fired                                                                                                                      |
| `work-items.json`                   | Work items the person asked for or holds: goal, criteria, result by role, status, the person's own history notes and working states; everybody else's counted                                              |
| `attention-items.json`              | Questions the person raised, was asked or answered: the question while readable or their own, the answer only when it was theirs                                                                           |
| `changesets.json`                   | Proposals the person made, with the request of each change (never the stored diff), and their decisions on others' proposals                                                                               |
| `automations.json`                  | Automations the person owns: triggers, schedule, action, prompt, the webhook's host and whether a signing secret exists; never the secret or the webhook path                                              |
| `workflows.json`                    | Workflows the person created, drafted, published or switched on; a graph only where they wrote it                                                                                                          |
| `workflow-runs.json`                | Workflow runs the person started: status, origin, cost, times; never input or summary                                                                                                                      |
| `agent-profiles.json`               | Agent profiles the person created, with their instructions                                                                                                                                                 |
| `eval-cases.json`                   | Eval cases the person created: task, checks, expected outcome; never the fixture                                                                                                                           |
| `eval-runs.json`                    | Eval runs the person started                                                                                                                                                                               |
| `eval-reviews.json`                 | The person's reviews of eval attempts: verdict, score, note; never the answer reviewed                                                                                                                     |
| `render-templates.json`             | Render templates the person wrote, with their source                                                                                                                                                       |
| `notion-imports.json`               | Notion imports the person started: file name, size, outcome, counts                                                                                                                                        |
| `agent-messages.json`               | Messages between agent accounts the person sent or received, with subject and body; the other side by id                                                                                                   |
| `member-messages.json`              | Member-to-member pushes sent or received: who by id and when; the table holds no text                                                                                                                      |
| `memory-checkpoints.json`           | Receipts of saved agent sessions: client, project, counts; never the digests                                                                                                                               |
| `agent-sessions.json`               | Agent sessions: client label, transport, first and last seen; never the credential                                                                                                                         |
| `invitations.json`                  | Invitations the person sent (without the invitee's address) or accepted                                                                                                                                    |
| `audit-log.json`                    | Audit log entries the person caused: action, target kind and id, time; never the metadata                                                                                                                  |
| `pages.json`                        | Every page or database the person created in a workspace they are a member of (`access: membership`) or under a live share elsewhere (`access: share`), with its file in the archive or why it was skipped |
| `pages/<workspace>/<title>-<id>.md` | The page as `GET /api/documents/:id/export/markdown` renders it for the person; pages reached through a share are under `pages/shared/`                                                                    |

### What it leaves out, and why

- **Other people.** Another person appears as an id at most. Their comments,
  chats, messages, names and addresses are not read. A chat's tool messages
  are left empty because they hold what a tool read, which may be somebody
  else's text.
- **Workspaces the person has left.** A comment or share from such a
  workspace keeps the person's own words and loses the page title and quoted
  passage, marked `withheld: no_current_access`; a chat from it keeps only
  its numbers. The same holds for every record of stage 4: a work item keeps
  the goal when the person asked for it and the result when they delivered
  it, a question keeps its words when the person asked it. Pages are exported
  from workspaces the person is a member of, and since stage 4 from others
  where a live share reaches them (ADR-044: `SUBTREE` resolved against the
  hierarchy now, `PAGE_ONLY` the page alone) and the person created them;
  the export route decides access once more for each page.
- **Secrets.** No password hash, token, token hash or prefix, key, push
  address, link token, calendar secret or automation signing secret; a
  webhook is named by its host. Every record is built by allowlist
  (`apps/worker/src/account-export/records.ts`), and the tests hand the
  builders rows full of secrets.
- **The files themselves.** They are listed with their download route, which
  checks access again when it is followed. Packing them would make an archive
  of unbounded size in memory; the archive is capped at 512 MiB
  uncompressed (`too_large` above it).
- **Size.** The categories of stage 4 are read 500 rows at a time by cursor
  and serialised as they are read; every byte counts against the 512 MiB
  limit as it is written, so an account that would break it fails with
  `too_large` before a category has been read to its end.

### Export coverage by category

Issue #150 stage 4 (ADR-128 addendum 2026-12-17). Every category of the
inventory that names a person, whether the export carries it and why.

| Category                                                                                                 | Exported | Why                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Account, preferences (with `knowledgeMapAppearance`, the knowledge map's look), features seen            | yes      | The person's own data                                                                                                                 |
| Sessions, login methods, API tokens, OAuth consents, push devices, calendar accounts, own AI connections | metadata | The person's own; the credentials themselves are secrets and would hand over access, not information                                  |
| Telegram link, pairing codes, received messages, deliveries, channel events                              | no       | Ids of a messenger account and a short-lived queue; what the person wrote and got back is in the exported conversations               |
| Memberships, shares granted and received                                                                 | yes      | The person's own grants; the other side by id                                                                                         |
| Pages created in a member workspace or under a live share                                                | yes      | Authored content the person can still read; the export route decides access per page                                                  |
| Pages created in a workspace the person left and no share reaches                                        | no       | The workspace's content now; the person no longer has access, and the export does not grant it back                                   |
| Pages created by others                                                                                  | no       | Other people's content                                                                                                                |
| Comments, AI chats, AI runs                                                                              | own      | Own words and the answers given to the person; tool results and prompts are not, see above                                            |
| Uploads                                                                                                  | list     | The bytes through the download route, which checks access again                                                                       |
| Favourites, saved queries, templates, date reminders                                                     | yes      | The person's own arrangements                                                                                                         |
| Databases the person created, cells of rows they created                                                 | yes      | Authored structure and content; a person cell names people by id                                                                      |
| Work items asked for or held                                                                             | yes      | Words by role; own notes and working states in full, everybody else's counted                                                         |
| Attention items raised, addressed to or answered by the person                                           | yes      | The question when readable or the person's own, the answer only when theirs                                                           |
| Changesets proposed or decided                                                                           | yes      | Own proposals with their requests, own decisions; never the stored diff, which quotes the page                                        |
| Automations owned                                                                                        | yes      | Without the signing secret and the webhook path                                                                                       |
| Workflows created, drafted, published or switched on; runs started                                       | yes      | A graph only where the person wrote it; runs without input or summary                                                                 |
| Agent profiles, eval cases, eval runs, eval reviews, render templates created                            | yes      | Instructions, prompts, checks and sources the person wrote; never fixtures or answers reviewed                                        |
| Notion imports                                                                                           | metadata | File name and outcome; the imported pages are pages                                                                                   |
| Agent messages sent or received, member messages                                                         | yes      | Addressed to or written by the person; member messages store no text                                                                  |
| Memory checkpoints, agent sessions                                                                       | metadata | Receipts; digests and credentials are not information about the person                                                                |
| Invitations sent or accepted                                                                             | yes      | Without the invitee's address, which is somebody else's                                                                               |
| Audit log entries the person caused                                                                      | yes      | Without metadata, which can hold others' addresses and titles of pages the person cannot read                                         |
| Notification preferences                                                                                 | yes      | The person's own                                                                                                                      |
| Consent to voice messages                                                                                | yes      | The person's own decision, with what it covered                                                                                       |
| Choices and consent for reading out                                                                      | yes      | The person's own decisions                                                                                                            |
| Marks on foreign text                                                                                    | yes      | The person's own decisions; ids only, the content is in the pages and files it names                                                  |
| Voice message receipts                                                                                   | no       | Ids, a length and an outcome code for 30 days; the audio and the words are never kept, the words live on as the person's chat message |
| Snapshots, agent write journal, search index, embeddings, entity rows, digests                           | no       | Derived from pages or whole Yjs states of shared pages; the pages themselves are exported                                             |
| Automation runs, render jobs, project builds, upload tickets, large uploads                              | no       | Short-lived operational records of the workspace (30 days or less) holding page titles and logs, not the person's words               |
| External MCP servers the person configured                                                               | no       | Workspace configuration with a secret; the person appears only as its creator                                                         |
| Person cells, mentions and assignments in others' content                                                | no       | Part of somebody else's page or database; exporting them would hand over that content                                                 |
| Comment digest entries, outbox events, AI run events, tool usage, decision records                       | no       | Ids and counts for the system's own work, never about the person as such                                                              |
| Account deletion receipts and register                                                                   | no       | A deleted account cannot export; the register holds hashes only                                                                       |
| Logs, Redis, backups                                                                                     | no       | Not per person; see [Limits no setting reaches](#limits-no-setting-reaches)                                                           |

The archive is a derived copy: it is excluded from the off-site object backup
(`deploy/backup-to-mega.sh`) and deleted from the storage when it expires; the
`account_export` row stays as a receipt for 30 days.

## Account deletion

Issue #150 stage 2, ADR-131. A person deletes their own account in the
settings dialog ("Meine Daten", `?einstellungen=data`, confirmed with the
password or, without one, a sign-in younger than ten minutes; never with a
token); an admin asks for somebody else's under `/admin/nutzer` or with
`exo_user_delete`. Both see the same preview first
(`GET /api/me/account-deletion/preview`, `exo_account_deletion_preview`).

### The process

1. **The request locks the account at once:** `disabledAt` set, every session
   and OAuth token row deleted, every API token revoked, open connections
   closed (ADR-029). A row in `account_deletion` records it.
2. **Seven days of grace** (`ACCOUNT_DELETION_GRACE_DAYS`). Nothing is
   deleted. Only an admin can take the deletion back
   (`POST /api/admin/account-deletions/:id/cancel`); signing in cannot, the
   account is locked. An admin may skip the wait (`immediate`).
3. **The `account-deletion` job** runs within ten minutes of the end of the
   grace period, step by step, resuming where it stopped
   (`docs/background-jobs.md`). Objects in the storage are deleted before the
   rows that name them.
4. **The receipt** stays: the `account_deletion` row with the account's id,
   who asked, when, the steps and counts, no name and no address.

### The rules (default, awaiting confirmation)

`ACCOUNT_DELETION_RULES` in `packages/contracts/src/account-deletion.ts` is
the one statement of them; changing one is a decision for ADR-131.

| Data                                                                                                                                                                                                                                                                                | What happens                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A workspace whose only member is the person                                                                                                                                                                                                                                         | Deleted completely: pages, Yjs state, snapshots, comments, files and their objects, search index, embeddings, passages, chats, runs, memory, everything under the workspace. Pages shared out of it with a page share go with it. |
| A workspace with other members                                                                                                                                                                                                                                                      | Kept. The person's pages, comments, files, saved searches and the shares they granted stay; their author becomes `deleted-account-placeholder` ("Gelöschtes Konto"). Text of files the person had already deleted is emptied.     |
| The person is the only OWNER of a workspace with other members                                                                                                                                                                                                                      | Refused (`account_deletion_sole_owner`, naming the workspaces) until somebody else is OWNER. Asked again before the job deletes anything; the deletion then waits as blocked.                                                     |
| The deployment's last active admin                                                                                                                                                                                                                                                  | Refused (`account_deletion_last_admin`).                                                                                                                                                                                          |
| Preferences, push devices, calendar accounts with their secret, own AI connections (scope `USER`) and their order, API tokens, OAuth grants and consents, shares to the person, favourites, notification preferences, agent and member messages, memory checkpoints, date reminders | Deleted with the account.                                                                                                                                                                                                         |
| Own AI chats and their pictures and files                                                                                                                                                                                                                                           | Deleted, objects first. The person's AI runs go with the account.                                                                                                                                                                 |
| Personal data exports                                                                                                                                                                                                                                                               | Archive deleted from the storage, then the row.                                                                                                                                                                                   |
| Redis                                                                                                                                                                                                                                                                               | Waiting and failed `memory-capture` and `push` jobs naming the account, `mail` jobs to its address, and its MCP tool-list keys removed.                                                                                           |
| `audit_log`                                                                                                                                                                                                                                                                         | Entries stay with `actorId` null; the person's address is removed from invitation entries. Invitations to the address and Better Auth verification values are deleted.                                                            |

### Known limits

- **Backups.** Off-site snapshots and object increments keep the account and
  its files until they age out, about six months. Restoring an older snapshot
  brings the account back; the register in every snapshot and
  `pnpm account-deletions:reapply` delete it again
  ([Restoring a backup and deleting again](#restoring-a-backup-and-deleting-again)).
- **AI providers.** What was sent to a provider before the deletion is
  governed by its terms; eXocortex deletes nothing there
  ([What goes to which AI provider](#what-goes-to-which-ai-provider-issue-406-adr-129)).
- **Text inside shared pages.** A mention of the person or their name typed
  into a page stays: it is part of the canonical Yjs state (ADR-004), which
  the job does not rewrite. So do snapshots of shared pages.
- **Ids.** Person cells in databases and the object metadata of files that
  stay still carry the deleted account's id, which names nobody any more.
- **Logs.** journald and nginx logs keep the account's id and addresses until
  the host rotates them.
- **What others lose.** Unaccepted invitations the person sent, and the usage
  figures of the person's own AI runs in shared workspaces.
- **Agent members.** An agent account in a memory workspace counts as another
  member, so such a workspace is kept, not deleted.

## Open decisions

Every "decision pending (#150)" above, with the value the code implements
today and, since stage 3, the setting that changes it (ADR-132). The
mechanism for every period below exists; the value is the deployment
owner's decision.

- **Authored content when its author leaves**: implemented as the default in
  `ACCOUNT_DELETION_RULES` (sole workspaces deleted, shared content kept under
  the placeholder, sole owners refused, seven days of grace that only an admin
  can end early or take back); awaits confirmation.
- **`account_deletion` receipts**: kept for ever (`retention.deletionReceiptDays`
  0); they hold ids and dates only. The register is not a receipt and stays.
- **`audit_log` retention**: kept for ever (`retention.auditLogDays` 0);
  metadata can hold page titles, file names and invitee emails.
- **`outbox_event` retention**: processed rows kept for ever
  (`retention.outboxDays` 0).
- **Chat retention** (`ai_conversation`, `ai_conversation_message`): kept for
  ever (`retention.inactiveChatDays` 0).
- **`ai_run` payload retention**: `ai.runPayloadRetentionDays` 0, prompts and
  answers kept for ever; the rows themselves are never deleted.
- **`ai_run_event` retention**: kept for ever (`retention.aiRunEventDays` 0).
- **`decision_record` retention**: 180 days, a constant.
- **`tool_usage_day` and `ai_side_usage_day` retention**: 400 days, constants.
- **Snapshot retention**: after 365 days one snapshot per week is kept for
  ever (`retention.weeklySnapshotDays` 0), and `MANUAL` snapshots are never
  thinned.
- **Files in the trash**: kept with objects and text until somebody deletes
  them or their page for good (`retention.deletedFileDays` 0, issue #413).
- **Trash**: kept until somebody deletes it (`retention.trashDays` 0); memory
  workspaces by `memory.retentionDays`.
- **Memory notes and checkpoints**: `memory.retentionDays` 0, never deleted.
- **Sessions and verification values**: expired rows kept for ever
  (`retention.expiredSessionDays` 0).
- **Revoked or expired API tokens, OAuth rows and page shares**: kept for ever
  (`retention.revokedAccessDays` 0).
- **Accepted invitations**: kept with no limit and no setting (unaccepted ones
  go 30 days after expiry).
- **Work items, attention items, changesets, evals, workflow runs, Notion
  imports, reminder deliveries**: no automatic deletion and no setting.
- **Failed jobs in Redis**: 7 days, which for `memory-capture` means a whole
  session transcript; an account deletion removes the account's own.
- **journald retention**: not configured in the repository; the host decides.
- **nginx access log retention**: not configured in the repository; the host
  decides.
- **Backup retention as a legal period**: about six months of snapshots and
  object increments (`BACKUP_KEEP_*` in `deploy/backup-lib.sh`).
- **Deletions after a restore**: accounts are deleted again from the register
  (`pnpm account-deletions:reapply`); pages and files deleted on their own are
  not.

## Related

- [`docs/admin.md`](admin.md): the settings named above and the admin user
  actions
- [`docs/security.md`](security.md): switching an account off, shares, tickets,
  what is never logged
- [`docs/background-jobs.md`](background-jobs.md): every maintenance task and
  its schedule
- [`deploy/README.md`](../deploy/README.md): backups, restore test, the units
- [Issue #149](https://github.com/HannaPanda/exocortex/issues/149): legal texts,
  cookies and third parties
- [Issue #62](https://github.com/HannaPanda/exocortex/issues/62): withdrawing
  access from open connections
- [Issue #83](https://github.com/HannaPanda/exocortex/issues/83): page shares
  and scoped access
