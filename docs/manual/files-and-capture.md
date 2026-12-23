# Files, capture and import

Files belong to a page. Their text is read, scans included, so you find a PDF by
a sentence inside it. Thoughts and web pages come in without deciding first where
they belong.

## First steps

1. Drag a file onto a page, or paste a picture.
2. Press `Ctrl + E` anywhere, type a thought and press `Enter`. It lands in the
   inbox.
3. Tidy the inbox when you have time: each entry offers a place to file it.
4. On your phone, install eXocortex from the browser's menu. It then stands in
   the share menu.

## Limits

- The largest file is set by the administration
  (`attachments.maxUploadBytes`, 10 GB by default).
- A workspace may have a storage limit. The upload says so when it is reached.
- Text is read in the background. A long scan takes minutes, and the file shows
  that it is being read.

## Files on a page

<!-- features: anhaenge grosse-dateien-hochladen bild-aus-dem-netz videos-abspielen-und-weitergeben -->

<a id="anhaenge"></a>

### Files, images, video, and audio on a page

**Files are uploaded by dragging or via the block menu and live in this deployment’s object storage, not with a third-party provider. Images are resized on upload, and the file type is checked against content, not the extension.**

You drag a file into the editor or insert it via the slash menu. Depending on its type, it is displayed accordingly: images as pictures, video and audio with a player, PDFs in the built-in viewer, everything else as an attachment with name and size.

The file lives in this deployment’s object storage. Nothing goes to a third-party provider, and backups cover them too. Images are resized on upload so that a page with thirty photos does not take minutes to load.

What kind of file it is is detected from its content and not its extension, because an extension is merely a claim. If you delete a page permanently, its attachments vanish with it, including from storage.

Embedding always happens from within this deployment, via the URL /api/attachments/\<id\>/download. The browser will not load an image hosted on an external server: the security policy only allows its own origin, and the spot would remain silently blank. For this reason, a write operation pointing to a third-party server reports this as a warning since 2026-09-21, and an agent that only has an image’s URL can bring it in with `exo_attachment_upload_url` instead of linking to it.

- **Where:** Drag a file into the editor.
- **For agents:** `exo_attachment_upload`

<a id="grosse-dateien-hochladen"></a>

### Upload large files, up to 10 GB

**Videos, large PDFs, and archives can now be dragged onto a page, even if they are several gigabytes in size. You see how far the upload has progressed, and an interrupted upload resumes right where it left off.**

A file over 20 MB goes straight to storage in chunks of at least 16 MB, no longer passing through the eXocortex server. Under the editor, you can see how much has already been uploaded, and you can cancel the upload there. If the connection drops briefly, the browser retries the chunk.

If you close the tab mid-upload, simply drag the same file onto the page again later: chunks that have already arrived are skipped. An upload with no activity for a day is cleaned up, along with its chunks in storage.

The maximum file size is set in the administration (Settings, Attachments); the default is 10 GB. Text recognition continues to read files only up to its own limit; a larger PDF is there, but will not be searchable.

Agents follow the same path: `exo_attachment_large_upload_start` provides a secret address and a script that uploads the file in chunks, while `exo_attachment_large_upload_complete` finalizes it. With `exo_attachment_large_upload_get`, \_list, and \_abort, agents and the AI in chat can see an upload’s progress and cancel it.

- **Where:** Drag a file onto a page or insert it via the / menu; progress is shown below the text. The limit can be found under Settings, Administration, Attachments.
- **Settings:** `attachments.maxUploadBytes`
- **For agents:** `exo_attachment_large_upload_start`, `exo_attachment_large_upload_get`, `exo_attachment_large_upload_list`, `exo_attachment_large_upload_complete`, `exo_attachment_large_upload_abort`

<a id="bild-aus-dem-netz"></a>

### Add an image from the web to the page

**If you only have the address of an image that is publicly available on the web, eXocortex fetches it itself and stores it as an attachment to the page. This way it appears permanently, instead of as a blank space or a mere link.**

In the editor, type / and select “Image from the web”, then enter the address. The image is fetched, checked, and saved as an attachment to this page; the page then displays its own copy and no longer the external address, which the browser would not load here anyway.

It only fetches from publicly reachable addresses, never from internal networks, not even via a redirect. What arrives is recognized by its content, not by its file extension, and must not be larger than a regular upload.

Agents can do the same: via MCP, also via the narrow access for ChatGPT, and the AI in chat. With `exo_attachment_embed_urls`, they fetch up to six images in a single call and embed them right where you intend, such as after a specific paragraph; `exo_attachment_upload_url` fetches a single file. The AI in chat can only do this if web search is enabled in this workspace, and each image counts as one fetch of its run. If an agent writes the URL of an external image into a page, the warning mentions these tools to it. The AI in chat treats images fetched this way as content from the web: as long as writing after external content is blocked, which is the default, it will not change anything else on its own during this run. However, because fetching and embedding are a single step, the images are already on the page. If it has already researched the web beforehand, writing is already blocked, and it suggests the change instead.

- **Where:** In the editor: / and then “Image from the web”.
- **For agents:** `exo_attachment_upload_url`, `exo_attachment_embed_urls`

<a id="videos-abspielen-und-weitergeben"></a>

### Play, seek, and selectively share videos

**A video on a page starts immediately and can be scrubbed to any point, even if it is several gigabytes in size. This applies to MP4, WebM, and iPhone videos (.mov). You can share it with specific people by sharing the page with them; this does not make it public. Downloads come straight from storage.**

The player only ever fetches the chunk of the movie that it currently needs. That is why a large video starts immediately, and if you jump to the end, it loads the end instead of everything before it. This also applies to audio.

To show a private video to a specific person, share the page it is on with their account (read access is enough, as is “Only this page”). They will then see it under “Shared with me” and play it using their own login. Anyone who has not had the page shared with them cannot access the video, not even via its URL.

Every chunk the player fetches is checked anew. If you revoke the share, the video stops for that person at the next chunk, not only when they close the page.

Downloading happens directly from storage: clicking on a file or on “Download” receives, after permission checks, an address valid for five minutes, and the file is delivered from there instead of passing through the eXocortex server. A download that starts within this window will run to completion. Agents retrieve the same address using `exo_attachment_download_url`, for instance to resume downloading a large video.

You upload iPhone videos (.mov) just like any other video. Whether your browser plays them depends on how the iPhone saved them: Safari always plays them, while Chrome, Edge, and Firefox play most of them. If your browser cannot play a video or only plays the audio, the video block displays a notice with a download button instead of a black box. Nothing is converted; the file remains unchanged. Whether a file is truly a video is verified by its content, not its file extension.

- **Where:** Drag a video onto a page or insert it via the / menu; share it using Share at the top of the page.
- **For agents:** `exo_attachment_download_url`

<!-- /features -->

## Text out of files

<!-- features: texterkennung office-dateien-lesen lange-anhaenge-nach-gliederung-lesen -->

<a id="texterkennung"></a>

### Text from PDFs, including scans

**Text is extracted from an uploaded PDF, locally via Docling, even from scans. If Docling is currently unreachable, the file waits and is retried for up to 24 hours. The text is readable and can be corrected by hand, and a chip row on the PDF displays the title, author, and page count from the file’s metadata.**

When you upload a PDF, text recognition starts in the background; you can keep working. Reading is done locally on this server using Docling, which also handles scans and multi-column layouts. If Docling does not respond, the PDF shows “Waiting for text recognition”, and eXocortex retries with increasing intervals for up to 24 hours. If it still fails, it indicates that the file could not be read, and you can try again. The admins of this installation receive a push notification when such an issue occurs, and a second one when text recognition is working again. The entire text is saved up to five million characters; if a PDF is even larger, the file indicates after which page its text ends. A paid model as a fallback is only available if an admin explicitly enables it; each call is then recorded in the usage overview.

Below the PDF block sits a bar you use to read the recognized text, trigger recognition again, or correct the text by hand if a scan produced nonsense. The fact that the text also appears in search is explained under “Include attachments in search”.

A chip row on the block shows the title, author, and page count from the file’s metadata. Those come from a dedicated local reader, because no recognition engine delivers both at once. How large a file may be and whether recognition runs at all are settings.

If you upload many files at once, such as during an import, eXocortex reads them one after another and queues them up: anyone uploading a single PDF in the meantime still gets processed right away, and two imports take turns. You can see how far along it is in the workspace overview below the title: how many files are still in the queue, how many were read in the last hour, and roughly how much time is left. Docling receives only part of this server’s computing power so that everything else stays smooth.

- **Where:** The bar below a PDF block. The progress of multiple files: the workspace overview.
- **Settings:** `ai.pdfExtractionEnabled`, `ai.pdfExtractor`, `ai.pdfExtractorFallbackEnabled`, `ai.pdfMaxBytes`
- **For agents:** `exo_attachment_read_text`, `exo_attachment_reextract_text`, `exo_attachment_correct_text`

<a id="office-dateien-lesen"></a>

### Text from Word, Excel, PowerPoint, and more

**When you upload a Word, Excel, PowerPoint, OpenDocument, RTF, EPUB, or CSV document, its text is extracted just like with a PDF: you can read it, correct it, search it, and show it to the AI.**

Twelve formats in total, including the legacy .doc, .xls, and .ppt files. Conversion happens entirely on this server, in milliseconds and without model costs; nothing is sent outside. Tables stay tables, headings stay headings.

Beneath the file block sits the same bar as for PDFs: view text, re-import, correct manually. If a file is password-protected or corrupted, that is exactly what it says, instead of silently failing in the background.

What a file is recognized by is its content, not its extension. That was necessary here because a docx is a ZIP archive inside: without a look inside, it would have ended up as an archive and would never have been offered text recognition.

- **Where:** The bar below a file block.
- **Settings:** `ai.officeExtractionEnabled`, `ai.officeMaxBytes`

<a id="lange-anhaenge-nach-gliederung-lesen"></a>

### Targeted reading of long PDFs: first the outline, then the pages

**A long PDF no longer responds to an agent with its entire text or its beginning, but with its outline by page, each with its size and first line. After that, it only reads the pages it needs, just as it reads only the section of a large page.**

Previously, the text of an attachment always arrived in full—for a thick report, well over one hundred thousand characters at once. Now, an agent receives the text up to around ten thousand characters, and above that, an outline: page 1, page 2, and so forth, each with its size and its first line. With a page range, it then reads exactly the part that answers a question. If it is looking for a specific name or term, it searches for it directly and is told the pages where it appears, each along with the surrounding line.

Where pages are not known, such as in a Word document, manually corrected text, or a PDF read before November 28, 2026, the text is structured by its headings and otherwise by paragraphs. An older PDF gets its pages as soon as text recognition is run again.

This applies to the AI in chat just as it does to agents via MCP. If you attach a long PDF in chat, the AI first sees part of it and specifically looks up the relevant pages for a question about a later section, instead of loading the entire document. The content remains labeled as content of the file, including the outline.

- **Where:** Invisible to you: it changes how agents and the AI in chat read long files.

<!-- /features -->

## Capturing

<!-- features: eingang web-clipper -->

<a id="eingang"></a>

### Inbox and quick capture

**Ctrl+E opens a small field where a thought can be captured immediately, without having to decide where it belongs. It lands on the inbox page, and sorting it out happens later with filing suggestions.**

Ctrl+E opens a field over whatever you are currently doing; you type and press Enter. The question of where it belongs is deliberately not asked: that hesitation is the reason notes stay unwritten. The captured note becomes a page under the inbox, with the first line as its title.

The inbox is itself a completely normal page, identified by a flag, not by its title. It is created automatically upon first capture, you can rename it, move it, and give it an icon, and there is exactly one per workspace.

Tidying up happens later using the built-in tools: ask for a filing suggestion, move it, done. Agents capture notes via `exo_capture` and read the inbox via `exo_inbox`, turning a note from chat into a page without anyone needing to name a location.

- **Where:** The “Capture” button at the top of the navigation.
- **Keys:** `Ctrl+E`
- **For agents:** `exo_capture`, `exo_inbox`

<a id="web-clipper"></a>

### Clipping and sharing pages from the browser

**Via /teilen, eXocortex accepts the address, title, and selected text of a web page, either as a bookmark or with the full retrieved article. On Android, eXocortex appears directly in the share menu when installed as a PWA.**

On your phone, you install eXocortex as an app via the browser menu; after that, it appears in the share menu alongside other apps, and a shared article lands as a page in your inbox. On your computer, you add a bookmark pointing to the same address; clicking it captures the address, title, and selected text of the page you are currently on.

The clip is an ordinary capture with a source header at the top, so it is a normal page. By default, only what the browser sent along is saved—that is the bookmark with your selection. If you want the full article, you turn that on when clipping; the page is then retrieved and its text is stored with it.

The same address checks apply to retrieval as to web research, so internal addresses are rejected, even after a redirect. And `exo_clip` carries the same restriction as read web content, preventing a run from clipping first and then reading back the external text past the restriction.

- **Where:** The phone’s share menu, or a bookmark with the clipper address.
- **For agents:** `exo_clip`

<!-- /features -->

## Moving in

<!-- features: notion-import -->

<a id="notion-import"></a>

### Migrate from Notion

**Bring in a Notion export all at once: upload it, see what’s inside in the preview, deselect subtrees and file types, and start. Pages arrive with title, text, formatting, and hierarchy under a new page, databases with their columns and rows, files and images as attachments, and links point to the new pages.**

Export in Notion using the “Markdown & CSV” format and upload the ZIP in the dialog, even if it is several gigabytes in size. eXocortex reads the archive directly from memory without extracting it anywhere, and then shows the export tree with the count and size for each branch.

Whatever you deselect is left out, along with everything beneath it. The import runs in the background; the dialog displays progress and a list of anything that didn’t work. You can cancel it and continue later with “Resume”; pages already imported won’t be duplicated.

A database from Notion becomes a database here: numbers, dates, checkboxes, URLs, and selects with their values are recognized, relations become real relations if the linked database is included; everything else (people, formulas) comes in as text. Each row becomes a page with its own text and subpages.

Agents and the AI in chat follow the same path: `exo_notion_import_create` with the uploaded ZIP file, `exo_notion_import_entries` for the preview, `exo_notion_import_start`, then `exo_notion_import_get` for progress, along with \_cancel and \_retry.

Files and images become attachments on their page and appear right where Notion showed them: images as an image, PDFs and other files as a file block. Their text is recognized just like with any upload and is searchable afterwards. You can exclude files before starting by type (such as all videos) or size. Links between imported pages will point to the new pages; a link to something that wasn’t included remains text marked “not imported”.

Notion splits large exports into multiple ZIP files (…-Part-1.zip, …-Part-2.zip): select them all at once, and they will be read as a single export. Any ZIP inside a ZIP will also be opened. If your workspace has a storage limit and the selected files do not fit, the dialog will tell you how much is missing before starting. If the import is interrupted halfway through, even if the server restarts, it will resume right there without creating duplicate pages.

- **Where:** In the page menu (⋯ at the top right) “Import from Notion…”, or Ctrl + K and “Notion”.
- **For agents:** `exo_notion_import_create`, `exo_notion_import_list`, `exo_notion_import_get`, `exo_notion_import_entries`, `exo_notion_import_start`, `exo_notion_import_cancel`, `exo_notion_import_retry`

<!-- /features -->

## For agents

<!-- features: agenten-datei-hochladen agenten-bilder-ansehen -->

<a id="agenten-datei-hochladen"></a>

### Agents upload local files directly

**An agent with a photo or PDF stored locally sends it directly to eXocortex instead of hosting it on another website first. To do this, it gets an upload URL valid for ten minutes and exactly once.**

Previously, an agent with a file on its hard drive had two poor options: write out the file itself as Base64 text, which doesn’t work for a photo, or host it publicly somewhere and pass the URL. This led to images ending up on third-party projects and websites. Now the agent asks for an upload URL using `exo_attachment_upload_ticket`, and its script sends the file straight there.

The URL is valid for ten minutes and for exactly one upload. The upload runs with the permissions of the agent that retrieved it: if its token is revoked in the meantime, or if it loses write access or the page, the door stays shut. If an upload fails, for instance because the file type isn’t allowed, the URL remains valid for a second attempt.

Afterwards, the file is a regular attachment, checked and stored just like one you drag into the editor. Using `exo_attachment_upload_ticket_get`, the agent can check whether the file arrived and receives the URL to embed it in a page.

- **For agents:** `exo_attachment_upload_ticket`, `exo_attachment_upload_ticket_get`

<a id="agenten-bilder-ansehen"></a>

### Agents view images and retrieve files

**An agent can retrieve an image attachment as an actual image and view it, such as a screenshot or a before-and-after comparison. For other files like PDFs, it retrieves them via a download address that is valid for ten minutes and exactly once.**

Previously, an agent only saw the address and file name of an image on a page. With `exo_attachment_read_image`, it gets the image itself: a model that understands images can then actually examine it. Small images arrive unchanged pixel by pixel, large ones are scaled down, and the agent learns by how much.

The built-in AI works with text. When it retrieves an image, an image model describes it for it: the selected model itself if it sees images, otherwise the companion model for images. If neither is configured, it says so instead of guessing.

For anything that does not belong in the conversation, there is `exo_attachment_download_ticket`: a one-time download address for the agent’s script, for example for a PDF or the original of a photo. It is retrieved using the permissions of the agent that fetched it, at the time of retrieval. A revoked token or a revoked page closes the door immediately.

- **For agents:** `exo_attachment_read_image`, `exo_attachment_download_ticket`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
