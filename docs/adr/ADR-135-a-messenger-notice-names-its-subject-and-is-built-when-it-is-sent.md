# ADR-135: A messenger notice names its subject and is built when it is sent

Status: accepted
Date: 2026-12-18
Issue: #211 (slice B of three)
Builds on ADR-048, ADR-052, ADR-067, ADR-103, ADR-109, ADR-111, ADR-134.

## Context

Slice A (ADR-134) made a linked Telegram chat a way into the ordinary chat:
it hears the answer to what was asked there and nothing else. Slice B is the
other direction: the deployment telling a person something on its own, the
way push and mail already do. Four things wanted to happen at once, and each
had a shortcut that would have been a second system.

- **Notifications.** A Telegram sender beside the catalogue of ADR-052 would
  be a second place to ask "does this person want that", and the one that
  forgot a case would be the one that wrote to a chat somebody switched off.
- **Calendar reminders.** ADR-109 sends them to the owner's devices; the
  Telegram command sender that once ran beside it was removed in #385 because
  it reached one fixed target and the hardened worker could not start it.
- **Hermes.** Several host scripts still tell the admins over Hermes'
  Telegram sender (`hermes send`). They run outside the four units, and a bot
  token must not appear on a command line or in a journal.
- **Answers.** The model writes Markdown, and slice A sent it as plain text,
  so a person read the asterisks.

A messenger is also an outside party: whatever reaches it is read by its
servers, and a chat can be unlinked or an account locked between the moment
something is queued and the moment it is sent.

## Decision

1. **Telegram is a `NotificationChannel`, stored on the account.** Beside
   `PUSH` and `EMAIL` there is `TELEGRAM`, and its answers are rows in
   `notification_preference` like mail's: a person has one link, not one per
   browser. The check constraint of ADR-052 refuses only `PUSH`, so it stands.
   A pair is in `NOTIFICATION_CATALOG` only where something sends it:

   | Occasion                                                        | Default     | Sender                                     |
   | --------------------------------------------------------------- | ----------- | ------------------------------------------ |
   | `ATTENTION` (new): a question or approval waits for this person | `IMMEDIATE` | `notify-channel-attention`, every minute   |
   | `AI_RUN`: a chat answer is ready, failed or ended on a question | `OFF`       | the run's end (`done-notification.ts`)     |
   | `CALENDAR`: an appointment or a remembered date is due          | `OFF`       | the reminder sweeps (`remind-via.ts`)      |
   | `HOST_ALERT` (new, admins): the CI on master, a failed backup   | `IMMEDIATE` | `notify-operations` from `host_alert` rows |
   | `EXTRACTION`, `SUBSCRIPTION_FALLBACK`, `MODEL_*`, `MEMORY_JOB`  | `OFF`       | `notifyAdmins`, beside the push            |

   **Off, except where silence costs something.** Linking a chat is the
   person's own act, but it was an act about talking to the assistant, not
   about being told everything twice: push already carries the answers,
   reminders and operational notices. Two pairs start on. A question waits
   for exactly one person and blocks work until they answer, which is what a
   linked assistant is for. A host alert replaces a Telegram line the admins
   already had through Hermes; switching it off on the way is a decision
   nobody made. Nothing on Telegram collects (`DAILY_DIGEST` is mail's).

   `ADMIN_ONLY_NOTIFICATION_KINDS` keeps the admins' occasions out of
   everybody else's list, and a run's token cannot set a `TELEGRAM` pair at
   all (`channel_from_run`, as for the link itself): what reaches a person's
   messenger is theirs to decide, not a sentence on a page.

2. **A notice is a `channel_delivery` and names its subject.** It is the
   delivery of ADR-134 with four more kinds, keyed so it is written once:
   `notice_run` (the run's id), `notice_attention` (the item's id in
   `subjectId`), `notice` and `notice_admin` (their sentence in `text`).
   Before a row is written, `telegramNoticeRecipients` asks for a live link,
   an unlocked account and the pair switched on; nobody else costs a row.
   When it is sent, the link and the account are read again (ADR-134), and
   the subject too: a run must still be the person's and ended, an item still
   open, still addressed to them and in a workspace they are still a member
   of, an admin still an admin, a reminder younger than 30 minutes. Anything
   else is `DROPPED` with the reason.

3. **A notice is a title and a link, never a page.** The chat's name, the
   question's title, the alert's headline, and the address in the browser.
   An answer, a page or a question's context never travels as a notice;
   answering and approving stay in the browser (ADR-134). A reminder names
   the time and the place, because a reminder without them is no reminder,
   and it is off until the owner asks for it. An attention item for a whole
   workspace (`recipientId` null) is not announced, and one raised by a run
   that was asked over Telegram is not either: that run's answer already
   says a question waits.

4. **A reminder is one occasion on two transports.** The calendar sweeps
   hand a due reminder to `remindVia`, which asks the catalogue per channel:
   push to the owner's devices that list `CALENDAR`, and the owner's linked
   chat when `CALENDAR`/`TELEGRAM` is on. It is keyed by the reminder's tag
   and words, so a sweep that retries after a failed push writes no second
   message, while a moved appointment is announced again. ADR-109's "push to
   the owner's devices" becomes "to the owner, on the channels they chose".

5. **A host alert is a row the worker claims.** `packages/database/scripts/
host-alert.mjs` runs as the script's own user, reads `DATABASE_URL` inside
   its process and writes a `host_alert`; the bot token stays the worker's.
   `notify-operations` claims a row by setting `claimedAt` on the value it
   read and queues one `notice_admin` per admin who wants `HOST_ALERT`. The
   script waits up to 100 seconds: if the worker took it, it waits for the
   messages and exits 0 when one is out or on its way; if not, it claims the
   row itself (`claimedBy = 'fallback'`) and exits 3, and the caller sends
   through Hermes. One side claims, so an alert is never told twice and never
   by nobody. `deploy/ci-status.sh --alert` is the first caller;
   `CI_ALERT_VIA=hermes` is the way back. `backup-alert.sh` stays on Hermes
   for now, because a failed backup can mean a failing database, and the
   fallback would then be the only path anyway.

6. **An answer is Telegram HTML built from its Markdown.** `telegram-html.ts`
   writes bold, italic, strikethrough, inline code, code blocks with their
   language, safe links (`http`, `https`, `mailto`, `tg`) and block quotes;
   a page link, which an answer holds as a path without an origin, is linked
   at `APP_URL` (issue #443);
   headings become bold lines and list markers characters, and everything
   else is escaped text. A tag is only written together with its partner
   around a part rendered on its own, so the output is well nested by
   construction, and a delimiter without a partner stays a character. Long
   answers are cut by `splitTelegramHtml`, which counts what Telegram counts,
   prefers a blank line, then a line break, then a space, and closes every
   tag open at a cut and opens it again in the next part. A part Telegram
   refuses with "can't parse entities" is sent once more as its plain text
   (`telegram_parse`). The bot's own sentences stay plain text.

7. **"typing..." is a chain of beats, not a loop in the run.** While a run
   asked over Telegram is open, a `typing` job on `channel-inbound` sends
   `sendChatAction` and queues the next beat 4.5 seconds later. The first
   beat is queued when the message is posted. A beat claims the link
   (`typingRunId`, `typingAt`) before it sends, so of two chains one ends;
   the run's end, 30 minutes or a locked account stop it; a 429 delays the
   next beat by Telegram's `retry_after`. Chains live in Redis and survive a
   restart, and `notify-channel-attention` starts one again for an open run
   whose link has not been claimed for 20 seconds. A failed action is
   counted and otherwise ignored, and nothing about it runs inside the run.

8. **The two secrets come from Infisical.** `TELEGRAM_BOT_TOKEN` and
   `TELEGRAM_WEBHOOK_SECRET` live in the project `Exocortex`, environment
   `prod`, path `/`, and the nightly sync merges them into `.env` like the
   calendar and push keys. The sync names the keys it changed (names only),
   and `infisical-sync-reload.sh` restarts the unit that reads each one: the
   worker for the token, the API for the secret, after which it tells
   Telegram the new secret. A run that changed nothing restarts nothing.
   `TELEGRAM_BOT_USERNAME` is not a secret and stays in `.env`.

## Consequences

- A person who linked a chat hears about questions waiting for them there,
  and nothing else until they switch it on in Einstellungen →
  Benachrichtigungen, section "Über Telegram". `exo_notification_preferences`
  and `exo_notification_preference_set` reach the same rows.
- The CI watch speaks through the deployment's own bot. Hermes stays its
  fallback and the sender of the backup alert, the vulnerability scan, the
  maintenance alert and Alertmanager's Telegram receiver, which are outside
  this repository; switching those is a decision about Hermes, not about
  this code.
- Telegram's servers read every notice. That is why a notice is a title and
  a link, and why the pairs that would carry more (a reminder's place, an
  answer's chat name) are off until somebody asks.
- `host_alert` rows are kept 90 days with the other operational records
  (`prune-operations`).
- Phase C (voice, pictures and files, approving in Telegram, several
  threads, groups) extends this contract: an approval button would be a new,
  authorised, replay-protected step, not a notice with a button on it.

## Addendum (2026-12-18): host alerts are a client of a general route

Decision 5 built the host this deployment runs on into the product: a
`host_alert` table with three fixed sources (`ci_red`, `ci_green`,
`backup_failed`), an occasion `HOST_ALERT` in the catalogue, a part of the
`notify-operations` sweep and a script that wrote into the database from
outside the units. None of that is any use to somebody else who hosts
eXocortex: their CI and their backups are not this server's. What they can
use is the general thing underneath: a tool outside the deployment telling a
person something, with that person's permission. So that is what exists now,
and this host's alerts are one client of it.

1. **`POST /api/me/notify`, a message to oneself.** A title (120
   characters), a text (2,000), an optional link inside this installation and
   an optional push tag. The recipient is always the credential's own
   account; no field names a person, a device or a chat. It reaches what the
   person switched on for `AGENT`: every device that hears it and, new, the
   linked Telegram chat (`AGENT`/`TELEGRAM`, **on by default**: nothing sends
   it but a credential the person issued themselves or an agent acting for
   them, and somebody who points a script at their own chat wanted it there).
   The answer counts per channel (`channels.PUSH`, `channels.TELEGRAM`,
   `total`), so a script that hears zero knows nobody listens and can fall
   back. Receipts in `self_notice` (never the words) hold each credential to
   30 messages an hour and the person to 60 in all, under an advisory lock.
   The Telegram half is a `channel_delivery` of kind `notice_self` holding the
   words as JSON; the worker escapes them when it sends, so nothing a script
   writes is read as markup, and drops them once they are out, or after a day.

2. **A token scope `notify`.** It stands beside the four ranked scopes, not
   in their line: it satisfies the `notify` request class, which is exactly
   that one route, and nothing else, not even a read or a declared read.
   `write` and `admin` reach the route as well, as they reached
   `exo_push_send` before; `read` and `propose` do not. The MCP door refuses
   it like any token without `read`: it is REST only, because a script that
   wants to say one sentence does not speak MCP, and listing even one tool
   would tell the token what the deployment can do. A page-confined token may
   send too: the message reads and writes no page and reaches the token's own
   owner, who opens any link in it with their own rights (linking a chat stays
   refused to it, ADR-134).

3. **`exo_push_send` kept its name** and now calls the new route, so it
   reaches Telegram as well. Agents and their notes call it by that name, and
   a renamed tool is a missing one for every client that kept the old list.
   `POST /api/me/push/send` stays as the settings page's push test.

4. **Gone from the product:** the `host_alert` table, the occasion
   `HOST_ALERT` (the enum is rebuilt without it; its stored preferences go),
   the claim in `notify-operations`, `packages/database/scripts/host-alert.mjs`
   and its words in every language. The admins' operational notices
   (`EXTRACTION`, `SUBSCRIPTION_FALLBACK`, `MODEL_NOT_COVERED`,
   `MODEL_UNAVAILABLE`, `MEMORY_JOB`) stay: every installation has a PDF
   engine, models and a memory.

5. **This host's alerts are an external client.** `deploy/ci-status.sh
--alert` and, for the first time, `deploy/backup-alert.sh` send through
   `deploy/notify-lib.sh`: curl over loopback with a `notify`-only token of
   the person who should hear it (`EXOCORTEX_HOST_NOTIFY_TOKEN` in `.env`,
   managed in Infisical), handed to curl on stdin so it is never on a command
   line or in a journal. When eXocortex does not answer, refuses, or answers
   zero deliveries, the script sends through Hermes as before. That replaces
   the claim of decision 5 with a simpler promise: eXocortex is asked first
   and Hermes is the fallback, at the price that a message eXocortex accepted
   and then could not deliver (a worker down for a day) is not repeated over
   Hermes. A failed backup with a failing database fails the first path fast,
   which is why the backup alert could move now.

Consequences: an alert reaches its token owner rather than every admin, on
push as well as Telegram, and is switched off with "Nachrichten von Agenten".
Anybody hosting eXocortex connects their own tool in three steps: a token with
"Nur Nachrichten an mich", link a Telegram chat or register a device, and a
POST with a title and a text.

### Continued (2026-12-18): whether it arrived

Point 5 left a gap: a message the API took (`total` above zero) and the
worker then did not send (stopped for a day, Telegram refusing) fell back to
nobody and was dropped after a day. For a failed backup that is the wrong
risk, and an asynchronous feature owes its caller the whole loop anyway
(rule 12). So a message can now be asked about.

6. **`GET /api/me/notify/:id`, the answer's `id`.** The POST names the
   message; the GET answers per target, a device (`deviceId`) or the linked
   chat, with `pending`, `sent`, `failed` or `dropped`, the words of
   `channel_delivery.status`, and an error that is always a code
   (`push_gone`, `push_failed`, `push_retrying`, `device_gone`,
   `push_unconfigured`, `telegram_403`, `not_linked`, `stale`, ...), never a
   push service's or Telegram's sentence. The message as a whole is `sent` as
   soon as one target has it, `pending` while nothing has and something may,
   and `failed` when nothing did and nothing will (`no_channel` when nobody
   listened); `settled` says the answer will not change any more
   (`deriveSelfNoticeState` in the contracts, one rule for every reader).
   The targets live in `self_notice_target`, under the receipt and gone with
   it after a day: a push target per device, written pending by the API and
   answered by the worker after it sent (a device that stopped listening in
   between is `dropped`, one BullMQ will try again stays `pending`), and a
   Telegram target that points at its `channel_delivery`, whose own status is
   the answer, so the delivery code is untouched.

7. **Only its sender's account may ask.** The lookup is by account and id
   together, so a message of somebody else reads exactly like one that does
   not exist (`not_found`). The route is an ordinary read (`requestClassFor`
   says `read`, nothing is declared, it is a GET), so `read`, `propose` and a
   read-only run reach it, and it is the one read a `notify` token may make
   beside sending: `tokenMayRequest` in `@exocortex/auth` adds exactly
   `GET /api/me/notify/<one segment>` to that scope, without changing the
   route's class for anybody else. A script that may send may ask what
   became of what it sent, and still reads nothing else. `exo_push_send_status`
   is the same question for agents, on both surfaces.

8. **The host's alerts wait for it.** `deploy/notify-lib.sh` takes
   `EXOCORTEX_NOTIFY_WAIT`: it asks every five seconds and counts a message
   as delivered only once a target reports `sent`; every target failed, or
   nothing within the wait, falls back like a refusal. The backup alert waits
   90 seconds, then Hermes. That replaces the price named in point 5 with a
   smaller one: a message eXocortex delivers after the wait arrives twice,
   which for a failed backup is better than not at all. The CI watch waits 60
   seconds, because it speaks once per change and never repeats itself, so a
   swallowed red would stay unheard; a late double there is harmless.

## Addendum (2026-12-19): buttons under an approval

Decision 3 says answering and approving stay in the browser. Since ADR-137 an
approval's notice may carry one-time buttons, when the person switched them
on at the browser; the notice still names the title alone, and its buttons
are made when it is sent, like its words.
