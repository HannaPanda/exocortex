# Notifications

Which occasions this deployment tells somebody about, over which channels, and
where the answer to "do you want that" is kept.

The decision behind this file is ADR-052, and ADR-053 for the one pair that
collects. The two transports have their own documents: `docs/mail.md` for how
a mail is built and sent, and ADR-048 for how a device is subscribed and
encrypted to.

A linked Telegram chat (issue #211) is both a way into the chat (ADR-134) and,
since slice B, a channel in this sense (ADR-135): `TELEGRAM`, stored on the
account like mail, delivered by the `channel-delivery` job of ADR-134 as a
notice that names its subject and is built when it is sent.

## The two axes

An **occasion** is what happened: `SHARE`, `COMMENT`, `CALENDAR`, `AGENT`,
`FAILURE`, `AI_RUN`, `EXTRACTION`, `SUBSCRIPTION_FALLBACK`, `MODEL_NOT_COVERED`,
`MODEL_UNAVAILABLE`, `MEMORY_JOB`, `MEMBER_MESSAGE`, `INVITATION`, `ATTENTION`. A
**channel** is how it travels: `PUSH`, `EMAIL` or `TELEGRAM`. They are separate on purpose.
Before issue #105 they were not — push knew three kinds on a device, mail knew
six template names, and the same event was called different things on each
side.

`NOTIFICATION_CATALOG` in `packages/contracts/src/notifications.ts` is the one
table that says which pairs exist. It is not a cross product. A pair appears
there when something actually delivers it, because a switch that reaches no
sender is a promise the deployment does not keep.

What an occasion is called is not in that table. It is
`account.notifications.kinds` in the message catalogue, keyed by the kind: the
settings page reads it, and the API fills `label` and `description` of
`GET /api/me/notification-preferences` from the same entries in the
requester's language (ADR-062).

| Occasion                                                                                                            | Channel    | Modes                            | Default     | Preference lives |
| ------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------- | ----------- | ---------------- |
| `SHARE`                                                                                                             | `EMAIL`    | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the account      |
| `COMMENT`                                                                                                           | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `COMMENT`                                                                                                           | `EMAIL`    | `OFF`/`IMMEDIATE`/`DAILY_DIGEST` | `OFF`       | the account      |
| `CALENDAR`                                                                                                          | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `AGENT`                                                                                                             | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `FAILURE`                                                                                                           | `EMAIL`    | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the account      |
| `AI_RUN`                                                                                                            | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `EXTRACTION`                                                                                                        | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `SUBSCRIPTION_FALLBACK`                                                                                             | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `MODEL_NOT_COVERED`                                                                                                 | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `MODEL_UNAVAILABLE`                                                                                                 | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `MEMORY_JOB`                                                                                                        | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `MEMBER_MESSAGE`                                                                                                    | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `INVITATION`                                                                                                        | `PUSH`     | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the device       |
| `ATTENTION`                                                                                                         | `TELEGRAM` | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the account      |
| `AGENT`                                                                                                             | `TELEGRAM` | `OFF`/`IMMEDIATE`                | `IMMEDIATE` | the account      |
| `CALENDAR`, `AI_RUN`, `EXTRACTION`, `SUBSCRIPTION_FALLBACK`, `MODEL_NOT_COVERED`, `MODEL_UNAVAILABLE`, `MEMORY_JOB` | `TELEGRAM` | `OFF`/`IMMEDIATE`                | `OFF`       | the account      |

**Telegram** (issue #211, ADR-135) is off for everything except two
occasions. `ATTENTION` is a question or an approval waiting for exactly one
person (`recipientId` set), announced by the minute sweep
`notify-channel-attention` with its title and a link; a question for a whole
workspace is not, and neither is one raised by a run that was asked over
Telegram, whose answer already says so. `AGENT` is a message somebody's own
credential sends them on purpose (`POST /api/me/notify`, below); it starts on
because nothing sends it but a token the person issued or an agent acting for
them. The others repeat what push already says and stay off until asked for:
`AI_RUN` (the chat's name and a link, never the answer, and never for a run
asked over Telegram), `CALENDAR` (title, time and place of the appointment)
and the admins' operational notices through `notifyAdmins`. A notice is a
title and a link because Telegram's servers read it. Before anything is
queued `telegramNoticeRecipients` asks for a live link, an unlocked account
and the pair switched on; when it is sent, the link, the account and the
subject are read again. A run's token cannot change a `TELEGRAM` pair
(`channel_from_run`), and `ADMIN_ONLY_NOTIFICATION_KINDS` keeps the admins'
occasions out of everybody else's list.

**Approval buttons** (issue #211, ADR-137). An `ATTENTION` notice about an
open approval carries one inline button per option when the person switched
"Freigaben per Knopf in Telegram beantworten" on under Einstellungen →
Telegram (`channel_binding.approvalButtons`, off by default, browser only:
`PUT /api/me/channels/telegram/approval-buttons` refuses every token with
`channel_approval_buttons_browser_only`). Only approvals that offer one to six
options and need no words get buttons; an approval of a changeset never does,
because deciding a proposal needs its preview (ADR-119), and it keeps the
link. The buttons are made when the notice is sent (`approval-buttons.ts`):
each holds 32 random bytes, only the hash is stored in
`channel_approval_button` with the item, option, person, link and 24 hours,
and a retried send replaces them. A press arrives through the same webhook as
a message (`callback_query`, stored as a `callback` row with the hash), the
worker hands it to `POST /api/channels/telegram/approvals/:id` with a
`channel-approval` service token, and the API claims the button, checks the
link, sender, chat, lock, switch and expiry again and answers the item through
`AttentionService.resolve` as the person. The chat then sees the notice edited
to the answer, without buttons; every refusal is the same "Dieser Knopf ist
nicht mehr gültig." and its reason goes into `channel_event` only. The notice
still names the title alone; what exactly is approved stays in the browser.
`scripts/telegram-webhook.mjs set` asks Telegram for `callback_query` beside
`message`.

`SHARE` has no push row because a share is not a moment: the person it concerns
is usually not here when it happens, and may have no device registered at all.
`CALENDAR` has no mail row because a reminder that arrives whenever a mail
client next polls is a reminder for the wrong minute. It covers two senders:
a mirrored appointment, and a date in a database column a person asked to be
reminded of (issue #372). The second is the same occasion on purpose: to the
person it is the same nudge about a time, and a new occasion would have reached
no existing device, because a device's `kinds` are never widened by a
migration. The deployment-wide Telegram sender beside it was removed on 2026-12-10
(issue #385); since issue #211 the owner's own linked chat can hear it through
`CALENDAR`/`TELEGRAM`, off by default.

`COMMENT` is the only pair with both, and the only one that can collect. It is
also the only mail row that is `OFF` by default: push already reaches whoever
registered a device, so nothing is lost by silence, and a deployment that gains
a feature must not thereby start writing to people who never asked it to. A
share, by contrast, is on because a share nobody hears about is a share nobody
uses.

`FAILURE` is one of the owner's automations switching itself off, or the
first failed run of a scheduled one (issue #107, `docs/automations.md`). It is
on by default for the same reason a share is: a rule that stopped working says
so to nobody else, and the owner is the only person who can switch it back on.
It has no push row because what it reports is still true tomorrow. It is not
a channel for background faults in general: a failed queue job, an index that
could not be rebuilt or a lost worker belongs to the logs and the alerts,
because the person reading such a mail is not the person who could fix it.

`EXTRACTION` is the PDF text engine stopping, coming back, or giving up a
file after it waited 24 hours (issue #384, ADR-110). It goes to the
deployment's admins (`User.role = ADMIN`) and nobody else, so the device panel
offers the switch to admins only; the migration that added it gave it to the
admins' existing devices, because they asked for exactly this message. The
`retry-waiting-attachments` sweep sends it from one `extraction_outage` row
per outage: one message when a file has waited five minutes
(`OUTAGE_ANNOUNCE_AFTER_MS`), one when nothing waits any more and the engine
read something again, one per batch of files given up. It names counts, never
a file or a workspace, and opens `/admin`. A Telegram line through Hermes was
dropped on 2026-12-10, because the hardened worker cannot reach a sender under
`/home` (ADR-111); the deployment's own bot can carry it again since issue
#211, through `EXTRACTION`/`TELEGRAM`, off by default.

The operational notices (issue #385, ADR-111) take the same path and the same
rules: admins only, offered on admin devices only, given to the admins'
existing devices by their migration, kinds, counts, amounts and model slugs
only. `MODEL_NOT_COVERED` (a subscription refused a model its plan lacks,
once per model and day) and `MODEL_UNAVAILABLE` (no provider serves a model,
once until it answers again) come from the minute sweep `notify-operations`
and open `/admin/ki-modelle`; `SUBSCRIPTION_FALLBACK` (answers OpenRouter
served instead of the subscription, with their cost) and `MEMORY_JOB` (failed
memory jobs) come from the evening summary `send-operations-digest`, only when
there was any. Every notice, the PDF engine's included, is also an
`ops_notice` row, which the admin overview lists and `exo_ops_notices` reads,
both with the reasons the subscription refused for in the last 30 days;
`notifyAdmins` in `apps/worker/src/processors/maintenance-tasks/admin-notice.ts`
is the one sender.

`AI_RUN` is an AI chat answer the person asked for, ready, failed or ended on
a question after at least 20 seconds (`AI_RUN_NOTIFY_AFTER_MS`, issue #320).
The worker queues it after the run's terminal write
(`apps/worker/src/processors/ai-run/done-notification.ts`), only for a chat
run that is no work item's, no eval's and was not cancelled, and only when a
device of the requester lists the kind. It names the chat (or its page),
never the answer, and opens `/chats?fortsetzen=<conversationId>`. The
service worker shows nothing while a window of the app is visible on that
device, because somebody looking needs no nudge. The migration that added it
left every existing device's `kinds` alone: a phone registered before does
not start buzzing about chats until somebody switches it on. The open tab
announces the same run itself with the browser's Notification API
(`chatDoneNotification` on the account, `docs/ai-architecture.md`), under the
same tag, so the two replace each other rather than stacking.

`MEMBER_MESSAGE` is a short message another person sent on purpose (issue
#394, ADR-117): `POST /api/me/messages`, `exo_member_message_send`, the
palette's "Nachricht an ein Mitglied schicken" and the button beside a person
in the member list. Unlike `AI_RUN`, its migration gave it to every existing
device, because a message from somebody one works with is what a device is
registered for; each device switches it off like any other kind, and a
recipient without a listening device gets no job (`queued: false`). Who may
be written to is anybody sharing a non-memory workspace with the sender or
linked by a live page share in either direction (`GET
/api/me/messages/recipients`); anybody else is `not_found`, like an unknown
id. The title is always `"<sender> schreibt: <title>"` in the recipient's
language, a link survives only when the recipient may open the page
(`linkIncluded`), and receipts in `member_message` (no text) are counted over
a rolling hour: 10 per pair, 30 per sender, 30 per recipient
(`MEMBER_MESSAGE_LIMITS`), beyond which the answer is `rate_limited`. Sending
is MCP and browser only, the built-in AI may list recipients but not send
(`SURFACE_EXEMPT`).

`INVITATION` says that somebody invited this account into a workspace (issue
#442), with a link to `/wartet`, which names it; answering takes the link in the mail. Every existing device gained it. The mail with
the link is not an occasion of this table: it is the invitation itself and
always goes, because an inviter told `emailSent: false` would learn that the
address has an account. For the same reason the push is not awaited.

`AGENT` is a message to oneself (issues #30 and #211, ADR-048, ADR-135
addendum): `POST /api/me/notify` with a title (120 characters), a text (2,000;
a push carries the first 500), an optional link inside the installation and
an optional push tag. The recipient is the credential's own account and no
field names anybody else. It goes to every device listing `AGENT` and, while
`AGENT`/`TELEGRAM` is on (the default), to the linked chat as a
`channel_delivery` of kind `notice_self`, whose words the worker escapes when
it sends and drops after a day. The answer counts per channel
(`channels.PUSH`, `channels.TELEGRAM`, `total`): zero means nobody listens.
Receipts in `self_notice` (no text) allow 30 an hour per credential and 60
per person (`SELF_NOTICE_LIMITS`), beyond which the answer is `rate_limited`.
`exo_push_send` calls it, and so does any script holding a token with the
scope `notify`, which reaches this route and the status below and nothing
else. The settings page's test button still uses `POST /api/me/push/send`,
push only.

The answer also names the message (`id`), and `GET /api/me/notify/:id`
(`exo_push_send_status`) says whether it arrived: per target, a device
(`deviceId`) or the linked chat, `pending`, `sent`, `failed` or `dropped`
with an error code, and for the message as a whole `sent` once one target
has it, `pending` while something may still arrive, `failed` when nothing
did and nothing will (`no_channel`: nobody listened), plus `settled` once
nothing is pending (`deriveSelfNoticeState`). The targets are
`self_notice_target` rows: a device's is answered by the push worker after
it sent, the chat's is its `channel_delivery` and reads that row's status.
Only the sender's account may ask; anybody else, and a message older than a
day (gone with its receipt), gets `not_found`.

Connecting an outside tool, on any deployment:

1. Einstellungen → Verbindungen → new token with "Nur Nachrichten an mich"
   (scope `notify`).
2. Link a Telegram chat (Einstellungen → Telegram) or register a device, and
   leave "Nachrichten von Agenten" on.
3. `POST /api/me/notify` with `Authorization: Bearer <token>` and
   `{"title": "…", "body": "…"}`; fall back to something else when `total`
   is 0 or the call fails. Keep the token off command lines:
   `printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl --config - …`
   as `deploy/notify-lib.sh` does.
4. When it matters that it arrived, ask `GET /api/me/notify/<id>` with the
   same token every few seconds until `status` is `sent` (done) or `failed`
   (fall back), and fall back as well when it is still `pending` after a
   minute or two: the worker may be down.

This host's own CI watch and backup alert are such a tool
(`deploy/notify-lib.sh`, `deploy/README.md`); nothing in the product knows
about them.

**The mail an automation sends is not in this table, on purpose** (issue #104,
ADR-054). Everything here is an occasion somebody is _told_ about, where a
default has to be chosen for people who never decided. An `EMAIL_SELF` rule is
the decision: somebody wrote it, named the page and set the time. A switch that
silently stopped it would turn a rule reading "enabled" into one that does
nothing; switching it off is `enabled: false` on the rule, where it was
switched on.

## Where a preference is stored

`storedOn` on the catalogue entry decides, and there are exactly two answers.
`EMAIL` and `TELEGRAM` are both `account`: an address and a linked chat belong
to the person, not to a browser.

**`device`** is ADR-048 unchanged: the `kinds` column on `push_subscription`.
The phone in a pocket and the desktop at work are allowed to disagree, and one
per-person switch cannot say so. Nothing account-wide overrides it.

**`account`** is a row in `notification_preference`, keyed by user, occasion and
channel. An address belongs to a person rather than to a browser.

A check constraint refuses a `PUSH` row in that table outright. Without it
there would be two places to ask about push and the answer that disagreed would
win by accident; dropping it is what a second account-wide channel has to cost,
and that is the right price for the question to be asked.

**An absent row means the catalogue's default**, the same reading an absent
`workspace_setting` gets (ADR-023). Setting a preference back to its default
deletes the row rather than storing the same value, so a default that changes
later moves everybody who never decided — not only the people who never touched
the switch.

## Delivery modes

`OFF`, `IMMEDIATE`, `DAILY_DIGEST`.

The third was in the union before anything produced one: the routing layer had
to be able to answer "queue now, or collect for later" before anything
collected, and adding the mode afterwards would have meant migrating rows that
already said `IMMEDIATE` and guessing which of them meant it. Issue #106 added
the other half, and `COMMENT`/`EMAIL` is so far the only entry that offers it
(ADR-053, `docs/background-jobs.md` for the sweep).

A sender compares against `IMMEDIATE` rather than against `OFF`. A collecting
mode must never fall through to sending at once.

Only mail collects. A digest is a page of text somebody reads when they get
round to it; a push notification is a line on a lock screen at the moment
something happens, and a collected push would arrive as a nudge about something
that stopped being news yesterday. `notifications.test.ts` says so out loud.

Which knobs a digest has, and where: `notifications.digestHour`,
`notifications.digestTimeZone` and
`notifications.commentMailDebounceMinutes`, all deployment-wide (ADR-023).
One mail per person covers every workspace they are in, so the hour it goes
out cannot be a workspace's answer -- and the zone is stated rather than read
off the server, which runs in UTC.

## Asking

`packages/database/src/notification-preferences.ts` is the only place that
answers. It lives beside the schema rather than in a service because both
halves of the deployment ask it: the API while answering the settings page, the
worker while dispatching the outbox, which is where nearly every notification
is actually decided.

| Function                        | Answers                                              |
| ------------------------------- | ---------------------------------------------------- |
| `resolveNotificationMode`       | one person, one pair                                 |
| `filterImmediateRecipients`     | which of these people want it now, in one query      |
| `listNotificationPreferences`   | the settings page and `exo_notification_preferences` |
| `notificationPreferenceRefusal` | why a pair or a mode cannot be stored                |
| `setNotificationPreference`     | store it, or delete the row when it is the default   |

**Ask before enqueueing.** `OFF` has to mean that no job exists: a job that runs
and then throws the mail away is a retry queue full of mail nobody wanted.

**The resolver does not decide who a recipient is.** Whether somebody may still
read the page is a different question, asked by whoever already knows the page
— `comment-notifications.ts` and `share-notifications.ts` — and asked again at
send time. A preference stored yesterday must never be the reason a withdrawn
share is still announced.

## Adding an occasion or a channel

1. Add the value to `notificationKinds` (or `notificationChannels`) in
   `packages/contracts/src/notifications.ts` and to the matching enum in
   `packages/database/prisma/schema.prisma`, with a hand-written migration.
2. Add the catalogue entry — `modes`, `defaultMode`, `storedOn` — **in the same
   commit series as the code that sends it**. An entry without a sender is a
   switch that does nothing.
3. Ask the resolver in the producer, before the `enqueue` call, and compare
   against `IMMEDIATE`.
4. If the channel is mail, follow `docs/mail.md`'s four steps for the template
   itself. The preference decides whether to enqueue; the template decides what
   the mail says.
   If the mode is `DAILY_DIGEST`, there is a fifth thing to decide: what holds
   the occurrences between the event and the mail. ADR-053 answers it for
   comments with a row per owed occurrence, written where the recipient is
   already being decided, carrying a pointer and no text. Do not reconstruct a
   digest from jobs that have already been sent, and do not re-derive its
   recipients from a checkpoint -- that is the recipient logic in a second
   place, reading a world that has moved on.
5. Amend the feature entry `benachrichtigungen-einstellen` in
   `packages/features/src/features/platform.ts`, and this table.

A pair whose preference lives on a device needs no row and no route: the device
list already carries it.

## The surfaces

| Who                    | How                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| a person, account-wide | settings dialog `?einstellungen=notifications`, sections "Per E-Mail" and "Über Telegram" |
| a person, per device   | the same group, section "Auf deinen Geräten"                                              |
| an agent, account-wide | `exo_notification_preferences`, `exo_notification_preference_set`                         |
| an agent, per device   | `exo_push_devices`, `exo_push_device_update`                                              |
| a member, to another   | `exo_member_message_recipients`, `exo_member_message_send`, `/api/me/messages/*`          |
| anything, to oneself   | `exo_push_send`, `POST /api/me/notify` (a `notify` token is enough)                       |
| whether that arrived   | `exo_push_send_status`, `GET /api/me/notify/:id` (a `notify` token is enough)             |
| the API                | `GET`/`PUT /api/me/notification-preferences`, `GET`/`PATCH /api/me/push/devices/*`        |

The page keeps the two sections apart rather than drawing a matrix of occasion
by channel. A matrix would hide the difference between them and would offer
cells that nothing delivers.

Inside the mail section the control follows the pair: two modes are a switch,
three are a select. A switch with three states is a puzzle, and a select with
two entries is a detour around a yes. Both read `modes` from the response
rather than from a list in the browser, so a mode this deployment refuses is
never offered.
