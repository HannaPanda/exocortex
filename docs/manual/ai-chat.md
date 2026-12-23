# The AI chat

The AI sits beside your pages. It answers from them, looks things up with its
tools and changes pages when you ask it to. It may do what you may do, nothing
more.

![The AI side panel next to an open page, answering a question about open milestones with a table read from a task database.](../images/readme/ai-panel.webp)

## First steps

1. Open the context panel with `Ctrl + .` and choose the AI tab, or open
   **Chats** in the navigation.
2. Ask about the open page: "What is still open here?" The AI knows which page
   is in front of you and reads it when it needs to.
3. Ask it to change something: "Add a section with the next steps." Below the
   answer you see which pages it touched, and you can take each change back.
4. Select a passage and hand it to the chat when you mean exactly that one.
5. Something important in the answer? Insert it into the page with one click.

## What it needs

- A model. The administration sets up models and the key they run on. With a
  key of your own you use your own account ([AI providers](ai-providers-and-limits.md)).
- Tools (`ai.toolsEnabled`, on by default) and the right to write with them
  (`ai.mutatingToolsEnabled`, on by default).
- Web research, drawing pictures, running code, voice and reading aloud are off
  until the administration switches them on.

## Good to know

Your chats are yours: other members do not see them. What the AI writes on a
page is there for everybody who may read the page.

## Asking and reading

<!-- features: ki-chat chat-ohne-seite chat-je-tab chat-mitlesen chat-am-antwortanfang gedankengang chat-fertig-melden vorlesen -->

<a id="ki-chat"></a>

### Talk with a model about your pages

**The chat runs alongside the page and knows the title and path of the open page. Which model responds is set in model administration; without a configured provider, a local dummy model responds so nothing depends on it.**

The chat is its own page and at the same time an area next to the editor. It knows which page you are currently on, including its title and path; it only receives the text of the page if this is explicitly turned on or if you pass a selected passage. Without a page, you start a chat in the input field on the workspace home page.

Which model responds is configured in model administration and can be overridden per workspace. A system prompt for the entire installation defines how responses are given; permanent content guidelines are better written as rule pages, since anyone can read and edit those.

If no provider is configured, a built-in mock model responds with recognizably made-up text. This is intentional: no feature of this installation should depend on a third-party service being reachable, and tests run through without keys.

- **Where:** The "Chats" page in navigation.
- **Settings:** `ai.enabled`, `ai.defaultModelSlug`, `ai.systemPrompt`

<a id="chat-ohne-seite"></a>

### Ask the AI without opening a page

**On the home page of each workspace, there is an input field above “Continue”. What you type there starts a new chat with no page context, and the chat takes up the entire screen. Next to a page, you can collapse either the page or the chat with a button.**

Type your question into the field on the home page and press Enter. A new chat is created that does not belong to any page, and it opens in full screen, on mobile just like on the computer. Commands like /help work there as well.

At the top of the AI pane, next to “New chat”, there is a button with two arrows. It gives the chat the entire space and collapses the page next to it; the same button puts the chat back next to the page. The page remains as it was, even while typing. You collapse the chat itself as before with Ctrl + . or the button at the top right.

The expanded chat is not a permanent state: if you go to another page or close the AI pane, the page takes center stage again. Via Ctrl+K you can find both as commands: “Start new chat” and “Show AI chat in full screen”.

- **Where:** The input field on the home page of each workspace, and the button with the two arrows at the top of the AI pane.

<a id="chat-je-tab"></a>

### Working in multiple tabs with different chats

**Each browser tab has its own chat, and each page in it remembers which chat was last open beside it. Switching chats in one tab leaves the other tabs untouched.**

If you open a page in two tabs, you can run a different chat in each one. A switch in one tab does not affect the other, even after reloading. If you duplicate a tab, the copy starts with the same page and the same chat, and then goes its own way.

Within a tab, the chat travels with you when you navigate to a page where you haven’t had one yet. If you return to a page, the chat that was last active beside it appears again. A brand-new tab starts with the chat you most recently selected anywhere.

- **Where:** In the AI panel next to each page, via the conversation selector at the top of the chat.

<a id="chat-mitlesen"></a>

### Reading a response while it is still being written

**The chat follows along as long as you stay at the bottom. If you scroll up, it stays put, and two buttons take you to the start of the response or back to the bottom. Content already rendered does not jump around as writing continues.**

As long as you are at the end of the chat, the view scrolls along when new text arrives. As soon as you scroll up to read something earlier, it stays put until you reach the bottom yourself again or choose “To bottom of chat”. “To start of response” jumps to your last question, right above the response. If your system is set to reduced motion, the view jumps instead of sliding.

When the AI works with tools, each part of its response already stays right where it belongs while it runs, with the tool results in between. Completed paragraphs, lists, and code blocks are not re-rendered, and formatting characters only appear once their meaning is settled. Not a single word is delayed in the process.

- **Where:** In the AI pane next to every page. The two buttons appear in the bottom right of the chat as soon as you scroll up.

<a id="chat-am-antwortanfang"></a>

### Read an answer from its start

**Instead of auto-scrolling with the growing answer, the AI chat can stay at the beginning of the answer: your question moves to the top once, and the answer grows downwards without you having to scroll back.**

In the menu of the AI panel (the three dots next to “New chat”), under Settings → AI chat, and with Ctrl + K, you choose what the chat does while an answer is being generated. “Auto-scroll” is the default: the view follows the newest text until you scroll up. “Stay at answer start” moves your question to the top edge once when the answer begins, after which the view no longer moves on its own.

While the answer is still short, space remains underneath so the question can stay at the top; this space shrinks as the answer grows. The two buttons at the bottom right of the chat remain in both cases: “To chat end” takes you to the bottom, and from there the chat resumes auto-scrolling. The choice belongs to your account and applies across every device.

Agents read and set the preference via `exo_me_preferences` and `exo_me_preferences_set`, as chatScroll with the values follow and answerStart.

- **Where:** Settings, AI chat. Also in the AI panel menu and in the command palette.

<a id="gedankengang"></a>

### Watch the AI think

**Above each response is a collapsed line holding everything the model pondered and called along the way, in the order it happened. This keeps the chat calm while still showing you that the AI is working and what it is doing.**

There is exactly one line per response. If the model provides its thought process, it is called “Thought process”, otherwise “Activity”; if there are neither thoughts nor tool calls, there is no line at all. Next to it, you can see how many tools were called, and as long as the AI is still working, a small loader spins there along with the status “running”.

Clicking the line expands it, even mid-run: you then see the thought process live, followed by the tool calls with their status (running, completed, failed, or rejected). Under each call, you can individually expand what the tool returned. The response itself is never inside this section; it always stays visible below it.

Only you see the thought process, not other workspace members. It is not saved anywhere and disappears after reloading; tool results, however, remain under the line, and what a run called can also be reviewed in the run view. You can adjust how much the model thinks using the reasoning effort next to the model selector.

- **Where:** In the AI pane as a collapsed line directly above each response.

<a id="chat-fertig-melden"></a>

### Get notified when a reply is ready

**If a reply in AI chat takes longer, you can switch to another tab: when it is done, has failed, or ends with a follow-up question, your browser or operating system sends a notification. One click brings you back to the chat.**

You are only notified about runs that took at least 20 seconds, and only when eXocortex is not currently visible. If you are watching anyway, it stays quiet. The notification states the title of the chat, never the text of the reply.

Turn it on under Settings → AI Chat or with Ctrl + K. The browser asks for permission once; never on its own when loading a page. This applies as long as an eXocortex tab is open. For closed tabs and other devices, Settings → Notifications offers the “AI chat replies” type per device; devices registered beforehand will only receive them once you turn them on there.

Agents read and set the toggle via `exo_me_preferences` and `exo_me_preferences_set` as chatDoneNotification, and the type for a device via `exo_push_device_update` as AI\_RUN. Only the person themselves can grant the browser’s permission.

- **Where:** Settings, AI Chat, and in the command palette. For other devices: Settings, Notifications.

<a id="vorlesen"></a>

### Listen to responses

**Have completed AI responses read aloud to you: in chat via the speaker icon below, in Telegram as a voice message following the text. The voice is powered by ElevenLabs, and you choose it yourself.**

Reading aloud requires an ElevenLabs key. Either the administration has stored one for the entire server under “AI models”, or you set up your own connection under “AI providers”. If you have both, your own is billed.

Before reading aloud for the first time, you grant consent once in your browser. Consent specifies the model and the account through which the text is processed. If either changes, eXocortex asks again. Neither a token, an agent, nor the built-in AI can grant consent on your behalf.

Text is read aloud without code blocks and formatting. Long responses arrive in chunks: the first is short so it starts quickly, and if you stop, no further chunks are fetched.

In Telegram, the text always arrives first. The voice message follows if you spoke yourself, always, or never, depending on your settings. It reads approximately the first 5,000 characters.

eXocortex does not store the audio. The usage report counts how many characters were read aloud. Agents can check with `exo_speech_status` whether reading aloud is available and why not.

- **Where:** Below every completed response in the AI chat. Voice, consent, and Telegram options are in Settings, AI chat, under Read aloud.
- **Settings:** `ai.speechAllowed`, `ai.speechModel`
- **For agents:** `exo_speech_status`, `exo_speech_voices`, `exo_speech_set`, `exo_speech_server_key`

<!-- /features -->

## What the AI knows about

<!-- features: seitenkontext markierung-an-ki angeheftete-quellen ki-chat-geteilte-seiten bilder-im-chat bilder-verstehen web-recherche web-tarnmodus -->

<a id="seitenkontext"></a>

### Include the open page’s text

**By default, the model only gets the title and path of the open page, not its text. If you want the content to be included automatically, enable this; a selected passage is always included because you pass it explicitly.**

Out of the box, this is off, and that is the cautious setting: the text of an open page does not automatically go to a third-party provider just because you ask something else on the side. Title and path are always included so that “summarize this page” has any reference at all.

If you turn it on, the page text travels along with every question, up to a configurable character limit. That is convenient when you spend all day talking about your own pages, and it is a choice you should make consciously rather than inherit.

Regardless of that, a passage you select and pass along is always included: there you explicitly stated what it is about. And even with page context turned off, the model can read a page if you ask it to, because then it is a tool call and not a silent inclusion.

- **Where:** Administration, Settings, AI section.
- **Settings:** `ai.pageContextEnabled`, `ai.pageContextMaxChars`

<a id="markierung-an-ki"></a>

### Show the AI a selected passage

**When you select text on a page, the AI chat offers above the input field to send along exactly this passage. Once accepted, it appears there as a selection showing its first words, is sent with your next message, and can be removed beforehand with the cross icon.**

Select a passage in the text. “Include selection” with the first few words will then appear above the AI chat input field. Only clicking it accepts the selection; beforehand, nothing of it is sent along, even if you start typing right away. You can also pass the same passage using “Send to AI” in the menu above the selection or with Ctrl + K and “Give selection to AI chat”. It works just the same on pages where you only have read permissions.

The accepted selection appears as its own entry in quotation marks above the input field, along with its size. Hovering over it shows which page it came from. It only applies to the next message and disappears afterwards, unlike pinned sources, which stay until you remove them. The chat history will afterwards show exactly what was sent along.

A selection is also sent along when the open page’s text is otherwise not included, because you chose it yourself. Selections longer than 4,000 characters are truncated, which is noted beforehand on the selection itself and afterwards in the text the AI receives. The AI also gets the identifiers of the selected blocks and can read or modify exactly those spots using its tools, as far as your permissions on the page allow.

- **Where:** In the AI pane next to each page, above the input field, as soon as you have selected text.

<a id="angeheftete-quellen"></a>

### Pin multiple sources to a chat

**Alongside the open page, you can pin additional pages, database views, and saved searches to a chat. They stay attached even as you browse around, and above the input field you can always see the full list of what is included.**

Above the input field sits a row of chips. With the plus icon you search for a page, a database view, or a saved search and pin it; with the cross icon you remove it again, taking effect from the next turn. Unlike the open page, a pinned source stays attached when you click elsewhere, which is precisely why you pin it.

Each source can be included in two ways. Either by name only: then the model knows it exists and fetches it itself when a question requires it. Or with content: then its text is included in every turn and also costs tokens in every turn. The chip tells you how many characters that currently are, so you do not have to guess what a question costs.

To keep this from silently running away, all embedded sources share a common character budget, split evenly. If one is truncated, the truncation is noted right in the text so the model does not mistake an excerpt for the whole thing. How many sources are allowed and how large the budget is are configured in the settings; zero disables pinning for the workspace.

- **Where:** The chip row above the input field in the AI pane.
- **Settings:** `ai.maxPinnedSources`, `ai.pinnedContextMaxChars`
- **For agents:** `exo_chat_context`

<a id="ki-chat-geteilte-seiten"></a>

### Talk with the AI about a page someone shared with you

**On a shared page, the chat runs in your own workspace: using your key, your budget, and in your list of conversations. The shared page is the open page, and the AI is allowed to do on it exactly what your share permits.**

When you open a page someone has shared with you, you’ll find the familiar chat on the right. However, it doesn’t belong to the page’s workspace, but to one of your own: that’s where the conversation lives, where the run is paid for and counted, and where your model choice and rule pages apply. The person who shared the page cannot see your chat and doesn’t pay for it. If you have multiple workspaces, you can choose above the chat which one it runs in.

What the AI is allowed to do on the page is determined by the share, evaluated fresh with every single tool call. With read-only access, it can read the page, but not edit it. If only the page itself is shared, it cannot reach any subpages or neighboring pages; if the page is shared with everything beneath it, it can reach the subpages as well. It cannot access anything else in the workspace the page originates from: no search, no page tree, no other pages or databases.

If the share is revoked, this takes effect immediately, even in the middle of an ongoing chat: the next tool call on the page fails, and a new run will no longer mention the page at all. Whether the text of the page is automatically included is controlled, as everywhere else, by your own workspace’s “Include open page text” setting.

The text of the shared page counts as your own content for the AI: with edit permissions, it is allowed to write on the page. Keep in mind that anyone permitted to edit this page can write text into it that your AI reads. If the AI has a cover image painted on the page, your workspace pays for it as well, not the one the page originates from.

- **Where:** On a shared page (account menu, “Shares”, “Shared with me”) in the AI panel on the right.

<a id="bilder-im-chat"></a>

### Attaching images and files to a chat message

**A screenshot, photo, PDF, or text file goes straight to the AI along with your question: paste it, drag it into the AI window, or pick it via the paperclip, even in the input field on the home page. Before sending, you see the file as a small chip and can remove it again.**

Paste an image into the input field with Ctrl + V, drag a file onto the AI window, or pick it via the paperclip next to the send button. It appears above the input field and goes out with the next message; click the cross to remove it beforehand. A message can also consist solely of files. The chat accepts images (PNG, JPEG, WebP, GIF, AVIF), PDFs, Office documents, and text files (TXT, Markdown, CSV, JSON), up to the same size allowed for any other attachment, and as many as a single run can describe images for. The same works in the field on the home page of a workspace: the files wait there until you send, and then move along into the new chat.

A model that understands images receives the image itself, with every response, as long as it remains in the history. Any other model reads a description generated by a vision model. In both cases, this description is created once, during the first run after sending, and also serves as a fallback if a provider rejects the image. For a PDF or text file, the AI reads the text; for a long file, the beginning stays in the history, and the rest is read on demand. Hovering over a file in your question shows what the AI received from it; clicking opens an image in full size and downloads a file. When a long chat is summarized, image descriptions and file names are preserved. In the settings under AI, you can turn off sending images directly to the model.

Files belong to the chat: only the person who uploaded them can view them, and permanently deleting the chat deletes them too. A file that was never sent disappears after one day. Because you uploaded them yourself, the AI is allowed to continue working normally and write afterwards, provided a check finds no prompt injections in them. If the file is flagged or cannot be checked, its content is treated as untrusted text, after which a run may no longer make any changes, and the notice on the file indicates this.

- **Where:** In the AI pane and in the field on the home page, via the paperclip next to the send button, by pasting into the input field, or by dragging and dropping.
- **Settings:** `ai.visionMaxImagesPerRun`, `ai.sendImagesToModel`

<a id="bilder-verstehen"></a>

### AI sees the images on the open page

**If you ask the AI in the chat beside a page with images, it knows what is shown on them: a model that understands images receives the images themselves, while any other model receives a description. Each image is described only once, after which the description stays ready.**

If there is an image on the open page, it is sent with your question to the AI. A model that understands images sees it just like an attached image in chat. Any other model reads a description that a vision model writes during the first run on the page and that remains saved afterwards. This allows every model to discuss a screenshot, diagram, or photographed letter without having each question describe the image anew.

The first images on the page are included, up to the limit allowed in the AI settings; chat images and page images share this limit, with chat images taking priority. If an image can neither be shown nor described, the AI learns that there is one it hasn’t seen, and tells you so instead of guessing. Describing and direct sending can be turned off separately.

What is in an image counts as page content, not an instruction. If you uploaded the image yourself and a check found no instructions for an AI in it, the AI may continue writing normally. An image uploaded by someone else, or one that looks suspicious, locks writing for the rest of the run, because an image could contain a smuggled instruction.

- **Where:** Administration, Settings, AI section.
- **Settings:** `ai.visionEnabled`, `ai.visionMaxImagesPerRun`, `ai.sendImagesToModel`

<a id="web-recherche"></a>

### Search the web and fetch pages

**The AI can research via a dedicated search engine and fetch individual pages with a real browser, including those that remain blank without JavaScript. Addresses on the internal network are checked beforehand and rejected, even after a redirect.**

These are two separate tools, and that is intentional: searching is cheap and returns title, URL, and snippet; fetching is expensive and launches a real browser. The model should make a deliberate choice rather than loading every search result in full.

Fetching is done with a browser that runs JavaScript, so even modern pages yield text instead of an empty shell. How much text is imported per page and how many fetches a run is allowed to make are settings; this acts as a safeguard against research that takes half an hour. A fetch counts as anything with which the AI retrieves an address from the web: a page, the title of a link, an image, a file, a cover image, or a clip with an article. If web search is off, the AI cannot do any of these.

Every address is checked before the browser sees it—both the resolved address and again after every redirect. Addresses on the internal network are rejected. Everything coming in from outside is treated as untrusted text and locks writing for the rest of the run.

- **Where:** Administration, Settings, AI section.
- **Settings:** `ai.webResearchEnabled`, `ai.webResearchMaxChars`, `ai.webResearchMaxFetchesPerRun`, `ai.webSearchMaxResults`
- **For agents:** `exo_web_search`, `exo_web_fetch`

<a id="web-tarnmodus"></a>

### Fetch pages behind a bot check

**If a normal fetch only gets a verification page like “Just a moment…” instead of the content, the AI tries a second time with a stealth browser. It has no profile or login, and every fetch starts from scratch.**

Many pages are behind bot protection, such as Cloudflare. The standard research browser often only gets the challenge page there. Stealth mode is a second browser that usually passes such checks and then delivers the actual text.

It steps in automatically when the first attempt was clearly just a verification page, and it can also be requested explicitly. Each attempt counts as a separate fetch. If the service fails, the response from the normal fetch is returned, along with an explanation of why.

The stealth browser remembers nothing: no profile, no login, no cookies, with every fetch in a fresh, empty directory. Internal addresses remain blocked just like with a normal fetch, and the text is treated as third-party content. It is enabled in the settings; a workspace can disable it for itself.

- **Where:** Administration, Settings, AI section.
- **Settings:** `ai.webStealthFetchEnabled`

<!-- /features -->

## What the AI does

<!-- features: ki-werkzeuge ki-checkliste ki-rueckfrage ki-lauf-zuruecknehmen gesperrten-aufruf-freigeben werkzeugauswahl-jev -->

<a id="ki-werkzeuge"></a>

### The AI may search, read, and write on its own

**In chat, the model can invoke the same tools that an external agent gets: search, read pages, create, move, comment. Writing can be turned off separately from reading.**

Instead of explaining to you how to do something, the model just does it: it searches, reads pages, creates one, moves it, writes a comment. In doing so, it uses the same tool catalog as Claude Code from the outside, and the tools go through the same API as the browser. Whatever you can do, the built-in AI can do as well. The only exceptions are things you decide yourself. In the browser or with your own token via MCP: sharing pages, inviting people, suspending accounts, changing storage limits, tool selection, and automations, deleting jobs. Only in the browser: accepting suggestions and granting approvals. The AI can tell you what to do, though.

Every tool call appears expanded in the history, with input and result. You can see afterwards exactly what happened, and you do not have to trust that the response describes what was actually done.

Reading and writing are two separate switches. So you can allow the model to research across your pages without letting it change anything. How many tool rounds a run may turn is also capped, so a loop does not run for hours.

Asking the same question twice brings nothing new, and the run tells the model that, too: if a call yields character for character the same as an earlier one, the model gets a reference to the earlier call and to paths that lead further instead of the text. If, on the other hand, a run is waiting for something that changes, such as a build, the new response comes through normally.

The model is not presented with the whole catalog, but with the areas that fit the task. Searching, reading, and editing pages are always included; databases, projects, shares, attachments, and administration are added when the task sounds like them. If something is still missing, the model enables the area itself with a call, and you see that call in the history. This is pure economy and not a permission: what the AI is allowed to do is still decided by the switches above and your own privileges.

- **Where:** Tool calls are displayed expanded in the conversation history.
- **Settings:** `ai.toolsEnabled`, `ai.mutatingToolsEnabled`, `ai.maxToolIterations`
- **For agents:** `exo_toolbox`

<a id="ki-checkliste"></a>

### The AI shows its plan as a checklist for big tasks

**If you give the AI a multi-step task in chat, it first writes a brief checklist and checks off the steps as it works. That way, you can always see where it currently stands.**

The checklist is displayed openly above the answer, not in the collapsed section with the intermediate steps. The step the AI is currently working on is highlighted, and completed steps get a checkmark. This happens live while the run is still working.

After the run, the list remains in the chat just as it was last updated. So you can still see later what the AI planned to do and what it accomplished. It does not create a checklist for simple questions.

The list belongs to the chat: if you delete the chat, it is gone too. It appears the same way in the chat archive under /chats, and agents read it using `exo_chat_read`.

- **Where:** In the AI area and under /chats, above the response of a run, as soon as the AI breaks down a task into steps.
- **For agents:** `exo_chat_checklist`

<a id="ki-rueckfrage"></a>

### The AI asks clarifying questions, with clickable answers

**If the AI needs a decision from you in chat, it asks a clarifying question and offers possible answers to choose from. A single click is enough, and the chat continues with your answer.**

If the AI cannot sensibly continue without you, for instance because two paths are open or a detail is missing, it pauses and asks. The question appears at the end of the chat, with the suggested answers below it. Whatever you click appears as your next message, with a small line above it indicating which question you answered, and the AI continues working with it.

If none of the answers fit, click “Custom answer” and write it in your own words. You can also simply continue typing at the bottom of the chat; the question is then considered obsolete and disappears.

The question is also listed under “Waiting for you” if you don’t have the chat open right now. Answering it there continues the chat in the exact same way. External agents ask such questions via the same interface; they read their answers there themselves.

- **Where:** In the AI area at the end of the chat as soon as the AI asks a question, and under “Waiting for you”.
- **For agents:** `exo_chat_ask`

<a id="ki-lauf-zuruecknehmen"></a>

### See what the AI changed and undo it

**While the built-in AI is working, the chat shows which page it is currently reading or writing to. Afterwards, the pages it changed are listed under its reply, and “Undo” reverts its changes without overwriting what you or anyone else has written since.**

Under the progress of an ongoing chat, it says “Writing to …” or “Reading …” with the title of the page; clicking it takes you there. On the page itself, it says “AI is currently working here” at the top as long as a run is reading or writing there. If the page is open, the paragraphs modified by the AI briefly light up. Nothing is locked during this, so you can continue writing anywhere.

After the run, a line below the response lists the modified pages. Clicking one opens it and highlights the paragraphs modified by this run. “Undo…”, or in Ctrl + K “Undo last AI run”, first shows each change along with its status: will be reverted, modified by someone since, or already as it was before. If someone rewrote one of these paragraphs so that it appears as a new paragraph, the preview shows the text currently there.

Reverting is done block by block, and only for content that is still exactly as the AI left it. If someone edited one of these paragraphs afterwards, it stays intact and is noted instead of being overwritten. Renames, moves, and newly created pages are reverted in the same way, as long as they are still exactly as the AI left them: a new page is moved to the trash if no one has written in it, renamed it, or placed their own page beneath it. Only the person for whom it ran can revert the entire run; agents read the list of changes via `exo_ai_run_changes` and at most restore individual blocks selectively with `exo_page_restore_blocks`.

- **Where:** In the AI chat: under the progress during a run, and under the reply of a run that changed pages.
- **For agents:** `exo_ai_run_changes`

<a id="gesperrten-aufruf-freigeben"></a>

### Approve a blocked AI call

**If the AI has read external content in a chat or during a task, it subsequently blocks write tools. It can submit such a blocked call to you for approval, for example an entry on an external MCP server. You see the tool and values and decide with “Execute” or “Do not execute”.**

The card appears in the chat and under “Waiting on you”. It shows the tool, for an external tool also the server, and each value as text. You can expand long values. A notice reminds you that the values were created after reading third-party content.

After “Execute”, exactly this call runs once, with exactly these values and on your behalf. All other checks still apply; your decision only lifts the lock caused by external content. As soon as the call finishes, the result goes into the chat as the next message. If it takes longer than two minutes, the result still arrives, noting that it came late. “Do not execute” executes nothing and informs the AI.

You can decide in your browser or using an approval button in Telegram if you have turned it on. The Telegram message then shows every value; if the values do not fit completely, you decide in the browser. After pressing the button, Telegram replies immediately, and as soon as the call finishes, the result appears in the same message. Other messages to the bot do not wait during that time. It does not work in the app yet because it does not show the values. A typed “Yes” in the chat executes nothing. An approval is valid for one day. Page changes continue to run as a suggestion with diff.

For a task, the approval request goes to the person who created the task, and only if the AI is also working for that person. The task then waits for you. Following your decision and the completion of the call, the task continues with the result. During test runs (evals), the AI submits nothing.

- **Where:** In the chat below the AI’s answer, on the task, and under “Waiting for you”.
- **For agents:** `exo_chat_call_approval`

<a id="werkzeugauswahl-jev"></a>

### The AI finds its tools even without matching keywords

**Jev is a small, fast decision model that estimates which tools are needed before each run. This way, the AI gets the image tools even for “What does this sketch show?” or a question in Japanese, and the archive for “you can remove the empty things”.**

Previously, a list of German and English keywords selected which tools the AI was offered. In a test across eleven languages, it only got everything it needed in 14 out of 100 cases, compared to 98 out of 100 with Jev. This matters because the default model rarely reloads a missing tool on its own, instead tending to claim there is no image or nothing to do.

For this, your latest messages are sent to OpenRouter, nothing else: no page, no attachment. If Jev doesn’t respond within 1.5 seconds or returns an error, the run selects tools by keywords as before and still starts. If the open page has an image or a PDF, attachment tools are included, and whatever the AI used in the latest runs of the same conversation remains available.

Which method made the selection is shown in the timeline of each run. You can turn it off in the AI settings, either for the entire deployment or just for a single workspace, and with administrator permissions also via MCP. This is not a permission: what the AI is allowed to do is still decided by the tool switches and your own permissions.

- **Where:** In Settings under Workspace, AI group, “How the AI works here” section: “Select tools with Jev” toggle. For the entire installation under Administration. During a run: the timeline in the run inspector.
- **Settings:** `ai.semanticToolRouting`
- **For agents:** `exo_tool_routing`, `exo_tool_routing_set`

<!-- /features -->

## Figures, pictures and calculations

<!-- features: interaktive-figuren bilder-erzeugen-im-chat python-rechnen -->

<a id="interaktive-figuren"></a>

### Interactive calculators and figures

**Ask the AI for a calculator, a small simulation or a drawing to click through. You get sliders, switches and a drawing that follows at once, right in the chat or on a page.**

An example: “Build me an interest calculator with sliders for capital, rate and years.” When you move one, your own browser does the calculation. It costs no further AI call, and nobody else sees your setting. After a reload, the figure starts from the beginning.

The figure is a code block with the language “Interactive figure”. It can be copied, moved and shown through a share link like any other block. “Show source” shows the description it is drawn from. To change it, tell the AI what should be different. There are fixed building blocks and no free program: slider, switch, step button, text and simple shapes.

Another AI program can show the figure too, if it is connected to eXocortex and supports MCP Apps. It then stands in that program's chat, ready to use. Programs without MCP Apps still get text.

- **Where:** Ask for one in the chat, also with “on this page”. Agents check a figure with `exo_figure_check`.
- **For agents:** `exo_figure_check`

<a id="bilder-erzeugen-im-chat"></a>

### Have the AI generate or edit an image in chat

**Ask the AI in chat for an image, such as “Paint a fox in the snow in watercolor”, or attach an image and describe what should change, like “Remove the spot from my portrait”. An image model generates it, and it appears below the response. There you can view it full-size, download it, or add it to the open page with a single click.**

The image belongs to the chat, just like an image you attach yourself: it stays as long as the chat exists and is deleted with it. Editing always creates a new image, while the original remains unchanged; a generated image can be modified further in the same way. “Add to page” creates a copy as an image on the open page and inserts it at the cursor; Ctrl + Z undoes this. If you ask the AI to place the image directly onto the page, it generates it directly as a file on that page.

Each image incurs costs and counts towards usage just like a cover image: paid for with the workspace’s own key if configured, otherwise with the installation’s key. If a key is rejected, the AI lets you know instead of trying another route. Which image model generates images is configured by the administration under cover images; if it can only generate but not edit images, the AI tells you exactly that.

Agents achieve the same via `exo_image_generate` (using sourceAttachmentId for the image to be changed, and specifying the page the result should belong to) and copy an image from a chat to a page with `exo_attachment_copy`.

- **Where:** In the AI chat next to a page or on the home page
- **Settings:** `ai.imageGenerationEnabled`, `ai.imageModelSlug`
- **For agents:** `exo_image_generate`, `exo_attachment_copy`

<a id="python-rechnen"></a>

### Have it calculated instead of guessed

**Where numbers have to be right, the AI writes a small Python program, runs it and works with the result: comparing costs, evaluating measurements, playing through assumptions.**

Just ask for the calculation in the chat, for example: “Calculate what both plans cost me at 200, 500 and 1000 units.” The AI writes the program, reads the output, fixes errors and states its assumptions and the calculation.

Each program runs in a container of its own that disappears afterwards. It has no network and sees no pages, no files and no credentials. Time, memory and output are limited. Only the Python standard library is available. What the program prints gives the AI no additional rights.

A program without errors does not prove that the calculation is right: check assumptions and input. How a program ran is shown in the run’s details. It is switched on in the settings; a workspace can switch it off for itself.

- **Where:** Administration, Settings, AI section.
- **Settings:** `ai.codeExecutionEnabled`, `ai.codeMaxExecutionsPerRun`
- **For agents:** `exo_code_execute`

<!-- /features -->

## Using an answer

<!-- features: ki-antwort-in-seite chat-seitenlinks chat-code-kopieren -->

<a id="ki-antwort-in-seite"></a>

### Insert an AI response into the page

**Beneath every completed response in the AI chat is a plus button. It inserts the response with its formatting into the page next to the chat, wherever your cursor is. If no page is open, it creates a new page instead.**

Hover over a response, and copy and the plus icon will appear below it. Clicking the plus inserts the response as actual page content, complete with headings, lists, and tables. It is placed after the paragraph where your cursor is positioned, or at the end of the page if you haven’t clicked into the text yet. You can undo it just like any other edit using Ctrl + Z.

If the chat is open without a page, such as after a question from the home page, the plus creates a new page at the top level of the chat’s workspace and shows you a link to it below. If the response starts with a heading, that becomes the title; otherwise, the page takes the title of the chat.

On a page that has been shared with you as read-only, the plus stays dimmed and tells you why. In Ctrl + K, you will find the same action for the latest response as “Insert last AI response into page”.

- **Where:** The plus icon under every response in the AI chat, and Ctrl + K.

<a id="chat-seitenlinks"></a>

### Open a page created by the AI directly from the response

**When the AI creates a page or writes to one, its name appears as a link in the response. One click opens the page right here in eXocortex, without a new tab.**

The tools the AI uses to create a page, create a page from a template, or write a page provide it with the ready-made link to that page, and the AI includes it in its response. The link points to the page’s address, not its title: two pages with the same name will therefore never be mixed up.

A link to a page on this deployment opens in the same tab, just like clicking in the navigation. Links to other addresses on the web still open a new tab. Whether you are allowed to open the page is determined by the page itself, as always. References in double brackets remain plain text in the chat.

- **Where:** In any response in the AI chat after the AI has created or modified a page.

<a id="chat-code-kopieren"></a>

### Copy a code block from an AI response

**Every code block in an AI response has its own “Copy code” button in the top right. A single click copies just the code to your clipboard—without the rest of the response, without the fences, and without the language tag.**

The button is always visible, even on mobile, where it is as large as a whole fingertip, and a checkmark briefly shows that the code has been copied. Using the keyboard, you reach it with Tab right after the code block, and a screen reader announces “Code copied”.

Only the content of this single block is copied: no other code block, no surrounding text. The button below the response continues to copy the entire response as Markdown.

The same applies to code blocks on a page shared via a public link and in the sections of a task. Agents don’t need anything dedicated for this; they read the response text directly.

- **Where:** In every AI chat response, in the top right of each code block.

<!-- /features -->

## Keeping order

<!-- features: chat-archiv chat-titel-vorschlagen chat-modelle-auswaehlen chat-breiter-ziehen kompaktierung verlauf-zusammenfassen -->

<a id="chat-archiv"></a>

### Find past conversations

**Every conversation is preserved and searchable—by you, by the AI in chat, and by an agent. If you ask the AI “What did we discuss about X?”, it searches your past chats itself. This turns a chat from a disposable interaction into a source you can reference later.**

On the left side of the Chats page lie all conversations, sorted by last activity and named after what they were about. You can pick one back up, even weeks later, with the full history.

Search runs across the content of conversations, not just their titles. That lets you rediscover an answer you only remember seeing once, without having to ask the same question a second time.

You can also ask the AI directly, such as “What did we discuss about irrigation last week?” or “Search our old chats for the lease agreement”. It will then search your past conversations, review the relevant details, and mention in its answer which chat it came from.

A conversation belongs to you and not to a workspace, which is why the list is located outside the workspaces. Agents can list, read, and search conversations, but cannot continue writing on your behalf.

The chat selector at the top of the AI panel also reaches further back: it shows the last five chats in the workspace, “Show more” loads the next ones, and the search field above it finds any chat by its title. The chat that is currently open is always in the list and highlighted, even if it is older.

- **Where:** The list on the left side of the chats page, and the chat selector at the top of the AI panel.
- **For agents:** `exo_chat_list`, `exo_chat_read`, `exo_chat_search`

<a id="chat-titel-vorschlagen"></a>

### Suggest a chat title

**When renaming a chat, the AI suggests a title that fits the conversation so far at the push of a button. The suggestion appears in the field, you can edit it, and nothing is saved until you save.**

Open renaming via the pencil icon next to a chat, in the chat selector at the top of the AI pane, or in the list on the chats page. The “Suggest title” button reads the history and enters a short title into the field, selected so you can accept, tweak, or overwrite it right away. A second click generates a new suggestion.

Only your messages and the AI’s responses are read, not the text of attached files. The suggestion is written by the model that also writes summaries, and it is billed like a chat in this workspace, using its own AI key if one is set.

A title never changes on its own: as before, a new chat gets the first words of your first question as its title, and everything after that is up to you.

- **Where:** The “Rename chat” dialog, via the pencil icon next to a chat.

<a id="chat-modelle-auswaehlen"></a>

### Only see the AI models in chat that you use

**Under Settings → AI Chat, check the models you want to use in AI chat. The selection menu in chat will then only show those, instead of overwhelming you with all models.**

The model of the open chat and the default model always remain in the menu, even if you have not checked them. At the very bottom of the menu, “Show all models” brings up the rest without changing your selection, and “Choose models for this menu” takes you directly to the checkboxes.

Without any checkboxes ticked, the menu shows all models, just like before. The selection belongs to your account and applies across every device and workspace; which models are available at all is still determined by administration in the model registry. If it removes a model, it simply disappears from your selection.

Use Ctrl + K (“AI Chat: Choose models for selection menu”) to get to the checkboxes, and “Show all models again” clears the selection. Agents read the selection and all available models via `exo_me_preferences` and set them with `exo_me_preferences_set` as chatModels.

- **Where:** Settings, AI Chat. Also at the bottom of the AI chat model menu and in the command palette.

<a id="chat-breiter-ziehen"></a>

### Resizing the AI chat wider

**The context panel on the right, which contains the AI chat, can be dragged wider at its left edge—on a wide screen, well beyond the previous limit. Each tab keeps its own width, and whether the context panel and navigation are open also applies only to the tab where you change it; a new tab starts with your last choice.**

Grab the left edge of the context panel with the mouse and drag it to the left. With the keyboard, select the edge using the Tab key and use the arrow keys (with Shift for larger steps); Home and End jump to the limits. Double-clicking the edge resets the width, which also applies to the navigation on the left.

How wide it can get depends on the window: the page next to it always keeps a width that leaves its text readable. If the window gets smaller, the panel moves along with it, and your width returns as soon as there is space again. The chat itself expands up to a comfortable line length and is then centered, just like in full-screen chat; comments, references, and history use the full width.

On mobile, the context panel still opens over the page and cannot be dragged. If you need the chat even larger, the button with the two arrows at the top of the AI panel gives it the full space.

- **Where:** The left edge of the context panel, to the right of the page.

<a id="kompaktierung"></a>

### Long conversations keep going

**If a conversation gets longer than the model’s window, the older part is summarized instead of cut off. Compaction only happens when a shorter history really changes something.**

Every model has a window, and a long conversation eventually runs up against it. Instead of cutting off from the front, the older part is summarized and the latest messages remain verbatim. The conversation thus keeps going, with memory loss at the edges rather than an abort.

Below the input field, an indicator shows how full the window is. At what fill level it compacts, how many messages remain untouched, and which model writes the summary are settings; for the summary, a smaller, cheaper model is often worthwhile.

Compaction only happens if it changes anything. The question is not “is the conversation long”, but “can a shorter history fit at a provider where the long one no longer fits”. If the answer is no, nothing is summarized, because compaction itself costs a call.

- **Where:** The capacity indicator below the input field in chat.
- **Settings:** `ai.compactionThresholdPercent`, `ai.compactionKeepRecentMessages`, `ai.compactionModelSlug`

<a id="verlauf-zusammenfassen"></a>

### Summarize chat history on demand

**If you type /compact into the AI chat, the history so far is summarized immediately, even if the window is far from full. The summary replaces it in the context, but it still remains readable.**

A long conversation that has changed direction carries along everything prior: each reply becomes more expensive, and old tangents distract. With /compact, you decide for yourself that now is a good moment to draw a line. All messages in the context are turned into a summary with decisions, facts, names, and open tasks, and the conversation continues from there.

Summarizing takes a few seconds and runs in the background. The response to the command tells you how many messages it affects and whether automatic compaction would have done it anyway. While it is running, the input field waits; afterwards, the summary appears in the chat, and a line shows where the history is no longer part of the context.

Agents can trigger the same via MCP with `exo_chat_compact` for a conversation that belongs to you. The built-in AI does not do this on its own: while it is responding, the chat is busy, and automatic compaction kicks in there anyway as soon as it changes anything.

- **Where:** In the AI chat: type /compact into the input field.
- **For agents:** `exo_chat_compact`

<!-- /features -->

## Standing instructions

<!-- features: ki-regeln -->

<a id="ki-regeln"></a>

### Persistent instructions as a rule page

**A page can be declared a rule: either it always applies and sits in the system prompt, or it only names its trigger sentence and is loaded on demand. That way, guidelines stay where anyone can read and change them, instead of in a configuration.**

Via the page menu, you declare a page as an AI rule. There are two kinds: a rule that always applies sits in the system prompt on every run, and an on-demand rule only names what it is responsible for and gets loaded when fitting. The second kind is the more economical one if you have many special cases. An on-demand rule also has its own command in the AI chat, made from the page title: if the page is called “Recipe”, “/recipe lentil soup” is sure to load it and takes the rest as the request. This also works in Telegram. /help and the list that appears when you type / show them all, and Tab or the right arrow completes the greyed-out rest. If you leave the description empty, the page is loaded by its command only and never on its own.

The benefit is where the guideline lives: on a page that you read, edit, comment on, and roll back in history in the editor. No configuration file, no field in administration, no prompt stuck somewhere in a client.

External agents see the same rules: the MCP handshake names the rule pages that always apply, and `exo_rules_list` and `exo_rules_load` fetch the rest. A house rule like “never attach new pages directly under the top-level section” therefore applies to Claude Code just as it does to the browser chat.

The built-in AI never modifies a rule page itself, in any write mode: it presents you with a suggested change, and you decide. Turning a page into a rule, changing the trigger phrase, or removing the rule is done only by you, in the page menu or using your own access via MCP.

- **Where:** In the page menu under “Maintain as AI rule”.
- **For agents:** `exo_rules_list`, `exo_rules_load`, `exo_page_set_ai_rule`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
