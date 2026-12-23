# What works today, in detail

The complete list for people who build and run eXocortex, grouped by area. Each
entry names the issue or the architecture decision behind it, so the details are
one search away. How to _use_ a function is in the [handbook](manual/README.md),
what is deliberately missing in the [README](../README.md#not-built).

## Workspace and pages

- email/password accounts, sessions, verification and password-reset mail;
  registration is invitation-only
- an interface language per account (`de`, `en`, `es`, `fr`, `it`, `nl`, `pl`,
  `pt-BR`), kept across devices and falling back to the browser and then to
  German; the catalogues and gates are in place, and the screens are being
  moved into them area by area, so most of the interface is still German in
  every locale (issue #98, ADR-062)
- times shown in the reader's zone and on their clock: the language's, or a
  24- or 12-hour clock chosen per account; stored instants stay UTC and a
  whole day never moves (issue #255)
- the browser's spell check in the editor, the page title and the AI chat,
  switchable per account and told the language the person writes in (the
  interface language unless chosen); nothing is checked or sent by eXocortex
  itself (issue #294)
- short codes typed in a page, `(/)`, `(x)`, `(i)` and the rest of Jira's,
  become symbols as the bracket closes; Strg + Z right after brings them
  back, never in code, switchable per account (issue #380)
- diagrams from text: a code block in the language Mermaid is drawn, on a page,
  in a chat and behind a share link (ADR-149)
- interactive calculators and small simulations the AI writes as a checked
  definition, drawn in the same places and computed in the browser
- pale line numbers beside a page's code blocks, off, on hover (default) or
  always per account; drawn by the editor, never copied, exported or stored
  (issue #321)
- a start page per workspace: recently edited pages, the reader's latest AI
  chats (a click continues one in the panel), "Demnächst fällig" with the
  rows of every calendar view starting in the next seven days or still
  running (hideable per account, `overviewUpcoming`), loose ends, databases
  and sections; one `GET /api/workspaces/:id/overview`, read by
  `exo_workspace_overview` too (issue #353); each person arranges its blocks
  (order, size in four steps, hidden) and its width once for every
  workspace, stored as the account preference `overviewLayout` and set
  through `exo_me_preferences_set` too (issue #375); and boxes of their own
  pinned to one workspace's start page: a database view (cards move, rows
  open beside it), a saved search or a page or section, stored as a
  reference and read as the reader on every visit, "nicht mehr verfügbar"
  once the target is gone or out of reach, arranged together with the fixed
  blocks (`GET`/`PATCH /api/workspaces/:id/overview/layout`, `exo_overview_*`,
  issue #432)
- the logo opens the start page of the workspace last used in this browser,
  or of a workspace the account chose (`homeWorkspaceId`, on every device,
  falling back to the last used once that one is left or archived)
  (issues #307, #369)
- multiple workspaces with `OWNER` / `ADMIN` / `MEMBER` / `GUEST` roles; adding
  and removing members takes effect in open browser tabs, not only on the next
  request (ADR-029)
- arbitrarily nested pages with stable fractional ordering, trash, permanent
  deletion, page icons (suggested from the page's content on request) and
  cover images
- real-time collaborative editing (Tiptap + Yjs + Hocuspocus) with presence,
  remote cursors, offline editing and resynchronization
- a marker on the blocks an agent just changed, naming the agent, stronger when
  it lands where you are typing (ADR-065)
- moving blocks and single list items by their handle, with a line that shows
  where and at which level the block lands (carried to the right it becomes a
  sub-item), and `Strg+Umschalt+Pfeil` as the keyboard way (issue #243)
- a floating outline on long pages: a scale of the headings in the right
  margin with the current section marked, a list to jump from, pinnable
  beside the text where it fits, and "Zu Abschnitt springen" in the palette;
  it never unfolds a collapsed section or touches the document (issue #194)
- binary Yjs persistence in PostgreSQL that survives a full server restart
- comments with inline markers, an activity panel with snapshots and restore,
  and a references panel backed by a derived link index
- a blockwise comparison of two states of a page, matched on stable block
  identifiers so a moved block reads as moved, and a selective restore that
  takes single blocks back into the current content (issue #77)
- a page history ("Seitenverlauf") over every stored version: who caused it
  (a person, an agent session or a run of the built-in AI), versions in short
  succession folded into one entry without dropping any, a read-only preview
  of the version or its changes, and a confirmed restore that saves the
  current state first and can be taken back (issue #235)
- transclusion: a block that shows a page, or one section of it, without
  copying its text. The source is addressed by identity and block id, so a
  rename or a move keeps it intact; it is read as the reader, so the source's
  permissions apply where it is shown; and it expands one level, which is what
  makes a cycle impossible rather than detectable (ADR-045)
- a pasted web address shows its page's title as the link's words, read by
  the server through the address guard, never by the browser; `Strg + Z`
  gives the bare address back (issue #322)
- deterministic Markdown export and import (frontmatter, task lists, tables,
  wiki links, callouts, stable block ids), with the choice of exporting a
  transclusion as the reference or as the text it shows
- a Notion import (issue #390, ADR-115): an uploaded "Markdown & CSV" export
  is read by byte ranges from the storage, never unpacked, shown as a tree
  with sizes and counts to choose from, and its pages arrive with title, text,
  formatting and hierarchy below a new page, as a background job with
  progress, an error list, cancel and retry. A database arrives as a database
  (its CSV's columns typed from their values: number, date, select,
  multi-select, checkbox, URL, otherwise text), each row a page with its own
  text. Files and pictures become attachments of their page, shown where
  Notion showed them and read by the throttled text extraction; links between
  imported pages point at the new pages, and a relation between two imported
  databases becomes a relation. Files can be left out by type or size. An
  export Notion split into several ZIP files is read as one, a ZIP inside the
  ZIP is opened where it lies, the workspace's storage limit is checked
  against the chosen files before the start, and a run that dies with the
  worker resumes without creating a page twice
- attachments in S3-compatible storage (MinIO locally; the deployment keeps
  them in an external bucket at Hetzner since issue #272, with the local MinIO
  as the way back and every backup snapshot mirroring the bucket; the
  administration shows what each workspace stores, under Speicher, and can
  hold each workspace to a storage limit) with
  magic-byte MIME verification,
  downscaled image previews, and text extraction from PDFs (Docling locally,
  with OCR for scans) and from twelve office formats -- Word, Excel,
  PowerPoint, OpenDocument, RTF, EPUB, CSV -- through a local library call
  (ADR-050); a picture somebody found on the web comes in by its address,
  fetched by the server and stored as the page's own file, from the slash
  menu as from every agent surface (issue #212); an agent uploads a file from
  its own disk through a one-time
  upload ticket rather than a third host (ADR-064), looks at a picture as
  pixels, and takes any file home through a one-time download ticket (ADR-088)
- videos (MP4, WebM and an iPhone's QuickTime `.mov`) and audio that play at
  once and seek anywhere, however large, and a video block that says so and
  offers the download when the browser cannot decode the film: every
  file route answers a byte range, authorized afresh on each request, so a
  private film handed to one person by sharing its page stops playing for
  them at the next request once the grant is withdrawn; saving a file comes
  straight from the storage through an address signed for five minutes, for
  agents too (`exo_attachment_download_url`, ADR-126)

## Structure

- Notion-style databases: a database is a page, its rows are pages (ADR-011),
  with typed properties and table, board, gallery and calendar views, inline
  or full-page; a row opened as a page shows and edits its properties under
  its title with the table's own fields; a files column takes uploads straight
  into the cell (picked, dropped or pasted, with progress), which belong to
  the row and never to its page's text (ADR-098); a table row has a handle
  with its menu (open, duplicate, copy link, move, trash) and a checkbox, and
  a selection gets one value for all its rows, a duplicate or the trash in one
  request; a column can carry an AI instruction (a preset such as summary,
  tags or the document's date, or its own words), and a batch fills its cells
  from each row's page, values and files, type-checked and marked as the AI's,
  never over a person's value unless asked, paid and counted as a run, and
  on the column's say-so by itself for new or changed rows
  (ADR-099; from a column's menu, a cell, a selection, the palette and
  the agents' tools); in the page tree a database is one entry with its row
  count, however many rows it holds (issue #221)
- entities, their candidates and page links, in their own workspace-wide screen
- a knowledge map: every page of a workspace as a glowing point in a 3D room,
  joined by references, similar content nobody linked, entity mentions and the
  page tree, with the assistant beside it. What a run or an external agent
  reads, writes, creates or removes lights up while it happens; a search flies
  the camera to its hits, and a timeline replays how the workspace grew
  (`/arbeitsbereich/:x/karte`, `exo_knowledge_map`, ADR-084); every page is a
  star, and its glow, halo and colours are tuned per person in the map's
  "Aussehen" panel (`exo_knowledge_map_appearance`)
- overview pages whose text is composed from the digests of their children
  (ADR-028)
- an agent memory in its own workspace, with distilled facts above its session
  notes (ADR-019, ADR-021), and a checkpoint an agent takes before it compacts
  its own conversation away: the call waits for the note and fails loudly, so a
  deployment that cannot be reached is never permission to forget (ADR-046)
- quick capture into a workspace inbox: `Strg + E`, `exo_capture` or
  `POST /capture` write a thought down without choosing a place first, and the
  entry is an ordinary page from the first second (ADR-036)
- a web clipper and a share target: `/teilen` takes an address, a title and the
  selected text from the browser's bookmarklet or from the phone's share menu,
  optionally reads the page itself, and writes an ordinary page with its
  provenance in the first line (ADR-037)
- page templates: any page can be marked as one, and a new page copies its
  content, icon, cover and, within the same database, its row properties. The
  copy keeps no link back, and the title comes from a pattern like
  `Wochenreview KW{{kw}}` (ADR-039)
- filing help for new pages: candidate parents ranked from the pages that
  already exist, in the sidebar's context menu, on a page sitting in the inbox,
  and as an MCP tool
- a feature registry: `/hilfe` lists in German what the deployment can do and
  where to find it, marks what is newer than the reader's own marker, and is
  kept complete by a hard gate that refuses a tool, screen or automation
  trigger nobody described (ADR-040)
- every setting in one dialog over the page being read (issue #279): the
  account, the workspace and the administration as groups in one navigation
  with a search field, each group at its own address (`?einstellungen=<group>`),
  closed by Escape or Back, full screen on a phone; only the groups a role may
  use are shown, and the old settings addresses redirect into it
- an export of one's own data (issue #150, ADR-128): "Meine Daten" in the
  settings dialog, or `exo_account_export_start`, packs a ZIP in the
  background with the account, its settings, sessions, token and device
  metadata without secrets, memberships, shares, one's own comments and AI
  chats, AI usage, calendar accounts, a list of uploads and one's own pages
  as Markdown, never another person's data; it can be downloaded for a week.
  What each table holds and how long is in `docs/privacy-data-lifecycle.md`
- deleting an account (issue #150, ADR-131): a person under "Meine Daten",
  confirmed with the password, or an admin under `/admin/nutzer`. The account
  is locked at once and deleted by a background job after seven days, during
  which only an admin can take it back. Workspaces the person was alone in go
  completely; in shared ones their pages, comments and files stay under
  "Gelöschtes Konto". The job resumes where it stopped and leaves a receipt
  without an address. Disabling stays the separate, reversible switch
- retention periods (issue #150, ADR-132): one setting in days per kind of
  data no longer needed (expired sessions, revoked credentials and shares,
  the audit log, deletion receipts, processed outbox rows, run timelines,
  inactive chats, weekly page versions, the trash, rows of deleted files),
  all "keep for ever" by default and applied nightly in batches. Every
  backup carries a register of deleted accounts, and
  `pnpm account-deletions:reapply` deletes them again after a restore
- a command palette: `Strg + K` searches pages and saved searches, opens
  every place by name, from the chats to a single settings group, with
  generous search words ("modell", "connector", "sprache"), and runs what
  makes sense on the open surface: the page's actions (rename, symbol, cover,
  width, overview, move, share), creating pages, databases and chats, the
  context panel at a tab, a database's rows and views, switching workspace.
  A command can ask a second question: "Layout ändern → Breit", "Seite
  verschieben → Projekte → Architektur" walks the page tree, "Seite aus Vorlage
  erstellen → …", "Einstellungen → Verwaltung → KI"; a hard gate refuses a
  screen nobody can open from it (issue #148)
- sharing a single page outward (ADR-044): an unguessable read-only link, or a
  grant to another account that reads or writes without becoming a member of
  anything, for one page or the branch below it, optionally with an expiry and
  withdrawable while somebody has it open. A subtree grant follows the
  hierarchy, so moving a page into a shared branch shares it -- which is why the
  move says so first and the page header says so afterwards. Pages shared with
  you stand in the navigation under "Mit mir geteilt", with who shared them and
  from where, and leave it the moment the grant is withdrawn. The KI chat works
  on a page shared with you (ADR-092): it runs in your own workspace, on its
  key and budget, and may do on the page exactly what the grant allows
- favourite pages (issue #309): a person's own list across every workspace,
  shared pages included, at the top of the navigation and only while it has
  an entry, ordered by hand; marked from the page menu or `Strg + K`, and a
  page whose grant was withdrawn or that went to the trash drops out silently
- API tokens confined to a page or a branch: such a token reaches nothing else,
  not through search, references, listings or the trash, and a workspace-wide
  request is refused rather than filtered (ADR-044)
- calendars: iCal import and export, reminders, event pages; a person
  connects their own CalDAV calendar (address, login, password stored
  encrypted and never shown again) and gets its appointments as databases
  and its reminders on their own devices (issue #379, ADR-109)
- push notifications on the installed app (ADR-048): an appointment about to
  start, a date in a database column one asked to be reminded of (issue #372),
  a comment on one's own page, and an agent that has something to say
  through `exo_push_send`, and a short message from somebody one works with
  (issue #394): a title, two sentences and a page the recipient may open, sent
  from the palette, the member list or `exo_member_message_send`, the sender's
  name always in front, limited per hour. A subscription is a device rather than a person, so
  the phone and the desktop accept different kinds; the payload is encrypted to
  the device, so the push service in between carries an envelope it cannot
  open; and the deployment sends nothing at all until a VAPID key pair exists
- one page for what reaches you unasked (ADR-052): an occasion — a share, a
  comment, an appointment, an agent — is named separately from the channel that
  carries it, and its preference is stored where the question lives: on the
  device for push, on the account for mail. Only pairs something actually
  delivers are offered, so there is no switch that quietly does nothing;
  switching one off means no job is enqueued rather than a job that discards
  the result. Share mail is the first notification here a person can refuse
- every mail in one layout (issue #109): templates hand over words and links,
  one renderer draws them as HTML for mail clients and as an equivalent plain
  text part, escapes everything a person or a model wrote, and takes its look
  from one mail theme; `pnpm --filter @exocortex/mail preview` shows them all

## Search, AI and automation

- PostgreSQL full-text search with trigram-tolerant titles and highlighted
  snippets, fused by reciprocal rank with `pgvector` nearest neighbours when
  semantic search is on (ADR-020); the text extracted from a page's attachments
  is part of what it is found by, so a PDF is findable by a sentence inside it,
  and a picture by what it shows where the workspace switched that on (ADR-155);
  a hit names where it stands: a keyword hit its block (in a long list the list
  point) and section, or the attached file, a semantic hit its section
  (ADR-058, ADR-100)
- the vectors for it from a hosted model or from one on your own host, and a
  change of the model without a gap, because the new index is built beside the
  old one first (ADR-146)
- a context compiler for agents: one question and a character budget in,
  the verbatim passages out of several pages and workspaces that answer it,
  each with title, path, date and heading, exact keyword hits protected and no
  single page allowed the whole budget (`exo_context_compile`, ADR-061)
- saved searches, smart views and query blocks: a query over words, place,
  type, database properties, entities and a time window is stored as a
  question rather than a result list, answered again with the reader's own
  access on every look, and shown in the search area, in the navigation or as
  a live list inside a page (ADR-042). The search area filters by title,
  creator, place and time, previews the hit beside the list, switches to the
  chat search with the same words, and on request puts a short AI answer from
  the matching passages above the hits (`exo_search_answer`, off by default)
- an AI side panel with conversations, tool calling, page context, vision
  preprocessing and reasoning levels, against OpenRouter models configured in
  the admin area or the deterministic mock provider offline
- pictures and files in the chat, also from the start page's field: pasted,
  dropped or chosen in the composer, shown on the sent question after a
  reload. A picture is described once by a vision model, and a model that
  sees gets the picture itself (ADR-097, switchable per workspace); a PDF,
  office document or text file is read through its extracted text. Both are
  handed over fenced, survive a compaction by description and name, and
  leave with the chat when it is deleted (ADR-095)
- the open page's pictures reach every model: each is described once and the
  description kept, and a model that sees also gets the pictures themselves
  on the question, within the same limit as the chat's own (ADR-102)
- pictures drawn and changed in the chat: asked for a picture, the built-in
  AI has the image model draw it, or change one attached to the message, and
  it appears under the answer to view large, download or put into the open
  page at the cursor; paid and counted like a cover, and it leaves with the
  chat (`exo_image_generate`, `exo_attachment_copy`, ADR-106)
- a person's own uploads are theirs to work with: a file somebody uploaded
  themselves is screened once for instructions addressed to an AI, and when
  the screening finds nothing, reading it no longer stops that person's AI run
  from writing; anybody else's file, a web fetch or a finding keeps the lock
  (ADR-096)
- tools chosen per run rather than the whole catalogue: the decision model
  Jev picks the tool domains a request needs in any language, the keywords
  take over when it cannot answer within 1.5 seconds, a page with a picture or
  a PDF brings the attachment tools, and the run is told by name what
  it was not offered and how to open it; one setting switches it back to the
  keywords without a deploy (ADR-060, ADR-089)
- a measured trial before Jev may change a search or skip a memory: per
  workspace and off by default, Jev judges every search's first hits and every
  finished session in shadow mode, beside what the product does unchanged, and
  only ids and numbers are kept (`exo_decision_shadow`); one deployment switch
  stops both (ADR-127)
- the model's live thinking, its tool calls and their results, in order,
  under one folded line above the answer that says while the run is still
  working: thinking shown only when the model streams reasoning, only to the
  person who asked, and stored nowhere (ADR-087, issue #273)
- provider routing as configuration: a request only goes to the providers
  whose window can take it (ADR-032), and among those OpenRouter sorts by
  throughput, latency or price, skips or insists on providers, as one
  deployment-wide setting that each model can override key by key (ADR-063)
- subscription plans as checked presets on the same Chat Completions
  transport: a model registered with provider `cline` runs on Cline Pass, and
  a turn the plan refuses goes to OpenRouter only when the deployment allows
  it; the run inspector names the provider, the time to the first token and
  the writing speed of every turn (ADR-083)
- a `/chats` area that finds a conversation again: full-text search over the
  messages, a reading view of the transcript, continuing it in the panel, and
  saving it as an ordinary page
- context sources pinned to a conversation beside the open page: pages,
  database views and saved searches, each merely named or carrying its text,
  inside one shared character budget the chip row above the composer reports
  (ADR-043)
- web research, off until it is switched on: a self-hosted metasearch finds
  addresses, a headless browser reads one of the pages, and what comes back is
  foreign text, so writes stay closed for the rest of that run (ADR-030,
  ADR-033), except on the pages or page branches a person granted a work
  item beforehand, whose text its runs may then update by themselves, adding
  new pages inside a granted branch (ADR-118, ADR-121)
- per-workspace API keys (BYOK), a one-time budget per run and a usage view
- personal AI provider connections (OpenRouter, Synthetic, Cline until it
  ends): a person's own key pays their chats, is never usable by anybody else,
  and only the person's own order steps in when it refuses before answering;
  a connection switched off or deleted while a run waited refuses that run
  (#406, #405, ADR-129). An installation or
  a single workspace can take the installation's own key out: then a person's or
  the workspace's key pays, or nothing is sent (#418, ADR-156)
- work items for delegated work: a goal, acceptance criteria, context and
  result pages, a budget and a due date, handed between people, agent
  accounts and the built-in AI in any direction, with a status that is a
  decision rather than a mirror of the last run, a history written with every
  change, and runs of the built-in AI linked underneath (ADR-066)
- "Wartet auf dich", one inbox across workspaces for what needs a person:
  results to review, blocked work, questions and decisions an agent asked with
  its answers as buttons, failed runs to retry or give up; raised and settled
  in the transaction of the work item change, never informational (ADR-067)
- human checkpoints: a question the work waits on pauses the built-in AI's
  run instead of keeping a worker open, and the answer, given minutes or days
  later, carries the work on in the same conversation with the state the run
  left; an approval names its action and is bound to the pages it is about at
  the revision the agent read, so an answer after a page moved approves
  nothing (ADR-068)
- questions back in the chat: the built-in AI can stop and ask the person
  it is chatting with, offering the answers as choices to click beside a
  free answer; the answer is posted into the chat as the next message and
  the run goes on with it, and typing on instead overtakes the question
  (`exo_chat_ask`, ADR-103)
- a refused write laid before the person: after the built-in AI read
  foreign content, a write no proposal can carry (an entry on an external
  MCP server, a row) can be put to the person in the chat with tool and
  values; "Ausführen" in the browser, or on a Telegram button under a notice
  that shows every value, runs exactly that call once
  (`exo_chat_call_approval`, ADR-141)
- a checklist for big tasks: the built-in AI writes its plan as a short
  list above its answer and ticks the steps off live while it works; the
  list stays in the chat afterwards (`exo_chat_checklist`, ADR-104)
- an AI answer into a page with one click: the plus under an answer puts it
  into the page beside the chat at the cursor, formatted and undoable like
  typing; without a page it becomes a new page (issue #308)
- working states of delegated work: the plan, what is done and left,
  assumptions, findings and the pages made, recorded by the agent after each
  step and by eXocortex when work waits on a person or a run ends unfinished;
  the next run carries on from the newest one, with another model if need be,
  told every decision since instead of reading the old transcript (ADR-069)
- proposed changes: an agent in the proposal mode hands page changes in as a
  changeset instead of writing them, each shown as a diff against the page it
  was proposed on; a person applies them one by one or all at once, and a
  change whose page moved since is marked stale instead of landing on a state
  nobody reviewed. The mode is a workspace setting, a work item's own, or an
  API token scope, and the server enforces it (ADR-070)
- agent profiles: roles the built-in AI works in on delegated work, each with
  its instructions and rule pages, a preferred model, the tool domains it may
  use, a write mode, whether a person closes the work, budgets per run and per
  task, turn and time limits, and whether its runs stay in their workspace. A
  profile only ever narrows what the workspace, the work item and the person
  allow; a run keeps a snapshot of the profile it started under, and an
  automation can hand a page over as work under a profile (ADR-071)
- delegation: a piece of work is split into child work items, each with its
  own run, budget, profile, status and result, handed to the built-in AI, an
  agent account or a person. A budget holds for everything below it and a
  child never writes more freely than its parent; proposing children run side
  by side, directly writing ones one after another. A run that waits for its
  children ends and is carried on in its own conversation with their distilled
  results once they are back, never their transcripts (ADR-072)
- automations triggered from the transactional outbox (ADR-024) or by the clock
  (ADR-038), which fire a signed webhook, an AI prompt, the page by mail to
  the person who wrote the rule and to nobody else (ADR-054), or a work item
  about the page under an agent profile (ADR-071)
- Telegram as a way into the chat (issue #211, ADR-134): a private chat linked
  with a ten-minute one-time code from Einstellungen → Telegram, whose
  messages become ordinary conversations with the built-in AI, visible and
  continued in the browser; answers come back formatted, a message sent
  while a run works waits for it, `/status`, `/cancel` and `/new` steer it,
  a pause the person chooses (two hours unless they say otherwise, or never)
  starts a new conversation by itself and the answer says so in one line,
  and questions link to the browser. Photos, albums and documents up to
  20 MB arrive as the chat's own attachments, exactly as in the browser, a
  picture the run draws comes back as a photo, and a voice note is heard once
  the person consented (ADR-136); forwards, videos and groups are refused
- finished AI answers read out in the chat, for the app, and as a voice message
  on Telegram behind the text (ADR-143): through ElevenLabs, on the person's own
  key or one the server's administrator stored, after the person consented
- approvals answered by a button under their Telegram notice (ADR-137), off
  until the person switches it on at the browser: a one-time, expiring button
  that answers through the browser's own service as the person, never for a
  proposal, which needs its preview
- Telegram as a notification channel (ADR-135): a question waiting for you,
  and on request finished chats, reminders and the admins' operational
  notices, each a title and a link, chosen per occasion
- a message to yourself from an agent or a script (`POST /api/me/notify`,
  `exo_push_send`): your devices and your linked chat, with a token scope
  `notify` that reaches nothing else, and whether it arrived
  (`GET /api/me/notify/:id`, `exo_push_send_status`)
- rendering Markdown to PDF through Pandoc and xelatex in a container
  (ADR-026), and LaTeX projects compiled with `latexmk` (ADR-027), imported and
  exported as a `.zip`, with the result drawn by pdf.js so that SyncTeX works
  both ways: a click in the PDF opens the source line, the caret marks its place
  on the page

## Operating it

- an admin area for settings, AI models, users, agent sessions and usage, with
  deployment-wide keys a workspace may override (ADR-023)
- a daily count of every tool call on the built-in AI, MCP over HTTP and MCP
  over stdio, by outcome, with the tools nobody calls (ADR-125)
- API tokens with read/propose/write/admin scopes and a `notify`-only scope
  for scripts that message their owner, OAuth for remote MCP clients
  (ADR-018), and an agent journal that records what an agent changed (ADR-022)
- sign-in for the native Android app: OAuth with PKCE in the phone's browser,
  a short-lived access token and a rotating refresh token per device, held to
  chat, conversations, their files and reading; each device is listed in the
  settings and signed out there at once (ADR-138, `docs/app-sign-in.md`). The
  app follows the assistant's answer word for word on a run's event stream,
  resumed after a dropped connection (ADR-139), and, switched on per device
  in the browser, decides approvals, proposals and a run's questions with a
  fingerprint: each decision is signed by an attested hardware key over a
  one-time challenge bound to the pages' revisions, never by the token
  (ADR-140)
- all three halves of MCP on both transports: tools, resources and prompts a
  person attaches, and subscriptions that notify a client when an attached page
  changes, authorized per message rather than per connection (ADR-035);
  served in the protocol revision 2026-07-28 and in the older ones side by
  side (ADR-150)
- a connections page that lists what has access (signed-in apps, connected
  OAuth clients, tokens), revokes it, and prints the
  finished setup line per client, plus a Claude Code plugin installed in two
  lines (`tools/claude-code-plugin`)
- audit log and transactional outbox for destructive and reliable operations
- live background-job progress in the UI
- a public styleguide at `/design-system` that draws every token, component,
  canonical pattern and the main screen layouts (shell wide and narrow, content
  page, settings, admin, search, table) with the product's own code and fixture
  data, plus interactive accessibility and UI-language references and a
  separate area listing the open design decisions; token names and values are
  parsed from the stylesheets rather than written down twice (issue #125,
  `docs/design-system-inventory.md`)
- structured logs with a correlation id per request, and optional distributed
  tracing across API, queue, worker and the AI tool loop (ADR-031). Tracing is
  off, and its SDK is not even loaded, until a collector is configured;
  `docs/observability.md` says what a span may contain and what it never may
- a run inspector for every run of the built-in AI at `/arbeitsbereich/:id/laeufe/:runId` (`/laeufe/:runId` sends there): a
  timeline of model turns (model, upstream provider, tokens, cost), tool calls
  (target, duration, result size, foreign origin, repeats), questions, resumes
  and proposals, and what the first prompt was made of, part by part down to
  the pages behind it. Recorded as sizes, names and outcomes only, never a
  prompt or an answer; agents read the same through `exo_ai_run_inspect`
  (ADR-073)
- agent evals at `/arbeitsbereich/:id/evals`: real tasks kept as cases with
  invariants and criteria (answer contains or matches, tools called, cost,
  duration, nothing changed, a fixture page reads, manual), replayed against
  variants of model, reasoning level and provider and compared side by side
  with duration, tokens, cost, tool calls, failures, provider switches and
  human checkpoints. A replay never writes what people use: read-only,
  proposals that are rejected and never applied, or the case's own pages in a
  sandbox the run's credential is confined to. A finished run becomes a case
  from the run inspector, a suite is a file (`evals/regression.json` is the
  versioned regression set), and a person reviews an attempt with a verdict
  and a score (ADR-074, `docs/evals.md`)
- Python the built-in AI writes to calculate or evaluate data, run in a
  container without a network or any file of the deployment (ADR-144), off
  until an admin switches it on
- GitHub for the built-in AI through GitHub's own MCP server: code, commits,
  pull requests and issues of the repositories a token covers, with a writing
  tool that can ask before every call (ADR-145)
- agent workflows as versioned graphs (triggers, agent steps, conditions,
  parallel branches, joins, approvals, ends) through the API and the
  `exo_workflow_*` tools: drafts are validated element by element, published
  as immutable versions, and switched on by the owner; runs and every node
  attempt are persisted state a restarted process reads back (ADR-075,
  `docs/workflows.md`)
- workflow runs, by hand, on a schedule or on a page change, one persisted
  transition at a time: attempts are leased so a redelivered job runs once, a
  vanished worker is recovered by a minute sweep, waiting holds no worker,
  retries are bounded and only for idempotent steps, limits on steps,
  parallelism, lifetime and budget stop a runaway graph, and a workflow never
  wakes itself through its own writes. Conditions, fan-out, joins and ends
  execute (ADR-076)
- agent steps in workflows: an ordinary work item for the built-in AI under
  every rule a work item has (profile, write mode, proposals, review,
  questions, delegation, subtree budget), a structured result checked against
  declared fields before a condition branches on it, and a node that waits
  on the item rather than the run (ADR-077)
- approvals and control flow in workflows: an approval step asks a person
  through "Wartet auf dich" and waits for days without a worker, only a
  person can answer it, and the answer continues the run once on the branch
  chosen; conditions read an agent's or an approval's fields or the run's
  input, a join for any input tolerates the branch that failed, and an end
  node ends the run at once with its outcome and summary (ADR-078)
- a workflow editor and run debugger in the browser: nodes from a palette,
  connections chosen per handle so the keyboard suffices, every validation
  problem on its node or edge, effective write modes and budgets shown beside
  the configured ones, publishing and switching on as separate steps, a test
  run on the real runtime whose agents propose unless told otherwise, and a
  run drawn on its version with the path taken, attempts, waits, spend and
  history (ADR-079, `docs/workflows.md`)
- workflows drafted by agents: Hermes, Claude Code or the built-in assistant
  can write, check, repair and copy a workflow draft through the
  `exo_workflow_*` tools; publishing and switching on stay a person's at the
  browser, the draft and every version say who wrote the graph, a person
  publishes exactly the revision they reviewed, and the assistant cannot give
  an agent step a looser profile than its own (ADR-080)
