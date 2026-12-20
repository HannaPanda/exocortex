# ADR-131: An account is locked at once and deleted after a grace period

Status: accepted
Date: 2026-12-17
Issue: #150 (stage 2 of 3)
Extends ADR-029 and ADR-128. Replaces the "only without authored content"
rule of `DELETE /api/admin/users/:userId`, which is gone.

## Context

Until now an account could be deleted only by an admin and only while it had
authored nothing: four required foreign keys to `user` (`document.createdById`
and `updatedById`, `comment.createdById`, `attachment.createdById`) are
`RESTRICT`, and a fifth pair on `saved_query` was not even checked. Everybody
else could only be disabled, which deletes nothing. A person had no way to
leave at all.

Deleting an account is not one statement. The person may be alone in some
workspaces and share others; their files live in the object storage, not in
the rows; their chats, exports and Redis jobs hold text; the audit log holds
their address; and other members have a right to the pages they wrote
together. Done in one request it would also be the most destructive thing a
stolen session could do in one click.

## Decision

1. **A request locks, a job deletes.** `POST /api/me/account-deletion` (the
   person) and `POST /api/admin/users/:userId/deletion` (an admin) write an
   `account_deletion` row and lock the account in the same transaction:
   `disabledAt` is set, every session and OAuth token row goes, every API
   token is revoked (`lockAccountCredentials`, the same four things disabling
   does), and an account-wide revocation closes open connections (ADR-029).
   The row's `scheduledFor` is seven days later (`ACCOUNT_DELETION_GRACE_DAYS`);
   the `run-account-deletions` sweep queues it then. An admin may ask for
   `immediate`, for the invitation that went to the wrong address.
2. **Only an admin takes a deletion back.** The issue suggested that signing
   in again could cancel it. That does not fit an immediate lock: the lock is
   the disabled state, which the session hook refuses, and a sign-in that
   cancels would be a second way into a locked account, opened by whoever has
   the password, the very thing a lock is for. It would also cancel silently
   when a password manager signs in, and it would let a person undo a deletion
   an admin asked for. So the sign-in page says the account is locked and
   whom to ask, and `POST /api/admin/account-deletions/:id/cancel` takes it
   back while nothing has been deleted yet (`completedSteps` holds at most
   `lock`). Cancelling puts `disabledAt` back to what it was before the
   request; sessions and tokens stay gone. Re-enabling an account with an open
   deletion is refused (`account_deletion_pending`): the way back is the
   cancel, never the switch.
3. **Confirmed at the browser, never by a credential.** The person confirms
   with their password, checked by Better Auth's `verifyPassword` against the
   request's own session; an account without a password needs a session
   younger than ten minutes. A bearer token, an agent's or a run's, is refused
   (`account_deletion_browser_only`), and no run of the built-in AI may ask
   for anybody's deletion either.
4. **The content rules are one constant.** `ACCOUNT_DELETION_RULES`
   (`packages/contracts/src/account-deletion.ts`) is the default until the
   owner of the deployment confirms or changes it:
   - a workspace whose only member is the person is deleted with everything
     under it, objects first;
   - in a workspace with other members, pages, comments, files, saved
     searches and the shares the person granted stay, pseudonymised;
   - the only OWNER of a workspace with other members cannot be deleted until
     ownership moves (`account_deletion_sole_owner`, naming the workspaces);
     the job asks again before it deletes anything and waits as `BLOCKED`;
   - the deployment's last active admin cannot be deleted;
   - personal rows go with the account by cascade, and the ones with
     something outside the database (exports and chat pictures in the
     storage, jobs in Redis, the address in the audit log, invitations and
     verification values) are removed by a step of their own.
5. **Pseudonymous, not nullable.** The author columns stay required. Content
   that stays points at one placeholder row, `deleted-account-placeholder`,
   named "Gelöschtes Konto", disabled and without a login method, created by
   the job the first time it is needed and kept out of the admin list and
   counts. Making four columns nullable would have touched every reader of an
   author and every type that carries one, for no difference a reader sees.
6. **The job is steps on a row.** `account-deletion` claims the row with one
   conditional update and a 30-minute lease, runs `lock`, `exports`,
   `conversations`, `sole_workspaces`, `queues`, `pseudonymise`, `audit` and
   `account` in that order, and records each step on the row as it finishes.
   Every step is idempotent; objects in the storage go before the rows that
   name them. A failure marks the row `FAILED` with a lease that doubles as
   the retry wait (an hour times the attempts, at most five); a worker that
   dies leaves a lease that runs out; either way the sweep queues it again
   and the next attempt resumes at the first unfinished step. A job that runs
   after the end claims nothing.
7. **The receipt outlives the account.** `account_deletion` has no foreign
   key to `user`: after the job it names an id that no longer exists, who
   asked, when, which steps ran and counts, never an address or a name. The
   audit log's invitation entries lose the person's address (`emailRemoved`),
   and the invitation rows and Better Auth verification values for it are
   deleted. `audit_log` itself needs a workspace, which is why the receipt is
   a row of its own rather than an audit entry.
8. **Three clients, with two exceptions.** `exo_account_deletion_preview`
   (own account or, for an admin, any) and `exo_account_deletion_list` are
   on both agent surfaces; `exo_account_deletion_cancel` was too until issue
   #425 took it to MCP only, because taking a deletion back unlocks the
   account (ADR-025 addendum).
   `exo_user_delete` now asks for a deletion and is MCP only
   (`SURFACE_EXEMPT`): an admin's own client may, a run may not. The person's
   own request is in `EXEMPT` of the catalogue gate: it is the browser's.

## Consequences

- A deletion is effective for access at once and for data after seven days.
  Until then the data is all still there, which is what makes taking it back
  possible, and what a person asking for erasure has to be told.
- Backups are not touched. An off-site snapshot keeps the account for up to
  about six months, and a restore brings it back; re-applying deletions after
  a restore is stage 3 of #150. What went to an AI provider stays with the
  provider (`docs/privacy-data-lifecycle.md`).
- Some traces stay by design or for now: the person's name inside other
  pages' text (a mention is part of the canonical Yjs state, ADR-004), their
  id in person cells of a database and in the object metadata of a file that
  stays, and log lines with their id until journald rotates them.
- What other members lose: pages in a workspace the person was alone in,
  even when one of them was shared out with a page share; invitations the
  person sent that were not accepted yet; the person's own AI runs in shared
  workspaces, which take their usage figures with them.
- Membership is the whole test for "alone in a workspace". An agent account
  in a memory workspace counts as another member, so that workspace is kept
  rather than deleted; that errs on the side of keeping content.

## Addendum (2026-12-17, issue #181): "at once" holds for the session check too

The lock removes every session row, and every session check now reads that
row: Better Auth's cookie cache is off (`SESSION_OPTIONS` in
`packages/auth/src/auth.ts`), so a session that was ended, by signing out,
disabling or this lock, is refused on the next request through every way in
(`SessionGuard`, the realtime handshake, a new collaboration ticket). Three
ways were weighed:

- **No cache at all** (chosen). One indexed lookup per request. Measured in
  the security lab with 200 sequential requests per run against two light
  routes: `/api/session` median 7.1 and 7.7 ms before, 7.8 and 9.1 ms after
  (p95 10.7 before, 11.4 and 13.1 after); `/api/workspaces` median 8.2 ms
  before, 9.3 after (p95 12.1 and 13.4). About 1.1 ms more in the median,
  inside the noise of a route that does any work.
- **Keep the cache, add a revocation list** (a Redis set of ended sessions
  and locked accounts, written by every path that ends one). Cheaper per
  request by a fraction of that millisecond, but one more thing every future
  way of ending a session has to remember to write, and a Redis outage would
  turn into sessions that cannot be ended.
- **Keep the cache and bypass it at the server-side checks.** The same
  number of lookups as no cache, with a setting that says the opposite of
  what happens.

The lab's suite holds it end to end (`revocation.spec.ts`,
`realtime.spec.ts`), `session-options.test.ts` the setting.
