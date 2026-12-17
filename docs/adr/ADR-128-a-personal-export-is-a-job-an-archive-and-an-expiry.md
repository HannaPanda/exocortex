# ADR-128: A personal data export is a job, an archive and an expiry

Status: accepted
Date: 2026-12-16
Issue: #150 (stage 1 of 3)
Extends ADR-014, ADR-025, ADR-044 and ADR-126.

## Context

A person has a right to a copy of the data kept about them, in a form a
program can read. Until now the nearest thing was the Markdown export of one
page at a time (`GET /api/documents/:id/export/markdown`), which is neither
complete (no account, no comments, no chats, no AI usage) nor a single
download. An admin could read rows in the database, which is no process at
all.

The data is spread over many tables, and much of it touches other people: a
comment thread holds their replies, a chat holds what tools read from shared
pages, a share names a grantee. A page a person once wrote may sit in a
workspace they have since left. And the amount varies from a few kilobytes to
thousands of pages, so a request that builds the export while the browser
waits is the wrong shape for the person with the most data.

## Decision

1. **A row, a job, an archive.** `POST /api/me/data-exports` writes an
   `account_export` row and queues one `account-export` job with the row's id
   as the job's. The worker packs a ZIP and writes it into the object storage
   under `account-exports/<userId>/`, outside every workspace's prefix, and
   writes status, size, counts and an expiry onto the row. The browser polls
   the row; nothing is pushed. Asking again while one is pending or running
   answers that one, and five a day is the limit (`account_export_limit`).
2. **What it holds is chosen by allowlist.** Every record is built by a
   function in `apps/worker/src/account-export/records.ts` that copies the
   fields it names and nothing else, so a secret column added later cannot
   leak by being selected with the rest. Credentials appear as metadata only:
   a session without its token, a login method as `hasPassword`, an API token
   by name and dates without hash or prefix, a push device by its service's
   host, a calendar account without its secret or credential reference.
3. **Other people stay out.** Somebody else appears as an id at most: a share
   names its grantee's id, a received share names nobody, a reply names the
   comment it answers by id. Only the person's own comments and chats are
   read, and a chat keeps the person's messages and the assistant's answers
   while a tool message is named by its tool and left empty, because it holds
   what the tool read, which may be another person's comment or a web page.
4. **Access is read now.** The workspaces the person is a member of at the
   time of the export decide what workspace text comes along. A record from a
   workspace they left keeps the person's own words (a comment's body) and
   loses the workspace's (the page title, the quoted passage, the chat
   transcript), marked `withheld: no_current_access`. A page's Markdown is
   fetched through the existing export route _as the person_, with a service
   token (the pattern of ADR-014's worker calls), so the route that already
   decides who may read a page decides it here too, and the Markdown is the
   same file a person gets from the page's menu.
5. **Files are listed, not packed.** Uploads appear as a list with their
   download route. Packing every file would build an archive of unbounded
   size in the worker's memory, and the route asks for the reader's access
   again when it is followed (ADR-126). The archive itself is capped at
   512 MiB uncompressed and fails with `too_large` above it.
6. **The download is streamed and checked each time.** `GET
/api/me/data-exports/:id/download` reads the owner and the expiry on every
   request and streams the object through the API, rather than handing out a
   signed storage address that would outlive a decision. A credential
   confined to pages (ADR-044) or a run confined to one workspace (ADR-071)
   is refused on every route (`account_export_confined`): an export is the
   whole account.
7. **The copy expires, the receipt stays a month.** An archive can be
   downloaded for seven days. The hourly `prune-account-exports` deletes the
   object first and then marks the row `EXPIRED` without its key, closes an
   export that is still unfinished six hours after it was asked for
   (`worker_lost`), and deletes finished rows after thirty days. The backup
   skips the `account-exports/` prefix, so an expired copy does not live on
   in an increment.
8. **Three clients, one loop.** `exo_account_export_start`,
   `exo_account_export_get` and `exo_account_export_list` are on both agent
   surfaces; the settings dialog's group "Meine Daten" is the browser's. The
   archive itself is no tool answer: the tools name the download route, which
   an agent fetches with the credential it already holds.

## Consequences

- One export runs at a time (`concurrency: 1`) and reads pages at about 150 a
  minute, half the API's per-address limit, which the worker shares with
  every AI run's tool calls. A person with thousands of pages waits minutes,
  and nobody else's run is starved.
- The archive's layout is versioned (`manifest.json`, `version: 1`) and
  described in `docs/privacy-data-lifecycle.md`. A section added later is a
  new file in it, not a change to an existing one.
- Not in stage 1, on purpose: the files themselves, pages created in a
  workspace the person reaches only through a share, work items, automations,
  workflows, saved queries, favourites, sent member messages and agent
  memory notes. Each is reachable in the product, and each is a decision for
  a later stage of #150 rather than an accident of this one.
- Deletion (stage 2) will need to delete `account_export` rows and their
  objects with the account; the row cascades with the user already, the
  object does not.

## Addendum 2026-12-17: every category, in batches (issue #150, stage 4)

The categories left out of stage 1 are in the archive now, each a JSON file of
its own, and `manifest.json` (now `version: 2`) carries an `index` naming every
JSON file with its number of records. Nothing of version 1 changed; `pages.json`
entries gained `access`. The per-category answer, exported or not and why, is
the table "Export coverage by category" in `docs/privacy-data-lifecycle.md`.

1. **What came in.** Favourites, saved queries (searches, smart views, query
   blocks), templates, the structure of databases the person created and the
   cells of rows they created, date reminders, work items, attention items,
   changesets, automations, workflows and the runs the person started, agent
   profiles, eval cases, runs and reviews, render templates, Notion imports,
   agent and member messages, memory checkpoints, agent sessions, invitations,
   the audit log entries the person caused, and features seen. The knowledge
   map's appearance was already there: it is a column of `user`, so
   `preferences.json` carries it.
2. **Pages reached through a share.** A page the person created in a workspace
   they are no member of comes along while a live `USER` share reaches it:
   `SUBTREE` resolved against the hierarchy at export time, `PAGE_ONLY` the
   page alone, the rule of `requireScopedReach`. The Markdown is fetched as
   the person through the same route, which decides once more. Such pages are
   under `pages/shared/`, because the person was never told the workspace's
   slug. A page they created there that no share reaches stays out, as a page
   in a workspace they left always has.
3. **Other people, per field.** These records touch other people more than
   stage 1's did, so the rule is applied per field rather than per row: a work
   item's goal and criteria are the requester's words, its result the
   assignee's, and each comes along with the role, all of it while the
   workspace is readable. History entries and working states come along when
   the person wrote them and are counted otherwise. A question's words come
   along when the person asked it or can still read the workspace, an answer
   only when they gave it. A proposal carries the request of each change when
   the person proposed it and never the stored diff, which quotes the page as
   it stood. A workflow graph comes along where the person wrote it. An
   invitation carries no address, an audit entry no metadata.
4. **No secret.** An automation's signing secret is never selected beyond
   whether one exists, and a webhook is named by its host, because many
   receivers carry their token in the path. External MCP servers stay out as
   workspace configuration whose only personal trace is the creator's id.
5. **Batches.** The new categories are read 500 rows at a time by cursor and
   serialised as they are read (`apps/worker/src/account-export/json-section.ts`),
   and every byte is counted against the 512 MiB limit as it is written. The
   worker holds one batch of rows and the text written so far, and an account
   that would break the limit fails with `too_large` before a category is read
   to its end. The archive itself is still packed in memory; streaming it into
   the storage is the step after this one, should a real account need it.
