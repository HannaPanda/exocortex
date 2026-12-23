# Pages and the editor

A page is the unit everything else is made of. You write in blocks: a paragraph,
a heading, a list, a table, a picture. Several people can write on one page at
the same time, and nothing has to be saved.

![A page about a rainwater harvesting pilot open in the editor, with a goal box, collapsible headings and a task list.](../images/readme/page-editor.webp)

## First steps

1. Choose **New page** in the navigation and type a title.
2. Press `Enter` and write. Type `/` for the list of blocks: headings, lists,
   tables, callouts, code, files, databases.
3. Select words to format them or to link them. `[[` links another page.
4. Drag the handle left of a block to move it, or press
   `Ctrl + Shift + arrow key`.
5. Took a wrong turn? `Ctrl + Z` takes back your last step, the
   [page history](collaboration.md#seitenverlauf) everything older.

Markdown works as you type: `# ` makes a heading, `- ` a list, `[] ` a task,
three backticks a code block.

## Who may do what

Guests read. Members, admins and owners write. A page shared with you by itself
follows the right the share carries
([Sharing and publishing](sharing-and-publishing.md)).

## Writing

<!-- features: seiten-editor bloecke textmenue-ohne-markierung link-menue linktitel-beim-einfuegen seitenlink-kopieren emoji-per-doppelpunkt kurzzeichen-in-symbole rechtschreibpruefung zeile-nach-dem-letzten-block -->

<a id="seiten-editor"></a>

### Write pages, collaboratively in real time

**Every page is a block editor that multiple people can edit at the same time. Text is saved continuously, even if the connection briefly drops, and merges back together automatically afterwards.**

There is no save button and no edit mode. You click a page in the navigation and start typing; every keystroke is sent to the server as a tiny change and from there to everyone who has the same page open. A paragraph, a heading, an image: everything is a block, and blocks can be grabbed by the handle on the left, rearranged, converted, and deleted.

The editor keeps working even if your connection drops. Your changes stay in the browser and merge with whatever happened elsewhere in the meantime once you reconnect. Because merging works per character rather than per file, no conflict copies are created: two people can edit the same paragraph without overwriting each other.

This exact state is the original. Markdown, plain text, and the search index version are derived from it and rebuilt at any time, which is why an agent using `exo_page_write` can edit the very page you are working on, and you see the change immediately in the open editor.

- **Where:** Click a page in the navigation.
- **For agents:** `exo_page_create`, `exo_page_read`, `exo_page_write`, `exo_page_rename`

<a id="bloecke"></a>

### Blocks via the slash menu

**A slash in the middle of text opens the block list: headings, task lists, callout boxes, columns, code, formulas, tables, embeds, table of contents, and collapsible sections. An existing block can be turned into another one via its menu.**

You type “/” and then two or three letters of what you want; the list filters along, and Enter inserts the block. The selection includes text, three heading levels, quote, code block, divider, bullet list, numbered list, task list with checkboxes, table, image, video, audio, arbitrary files, bookmarks, embedded web pages, formulas in LaTeX, two columns side by side, collapsible sections, table of contents, breadcrumbs, links to other pages, and embedded databases.

Callout boxes are a block called “Callout”: an icon at the front, a small heading above it, and a border in a color of your choice around the outside. They are the usual way to write a warning so that it stands out when skimming.

A block that is already there does not need to be deleted and typed again. Via the handle to the left of the block, you reach “Turn into another block”: three paragraphs become a bullet list, a bullet list becomes a task list, a paragraph becomes a heading. The same list powers the slash menu, the transform menu, and block actions so they do not drift apart.

- **Where:** Type “/” in the editor, or open the menu to the left of a block.

<a id="textmenue-ohne-markierung"></a>

### Bold, link, color, and emoji without selecting text

**Everything the floating text menu can do on a selection is also available at the cursor position: under “Inline”, the slash menu offers Bold, Italic, Underline, Strikethrough, Code, Superscript, Subscript, Link, Color, Emoji, and Comment.**

The floating text menu only appears when text is selected. If you want to start typing in bold from the cursor or insert a link right there, simply type “/” followed by a few letters—such as “/bold” or “/link”—and press Enter to select it. Bold, italic, and the other styles apply to what you type next, just like pressing the bold button in any word processor without a selection. Once you move the cursor away, the styling turns off again.

“Link” opens the same input at the cursor as the text menu: enter a web address or page title, and matching pages are suggested. Because nothing is selected, the link is inserted with its own text: the page’s title or the URL as you typed it. “Color” opens text and background colors for what you type next, “Emoji” opens the emoji picker, and “Comment” starts a comment on the block where your cursor is located.

Everything works without a mouse: use arrow keys and Enter in the slash menu and opened pickers; Escape brings you right back to your text. On mobile, type “/” on the on-screen keyboard and tap the item. “Turn into another block” is not in the slash menu (those are the block items above it), nor is “Send to AI”, which requires selected text; the AI chat is already aware of the open page anyway.

- **Where:** Type “/” in the editor and choose under “Inline”, for example “/bold”, “/link”, “/color”, or “/emoji”.

<a id="link-menue"></a>

### Link menu: open, copy, edit

**If you hover over a link in the text, a small menu appears below it. It displays the address and offers open, copy, edit, and remove options—both for web links and for references to pages and sections.**

The same menu also appears at the link when the cursor is inside it, such as after using the arrow keys. A web link always opens in a new tab, a reference to a page here in the same tab, or in a new one with Ctrl or the middle mouse button. The menu is an additional way and doesn’t take any away.

Copying puts an address on the clipboard that also works outside of eXocortex: for a link to a page, its address; for a section, the page’s address with the section anchor. If you paste such an address back into a page, it turns back into a reference.

Without a mouse: move the cursor into the link using the arrow keys, Tab jumps into the menu, the arrow keys navigate inside it, and Escape returns to the text. On mobile, tapping the link places the cursor inside it, and the menu appears with an open option. On a page where you only have read access, the menu offers open and copy.

- **Where:** In the editor, hover over a link with the mouse or place the cursor inside a link.

<a id="linktitel-beim-einfuegen"></a>

### Pasted web addresses show the page title

**When you paste a web address into a page, after a moment the title of the website appears as the link instead of the long address. With Ctrl+Z you get the address back, and you can switch between title and address at any time in the link menu.**

The address is pasted immediately as a link. eXocortex then reads the title of the website, and as soon as it is available, it becomes the link text; the destination remains the address. A subsequent Ctrl+Z only undoes the title and leaves the address in place.

If there is no title, the page does not respond within five seconds, or you have already modified the link in the meantime, the address remains as it is. If you had selected text before pasting, your text becomes the link and stays.

In the menu on the link (hover with the mouse or place the cursor inside), you will see “Title as text” or “Address as text”, depending on what the link is currently showing. Addresses from eXocortex itself continue to turn into references to the page.

The server reads the title, never your browser, and only from publicly reachable addresses; it fetches only the head of the page and nothing else. Agents get the same title using the `exo_link_title` tool. The AI in chat only gets it if web search is enabled, and each title counts as one fetch of its run.

- **Where:** When pasting a web address into a page, and in the menu on any link.
- **For agents:** `exo_link_title`

<a id="seitenlink-kopieren"></a>

### Copy link to a page

**In the menu at the top right of every page, “Copy link” copies the page’s address with a single click. Pasted into another page, it turns into a link with the page’s title; in AI chat, the AI knows which page you mean and can read it.**

The three dots at the top right open the page menu; the first entry is “Copy link”. “Link copied” briefly appears next to the menu, and the address is in your clipboard. You can do the same via Ctrl+K and “Copy link to page”.

When you paste the address into a page, the page’s title appears as a link, just as if you had inserted it with “\[\[”: it stays intact if the page is renamed, and the page lists it under its backlinks. If you had selected text beforehand, that text becomes the link. A link to a section or a page from another workspace remains a standard link, but it will also be named after the page.

In AI chat, having the address in your message is enough: the AI learns which page it is and reads it if your question needs it. This works for pages in your workspace and for pages shared with you; the chat cannot reach a page from another one of your workspaces, and the AI will tell you if so. Unlike a pinned source, the page does not stay permanently attached to the chat.

If you are reading a page shared with you, you copy the address where you open it yourself. Anyone not allowed to view the page cannot see it via the link either, and when pasting, it remains a plain address for them, without a title.

- **Where:** Page menu at the top right (the three dots), “Copy link”.

<a id="emoji-per-doppelpunkt"></a>

### Emojis while typing with a colon

**Type a colon after a space, and eXocortex immediately suggests popular emojis—in the page editor and in the AI chat input field. Type a few letters after it to search in your language and using familiar shortcodes like “tada” or “+1”.**

The colon alone opens a list of your recently selected emojis and the most popular ones like ✅, 💡, or 👍. Keep typing, for example “:heart” or “:thumbs”, and the list narrows down with each letter. Use the arrow keys to navigate, Enter or Tab to insert the highlighted emoji (or the first one if you haven’t used the arrow keys), a click works too, and Escape closes the list without changing anything. If you type out a full shortcode including the closing colon like “:tada:”, the emoji appears immediately. The names come from the Unicode data (CLDR) in the language you use eXocortex in, and your selection also ends up under “Recently used” in the emoji picker.

A colon in the middle of text remains a colon: after a digit like in “12:30”, after a letter like in “https://” or “Note:”, and anywhere in code blocks and inline code, nothing opens. If a parenthesis follows the colon like in “:)” or a space, the list closes right away. As long as it is open, Enter belongs to it: if you want a new line or want to send the chat message after “:D”, close the list first with Escape.

The emoji is written into the text as an ordinary character. It therefore survives Markdown export, is found by search, and looks the same to agents as it does to you.

- **Where:** Type a colon after a space or at the beginning of a line in the page editor and in the AI chat input field.

<a id="kurzzeichen-in-symbole"></a>

### Shortcuts like (/) turn into symbols

**When you type (/) in a page’s text, it turns into ✅ as soon as the bracket closes, just like in Jira. Pressing Ctrl + Z right after brings the brackets back. You can turn it off under Settings → Editor.**

The editor recognizes these shortcuts: (/) ✅, (x) ❌, (i) ℹ️, (?) ❓, (+) ➕, (-) ➖, (y) 👍, (n) 👎, (!) ⚠️, (\*) ⭐, (on) 💡, and (flag) 🚩. They only work in lowercase, so (X) remains unchanged.

Only what you type is converted. Text you paste, text an agent writes, and anything inside a code block or inline code stays as it is—as does a shortcut immediately following a word or number, so f(x) remains a function. If you wanted to keep the brackets, press Ctrl + Z (or Backspace) right away.

Nothing is converted in the AI chat input field: whatever you write there is read by a model, which understands (x) just as well as ❌.

If you often write lists like (i), (ii) or formulas with (x), turn it off under Settings → Editor, or with Ctrl + K (“Stop converting shortcuts into symbols”). This setting belongs to your account and applies across all devices. Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as symbolShortcuts (true or false).

- **Where:** In the editor while writing. Turn off under Settings, Editor, or in the command palette.

<a id="rechtschreibpruefung"></a>

### Spell check in your language

**Your browser underlines typos in the text of a page, in the page title, and in the AI chat input field. Under Settings → Editor, you choose which language you write in, or turn off the check. Without your own choice, the interface language applies.**

Checking happens solely in your browser, using its own dictionaries. eXocortex does not send any text to another service for this. You can correct an underlined word by right-clicking it: suggestions appear there, and you can also add the word to the dictionary.

How well the language choice works depends on your browser. Firefox checks in the chosen language once its dictionary is installed (right-click, Languages, Add dictionaries). Chrome and Edge check with the languages enabled in their own settings, and barely follow this choice. Safari follows the operating system. Variants such as German (Switzerland) without ß or English (United Kingdom) are also available.

The setting belongs to your account and applies on every device. With Ctrl + K, you can also toggle the check on and off (“Disable spell check”). Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as spellcheck (true or false) and spellcheckLanguage (a language code like de-CH, or null for the interface language).

- **Where:** In the editor, in the page title, and in the AI chat. Configure under Settings, Editor, or in the command palette.

<a id="zeile-nach-dem-letzten-block"></a>

### Keep writing after the last block

**If a page ends with an image, table, code block, database, PDF, heading, or a paragraph with text or a link, an empty line remains free below it. Clicking into it or pressing Down arrow at the end of the page creates a paragraph there, and you can just keep writing.**

Click below the last block on the page. The cursor then sits in a new, empty line. It works just the same with the keyboard: a selected image or embed at the bottom of the page, the last line of a code block, the last table row, or the end of the last paragraph, then Down arrow.

The line is only created once you use it. Simply opening a page does not write anything into it, and if the page already ends with an empty line, a second one is not added. If there is a list above the image, the new line offers to continue it with Tab as usual.

- **Where:** In the editor, click below the last block on the page, or press Down Arrow at the end of the page.

<!-- /features -->

## Lists

<!-- features: aufzaehlung-fortsetzen listen-ebenen listen-sortieren -->

<a id="aufzaehlung-fortsetzen"></a>

### Continue lists after an image

**If an image, quote, or table follows a list, the empty line below offers to continue the list: a faint bullet shows where the next item would be, and Tab turns it into a real one. If you just start typing, the line stays a normal paragraph.**

Click into the empty line below the image. If it belongs to a list above, it faintly shows the bullet of the level where the new item will land (the next number for a numbered list, an empty checkbox for a task list) and the hint “Tab: Continue list”. Pressing Tab turns it into the next item; the image stays where it was. Ctrl+Z undoes this in a single step.

It continues the last list before the line, as long as there are at most two blocks in between and no heading. Directly below the list, the new item lands on the level of the last item, even in a sublist; across an image, on the level of the list next to the image. A numbered list continues counting, a task remains a task. If the image is inside an item and the empty line is below it, the line becomes the next item of that same list.

The suggestion is only a preview and does not end up in the document. If you deliberately want to start a new list, type “- ” or “1. ” as before. In tables, Tab continues to move to the next cell, and within a list, Tab indents an item as usual. If you want to go back after all, Backspace on the empty line directly below a list removes the line with a single press and places the cursor at the end of the last item.

- **Where:** In the editor, click into the empty line below an image that follows a list, and press Tab.

<a id="listen-ebenen"></a>

### Recognizing list levels by bullet style

**Indented bullet lists use a distinct symbol for each level: a disc, a circle, a square, and then repeating. Numbered lists count with letters on the second level and Roman numerals on the third. That way you can see at a glance how deep an item is nested.**

A bullet list starts with a solid disc, its sub-items have an open circle, the next level has a small square, and starting from the fourth level it begins again with the disc. A numbered list counts 1., 2., 3. on the outside, a., b., c. underneath, and i., ii., iii. one level deeper. Every list counts as a level, including task lists: a bullet list under a task therefore starts with the circle.

Task lists keep their checkbox on every level. Nothing changes in the content: the symbols are just visual styling, and in Markdown, when copying, and for AI and MCP, a list stays what it was. In the editor, in reading view, in an embedded section, when printing, on a public link, and in responses in AI chat, the symbols look the same, and the faint bullet when continuing a list shows the symbol of the level where the new item will land.

- **Where:** Indent a bullet list or numbered list with Tab in the editor.

<a id="listen-sortieren"></a>

### Sort lists and move completed tasks to the bottom

**Checked-off tasks recede into the background: their text is dimmed and struck through, but remains easily readable. Use a list’s handle to re-sort it once: alphabetically, numerically, or by date, in ascending or descending order, and for tasks with completed items moved to the bottom.**

As soon as you check a box, the line dims and gets crossed out. Anything indented under a completed task belongs to it and dims as well; however, a subtask that is still open stays in full font weight, because it is still to be done. Whether a task is completed continues to be conveyed by the checkbox itself, including to screen readers.

To sort, open the menu at the six-dot handle next to a list item and select “Sort list”. “Alphabetical” sorts by text, ignoring capitalization; “By number” by the first number in the item; and “By date” by the first date in it (such as 9.12.2026, 09.12.26, or 2026-12-09, optionally followed by a time). All three options are available in both directions: A to Z or Z to A, smallest or largest number first, oldest or newest date first. Items without text, numbers, or dates are placed at the end in both directions. In a task list, “Completed to bottom” moves checked-off tasks behind open ones without changing the order within either group. This works for bullet lists, numbered lists, and task lists.

Only the list containing the item is sorted, and each item takes its sub-items with it. Sorting is a one-time step rather than a permanent mode: nothing jumps away the next time you check a box, and Ctrl+Z undoes it in a single step. Links to individual items continue to work afterward.

- **Where:** In the editor, in the handle menu of a list item under “Sort list”.

<!-- /features -->

## Selecting and moving blocks

<!-- features: block-am-griff-markieren bloecke-mit-rahmen-markieren bloecke-verschieben aktiver-block-am-rand -->

<a id="block-am-griff-markieren"></a>

### Select and delete a block using its handle

**Clicking the six-dot handle visibly selects the block next to it, and Delete removes it immediately, even while the menu is still open. Images, formulas, PDFs, and databases show their selection just as clearly.**

The selected block gets the same amber background as blocks you select with a drag box in the margin. This lets you see which block the menu affects. An image, a formula, a PDF, a database, or a divider that you click is highlighted in the same way: an amber border appears around an image.

Delete or Backspace deletes the selected block, whether the menu is open or not. Escape only closes the menu, the selection remains, and the next press of Delete deletes the block. This applies to every block, even a table, a list, or a long text: there is no confirmation prompt, just like when deleting via the menu. Ctrl+Z restores the block completely.

- **Where:** In the page editor, click the handle to the left of a block.

<a id="bloecke-mit-rahmen-markieren"></a>

### Selecting blocks with a marquee

**Click and drag in the empty margin to the left or right of the text: a selection box appears, and all blocks it touches are selected. You can then delete, copy, move, or convert the selected blocks into a different block type.**

As you drag, exactly the blocks that will be selected upon release are highlighted. A list item always includes its sub-items. If the marquee touches a paragraph and a list item below it, the entire list is included, because a selection can only span blocks on the same level. If you drag to the top or bottom edge of the page, it auto-scrolls. Escape cancels, and everything remains as it was.

Once released, standard actions apply to the selected blocks: Delete or Backspace removes them, Ctrl+C and Ctrl+X copy and cut them, Ctrl+Shift+Up or Down arrow moves them together, dragging the handle of any selected block moves them all to another position, and “Convert” in the bar above the selection turns them all into headings, for example. Ctrl+Z undoes each step.

Clicking in the margin without dragging places the cursor in the adjacent line as before. Selecting itself does not change anything on the page; anyone writing in it at the same time will not see it. The marquee is not available on mobile or with a stylus, where dragging in the margin scrolls the page as usual.

- **Where:** In the page editor, click and drag in the empty margin next to the text.

<a id="bloecke-verschieben"></a>

### Move blocks and list items

**Drag a block by the handle to its left to move it somewhere else, including an individual list item along with its sub-items. A line shows where it will land as you drag, and its indentation indicates the level.**

Grab the block by the six-dot handle and drag it up or down. The dragged block turns pale, and an amber line appears between blocks: that is where it will land when released. Where nothing can be dropped, no line appears, and nothing happens.

For lists, the line also indicates the level. If you drag the mouse to the right while moving, the line indents and the item becomes a sub-item of the one above it; dragging to the left outdents it, and the item leaves the sub-list. The line behind or below which it lands is highlighted, and the levels to which you could still drag it are faintly visible before the line. A numbered item stays numbered, a task stays a task, and the numbering continues automatically and correctly after dropping. If you drag a regular paragraph between two list items, the list splits there: the items before and after remain two lists of the same kind, with the paragraph in between.

Without a mouse, you can use Ctrl+Shift+Pfeil hoch or runter: the block containing the cursor swaps places with its neighbor. If it is already at the very top or bottom of a list, a quote, or a callout, the next press pulls it out: a sub-item outdents one level, a list item turns into a normal paragraph, and its sub-items remain as a list below it. Coming from outside, on the other hand, a block jumps over an entire list, quote, or callout instead of sliding inside. The same two actions are available in the handle menu as “Move up” and “Move down”. Every move can be undone in a single step with Ctrl+Z.

- **Where:** In the editor, drag by the handle to the left of a block, or use Ctrl+Shift+Pfeil hoch and runter.

<a id="aktiver-block-am-rand"></a>

### Marker in the margin where the cursor is

**While you write, a subtle line appears in the left margin next to the block containing the cursor. This helps you instantly spot where you are on a long page or in nested lists.**

The line is as tall as the block the cursor is in: in a list, the item you’re writing; in a table, the paragraph in the cell; in a code block, only the line the cursor is on (even if it wraps, across all of its wrapped lines, matching the line number). It follows the cursor even when you move with the arrow keys, and it doesn’t shift anything in the text.

It only appears while you are writing in the text. If you click elsewhere, such as in the sidebar or a menu, it disappears, and it does not show up on pages you can only read. It remains understated, distinct from the colored highlights that mark an agent’s changes or comments.

Under Settings → Editor, you can turn it off and on again, or with Ctrl + K (“Hide cursor margin marker”). Agents read and update this setting via `exo_me_preferences` and `exo_me_preferences_set`, as activeBlockMarker (true or false).

If you still lose track of the cursor in long paragraphs, set the marker height under Settings → Editor to “Line with cursor” (or with Ctrl + K: “Cursor marker on line only”). The bar will then only appear next to the line you are currently typing in, and moves along as you type, text wraps, or the window gets narrower. Agents configure this as activeBlockMarkerSpan (block or line).

- **Where:** In the editor while writing. Turn off under Settings, Editor, or in the command palette.

<!-- /features -->

## Callouts, code and diagrams

<!-- features: hinweisbox zeilennummern-im-codeblock code-aufraeumen diagramme -->

<a id="hinweisbox"></a>

### Callout boxes with icon, heading, and color

**A callout is a box with an icon at the front, a small heading, and a colored border. What it means is conveyed by the icon and heading, not color alone, so it stays readable even with color vision deficiency.**

Type “/Callout” or turn a block into a callout using its handle. It starts with the lightbulb. Clicking the icon opens the selector: search and choose a different emoji, freely type a heading or pick a suggestion like “Warning”, “Tip”, or “Important”, and set the border color. Clicking the heading opens the same selector.

Without a mouse: pressing Tab in the callout’s text jumps to its icon, Enter opens the selector, and Escape or Shift+Tab takes you back to the text. Every change can be undone with Ctrl+Z.

The five previous callout types have been adopted: Info now has the info symbol and a blue border, Note has the notepad, Success has the green checkmark, Warning has the yellow warning sign, and Danger has the red beacon light. Headings remain as they were. In Markdown export, a callout appears as “\> \[!warning\] ⚠️ Warning”, just as Obsidian knows it, and the old notation without an icon continues to be read.

- **Where:** In the editor via “/Callout” or “Turn into another block”; clicking the box’s icon opens the selector.

<a id="zeilennummern-im-codeblock"></a>

### Line numbers in code blocks

**When you hover over a code block, faint line numbers appear on the left. This lets you refer to “line 12” without counting. Under Settings → Editor, you can set them to always show or turn them off.**

The numbers are not part of the code: they are never included when copying, exporting as Markdown or PDF, or for agents, and the code remains saved exactly as it was. The space on the left margin stays reserved as long as line numbers are enabled, so the code does not jump when they appear.

A long line that wraps has only one number, on its first line segment. With “Always”, the numbers also appear on a printed page; with “On hover”, the page prints without them. There is no hover on mobile phones, so only “Always” helps there.

The setting belongs to your account and applies across every device and code block. You can also toggle it with Ctrl + K (“Always show line numbers in code blocks”). Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as codeLineNumbers (off, hover, or always).

- **Where:** In every code block on a page. Configure under Settings, Editor, or in the command palette.

<a id="code-aufraeumen"></a>

### Clean up code

**The brush icon in the top-right menu of a code block cleans up your code: trailing spaces and tabs are removed, as are blank lines at the beginning and end of the block. Ctrl + Z undoes everything in a single step.**

Only things that carry no meaning in any language are cleaned up. Indentation remains exactly as it is, including tabs and spaces, because Python, YAML, or a Makefile read them as structure. Blank lines within the code also remain untouched. Windows line endings are converted to standard ones.

Two languages preserve a bit more: In Markdown, two trailing spaces remain intact because they create a line break. A diff remains unchanged except for completely blank lines at the edges, because every character at the end of a line belongs to the patch.

It only affects that single block. You can also use Ctrl + K as long as the cursor is inside the code block (“Clean up code”). If there was nothing to do, the button briefly lets you know. Agents write the cleaned-up code using the usual writing tools, such as `exo_page_block_update` for that exact block.

- **Where:** In the top-right menu of every code block on a page, which appears on hover or when the cursor is inside the block, and in the command palette.

<a id="diagramme"></a>

### Diagrams from text

**You write a flow, a schedule, a pie chart or a mind map as a short text, and the page shows the finished picture. The AI can draw you one as well, in the chat and on a page.**

The diagram is a code block with the language “Diagram (Mermaid)”. While the cursor is in it, you see text and picture together, and the picture follows as you type. Otherwise only the picture is shown. “Show source” brings the text back, and a click on the picture enlarges it. If the text is not a diagram, the page names the line where the problem is.

The same picture appears in the chat, on shared pages and when you print from the browser. The Markdown export contains the text, which many other programs draw as well. The PDF created by eXocortex shows the picture too, in light colours for paper.

- **Where:** In the editor with /Diagram, or choose the language “Diagram (Mermaid)” in a code block. In the chat, simply ask for a diagram.

<!-- /features -->

## Pictures

<!-- features: bilder-gestalten bilder-bearbeiten bild-vergroessern -->

<a id="bilder-gestalten"></a>

### Image size, caption, border, and alternative text

**Clicking an image on a page opens a small menu above it. There, you can set the size (small, medium, large, or original), write a caption, toggle a thin border that sets the image apart from the page background, and describe the image in the “Alternative text” field for people who use a screen reader.**

Small, Medium, and Large are one-third, half, and three-quarters of the text column. Original shows the image at its own size, at most as wide as the column; this is how every image appears until you choose something else. The caption sits in small text beneath the image and is indexed for search. The alternative text is what a screen reader reads aloud instead of the image; a dragged-in or pasted image initially brings its filename, while one added via “/image” has none at all. If you leave the field empty, the image is treated as purely decorative and skipped.

Every change takes effect immediately for everyone viewing the page, and Ctrl+Z undoes it. Without a mouse: select the image using the arrow keys, press Tab to move into the menu, and press Escape or Enter to return to the image.

In Markdown export, the three attributes appear in curly braces directly after the image: size with small, medium, or large, border=true for the border, and caption with the caption in quotation marks. The same syntax applies to imports and for agents, and shared pages display the image the same way. The alternative text appears as usual in square brackets: !\[Floor plan\](…); empty brackets indicate decorative images. In PDF exports, the caption appears in italics beneath the image.

- **Where:** Click an image in the editor; the menu appears above the image.

<a id="bilder-bearbeiten"></a>

### Crop, rotate, and flip images

**An image on a page can be cropped, rotated by 90 degrees, and flipped directly in the editor without downloading and re-uploading it. The edited image replaces the old one on the page, while the original is kept.**

Click on the image and then on Edit in the menu above it. In the window, you can rotate left or right, flip horizontally or vertically, and drag the crop frame by its corners or move it as a whole to the right spot. Apply inserts the result into the page.

Cropping is performed on the server using the full-resolution original, not the downscaled preview. The result is a new file on the same page in the same format; the original remains unchanged. Ctrl+Z instantly restores the old image, and it remains available in the page history.

Agents can do the same with `exo_attachment_edit_image`: rotation, flipping, and a crop specified in fractions of the image. Afterwards, they insert the new image URL into the image block. Arrows, numbering, and blurring areas are not yet supported.

- **Where:** In the editor, click on an image, then click Edit in the menu above the image.
- **For agents:** `exo_attachment_edit_image`

<a id="bild-vergroessern"></a>

### Enlarge and zoom into images

**Clicking an embedded image opens it large over the page. There you can zoom in well beyond screen size and pan the image around to read details in screenshots, diagrams, or maps.**

The image fits completely on the screen at first. You can zoom in with plus and minus at the bottom, with the mouse wheel, on the trackpad, or with two fingers on your phone; a double-click jumps to the spot you point at. Once the image is larger than the screen, you can drag it with the mouse or your finger, and it always stays in view.

Close it using the cross in the top right, with Escape, or by clicking next to the image. The page behind it stays where it was and does not scroll along.

On a page you are currently editing, the first click only selects the image so you can delete or move it as before. The second click or a double-click opens it large. In embedded snippets of other pages and on shared pages, the very first click opens it.

- **Where:** Click an image on a page.

<!-- /features -->

## Icon, cover and width

<!-- features: seiten-layout seitensymbol-vorschlagen titelbild-menue titelbild-aus-der-seite -->

<a id="seiten-layout"></a>

### Icon, cover image, and page width

**A page gets an emoji or icon, a cover image, and a width (narrow for running text, wide for tables). The cover image can also be generated by an image model, if one is configured.**

Hover over the area above the page title: the buttons for icon, cover image, and width appear there. The icon is an emoji from the picker or an uploaded image, and reappears wherever the page is referenced—in the navigation, search, and links. For a page you look up every day, an icon is faster than its title.

Width has two settings: narrow keeps lines short enough for running text to read comfortably; wide uses the full window and is intended for tables, calendars, and databases. The setting belongs to the page, not to you, so everyone sees it the same way.

If an image model is configured, “Generate with AI” paints a cover image based on your description—or optionally from what the page is about—instead of you having to search for one. Without a configured model, only this single option is missing; gallery, upload, and link remain available.

- **Where:** Buttons appear above the page title on hover.
- **Settings:** `ai.imageGenerationEnabled`, `ai.imageModelSlug`
- **For agents:** `exo_page_set_cover`, `exo_page_set_layout`, `exo_page_generate_cover`

<a id="seitensymbol-vorschlagen"></a>

### Suggest page icon from content

**In a page’s icon picker, “Suggest from content” suggests a few fitting icons, mixing emoji and drawn icons. Clicking one sets it; nothing changes beforehand.**

A small model reads a condensed overview of what the page is about: the title, the headings as main topics, and the summary or the beginning. Code, formulas, and attachments are never included. The suggestion costs little and counts under “Suggestions” in the usage overview, paid for by the page’s workspace (on a shared-only page, by your own).

If AI is turned off, a model is missing, or it does not respond, a single sentence below the button explains why. Drawn icons take the color selected at the top of the picker. Agents request the same using `exo_page_icon_suggest` and set the icon with `exo_page_set_layout`.

- **Where:** In the icon picker: click the page icon or “Add icon” above the title, the icon in the page tree, or the page properties.
- **For agents:** `exo_page_icon_suggest`

<a id="titelbild-menue"></a>

### Cover image from gallery, file, link, or AI

**An “Add cover” button (on a cover image: “Change”) opens a small menu with four options: a calm color or gradient from the gallery, an image from your device, an image via web link, or one painted by AI.**

The gallery offers five muted colors and three gradients. They are drawn from the interface’s colors, require no file, and adapt whenever the theme changes. A gallery cover image has no crop area, so “Reposition” is not available there.

With “Link”, you paste the URL of an image. eXocortex fetches it directly using the same verified route as “Image from the web” in the editor: public addresses only, every redirect re-verified, and the file is kept only if it is genuinely an image. Your browser never contacts the external address directly.

A page holds only one at a time: an image or a gallery color. Choosing one replaces the other, and “Remove” clears both. Agents set the gallery using `exo_page_set_cover` and preset, or an image by URL using `exo_page_cover_from_url`. In Ctrl + K, you’ll find “Cover image from gallery” and “Cover image via link”.

- **Where:** Above the page title on hover under “Add cover”, or on a cover image under “Change”.
- **For agents:** `exo_page_cover_from_url`

<a id="titelbild-aus-der-seite"></a>

### Cover image from the page topic, with remembered description

**When generating a cover image, you can check “Context from page”: the image model then paints something fitting what the page is about, even without your own description. Your description stays saved for the page, and an existing image remains in place until the new one is ready.**

With the checkbox checked, a shortened summary of what it is about is sent to the image model: the title, the headings as main topics (at most ten), and the page summary, or its beginning if there is no summary yet. A meeting note with “Agenda” and “Decisions” is thus more likely to become a meeting room, a page with shell scripts more likely a terminal. Code, formulas, images, and attachments are never included. Without the checkbox checked, the model only sees your own description.

Your description and the checkbox state stay saved for this page in this browser, even across closing, sending, and reloading. If you do not like an image, you only need to change a single word and generate it again. The description is forgotten when you clear the field; on another device or in another browser, you start blank.

While the new image is being generated, the old one remains visible and displays the note “Generating new cover image”. It is only replaced once the new one is finished; if it fails, the image and description stay as they were, and the reason is shown underneath. Agents choose the same via `exo_page_generate_cover` with pageContext: true, and the response mentions what was included from the page.

- **Where:** Above the page title under “Add cover”, on an existing cover image under “Change”, each under “Generate with AI”.
- **Settings:** `ai.imageGenerationEnabled`, `ai.imageModelSlug`

<!-- /features -->

## Finding your way on a long page

<!-- features: seitengliederung gliederung-beim-ueberfahren gliederung-ueber-dem-text inhaltsverzeichnis seitenende-springen -->

<a id="seitengliederung"></a>

### Heading outline

**As soon as a page has a heading, a narrow scale appears on the right edge, with one tick per heading. Clicking it opens the outline, clicking a heading jumps there and briefly highlights it, and the section you are currently reading is highlighted.**

The scale shows the structure of the page, with longer ticks for higher heading levels. The amber tick is the section you are currently in, moving along as you scroll. A page without headings has no outline.

A collapsed section appears once in the outline, showing the number of headings inside it. Jumping there does not expand it: whether a section is collapsed belongs to the page, and navigating does not change the page.

Use the pin at the top to pin the outline at any page width: it then gets its own column on the right, the text shifts aside, and it stays open until you unpin it again. Under Settings → Editor, you can have it overlay the text instead. If the window is too narrow for this, the outline lets you know. On mobile, the scale becomes a small button at the bottom right that disappears while writing. You can also do it without a mouse via the command palette: “Jump to section”.

- **Where:** On a page with headings, click the scale on the right edge, or press Ctrl + K and “Jump to section”.

<a id="gliederung-beim-ueberfahren"></a>

### Expand outline on hover

**The scale on the right edge can automatically open its list of headings as soon as the mouse rests on it briefly, without any clicking. A middle ground between the narrow scale and a pinned outline.**

Under Settings → Editor, turn on “Expand on hover”. The list then expands when the mouse lingers on the scale for a moment, and closes again when it moves away. You can move the mouse freely over the list itself—it stays open—and clicking a heading jumps there.

The cursor stays in the text while it expands, so you can keep typing. With the keyboard, you open the outline as before by pressing Enter on the scale, and on mobile using the button at the bottom right. The choice belongs to your account and applies across all devices.

Toggle it with Ctrl + K (“Expand outline on hover”). Agents read and set the preference via `exo_me_preferences` and `exo_me_preferences_set`, as outlineHoverExpand (true or false).

- **Where:** Settings, Editor. Also in the command palette.

<a id="gliederung-ueber-dem-text"></a>

### Pinned outline over text

**Instead of having the text shift aside for the pinned outline, it can float over the text. On a wide screen, the text stays right where it is; where the margin is not wide enough, the outline covers part of it, translucent if desired.**

Under Settings → Editor, choose how the pinned outline appears alongside the text. “Text shifts aside” is the default: it gets its own column, and the text moves aside to make room. “Float over text” leaves the text in place; if the margin next to the text is wide enough, the outline sits there without covering anything, otherwise it floats as an overlay over the right edge of the text.

For overlaying, there is transparency: opaque, slightly, or strongly translucent. The hidden text then shows through, and as soon as you point the mouse at the outline or navigate into it using the keyboard, it becomes fully visible again. If you place the cursor on a line that it would cover, it shifts up or down out of the way while you type there; this can be turned off in the same setting. Your browser remembers whether the outline is pinned; how it is pinned belongs to your account and applies across every device. On mobile phones, there is no pinning; it stays as a small button in the bottom right.

Use Ctrl + K to switch between the two modes (“Pinned outline: overlay the text”). Agents read and set the setting via `exo_me_preferences` and `exo_me_preferences_set`, as outlinePinned (column or overlay), outlineTransparency (none, light, or strong), and outlineDodge (true or false).

- **Where:** Settings, Editor. Also in the command palette.

<a id="inhaltsverzeichnis"></a>

### Table of contents from headings

**A block that shows all headings on the page as a linked list, indented by their level. It updates automatically: new, renamed, or moved headings appear correctly right away.**

Type “/table of contents” (or “/toc”) where you want it to appear. Clicking an entry jumps to its heading; the reference attaches to the heading itself rather than its wording, so it keeps working even after renaming. If the page doesn’t have any headings yet, the block tells you so.

The table of contents is generated from the headings every time and stored nowhere, so there is no duplicate content and nothing that can go out of date. It looks the same via a public link, and in PDFs it becomes the formatted table of contents with page numbers, positioned right after the title.

In Markdown exports and for agents, the block appears as “:::toc” followed by a line with “:::”, and an agent inserts it the same way.

- **Where:** In the editor via “/table of contents”, “/toc”, or “/outline”.

<a id="seitenende-springen"></a>

### Jump to bottom of page and back

**On a long page, a round button with a down arrow sits at the bottom right: one tap, and you are at the end of the page. Once you have scrolled far enough, a second one with an up arrow appears that takes you back to the top. Especially on a mobile phone, this saves a lot of swiping.**

The buttons only appear once the page is at least three times as long as the screen, and only in the direction where more than one screenful lies ahead of you. They look like the jump buttons in the AI chat and sit above the outline button, next to a pinned outline. Where they would overlap the text, such as on a mobile phone, they move aside while typing.

With a mouse and keyboard, the cursor sits behind the last character of the page after jumping, without creating an empty line; jumping to the top places it at the beginning of the text. On a mobile phone, the button only scrolls so that the on-screen keyboard doesn’t cover the end you wanted to see. Tapping below the last paragraph lets you continue writing there.

You can do it without a mouse via the command palette: “Jump to bottom of page” and “Jump to top of page”. Within the text itself, Ctrl + End and Ctrl + Home do the same. Agents do not need to jump: they read a long page via its map and navigate straight to the section they need.

- **Where:** Bottom right on any long page, or Ctrl + K and “Jump to bottom of page”.

<!-- /features -->

## Reusing content

<!-- features: transklusion -->

<a id="transklusion"></a>

### Show content in multiple places without copying it

**A section you need in two places does not need to exist twice. The “Embed content” block shows text from another page wherever you need it; changes are still made only in the one place it belongs to, and the embed follows along.**

In the slash menu, choose “Embed content” and then the source page. Initially, the block shows the entire page; via “Full page” at the top right of the block, you can access the list of its blocks and choose an individual one instead. If you choose a heading, the entire section below it belongs with it, down to the next heading of the same or higher level. A status section maintained on the project page and shown on the overview page is thus exactly one section.

The embedded spot is merely a view: nothing can be edited here, and your page contains no copy of the text, but a reference. This has three consequences you will notice. The source can be renamed and moved without anything breaking. Anyone not allowed to read the source page sees here that something is embedded, but not what. And search does not weight the same paragraph multiple times, no matter how many places it appears in.

If the embedded block disappears because someone rewrote the source, the block says so clearly and offers to show the entire page instead. So content never disappears silently. When exporting as Markdown, you decide whether the reference remains or the text takes its place: for a file staying here, the former; for a file leaving this deployment, the latter.

- **Where:** Type “/” in the editor and choose “Embed content”.
- **For agents:** `exo_page_block_read`

<!-- /features -->

## Who else is here

<!-- features: geraetetyp-in-der-praesenz -->

<a id="geraetetyp-in-der-praesenz"></a>

### Desktop or mobile next to the avatar

**In the top right, you can see who currently has a page open. A small screen or mobile phone on the avatar now shows whether someone is on a desktop or reading along on mobile. If you are there on two devices yourself, you will recognize your second device by this.**

Your own second device is amber like you, and the tooltip says “you on another device”. The badge on the avatar distinguishes between the two: the screen for desktop, the mobile phone for mobile. The device type is also on the name tag at other people’s cursors in the text, for example “Mira · Mobile”.

Only one of two words is transmitted: desktop or mobile. Your browser derives it from the input method (touch or mouse, plus the screen width), never from the precise browser or device identifier. It is only sent to those who have the same page open at the exact same moment, and is not stored anywhere.

Enabled by default. You can turn it off under Settings → Editor (“Show device type to others”) or with Ctrl + K; then your browser no longer sends any device type, and others only see your avatar. Agents read and set the preference via `exo_me_preferences` and `exo_me_preferences_set`, as presenceDeviceType (true or false).

- **Where:** Top right in the header of an open page. Turn it off under Settings, Editor, or in the command palette.

<!-- /features -->

## Large pages and agents

<!-- features: grosse-seiten-karte-und-auslagern seiten-teilweise-schreiben -->

<a id="grosse-seiten-karte-und-auslagern"></a>

### Very large pages: first the outline, then a section, then its own page

**A page that has grown too large for an agent no longer responds with its first thirty thousand characters, but with its outline: which sections exist, how large each is, and how to read it individually. And a section that deserves its own page becomes one with a single call.**

Previously, an agent read a long page from the start, only got to see the word “truncated” at the cutoff, and kept searching in the dark. On a page with 36,000 characters, that cost a run without finding the desired spot. Now, a large page returns its map first, and that map is the same size whether the page has 20,000 or three million characters.

A section is read individually from the map. If it is too large itself, another map appears, one level more granular. If a section has no more headings, the map lists block windows that can be read together using two identifiers. A long list does not count as a single block: the map divides it into item windows, and each list item can be read and written using its own identifier. This means any location on a page of arbitrary size can be reached in just a few steps, without reading everything before it.

The same addresses are used by `exo_page_extract_section`: name the section, and it moves to a new subpage named after its heading. On the old page, the heading remains, followed optionally by a link, an embed (in which case nothing changes for readers), or nothing. Before the change, a snapshot was created, allowing everything to be rolled back.

To keep a page from growing that far in the first place, an agent writing to a page with 15,000 characters or more notes how large the page is now and what its largest sections are, suggesting a subpage for a new topic. Starting at 50,000 characters, it no longer appends anything and instead points out the section that would deserve its own page. Both limits are set in Settings and can be configured more strictly per workspace.

This applies only to agents that append. In the editor, you continue to write whatever you want; Web Clipper, imports, the inbox, and agents’ memory are exempt, a page is never split on its own, and a page that has grown too large can still be trimmed or modified section by section.

- **For agents:** `exo_page_extract_section`

<a id="seiten-teilweise-schreiben"></a>

### An agent changes one spot, not the whole page

**An agent can replace a single block, substitute a piece of text, or write under a specific heading. The rest of the page is left untouched, including what you typed in the very same minute.**

Until then, there was only the long way: an agent wanting to correct one line had to read the entire page, reassemble it in its head, and write it back in full. On a long page, that is expensive and silently overwrites anything written somewhere else in the meantime.

Now there are three more precise ways. `exo_page_block_update` replaces exactly one block, addressed by its identifier. `exo_page_patch` replaces a passage of text and writes nothing at all if it appears multiple times or not at all. `exo_page_section_write` writes below a heading, leaving the heading intact because it serves as the address. If an agent appends list items to a list or one of its entries, they become items in that exact list instead of a second one next to it, and a deleted block is genuinely gone, with no empty paragraph left in its place.

What is not touched stays literally untouched: identical block identifiers, so comments and embeds attached to them hold. Whoever currently has the page open only sees the single changed spot flash instead of a reloaded document. And with expectedYjsUpdatedAt, the call prefers to reject rather than overwrite someone else’s change.

- **For agents:** `exo_page_block_update`, `exo_page_patch`, `exo_page_section_write`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
