# ADR-134: A messenger is a way into the ordinary chat

Status: accepted
Date: 2026-12-18
Issue: #211 (slice A of three)
Builds on ADR-014, ADR-030, ADR-048, ADR-064, ADR-070, ADR-103, ADR-108,
ADR-121.

## Context

eXocortex should be reachable without an open browser, first through
Telegram, as the first step of replacing Hermes (#42). The obvious shortcut
is a Telegram bot with its own little agent loop. That would be a second
agent beside the built-in AI, with its own memory, its own permission checks
and its own way of being wrong, and every policy this repository has written
down (foreign text, write modes, granted subtrees, a chat's run belonging to
the person who asked) would have to be built a second time and kept in step.

A messenger is also an outside party: its user ids and chat ids are not
accounts, its display names are whatever somebody typed, and its webhook is a
public address anybody can post to.

## Decision

1. **A channel is a way into the chat, not an agent.** A message that
   arrives on a channel becomes a message in one of the person's own
   `ai_conversation`s and starts an ordinary `AiRun`, posted by the worker
   through `POST /api/ai/conversations/:id/messages` as the person, with a
   service token (ADR-014). Write modes, the foreign-text lock, granted
   subtrees and the requester-only run (ADR-030, ADR-070, ADR-108, ADR-121)
   apply because it is the same route the browser calls; nothing about the
   channel can widen them. The conversation is an ordinary one: it is listed
   under Chats and can be continued in the browser. The contract is generic
   (`ChannelKind`, `channel_*` tables, `channel-inbound` and
   `channel-delivery` queues); Telegram is its first adapter.

2. **Identity is the channel's user id, confirmed once by a code.** A
   signed-in person makes a one-time pairing code (8 characters of
   Crockford's base 32, ten minutes, one per person at a time, ten per hour;
   only its SHA-256 is stored) and sends it to the bot in a private chat
   (`/start CODE`). Redeeming deletes the code row inside the transaction
   that writes the link, so a code links once. The link stores Telegram's
   `from.id` and `chat.id`, never a display name. One link per person and
   channel, one person per Telegram account; linking again replaces the old
   chat. Five wrong codes from one sender in an hour stop the pairing for that
   sender. Groups, channels and any chat that is not the sender's own private
   chat get no answer at all. A sender without a link is told how linking
   works, at most once an hour, in a sentence that is the same for everybody
   and names no account or workspace.

3. **The webhook only stores.** `POST /api/channels/telegram/webhook` is
   public and recognises Telegram by `X-Telegram-Bot-Api-Secret-Token`,
   compared in constant time (both sides hashed first). A body is capped at
   64 KiB before it is read (`http-app.ts`), the route is throttled per
   address, and a chat over 20 messages a minute has the rest stored unread.
   The update is written to `channel_inbound_update` under a unique
   `(channel, updateId)`, so a redelivered update changes nothing, then
   queued, and the call answers 200 at once. Without
   `TELEGRAM_WEBHOOK_SECRET` the route answers 404.

4. **The webhook secret is its own value, not derived from the token.** The
   API reads only the secret; the bot token is the worker's alone, because
   only the worker sends (the reasoning of ADR-048). A secret derived from
   the token would make the API hold the token after all, and would tie the
   two rotations together. `scripts/telegram-webhook.mjs set` hands the
   secret to Telegram.

5. **One conversation per link takes one thing at a time.** A link points at
   its current conversation; `/new` forgets it, and a different workspace
   starts a new one. A message that arrives while a run of that
   conversation is open is stored as `WAITING`, the person is told once, and
   everything that waited is posted as one message when the run ends (the
   run's end queues a `drain`; `sweep-channels` is the net). A message is
   marked `PROCESSING` before it is handed to the API, so a worker that
   stops inside the call leaves a row the sweep can settle from the
   conversation (a run started after it means it arrived) instead of posting
   it twice. Both queues run at concurrency one.

   Addendum (issue #426): a conversation also ends by itself after a pause
   the person chooses on their link (`channel_binding.newConversationAfterMinutes`,
   two hours by default, `0` never, at most a week by a check constraint).
   The pause is measured from the conversation's `lastMessageAt`, or the
   end of its newest run when that came later (a run that fails or is
   cancelled leaves no message), so a conversation carried on in the browser
   or a retry after a failed run has had none, to when the earliest
   message to post was received, so a worker that was down does not make a
   pause out of its own delay; reaching the limit exactly counts as past it.
   A run that is still open holds the message as before instead. The
   messages that start a conversation this way carry the pause
   (`channel_inbound_update.startedAfterPauseMinutes`), and the run's answer
   reads it when it is sent and says so in one line above the answer. The
   setting is changed like the workspace: `PATCH /api/me/channels/telegram`
   with only the fields named, in the browser or with the person's own token
   (`exo_telegram_pause_set`, MCP only), refused from a
   run's token (`channel_from_run`), recorded as `new_conversation_after`.

6. **The workspace is the person's, never the message's.** New
   conversations go to the workspace chosen in the settings while the person
   is still a member of it, otherwise to the first of their own list, never
   a memory workspace. Nothing a message says names a workspace.

7. **Only the person's own words go in.** A forwarded message is foreign
   text (ADR-030) and is refused with a short sentence, its words never
   stored; a quote or the message a reply refers to is never read; a photo,
   a voice note or a file is refused politely (later slices). So no foreign
   text reaches the prompt through the channel in this slice, and the run
   starts as it would in the browser.

8. **A delivery names a person, and the chat is read when it is sent.**
   `channel_delivery` holds an idempotency key (`run-<runId>`,
   `update-<rowId>-reply`), and a check constraint makes it name either an
   account or, only for the neutral answer to a sender without a link, the
   chat that just wrote. A delivery to a person reads the chat from their
   link at send time, so unlinking or a locked account stops everything
   still on its way (`DROPPED`). A run's answer is read from the run at send
   time and only if the run is the person's own; no workspace text waits in
   Redis or in the delivery row. Plain text, no `parse_mode`: nothing can be
   read as markup, so nothing needs escaping. Long answers become at most
   eight numbered parts of under 4096 characters, and the rest is a link.
   Retries are the row's: Telegram's `retry_after` after a 429, a doubling
   backoff for 5xx and network errors, six attempts, and a continuation from
   the first part not yet sent. A refusal (403, 400) is final.

9. **Questions and approvals stay in the browser.** A failed run and an open
   question or approval of the run (ADR-103, ADR-119) are a short sentence
   with a link to the conversation. Nothing is approved over Telegram, and
   there is no agent tool that writes to a chat: the channel answers only
   the chat that wrote.

10. **The link is the person's.** `GET`, `PATCH`, `DELETE
/api/me/channels/telegram` and `POST .../pairing-code` answer about the
    caller alone and never with a Telegram id. Making a code, choosing the
    workspace and unlinking are refused from a run's service token
    (`channel_from_run`) and kept off the built-in AI's surface
    (`SURFACE_EXEMPT`); a person does them in the browser or with their own
    token over MCP. A credential confined to pages or one workspace
    (ADR-044, ADR-071) reaches none of the four routes (`channel_confined`),
    because a link starts runs with the whole account's authority. Locking an
    account (`lockAccountCredentials`) deletes its links like its tokens and
    records that as `unlinked` with `account_locked`.

11. **The audit trail is ids and counts.** `channel_event` records a code
    issued, a link made or removed (and by whom: the person or the account
    lock), a sender refused and a code refused; refusals of one sender in an
    hour are one row with a count. It is per account rather than in
    `audit_log`, which needs a workspace, and a refused sender has none.

12. **The token never reaches a log.** The Bot API carries the token in its
    path, so the Telegram client never puts a URL into an error or a return
    value, and the logger scrubs any value shaped like a bot token from a
    message, an error message, a stack and its cause
    (`scrubSecretValues`), beside the key `botToken` in the redaction list.

## Consequences

- Telegram's servers see what the person writes and every answer, in plain
  text. That is said in the settings and the help; a person who does not
  want that does not link a chat. A "notice and link only" mode belongs to
  the notification preferences of slice B.
- Answers are plain text, so the model's Markdown arrives as its characters.
  Converting it into Telegram's HTML subset is a later, separate step that
  then owns escaping.
- `sweep-channels` runs every two minutes: it queues stored messages whose
  job was lost, settles interrupted posts, drains waiting messages, answers
  runs that ended without their channel hearing it, retries or expires
  stale deliveries, and deletes processed rows after 30 days, expired codes,
  and channel events after 400 days.
- Slice B adds notification kinds and preferences for the channel (#105),
  calendar reminders, backup and automation alerts and the Hermes cutover;
  phase C adds voice, pictures and files, safe checkpoint buttons, several
  threads and perhaps groups. Each extends this contract rather than
  replacing it.

## Addendum 2026-12-18: slice B

ADR-135 makes the linked chat a `NotificationChannel` of the catalogue
(ADR-052) and changes two sentences above. A run's answer is no longer plain
text: it travels as Telegram HTML built from its Markdown, and a part
Telegram cannot read goes again as plain text; the bot's own sentences stay
plain. And a run asked over Telegram shows "typing..." in the chat while it
works. The two secrets now come from Infisical.

## Addendum 2026-12-18: decision 9 holds on the route, not only in the channel (issue #211)

"Nothing is approved over Telegram" was true of the channel itself, which
offers no button and posts a notice with a link. It was not true of a run
the channel starts: that run had `exo_attention_resolve`, so a typed "yes"
could become an approval given in the person's name. Since this addendum an
approval of any kind is answered by a person only, on every path (ADR-068,
addendum of the same day): a run of the built-in AI and an agent get
`attention_human_only` before anything changes, and a typed message lets go
of a chat's approval instead of settling it. The Telegram notice for an
open approval stays a title and a link into the browser
(`isApprovalAttention` names it as an approval). The security lab plays it
(`security-lab/suite/telegram.spec.ts`). Approving from Telegram itself
stays phase C, as its own authorised and replay-protected step.

## Addendum 2026-12-18: photos and documents (phase C, issue #211)

Decision 7 said a photo or a file is refused "for a later slice". This is
that slice, and it adds nothing beside the browser's own path:

1. **A file is a chat attachment, uploaded as the person.** A `photo` (the
   largest rendition the Bot API still hands over) or a `document` in the
   linked private chat is fetched by the worker and uploaded through
   `POST /api/ai/conversations/:id/attachments`, the route the composer
   calls, with the person's service token; the message that carries it
   names it in `attachmentIds`, and the caption is the message's text. So
   everything ADR-095, ADR-096 and ADR-097 decided holds unchanged: an
   `Attachment` of the conversation, uploaded by the person, bound to their
   message and deleted with the chat; the deployment's upload limit
   (`attachments.maxUploadBytes`), the workspace's storage limit,
   `ai.visionMaxImagesPerRun` per message, the chat's document types and
   the 24 000 characters a message carries; the description, the screening
   (only a clean own file keeps writing open) and the pixels for a model
   that sees. The picture goes to exactly the models a browser picture goes
   to, on the connection ADR-129 resolves for the run, because it is the
   same run. A file is not marked `fetchedFromUrl`: the person sent it, the
   server fetched nothing for them.
2. **The type is read from the bytes.** The worker uploads as
   `application/octet-stream`; the upload sniffs the magic bytes, and a text
   file is judged by the name the person gave it, as for a file the browser
   could not type. What Telegram says the type is, is never read.
3. **Fetching stays in the worker and keeps the token.** `getFile`, then
   the file from `/file/bot<token>/<path>`, under one deadline of 60 s and
   streamed with a cap of 20 MB (`TELEGRAM_FILE_MAX_BYTES`, what the Bot API
   hands a bot at all). A file Telegram already names as larger is refused
   before anything is fetched, with a sentence pointing at the browser. The
   path `getFile` answers must be relative and plain (`isSafeTelegramFilePath`),
   so a self-hosted server in `--local` mode, which answers with a path on
   its own disk, is not read. The client returns kinds (`too_large`,
   `retry`, `refused` and a code), never an address, and the logger's value
   scrubbing covers the file route like the method route (tested).
4. **An album is one message.** Telegram posts each photo of an album
   (`media_group_id`) as its own update. A photo of an album waits
   (`WAITING`, `album`) until no photo of it is still unprocessed and
   `CHANNEL_ALBUM_GATHER_MS` (1.5 s) passed since the newest arrived; a
   delayed `drain` posts them together, and a text that arrives meanwhile
   joins them. One run answers the album.
5. **A file uploaded for a try that did not finish is used again.** The
   row remembers its attachment (`attachmentId`), and a later post reuses
   it while it is still unsent in that conversation, so a worker that stops
   between upload and post leaves no second copy; one that is never sent is
   collected by the daily sweep like any unsent chat file.
6. **What is still refused.** A forward stays refused unread whatever it
   carries (decision 7); a voice note, an audio file and a round video
   (`voice`, `audio`, `video_note`) get a sentence that voice is coming; a
   video, an animation, a sticker and the rest are refused. A file that
   cannot go (too large, a type the chat does not read, the storage full,
   more than a message carries, Telegram not handing it over) is named in a
   sentence after the message is posted; a caption whose file did not come
   is not posted alone.
7. **A drawn picture goes back as a photo.** A run asked over the channel
   that draws a picture into its chat (ADR-106) sends it after its words, as
   part of the same idempotent delivery: the pictures are listed when the
   answer is built (marked with that run, in its conversation, uploaded as
   the person, at most four), and each is read again from the storage when
   its turn comes. A JPEG or PNG goes as a photo, anything else as a file; a
   picture Telegram refuses is left to the browser and the rest goes on. The
   chat is the person's link at send time, as for every delivery; no tool
   names a chat.

The security lab plays all of it against the stand-in, which now serves
`getFile` and the file route and records `sendPhoto` and `sendDocument`.

## Addendum (2026-12-19): voice messages

Point 6 above is superseded for voice: a voice note, an audio file and the
sound of a round video (`voice`, `audio`, `video_note`) are now heard, under
ADR-136. Before anything is fetched the worker asks the same gate the
browser does (the deployment allows voice messages, the person's consent
covers the provider, model and retention in force, a connection may pay in
the link's workspace) and Telegram's declared size and length against the
limits; any refusal is one sentence, with a link to the consent in the
browser where that is what is missing, and the file is never downloaded.
Otherwise the file is fetched, transcribed once in memory and dropped; it is
never stored. The bot repeats what it heard ("Verstanden: …", cut at about
400 characters) and the words, behind the person's caption if there was one,
become the row's text: from there the message waits, joins and is posted
exactly like typed text, as the person's own words without a foreign-text
fence. A forwarded voice message stays a forward, refused unread.

## Addendum (2026-12-19): approving by button

Decision 9 and the addendum "decision 9 holds on the route" are narrowed,
not reversed, by ADR-137: a person who switched it on at the browser may
answer an approval with a one-time button under its notice. The press is the
person's own click, redeemed through the browser's service; a run started
over the channel still cannot give an approval, and a proposal is still
decided in the browser.
