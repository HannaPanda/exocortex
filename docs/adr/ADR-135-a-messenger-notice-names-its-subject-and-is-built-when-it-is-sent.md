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
