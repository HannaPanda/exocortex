# Telegram and voice

You can talk to the AI from Telegram as you do in the browser: the same chat, the
same rights, the same workspace.

## First steps

1. Open **Settings → Telegram** and request a code. It is valid for ten minutes.
2. Send the code to the bot from your private chat.
3. Write. The answer arrives in Telegram and stands in the browser too.
4. Choose under **Settings → Notifications** what else may reach you there.

## What it needs

The deployment needs a Telegram bot of its own. Without one, the settings group
says so. Voice messages need transcription switched on by the administration and
your own consent, because the recording goes to a provider.

## Telegram

<!-- features: telegram-chat telegram-neue-unterhaltung telegram-benachrichtigungen telegram-freigaben -->

<a id="telegram-chat"></a>

### Chat with the AI via Telegram

**Link your private Telegram chat to your account, then tell the eXocortex bot what to do, send it photos and files, and get the response in Telegram even when no browser is open. Every message is a regular conversation with the built-in AI.**

Under Settings → Telegram, generate a one-time code and send it to the bot in a private chat as /start CODE, most easily via “Open in Telegram”. The code is valid for ten minutes and only once; after that, your Telegram account is linked to your account. The bot does not accept groups or channels, and anyone who is not linked only receives instructions on how to link.

What you write ends up as a message in a conversation in the workspace of your choice and starts a regular run of the built-in AI, with exactly the same permissions and limits it has in the browser. The conversation appears in the browser under Chats and can be continued there. If you write while a run is still working, your message will be queued next; /status shows what is currently running, /cancel cancels, and /new starts a new conversation.

The reply arrives formatted: bold, italics, code, links, and lists just as Telegram displays them, with long answers split across multiple messages. If the AI paints an image, it arrives as a photo in the chat. While the run is working, Telegram shows “typing…” at the top. You answer follow-up questions in the browser; the bot sends you the link; approvals can also be given via button if you wish (see “Approvals via button in Telegram”). Telegram is a third-party service; messages and files pass through there in plain text.

The bot treats photos and files (images, PDF, Office, text, Markdown, CSV, JSON) just like attachments in the browser chat: they attach to your message in the conversation, the caption is your question, and the same limits apply. Multiple photos at once become one message. Files up to 20 MB can be sent via Telegram; attach larger ones in the browser. The bot transcribes voice messages into text as soon as you have given consent (see “Voice messages”). It does not accept forwarded messages, videos, or stickers.

“Disconnect” unlinks the chat immediately: the bot stops accepting anything from the chat and will no longer send anything there. Agents read the link status with `exo_telegram_status`; generating codes, selecting a workspace, and disconnecting are available via MCP using `exo_telegram_pairing_code`, `exo_telegram_workspace_set`, and `exo_telegram_unlink`, but never via the built-in AI.

- **Where:** Settings, Telegram. That is where you generate the code, choose the workspace, and disconnect the link.
- **For agents:** `exo_telegram_status`, `exo_telegram_pairing_code`, `exo_telegram_workspace_set`, `exo_telegram_unlink`

<a id="telegram-neue-unterhaltung"></a>

### Telegram starts a new conversation after an idle pause

**If you don’t write to the bot for a while, your next message automatically starts a new conversation—by default after two hours. That way, the morning’s topic doesn’t clutter the evening’s history, and the reply includes a short note letting you know a new conversation has begun.**

You can configure the idle pause under Settings, Telegram: from 30 minutes up to a day, or “Never”. With “Never”, everything stays in one conversation until you send /new. As before, /new immediately starts a new one at any time.

Time is counted from the conversation’s last message, whether it was yours or the reply. If you continue the same conversation in the browser, that doesn’t count as an idle pause. The previous conversation is preserved and listed under Chats in the browser.

A new conversation is shorter and therefore cheaper, and what the AI previously read from third-party text no longer blocks a new topic. Agents configure the pause via MCP using `exo_telegram_pause_set` and read it with `exo_telegram_status`; the built-in AI cannot change it.

- **Where:** Settings, Telegram, below the workspace selection.
- **For agents:** `exo_telegram_pause_set`

<a id="telegram-benachrichtigungen"></a>

### Notifications in your Telegram chat

**If your Telegram chat is linked, the bot will notify you there when a question or approval is waiting on you, or when an agent or one of your scripts intentionally messages you. Optionally also when an AI chat response is ready or an event is coming up. Each notification only mentions a title and a link to the browser.**

Under Settings → Notifications, there is a dedicated “Via Telegram” section. Enabled by default are questions and approvals, because work waiting on you is waiting specifically on you, and messages from agents, because those are only sent by whoever you personally gave a token to. You can turn on AI chat replies and calendar events yourself; they already reach you on your devices anyway.

A notification is brief: a title, such as the name of the chat or the follow-up question, and the link to it. It never contains the text of a page or a reply, because Telegram’s servers can read along. For an event, the time and location are included, otherwise the reminder would not be useful. Answering and approving still happen in the browser.

Before the bot sends anything, it checks once more: is your chat still linked, is your account not suspended, is the follow-up question still open, and are you still allowed to see it? If not, it sends nothing. A question originating from a run that you started yourself via Telegram is already included in its reply and will not be sent twice.

Admins can additionally receive operational notices in Telegram that would otherwise arrive as push notifications. Agents read and set these toggles using `exo_notification_preferences` and `exo_notification_preference_set`; flipping a Telegram toggle can only be done by the person themselves, never by a run of the built-in AI.

- **Where:** Settings, Notifications, “Via Telegram” section. Linking is done under Settings, Telegram.

<a id="telegram-freigaben"></a>

### Approvals via button in Telegram

**If an approval is waiting for you, the notification in Telegram can include buttons with the answers, such as “Approve” and “Reject”. A tap answers the approval exactly as the same click would in the browser, and nothing more. Off by default; you turn it on yourself in the browser.**

To turn it on: Settings, Telegram, toggle “Answer approvals via button in Telegram”. The toggle is only available in the browser; no token, no agent, and no built-in AI can flip it. If you disconnect Telegram and reconnect it, it is off again.

Buttons are only available for approvals with fixed answers that do not require an explanation in words. A button is valid for one day and only once; an old, already used, or foreign button only says “no longer valid”. If an affected page has changed since the question was asked, nothing is approved, just like in the browser. After that, the buttons disappear, and the notification displays your answer.

Proposals with changes to pages do not get a button: you continue to decide on them in the browser because you need the preview for that. The notification only gives the title of the approval; you read what exactly is being approved via the link in the browser. An AI run can still never grant an approval itself, not even via Telegram.

- **Where:** Settings, Telegram, beneath the workspace selection.

<!-- /features -->

## Speaking

<!-- features: sprachnachrichten -->

<a id="sprachnachrichten"></a>

### Voice messages: speak instead of typing

**Speak your question instead of typing it: in chat with the microphone button or an audio file (select, paste, or drag into the chat window), in Telegram as a voice message. In the browser, the text appears in your input field for you to read and edit; in Telegram, it is sent directly as your message. The audio is deleted afterwards.**

Everything is off by default. An admin enables voice messages for the deployment, and workspace owners decide whether its AI access pays for it. Anyone who has their own AI access can also speak in workspaces without this approval, and then pays for it themselves.

Before your first voice message, you give consent once in the browser—the first time you click the microphone or in Settings. The consent names the provider and model and specifies whether the provider is allowed to store anything (by default: no). If any of these changes, eXocortex asks again. Neither a token, an agent, nor the built-in AI can give consent on your behalf.

A recording can be up to ten minutes long and 20 MB in size. While it is running, you see the time; “Done” sends it for transcription, “Discard” or Escape cancels it. In Telegram, without consent, the bot only replies with one sentence and the link to give consent, without downloading the voice message in the first place; with consent, it briefly shows what it understood and passes the text on to the AI. It does not accept forwarded voice messages.

eXocortex does not keep the audio: it is deleted after transcription, even if something goes wrong, within a few minutes at the latest. Every voice message counts as its own run in the usage report, showing duration and cost. Using `exo_transcription_status` and `exo_transcription_get`, agents can see whether voice messages work and how recent ones turned out, but never what was said.

- **Where:** Settings, AI chat, Voice messages section. That is where you can see where the audio goes, give consent, and revoke it. It is enabled under Administration (for the deployment) and in the workspace settings.
- **For agents:** `exo_transcription_status`, `exo_transcription_get`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
