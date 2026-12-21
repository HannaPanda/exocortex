# ADR-137: An approval button is a one-time press, not a right

Status: accepted
Date: 2026-12-19
Issue: #211 (phase C, approving from Telegram)
Builds on ADR-067, ADR-068 (and its addendum of 2026-12-18), ADR-119,
ADR-134, ADR-135, ADR-136. Johanna's decision of 2026-12-18 (variant b).

## Context

Since ADR-135 a linked Telegram chat hears that an approval waits, as a title
and a link into the browser. Phase C of #211 asked for approving there
directly, "as its own authorised, replay-protected step, never an implied
consent". The addendum to ADR-068 of 2026-12-18 had just closed the opposite
door: an approval is answered by a person only, and a run of the built-in AI
or an agent gets `attention_human_only` on every path, a typed "ja" in a
chat included. Johanna decided that a press on a button in Telegram is a
person's click (variant b), on one condition: it may never do more than the
same click in the browser.

A button in a messenger is an awkward carrier for that. What a button holds
(`callback_data`, at most 64 bytes) comes back verbatim from Telegram's
servers whenever it is pressed, possibly much later, possibly more than once,
and the webhook is a public address anybody can post to. A button that said
"approve item X with option Y" would be a right in a string.

## Decision

1. **The button holds a random value, not a right.** A notice about an
   approval carries one button per option. Each button's data is `a1:` and 32
   random bytes in base64url (45 characters); nothing in it names the item,
   the option or the person. Only the value's SHA-256 is stored, in
   `channel_approval_button`, bound to the attention item, the option, the
   person, their link (`channel_binding`, cascading) and an expiry of 24 hours.
   The webhook stores a press (`kind` `callback`) with Telegram's id for it
   and the hash of the value, never the value, under the same secret check,
   `update_id` deduplication, rate limit and queue as a message (ADR-134).
   Telegram is asked for `callback_query` updates beside `message`.

2. **A press is claimed before anything is asked, and answers once.** The
   worker hands the stored press to the API, which deletes the button row by
   its hash; of two presses of the same value exactly one deletes a row. Only
   then are the facts read again, all of them from the database: the button
   is not expired; it belongs to the account of the link the press came from;
   the link still exists, its Telegram account is the sender and its chat is
   the private chat the press came from; the account is not locked; the
   person's switch is on. A button that fails any of this is gone all the same
   and never answers again. A replayed press (a new `update_id` with the same
   value) finds nothing.

3. **The answer is the browser's.** The item is answered by
   `AttentionService.resolve`, the call the card in the browser makes, with the
   person as a `human` actor and the button's option: membership, recipient,
   the open status, the option, the changeset refusal (ADR-119) and the
   binding to page revisions (ADR-068) are its checks, unchanged. An approval
   whose pages moved is settled obsolete with `subject_changed` and approves
   nothing; the chat is told so. The carry-on of a paused run (ADR-068,
   ADR-103) follows as after any answer.

4. **Only the worker reaches the route, and only that route.**
   `POST /api/channels/telegram/approvals/:updateRowId` is `@Public()` so that
   `SessionGuard` steps aside, and checks a service token of the new purpose
   `channel-approval` itself. `SessionGuard` never accepts that purpose, so the
   token opens no other route; the route accepts no other token, so neither a
   session, an `exo_` token, an agent nor a run's `ai-tools` token reaches it.
   The request names a stored press and nothing else. A run that wants to give
   the approval has `exo_attention_resolve` and gets `attention_human_only`,
   as before. Since issue #425 an approval takes the person's own presence,
   and `ChannelApprovalsService` says which: it calls `resolve` with the path
   `approval_button`, the only caller that may, after the checks above. A
   bearer token, the person's own included, is refused.

5. **Every refusal sounds the same.** The chat hears "Dieser Knopf ist nicht
   mehr gültig." for an unknown, used, expired or foreign button, a link that
   is gone, another sender, a locked account, a switch that is off, an item
   that is settled or not the person's to answer, and the buttons are taken
   off that message. The reason is recorded in `channel_event`
   (`approval_refused`, counted per sender and hour like other refusals),
   never shown. A press that answered becomes `approval_answered`; the
   message is edited to say what was chosen, without buttons, and the press
   is acknowledged (`answerCallbackQuery`). A press from a sender without a
   link or with a locked account never reaches the API, and gets no
   sentence about linking.

6. **Off by default, switched in the browser only.** `channel_binding.
approvalButtons` is false until the person switches it on under
   Einstellungen → Telegram; a new link starts without it. The route
   `PUT /api/me/channels/telegram/approval-buttons` refuses every bearer token
   with `channel_approval_buttons_browser_only`, the reasoning of the voice
   consent (ADR-136): a button that answers approvals in the person's name is
   a door no credential opens on their behalf. Switching it off deletes every
   button already sent. Reading it is `link.approvalButtons` on
   `GET /api/me/channels/telegram` and in `exo_telegram_status` on both
   surfaces; the route is in `EXEMPT` of the catalogue gate with that reason.

7. **Buttons only where a button can answer, never for a proposal.** A notice
   gets buttons when the item is an open approval (`isApprovalAttention`),
   offers one to six options and takes an answer without words
   (`channelApprovalButtonOptions`). An approval that needs a note keeps its
   link, because a button carries no words. An approval of a changeset never
   gets buttons: deciding it is deciding the proposal (ADR-119), which needs its
   preview, the diff of every change, and that is the browser's. A question
   that is not an approval gets no buttons either; this slice is about
   approvals.

8. **The notice still names only the title.** With buttons the notice says
   that one can answer below and that what exactly is approved stands in the
   browser; the item's `action`, context and pages are not sent to Telegram
   (ADR-135, decision 3). Labels are the asker's, or the reader's own words for
   a catalogued option (`Freigeben`, `Ablehnen`).

## Consequences

- A notice that is sent again after a failed try replaces its buttons
  (`deliveryId`), so an attempt that never arrived leaves no live button.
  `sweep-channels` deletes buttons that expired or whose item was settled
  elsewhere.
- Telegram only sends presses once `scripts/telegram-webhook.mjs set` asked
  for `callback_query`; the nightly secret sync calls it after a rotation,
  and a deploy that brings this ADR calls it once by hand.
- The security lab plays the whole path against the Bot API stand-in, which
  now records `reply_markup`, `answerCallbackQuery`, `editMessageText` and
  `editMessageReplyMarkup`: a replayed press, a foreign sender, an expired
  button, a settled item, an unlinked chat, a locked account, the switch off,
  a button for another person's item, and a run that tries the same answer
  through its tool and gets `attention_human_only`.
- Several conversations from one chat (`/new`) and groups stay as ADR-134
  left them: the bot speaks only with linked people in their private chat.

## Addendum (2026-12-21, issue #438): the app is a second way, not a wider button

The Android app may now decide approvals, proposals and questions (ADR-140).
It does not widen what a button does: buttons stay on approvals without
words, never on a proposal, and a press is still claimed, checked and
answered here as before. The app's way rests on a different proof, a
signature of a hardware key after an unlock, switched on per device in the
browser like the buttons are switched on per link. `approval_button` and
`app_signature` are separate answer paths, each named by its one caller.
