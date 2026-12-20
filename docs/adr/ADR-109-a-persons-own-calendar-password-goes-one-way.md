# ADR-109: A person's own calendar password goes one way

- Status: accepted
- Date: 2026-12-09
- Relates to: ADR-014 (one tool catalogue through the REST API), ADR-025
  (the browser, the built-in AI and MCP reach the same capabilities),
  ADR-033 (the address check), ADR-048 (push), ADR-052 (notification
  preferences), ADR-086 (the guarded fetch), ADR-091 (an unreadable key
  stops the work), issue #178, issue #379

## Context

The calendar sync had one account per deployment: a row written by hand
whose `credentialRef` names an environment key, the password in Infisical
and the `.env`, the address the operator's. Issue #379 lets a person
connect their own CalDAV calendar in their settings. That changes three
things at once: the password is typed into the product, the address is
somebody's choice rather than the operator's, and the appointments belong
to one person rather than to whoever reads the operator's messenger.

## Decision

**Two kinds of account, one table.** `calendar_account` keeps the
deployment's row as it was and adds the encrypted columns
(`secretCiphertext`, `secretIv`, `secretAuthTag`, `secretKeyVersion`) for a
person's own; a check constraint holds that exactly one of `credentialRef`
and the secret is present. The rest of the sync (links, mirrors, pull, push)
does not care which kind it reads.

**The password goes one way.** It arrives in a request that tests or stores
a connection, is checked against the server first, and is encrypted with
AES-256-GCM under `CREDENTIAL_ENCRYPTION_KEY` like a workspace key. The
additional data is owner, address and login (`calendarSecretPurpose`), so a
row pointed at another server or another person no longer decrypts. No
response schema has a field that could carry it, and changing the address
or the login takes the password again: otherwise a session or token that is
not the person's could send the stored password to a server of its own. A
password that does not decrypt stops that account's sync with a recorded
error; nothing falls back to anything.

**The address is judged at the socket.** A person's account is reached
through `createGuardedFetch` (ADR-086): `https` only, every address the
name resolves to must be public, judged where the socket connects (issue
#178), nothing followed by the transport. `DavClient` follows a redirect
itself only within the origin and refuses one to another host, because
every request carries the password. Discovery starts at the configured
path, so a server mounted below the root (Nextcloud) answers.

**The reminders are the owner's.** An appointment from a person's own
calendar is pushed to its owner's devices under the push preference for
calendar reminders (ADR-048, ADR-052), whatever the workspace's
`calendar.remindersEnabled` says, and never through the deployment's command
notifier, which reaches the operator (removed since, issue #385: push is the
only channel). Lead time and time zone still come
from the workspace. A new appointment mirror gets a calendar view on its
date column, which is what puts it into "Demnächst fällig".

**A token may hand a password in, never get one out, and a model never
touches one.** The routes are under `/api/me/calendars`; every one is a
tool. Listing, syncing and disconnecting are on both agent surfaces; testing,
connecting and changing take a password and are MCP only
(`SURFACE_EXEMPT`), because a password typed into a chat would sit in the
conversation, the run's context and the provider's logs.

**Disconnecting keeps the pages.** The account and its links go, the
mirror databases stay as ordinary pages nobody keeps current: they may hold
notes written beside the appointments.

## Consequences

- The deployment's account is unchanged and remains the fallback; its owner
  sees it in the list, marked as configured on the server, and cannot change
  it there.
- The mirrors land at the root of a workspace the person chooses and may
  create pages in; the memory area is refused.
- `CREDENTIAL_ENCRYPTION_KEY` now also guards calendar passwords. Losing it
  stops every personal calendar until its owner enters the password again.

## Addendum 2026-12-18: Telegram (issue #211, ADR-135)

"Pushed to its owner's devices" now reads "to its owner, on the channels they
chose": the same reminder also goes to the owner's linked Telegram chat when
they switched `CALENDAR`/`TELEGRAM` on (off by default), through the
notification catalogue and `remind-via.ts`, never to a fixed target.

## Addendum 2026-12-20: a mirror's rows are foreign text (issue #425)

An appointment's title, description and place are written by whoever created
it, and an invitation's organizer can be anybody. Every mirror database is
therefore marked `Document.foreignOrigin = 'calendar'` (ADR-030): by the
migration for the mirrors that existed, and by the sync on every pass before
it writes a row. Reading the rows, through a tool, a rollup or a description
in a prompt, marks a run of the built-in AI as having read foreign text. The
mark stays when the calendar is disconnected, because the rows stay.
