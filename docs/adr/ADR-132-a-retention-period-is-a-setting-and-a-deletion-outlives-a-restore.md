# ADR-132: A retention period is a setting, and a deletion outlives a restore

Status: accepted
Date: 2026-12-17
Issue: #150 (stage 3 of 3)
Extends ADR-013, ADR-023, ADR-128 and ADR-131.

## Context

Stage 1 of #150 listed every kind of personal data and how long the code
keeps it (`docs/privacy-data-lifecycle.md`). For most of it the answer was
"for ever": expired sessions and verification values, revoked tokens and
shares, the audit log, processed outbox rows, the timeline of AI runs, chats,
weekly page versions, the trash, the rows of deleted files. Stage 2 deleted
accounts, but an off-site snapshot keeps an account for about six months,
and restoring an older one brings the account back with everything it had.

The legal periods are a decision the owner of the deployment has not made
yet. What can be built now is the mechanism, in a shape that does not decide
anything by being deployed.

## Decision

1. **Every period is a setting, and 0 is the default.** Ten deployment-wide
   keys under `retention.*` (`packages/contracts/src/settings.ts`), each in
   days, each `0` = keep for ever (`SETTING_ZERO_MEANS`), so the admin form
   shows a switch beside the number. With the defaults the deployment deletes
   exactly what it deleted before. They are written in the admin settings
   (ADR-013) and, like every deployment setting, are out of reach of an agent
   (`EXEMPT` in `check-mcp-catalog.mjs`). Two periods that existed before stay
   where they are: `ai.runPayloadRetentionDays` (prompt and answer of a run)
   and `memory.retentionDays` (memory notes; facts are never aged out by it,
   ADR-021).
2. **One nightly task applies them.** `apply-retention` (daily 05:10 UTC) runs
   one function per setting that is above 0: expired sessions and
   verification values, dead credentials (API tokens, OAuth tokens, page
   shares and links, from revocation or expiry), processed outbox rows, the
   timeline of finished runs, chats without a message for the period, the
   trash, the rows of deleted files, ended deletion receipts, and the audit
   log last. Batches of 500, at most 40 per kind and night; the log line
   holds counts and the periods, never content, and is written also when
   nothing ran. The weekly versions of a page end in `prune-snapshots`
   (`retention.weeklySnapshotDays`), because that is where the tiers live.
3. **A sweep deletes the way the product deletes.** A chat goes as its owner
   deletes it: objects, messages, the chat; its runs stay detached and without
   text, because they are the cost ledger. A trashed tree goes as "Endgültig
   löschen" does: files' objects, rows, an audit entry without an actor, an
   outbox event and a realtime event. Objects always go before their rows,
   and a tree or chat whose objects fail waits for the next night.
4. **What a restore needs is never a candidate.** The newest version of every
   page stays, so does every `MANUAL` version and every version an agent's
   write journal points at; a trashed tree is taken only when every page in
   it is due; open deletions, waiting outbox rows and running runs are never
   touched. A snapshot holds a whole Yjs state, so deleting an older one never
   breaks a newer one.
5. **A register of deleted accounts outlives a restore.** The deletion job's
   last step deletes the `user` row and writes
   `account_deletion_register (accountHash, deletedAt)` in one transaction.
   `accountHash` is the SHA-256 of `exocortex-account-deletion:` and the id:
   the register names nobody by itself. It is never pruned by a retention
   setting (the receipt is; the register is not the receipt).
6. **Every snapshot carries the register as a file.**
   `deploy/backup-to-mega.sh` writes `deletion-register.tsv.gpg` after the
   dump: the table, merged with the plain copy the host keeps beside the
   snapshots, so a register a restore shortened is whole again in the next
   snapshot. The newest snapshot's register therefore names every deletion
   any older dump could bring back. The weekly restore test checks that the
   file names every entry of its own dump.
7. **A restore is followed by deleting again.**
   `pnpm account-deletions:reapply <file>` writes the file's entries back
   into the restored register, hashes every account id of the restored
   database, and runs the ordinary `account-deletion` job (ADR-131) for each
   match, in process, before the units start. An open deletion the dump
   already had is made due now; otherwise a new one is written with origin
   admin, no requester and `reappliedAfterRestore` in its counts. A second
   run matches nothing.

## Consequences

- Deploying this deletes nothing. Johanna sets the periods later; until then
  `docs/privacy-data-lifecycle.md` lists every period as a pending decision
  with its setting.
- The audit log with a period loses the record that a page was deleted once
  the entry is older than the period, and an old run's inspector shows no
  timeline. Both are what a period means.
- The register lives as long as the deployment. It holds hashes and times, a
  few bytes per deleted account, and has to outlive the oldest backup.
- A deletion that was still in its grace period when the newest snapshot was
  taken is in that snapshot's database, not in the register; restoring an
  older snapshot loses the request, which then has to be made again. An
  account deleted after the newest snapshot and lost with the host is in no
  register either; the host's plain copy covers it while the host survives.
- Outside the application's reach, as before: the backups themselves until
  they age out (about six months), the host's journald and nginx logs, and
  what an AI provider already received.

## Addendum (issue #413): a deleted file goes into the trash

Since #264 anybody who may write on a page may delete its files, and deleting
took the objects at once. Now `DELETE /api/attachments/:id` only marks the
row: `deletedAt`, `restorable` and `deletedById`. Objects, preview, extracted
and corrected text stay, and every reader already refuses a row with
`deletedAt`.

- **`restorable` is what the trash means**, not `deletedAt` alone, because
  every row deleted before this has lost its objects. The nightly job and a
  permanent deletion take it off before they touch an object, and restoring is
  one conditional update on it, so a file whose bytes are about to go never
  comes back. A check constraint keeps it to deleted rows.
- **Whoever may delete a file may see it in the trash, restore it and delete it
  for good.** One rule, `canDeleteAttachment`; all three are audited.
- **Restoring ends with a place.** Back into the cell it was in (otherwise the
  daily sweep would collect it), back as the cover while the page has no other,
  where the page still shows it, or as a block at the end of the page. The
  answer names which.
- **What belongs to something goes with it.** A chat's file, a build's or
  render job's artifact, a refused cover, the sweeps, an account's deletion and
  a page deleted for good remove objects at once.
- **It counts as storage** until it is gone, in the quota and in the report.

`retention.deletedFileDays` now is how long a file stays in the trash; 0 keeps
it until somebody deletes it.

- **Every taker claims the row with `deletedAt: null`**, the sweeps and the
  delete route alike, and touches objects only after winning, so a file that
  goes into the trash while a sweep runs keeps its objects.
- **A run deletes no chat file.** It has no trash and is gone at once, so its
  deletion by a run's service token is refused (`run_person_only`). What can be
  built again, a rendered PDF or a project build, a run may still delete.
