# Search and the command palette

One key finds everything: `Ctrl + K`. It searches titles and text, opens every
place in the application and runs the actions of the page you are on.

![The command palette open over a page with the query "rain", listing matching pages with an excerpt.](../images/readme/command-palette.webp)

## First steps

1. Press `Ctrl + K` and type two or three words. `Enter` opens the first hit at
   the place the words stand.
2. Looking for an action instead of a page? Type it: "share", "width",
   "language".
3. Need filters? Open the full search from the palette. It narrows by creator,
   place and time and shows a preview beside the hits.
4. Ask the same thing often? Save the search. It is asked again each time you
   look.

## Good to know

- Search shows only what you may read.
- Finding by meaning instead of words is an option of the deployment
  (`search.semanticEnabled`, off by default). Without it, full-text search does
  the work.
- A new page is found a few seconds after you wrote it.

## Finding pages and files

<!-- features: suche grosse-suche anhaenge-mitdurchsuchen pdf-treffer-auf-der-seite-oeffnen bilder-ueber-ihren-inhalt-finden such-kurzantwort -->

<a id="suche"></a>

### Search across everything, even without the exact words

**Ctrl+K opens search across titles and full text. When semantic search is enabled, it additionally finds pages whose phrasing you no longer recall, and for long pages, the matching passage rather than just the page.**

Ctrl+K opens a field in the middle of the screen where you can start typing immediately. It searches titles and full text, with stemming, so "invoices" also finds "invoice". Results display the path so you can distinguish two pages with the same name, and pressing Enter jumps there.

When semantic search is enabled, a second list is added: pages that match by topic without sharing a single word. "What happened with the database move" will then also find the page where it is called "migration". Both lists are merged by rank; how heavily the semantic half weighs is a setting.

For long pages, not only is the page found, but the exact spot within it: long texts are additionally split into sections of around two thousand characters, and the best section is displayed as an excerpt. Since September 21, 2026, such a match also mentions the heading it appears under, so you land right at the right spot on a very long page. Since November 28, 2026, this also applies to word matches: such a match names the section and the block containing the word, the individual item in a long list, and if the word is in an attached PDF, it names the file. If the model behind semantic search fails, full-text search remains, so search never fails completely.

With no input, the field is not empty, but shows recently edited pages: pick up where you left off without remembering a title. The same field is the command palette. Capture, navigation, context panel, and trash appear there by name instead of only existing as keyboard shortcuts, and whatever you type searches both.

- **Where:** The magnifying glass at the top of the navigation.
- **Keys:** `Ctrl+K`
- **Settings:** `search.semanticEnabled`, `search.semanticWeightPercent`
- **For agents:** `exo_search`

<a id="grosse-suche"></a>

### Full search with filters, preview, and title-only search

**When Ctrl+K is no longer enough, advanced search carries your words over and lets you narrow things down: title only, only pages by a specific person, only below a page, by time period, sorted by relevance, date, or title. A toggle switches to your old AI chats using the same words.**

When you type something in Ctrl+K, the line “open in full search” appears below the results. It opens the search area with those exact terms. There, you choose what to search in: in content including by meaning, in content by exact wording only, or only in the title. Title-only means every word must appear in the page title—even as part of a longer word—and anything in the page’s body text doesn’t count. On a computer, the Ctrl+K window itself shows the page behind the marked row on the right. The “Preview” switch at the bottom of the window turns that off.

In addition, “Created by” narrows down to pages created by a specific person, “Only beneath” to a part of the page tree, and “Modified” and “Created” to a time range. You configure the order below. You can save everything together as a saved search so your filters stay preserved beyond this session.

Search remembers what you asked. If you open a result and go back, using the browser’s back button or the back button on your mouse, your search terms and filters are still there, and the most recently opened result is marked as “recently opened”. This applies to the respective browser tab; a new tab starts with a blank search.

At the top of the search, you toggle between “Pages” and “Chats”. The words carry over: “Chats” opens the chat overview and searches the history of your AI conversations there, including archived ones, while “Pages” brings you back from there with the same words. In Ctrl+K, both paths appear as the last lines beneath the results.

On a wide screen, a preview appears to the right of the results. If you hover over a result with the mouse or navigate to it using the Tab key, it shows the entire page to scroll through, with “Open” and “Copy link” above it. Nothing can be edited in the preview, and it does not show databases or projects. The “Preview” toggle above the results hides and shows it, and your browser remembers this preference.

- **Where:** Ctrl+K, type words, then “open in full search”; or in the navigation at the bottom under “Search”.
- **Keys:** `Ctrl+K`

<a id="anhaenge-mitdurchsuchen"></a>

### Search through attachments

**Search also finds a page via a sentence that appears only inside an attached PDF or Office document, not merely by file name.**

As soon as a file’s text is extracted, it becomes part of what search knows about the page. So you search for a phrasing from a bank statement and land on the page it is attached to.

If you manually corrected the recognized text, search queries your version instead of what the machine read. Anyone repairing a botched scan thereby repairs it for retrieval as well.

Uploaded files from before September 20, 2026, are backfilled: a cleanup run catches them up and stops on its own once all are included.

Since December 10, 2026, search checks the entire text of a file, even for a thick book with millions of characters; previously, it only saw the first 200,000 characters per page. A match in a PDF names the file and the page of the PDF where the word appears. Matches in the title or text of the page itself still rank before matches found only deep within an attachment.

- **Where:** The search field at the top, and Ctrl+K.

<a id="pdf-treffer-auf-der-seite-oeffnen"></a>

### Search result in a PDF opens the PDF on the right page

**If a searched word is deep inside an attached PDF, clicking the result opens the page, brings the PDF into view, and immediately opens it to the page where the word appears. The word is highlighted there.**

This applies to Ctrl+K, the full search, and saved searches, on mobile just the same. So you no longer have to flip through a long PDF to page 280 yourself. If the viewer cannot find the word on the page exactly as it appears in the result, it still opens the page, just without highlighting.

The location is included in the page address, so you can copy and share it, and reloading opens the PDF there again. Agents receive the same address from `exo_search` and can give it to you as a link. If eXocortex does not know the page in the PDF, such as with manually corrected text or a Word document, the result opens the page as before.

- **Where:** A result in an attachment, in Ctrl+K, the full search, or a saved search.

<a id="bilder-ueber-ihren-inhalt-finden"></a>

### Find pictures on pages by what they show

**Search finds a photo or a screenshot by what is in it, even if the file is only called “IMG\_0423.jpg”.**

A vision model writes a description of every picture on your pages and includes readable text from the picture. Search treats it like the text of a file: you search for “tent by the lake” and land on the page, right at the picture.

It is off by default, because the pictures are sent to an AI provider for this. Each workspace decides for itself. Once it is on, existing pictures are covered too, ten every two minutes, newest first. If you switch it off again, the descriptions disappear from search.

Descriptions are written in the language the workspace owner has chosen. Cover images, pictures from chats and SVG drawings are left out. If the provider refuses a picture three times, it stays without a description.

- **Where:** The workspace settings, in the Search section. After that, the search field at the top and Ctrl+K.
- **Settings:** `search.describePictures`

<a id="such-kurzantwort"></a>

### AI quick answer in full search

**On request, the AI answers your search terms above the results in two to four sentences, drawn from your own pages and with citations. It is off by default; one click takes you into a chat with the same question.**

In full search, the “AI quick answer” toggle sits above the results. It stays off until you turn it on, and your browser remembers your choice. When on, the AI reads the sections of your pages that best match the terms and displays a short answer above the results. Each statement carries a number, and the pages it comes from are listed below for you to click. The same switch is at the bottom of the Ctrl+K window, and it applies to both.

The answer only considers the search terms, not the filters below. It waits until you pause typing, and the same terms are only queried once per tab, even if you navigate back. If no matching page is found, no model is queried at all. Only the text of your pages is read, no attached files, and the AI cannot change anything.

Each answer is a small AI request on the workspace’s key and appears in the usage overview like other suggestions. “Continue in chat” opens the AI chat with the same question, where you can keep going with all tools.

- **Where:** Full search (Ctrl+K, type words, “open in full search”), “AI quick answer” toggle above the results.
- **For agents:** `exo_search_answer`

<!-- /features -->

## The command palette

<!-- features: befehlspalette -->

<a id="befehlspalette"></a>

### Every place, setting, and page action with Ctrl+K

**Ctrl+K doesn’t just search pages; it also opens any area of the application by name, right down to individual setting groups, and runs whatever is possible on the open page: rename, change icon or cover image, switch width, move, share. You don’t need to know which menu something is tucked into.**

Just type what it’s about. “model” leads to AI models, “connector” or “mcp” to connections, “language” to language settings, “calendar” to calendar settings. Each command recognizes multiple keywords, including German ones, and words can appear in any order and abbreviated: “sett ai” finds AI settings.

The results appear under distinct headings: This page, Create, Actions, View, Go to, and Settings, followed by saved searches and pages. Only what is currently relevant is offered. Without an open workspace, its commands are missing; a page you can only read offers only copy link and export; administration is visible only to those allowed to enter it; and “Manage members” appears only for those who are permitted to change members.

Without input, the palette stays quiet: recently edited pages at the top, followed by just a handful of frequent commands like Capture or advanced search. Everything else appears as soon as you search for it. A location opens as a real link, so you can also open it in a new tab. A setting group has its own URL, such as /admin/einstellungen?gruppe=ai, which can be bookmarked.

On an open page, you can rename it, change the icon and cover image or generate one with AI, adjust the width, display it as an overview page, create a subpage or database beneath it, upload a file, share it, or move it to the trash. Comments, backlinks, and page history open directly in the context panel, “Start new chat” begins a conversation with the assistant. In a database, “New row” and new views are also available.

Some commands ask a follow-up question. “Change layout” asks for the width, “Switch workspace” for the destination, “Open context panel” for the tab, “Create page from template” for the template. “Move page” navigates down the page tree level by level, such as Projects, then eXocortex, then Architecture; typing searches across the entire tree beneath it. The chosen path appears above the input field, and pressing backspace in an empty field goes back one level. You can also find the answers directly: “wide” or the name of a workspace is enough.

- **Where:** Ctrl+K from anywhere, or the magnifying glass at the top of the navigation.
- **Keys:** `Ctrl+K`

<!-- /features -->

## Keeping a question

<!-- features: gespeicherte-suchen -->

<a id="gespeicherte-suchen"></a>

### Saved searches, smart views, and search blocks

**A search does not have to remain a one-time answer. In the search area, you assemble a query from search term, location, type, properties, entity, and date range, save it under a name, and get it answered afresh every time: as a dedicated entry in the navigation or as a live list right inside a page.**

Via the navigation at the bottom or Ctrl+K, you access the search area. There, alongside the search term, you find everything you can narrow down by: only underneath a specific page, only pages or only databases, only rows of a database with a property filter like in a database view, only pages mentioning a specific entity, modified or created in the last 30 days. The results list below updates as you type, so you see what you will get before saving.

The query is saved, never the results list. When opened next time, it is answered anew, using your permissions and not those of the person who created it. A date range like "the last 30 days" therefore shifts along, and a subtree is determined fresh every time: if you move a page into it, it appears on the next view. If you toggle "show in navigation" when saving, the search turns into a smart view that all members see in the sidebar.

The same saved search can be placed as a block inside a page: slash menu, "Embed saved search". The block displays the top results and fetches them anew on every open, so a project page can carry "everything open in this area" without anyone maintaining the list. What the block is not: a second database. It owns no rows, it shows pages that exist anyway, and if you delete the search, every found page remains untouched.

- **Where:** At the bottom of the navigation under "Search and saved searches", or Ctrl+K.
- **Keys:** `Ctrl+K`
- **Settings:** `search.semanticEnabled`
- **For agents:** `exo_saved_query_list`, `exo_saved_query_get`, `exo_saved_query_preview`, `exo_saved_query_run`, `exo_saved_query_create`, `exo_saved_query_update`, `exo_saved_query_reorder`, `exo_saved_query_delete`

<!-- /features -->

## Seeing how pages hang together

<!-- features: verweise wissenskarte wissenskarte-zeitraffer -->

<a id="verweise"></a>

### Links, backlinks, and related pages

**Two square brackets link to another page, and the link holds even if the target page is renamed or moved later. Every page shows what points to it, along with contextually related pages that no one has linked.**

You type "\[\[" followed by a few letters; a list of matching pages appears, pressing Enter inserts the link. If the page does not exist yet, you create it right from the same list without leaving the sentence you are writing.

The link points to the page itself, not to its title or path. If the target page is renamed, the displayed text changes with it; if it is moved, the link stays intact. That is precisely why rearranging the tree costs nothing, and you can link generously.

The context panel on the right (Ctrl+Period) shows two lists for every page: what links to it, and which pages are related by content without anyone having set a link. The second list comes from semantic proximity and is the way to rediscover old notes you were not thinking of while writing.

- **Where:** Type "\[\[" in the editor; backlinks in the context panel on the right.
- **For agents:** `exo_page_backlinks`, `exo_page_related`, `exo_page_resolve_link`

<a id="wissenskarte"></a>

### Knowledge map: your entire second brain as a glowing 3D space

**All pages of a workspace float as points of light in space, connected by references, topical similarity, and entities. The AI chat sits right next to it, and while a run or an agent is working, the pages it is reading, writing, creating, or removing light up.**

Each branch of the page tree has its own color, so related pages appear as a cloud; large dots are well-connected pages. The lines show who links to whom, which pages are similar in content without anyone having linked them, and which people, places, or projects a page mentions. Traffic runs along the lines: little lights travel faster on strong connections, and where work was done most recently, there is more activity than in the archive. In the legend, you can toggle each line type on and off individually.

When you give the chat on the right a task, you can watch it work: what is being read glows blue, what is currently being written glows amber, new pages appear in green, and removed ones disappear in red. When reading, the lights flow toward the page, and when writing, away from it—the most important connections first. If you turn on “Follow AI”, the camera flies along. The same goes for external agents like Claude Code reading and writing via MCP, and the live box at the bottom right explains it in words as well.

“Ask the map” at the top right searches just like Ctrl+K and flies through the matches one by one. The time slider at the bottom replays how your second brain grew. If you do not like motion, turn on “Still”; with reduced motion enabled in your operating system, the space stays still anyway. The map requires WebGL and displays the entire workspace, so it does not open with access restricted only to individual pages.

Each page is a star with a bright core and a soft halo. Use the color button next to the title (or Ctrl+K and “Knowledge map appearance”) to adjust halo, bloom, saturation, and the glow and brightness for each color; the map behind it reflects every change immediately. The appearance applies only to you, across all devices, and “Reset” restores the default. Agents read and modify it with `exo_knowledge_map_appearance` and `exo_knowledge_map_appearance_set`.

The screen button next to the title (or Ctrl+K and “Knowledge map as screensaver”) turns the map into a screensaver: it fills the whole screen, rotates slowly, and replays the actual activity of the last 24 hours in fast motion. If “Timelapse in screensaver” is turned off in the legend or nothing has happened, fictional agents browse your pages instead. One follows links, one content similarity, one walks the page tree, one reads around a page and then edits it, and one looks here and there. Every one to five minutes, it flies to a page as if you had clicked it. The fictional agents are just light: no page is read or modified. Escape exits it. By the way, the map only shows names where something is happening right now, where the mouse hovers, and what is selected or found.

- **Where:** Ctrl+K and “Knowledge map”, or directly at /arbeitsbereich/…/karte.
- **For agents:** `exo_knowledge_map`, `exo_knowledge_map_appearance`, `exo_knowledge_map_appearance_set`

<a id="wissenskarte-zeitraffer"></a>

### Knowledge map screensaver: your day in timelapse

**The knowledge map screensaver replays what actually happened in the last 24 hours: which pages were read, written, and created, in the real order, about one day in two and a half minutes.**

Start the screensaver using the screen button next to the map’s title (or Ctrl+K and “Knowledge map as screensaver”). Pages light up in the order someone worked on them: you in the editor, the built-in AI, and external agents like Claude Code. Quiet hours are skipped, after which the day starts over. At the top left, it shows when it happened and who it was, by type (a human, the built-in AI, an external agent), never by name.

In the legend at the bottom left, use “Timelapse in screensaver” to switch between the real day and the fictional agents. If nothing happened in the last 24 hours, the fictional agents take over automatically. Anything an external agent merely read is not stored anywhere and is therefore missing from the timelapse; its write operations are included.

Agents query the same via `exo_knowledge_map_activity`: page ID, type, timestamp, and actor type, up to seven days back, never content. Like the map itself, it only opens with access to the entire workspace.

- **Where:** Knowledge map, “Screensaver” button next to the title; toggle in the legend.
- **For agents:** `exo_knowledge_map_activity`

<!-- /features -->

## For agents

<!-- features: kontext-zusammenstellen -->

<a id="kontext-zusammenstellen"></a>

### Assemble context for a question, for AI and agents

**The built-in AI and connected agents can retrieve relevant passages from many pages for a question in a single call, verbatim and with sources, instead of first searching and then reading page by page.**

A question such as "What do we know about the backup?" goes to all workspaces where you are a member, or only to the specified ones. It returns matching sections, each with page title, path, workspace, last modified date, and the heading under which it sits. None of it is summarized: each passage appears exactly as it does on its page.

The response has a fixed character limit chosen by the caller, and it respects it. Within that limit, as many different pages as possible get a voice: a single very long page can occupy at most part of the space, but multiple matching sections from the same page may appear together. If something is omitted or trimmed, the response indicates so.

Matching works as in search, with full-text and, when enabled, by meaning. An exact term or file name always wins, even if semantic search would rank something else first. If the model fails, full-text responds alone and the response mentions that this is the case.

Search permissions apply strictly. An access level limited to a subtree receives passages only from that subtree and does not even learn the names of pages above it. The agent memory area is only searched when explicitly named; remembering exists for that purpose. This path never outputs text from attachments like PDFs: the AI only reads those explicitly, after which foreign content restrictions apply.

- **For agents:** `exo_context_compile`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
