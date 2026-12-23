# Editor extensions

`packages/editor` owns the canonical document schema. React components must never
define schema-relevant Tiptap extensions.

## The contract

```ts
export interface ExocortexEditorExtension {
  name: string;
  schemaVersion: number;
  extensions: Extensions; // Tiptap nodes/marks/plugins
  markdown?: MarkdownExtensionAdapter; // serializers, token and container handlers
  plainText?: PlainTextAdapter; // search projection
  migrations?: DocumentMigration[]; // stored-document upgrades
  blocks?: BlockCatalogEntry[]; // slash menu, turn-into, block menu
}
```

The registry is `EXOCORTEX_EDITOR_EXTENSIONS` in
`packages/editor/src/extensions.ts`. `buildEditorExtensions()` flattens it for
Tiptap, `buildMarkdownRegistry()` and `buildPlainTextRegistry()` merge the adapters,
`collectMigrations()` collects migrations, `buildBlockCatalog()` collects the
insertable blocks.

Current units: `core-structure`, `core-marks`, `inline-styling`, `mention`,
`lists`, `toggle`, `collapsible-heading`, `columns`, `mathematics`,
`table-of-contents`, `page-link`, `breadcrumb`, `tables`, `media`, `media-blocks`,
`embed`, `callout`, `database-embed`, `saved-query-embed`, `transclusion`,
`block-id`.

## Supported nodes and marks

Nodes: `doc`, `paragraph`, `heading` (1–6), `text`, `codeBlock`, `blockquote`,
`bulletList`, `orderedList`, `listItem`, `taskList`, `taskItem`, `horizontalRule`,
`hardBreak`, `image`, `table`, `tableRow`, `tableHeader`, `tableCell`, `callout`,
`details` / `detailsSummary` / `detailsContent`, `columnList` / `column`,
`inlineMath` / `blockMath`, `tableOfContents`, `pageLink`, `breadcrumb`, `mention`,
`fileAttachment`, `video`, `audio`, `pdf`, `embed`, `bookmark`, `databaseEmbed`,
`savedQueryEmbed`, `transclusion`.

Marks: `bold`, `italic`, `strike`, `code`, `link` (including the internal `wiki:`
scheme), `underline`, `superscript`, `subscript`, `textColor`.

Asserted by `packages/editor/src/schema.test.ts`.

## The block catalog

`packages/editor/src/block-catalog.ts` describes every block a writer can insert or
convert into: a German label and description, search keywords, a group, an icon
_name_ and a `run(editor, value?)`.

One list, three consumers — the slash menu, the "Umwandeln in" menu and the block
action menu. Adding a block means adding one catalog entry next to its extension;
it then appears in all three. The catalog names its icon instead of importing one,
because `packages/editor` has to stay renderer-free for headless use on the server;
`apps/web/src/components/editor/block-icon.tsx` resolves the names.

An entry that needs more than the editor declares it with `prompt`:
`'url'`, `'file'`, `'file-from-url'`, `'page'`, `'database'`, `'saved-query'` or `'latex'`. The web layer collects the value
(`block-prompt.tsx`, including the attachment upload) and passes it into `run`.
`'file-from-url'` (issue #212) asks for an address, has the API fetch it
(`POST /api/workspaces/:id/attachments/from-url`, the route behind
`exo_attachment_upload_url`) and answers like `'file'` with the stored copy's
own address; the dialog stays open on a refusal, so the address can be
corrected.

An insert-only entry whose block may not stand everywhere names the node it
inserts with `inserts`. The slash menu asks `blockCatalogAllowedAt(catalog,
$pos)` where the slash was typed, so the database (`inserts: 'databaseEmbed'`)
is not offered inside a table cell (next section).

The slash menu shows one group after the blocks that holds no block: `inline`
("Im Text", issue #382), the selection toolbar's functions for a caret with
nothing marked. Bold, italic, underline, strike, code, superscript and
subscript switch a stored mark on for what is typed next; "Link", "Farbe" and
"Emoji" open the toolbar's own `LinkMenu`, `ColorMenu` and `EmojiMenu` at the
caret (no trigger, opened by `openRequest`, placed by `caret-anchor.ts`); a
link inserted with nothing marked brings its own words, the page title or the
address as typed. "Kommentieren" opens a comment on the caret's block. The
entries are built in `slash-inline-actions.tsx` in the catalog's shape, so the
menu filters and groups them alike, and their words and search terms are in
`editor.slashInline`; they never enter the catalog, so the turn-into and block
menus stay blocks only. Left out on purpose: turning into another block (the
blocks are the slash menu already), "An KI schicken" (it needs a passage) and
the block actions (the handle).

## What a table cell holds

A table cell holds no database, at any depth (issue #312, Johanna's decision
of 2026-11-27): a database ran over the cell, the table's lines crossed it,
and it cannot be worked with at that width. The rule is one module,
`packages/editor/src/table-cell-blocks.ts`, and every way into a cell asks it:

- **The schema.** `tableCell` and `tableHeader` take `TABLE_CELL_CONTENT`,
  every block except `BLOCKS_OUTSIDE_TABLE_CELLS`, with `paragraph` first so a
  new cell is filled with one. A content expression cannot subtract, so the
  list is written out (`TABLE_CELL_BLOCKS`); `table-cell-blocks.test.ts` fails
  for a new block that is in neither list, which makes allowing it in a cell a
  decision.
- **Validation, at any depth.** A quote, callout or toggle inside a cell holds
  `block+`, which the schema cannot narrow without a second set of nodes, so
  `validateProseMirrorDocument` asks `findBlocksInTableCells` first and refuses
  with a sentence naming the alternative (above or below the table, or
  `:::page Title` / `[[Title]]` in the cell). Every server-side write goes
  through it; a narrow write (ADR-055) is refused earlier, by name
  (`database_in_table_cell`). Markdown cannot write one: a pipe table's cells
  hold inline text only.
- **The editor.** The slash menu does not offer the database in a cell
  (`blockCatalogAllowedAt`), the entry's `run` refuses as well, the drop line
  offers no place for it in a cell (`fitsTableCellRule` in
  `blockDropCandidates`; the handle already treats a whole table as one
  block), and pasting into a cell turns a copied database into a page link to
  it (`TableCellBlocks`, `transformPasted`), so the rest of what was copied
  still lands and the cell can open the database.
- **Existing pages.** Schema 7 turns a database standing in a cell into a page
  link to the same database, with its title and block identifier (see
  "Document migrations"). `repairProseMirrorDocument` does the same instead of
  dropping the cell.

Other large blocks in a cell (PDF, video, external embed, bookmark, table of
contents, transclusion, saved search, file) stay allowed. Measured live on
2026-11-28 in a six-column table, the embed, bookmark, table of contents,
video and PDF each stayed inside its cell's width (the other three were not
measured, being cards and lists without a fixed width); the
one that suffers is the PDF viewer, which keeps its full height and cuts its
own toolbar off in a narrow cell. Whether that is worth a rule too is an open
decision, not an oversight.

## Editor UI

All of it lives in `apps/web/src/components/editor` and contributes **no** schema:

| File                            | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `selection-toolbar.tsx`         | formatting bar over a selection                                                                                                                                                                                                                                                                                                                                                                                                |
| `turn-into-menu.tsx`            | convert the selected block, or the handle's block (issue #229)                                                                                                                                                                                                                                                                                                                                                                 |
| `color-menu.tsx`                | text and background colour of the selection, or of the handle's whole block                                                                                                                                                                                                                                                                                                                                                    |
| `link-menu.tsx`                 | link editor: understands `[[Seite]]`, and searches the workspace's pages for anything that does not look like an address                                                                                                                                                                                                                                                                                                       |
| `link-bubble.tsx`               | the menu at a link (issue #293): address, open, copy, edit, remove; at the caret inside a link and at a link the mouse rests on                                                                                                                                                                                                                                                                                                |
| `link-hover.ts`                 | the link under a resting mouse pointer, with open and close delays, and `linkAtCaret`; closes on typing and on any change                                                                                                                                                                                                                                                                                                      |
| `link-address.ts`               | what "Kopieren" copies: absolute addresses, a page reference as the address of its page, `[[Titel]]` when unresolved                                                                                                                                                                                                                                                                                                           |
| `link-click.ts`                 | whether a click follows a link: Alt holds it still, a tap on a phone places the caret and opens the menu instead                                                                                                                                                                                                                                                                                                               |
| `follow-link-context.tsx`       | ref bridge that hands `EditorSurface`'s click handler, the `pageLink` node view and the link menus a `follow` function without any of them holding it as state. Provided twice, around `EditorContent` and around `EditorChrome`, because the menus live in the chrome: without the second one their "Öffnen" found no function and did nothing (issue #352)                                                                   |
| `link-navigation.tsx`           | `useLinkNavigation`: what following a resolved link _does_ (new tab, router push, `wiki:` lookup plus its ambiguous/missing/error dialogs). A new tab goes through `openInNewTab` in `lib/external-links.ts`, which uses the same window in an installed app on Firefox for Android, where a new tab is dropped (issue #352); `ExternalLinkFallback` in the root layout does the same for every other `target="_blank"` anchor |
| `emoji-menu.tsx`                | emoji picker (inserts characters)                                                                                                                                                                                                                                                                                                                                                                                              |
| `slash-menu.tsx`                | `/` block menu, reads the catalog                                                                                                                                                                                                                                                                                                                                                                                              |
| `slash-inline-actions.tsx`      | the slash menu's "Im Text" entries (issue #382): marks for what follows, and the link, colour and emoji menus and a comment at the caret                                                                                                                                                                                                                                                                                       |
| `caret-anchor.ts`               | the caret as a popover anchor, and focus back into the text when a menu opened there closes; `open-request.ts` opens a menu from outside                                                                                                                                                                                                                                                                                       |
| `mention-menu.tsx`              | `@` menu for pages, people and dates                                                                                                                                                                                                                                                                                                                                                                                           |
| `emoji-shortcode-menu.tsx`      | `:` menu: emoji by name in the reader's language or by shortcode (`:tada`), inserted as text; where a colon may open it is `lib/emoji-shortcode.ts` (issues #269, #367)                                                                                                                                                                                                                                                        |
| `block-handle.tsx`              | drag handle in the outer lane of the interaction gutter (docs/ui-system.md, and docs/deviations.md 17)                                                                                                                                                                                                                                                                                                                         |
| `handle-hover.ts`               | which block the handle belongs to while the pointer moves: a nested block keeps it over its text and on the way to the handle (issue #286)                                                                                                                                                                                                                                                                                     |
| `block-actions.tsx`             | turn into, colour, move, duplicate, copy link, delete — shared by handle and toolbar; a delete that loses a whole structure is confirmed first and re-finds its block by id afterwards                                                                                                                                                                                                                                         |
| `block-target.ts`               | the block a handle action is aimed at: found again by its id, then selected with `runOnBlock` before the selection command runs (issue #229)                                                                                                                                                                                                                                                                                   |
| `block-removal.ts`              | the one deletion that still asks: the table toolbar's "Tabelle löschen" (issue #91), with the table's size in the dialog. A block chosen with the handle or the selection toolbar is deleted without a question (issue #365)                                                                                                                                                                                                   |
| `destructive-confirm.tsx`       | the confirmation dialog itself. Rendered by `EditorChrome` and reached through a context, because every caller is a bubble menu or a drag handle that unmounts as soon as the text loses focus                                                                                                                                                                                                                                 |
| `suggestion-menu.tsx`           | shared state-driven machinery for `/`, `@` and `:`, including where the popup goes and how far its list may grow                                                                                                                                                                                                                                                                                                               |
| `callout-menu.tsx`              | symbol, heading and frame colour of a callout, opened from its symbol or heading, or with `Tab` from its text (issue #306)                                                                                                                                                                                                                                                                                                     |
| `code-block-toolbar.tsx`        | language picker, tidy (issue #324) and copy, in the block's top right corner while the pointer rests on it or the caret is in it, one `Tab` stop after the text (issue #304)                                                                                                                                                                                                                                                   |
| `table-toolbar.tsx`             | rows, columns, header, merge, and the confirmed "Tabelle löschen"; anchored to the cell the caret is in, not the caret, so it sits above or below that cell and never over it (issue #333). Document tables have fixed, equal columns (`resizable: false`), so there is no divider to drag or fit                                                                                                                              |
| `block-prompt.tsx`              | value and file collection for catalog entries                                                                                                                                                                                                                                                                                                                                                                                  |
| `comment-markers.tsx`           | ProseMirror **decorations** on the blocks that carry an open comment thread, plus the two-way wiring to the Kommentare panel. Never a mark: a comment is not document content, so it must leave no trace in the Yjs state (issue #18)                                                                                                                                                                                          |
| `page-link-node-view.tsx`       | React node view for `pageLink`, see the exception below                                                                                                                                                                                                                                                                                                                                                                        |
| `page-link-context.tsx`         | ref bridge that lets the `pageLink` node view reopen the page picker, so a placed link can be re-targeted                                                                                                                                                                                                                                                                                                                      |
| `saved-query-embed-context.tsx` | the same ref bridge for the query block, so "Suche wechseln" reaches the picker (issue #74)                                                                                                                                                                                                                                                                                                                                    |
| `transclusion-node-view.tsx`    | React node view for `transclusion`: the header, the five states a reference can be in, and the read-only editor that renders the fragment (issue #78)                                                                                                                                                                                                                                                                          |

### Which tab a link opens in (issue #381)

One rule for every place that shows an address. A link that leaves
eXocortex always opens in a new tab without opener or referrer, whatever the
anchor's `target` or the click said; a page of this installation opens in
the same tab, and Strg, Cmd or the middle button open it in a new one. "This
installation" is decided by `sameInstallationTarget` (`link-target.ts`): an
absolute `https://` address on the reader's origin is followed as the path it
names, a file on `/api/` keeps its own tab like every file. In the editor the
decision is made in `useLinkNavigation`'s `external` branch, so a click, the
link's menu and the link editor's "Öffnen" all go the same way. Outside the
editor (chat answers, the public page, the URL cell) an address is rendered
as `OutboundLink` (`components/outbound-link.tsx`): `target="_blank"` on the
server and in the browser alike, and only a plain click on an address of this
installation is taken over with a router push. Comments are plain text and
show no links.

Node views that render _inside_ the document (table of contents, breadcrumb, media,
the callout) live in `packages/editor` and are plain DOM, not React, so
`getExocortexSchema()` keeps working without a DOM on the server.

The callout (issue #306) is the reference for such a node view with editable
content and controls of its own around it. Its symbol is a `button` and its
heading a pressable label, both outside `contentDOM`; `stopEvent` keeps
ProseMirror from placing a caret on a press there and `ignoreMutation` from
reading their DOM. A press sends `CALLOUT_EDIT_EVENT` with the callout's
position and the symbol as anchor, and `callout-menu.tsx` opens the React menu
against it, because the menu needs the design system and the emoji palette.
A change of symbol, heading or colour is painted in place (`update` returns
`true` when nothing else changed), so the anchor survives the change the menu
makes. From the keyboard, `Tab` in a callout's text focuses its symbol (the
same contract as the code block's bar), `Enter` opens the menu, `Escape` and
`Shift + Tab` go back to the text. The symbol's accessible name says which
symbol it is (`EditorWords.callout.edit`), because the symbol carries the
box's meaning.

**Four exceptions:** `databaseEmbed` (`database-embed.ts`), `pageLink`
(`page-link.ts`), `savedQueryEmbed` (`saved-query-embed.ts`) and `transclusion`
(`transclusion.ts`). Their schema (attributes, `parseHTML`/`renderHTML`, Markdown
adapter) lives in `packages/editor` like every other node, but each declares
no `addNodeView()` — the interactive rendering is a real React node view
supplied entirely by `apps/web`, handed to `buildEditorExtensions()` through
its `nodeViews` option in `collaborative-editor.tsx`.

The option is the whole mechanism, and passing `Node.extend({ addNodeView })`
through `additionalExtensions` instead is the mistake it exists to prevent:
Tiptap does not deduplicate, so the node was registered twice. It warned about
the duplicate name, built the schema from whichever copy came last, and ran
both copies' input rules, keyboard shortcuts and ProseMirror plugins (issue
#114). `nodeViews` applies the renderer to the one canonical instance, the same
way `mediaInfo` is applied.

For `databaseEmbed` that is a live `DatabaseShell`, the same component the
full-page database view uses: reusing it outweighs hand-building filters,
inline cell editing and four view layouts again in plain DOM.

The two live views (`databaseEmbed`, `savedQueryEmbed`) are built by
`liveViewRenderers` (`node-view-controls.ts`, issue #404), which does two
things to Tiptap's renderer:

- **The wide block is ProseMirror's own element.** The renderer's element
  carries `exocortex-wide-block`, and the breakout from the reading measure
  (`globals.css`, "Blocks that carry a layout of their own") sits on it rather
  than on the frame inside. Every mark ProseMirror draws lands on that element:
  the selected node, an agent's edit (ADR-065), the block handle. While only
  the frame broke out, all of them stood as a measure-wide band across the
  middle of the table. A live view's selection is the frame part of the field
  only, and an agent's wash is an `::after` over the frame, because the header
  is opaque and the rows are not.
- **A control's click stays the control's.** Tiptap's `stopEvent` keeps an
  event inside a node view away from ProseMirror only when its _target_ is an
  input, a button, a select or a textarea. A click on the date in a date cell
  lands on the `span` inside the button, so ProseMirror selected the whole
  database. `keepControlEvents` asks for the nearest control instead (a link,
  a button, an input, a role that acts); drags and drops stay ProseMirror's,
  and a click on the frame itself still selects the block.

For `savedQueryEmbed` (`saved-query-node-view.tsx`, issue #74) it is the answer
to a stored question. The node holds the saved query's id, the name it had when
it was inserted and a row limit; the hits are fetched when the block renders
and are deliberately never written into the document, because a written answer
is a copy that rots.

For `transclusion` (`transclusion-node-view.tsx`, issue #78, ADR-045) it is
content the document does not own. The node stores `documentId`, `label` and
`sourceBlockId`; what it shows is fetched from
`GET /api/documents/:id/fragment` when somebody looks, as that reader, so the
source's permissions decide what appears. The fragment is rendered by a second,
**read-only editor over the canonical schema** rather than by a Markdown
renderer, because anything that re-derived it would be a second rendering of
one document: a checklist has to stay a checklist. A transclusion inside the
fragment is left as the plain block the schema renders and is never resolved
further -- one level is what makes a cycle impossible instead of detectable.

Note the attribute name: `sourceBlockId`, not `blockId`. Every addressable node
already carries `blockId` (`block-id.ts`), which says where _this_ block lives;
`sourceBlockId` says which block it shows. A node attribute that collides with
a global one is silently overwritten.

For `pageLink` (`page-link-node-view.tsx`) it is the block's _resolution
state_: whether the reference resolves to one page, several, or none, and that
page's icon, current title and archived status. A plain anchor cannot say any
of that without a network request, and knowing which page a reference resolves
to is application knowledge, not schema knowledge. The _rule_ it follows is
pure and lives in the package (`resolvePageLinkTarget`); only the lookup is
here. The click itself is handled the same way for both: neither node view
calls `stopPropagation` as a guard against the editor-wide click handler
(`followFromEvent` in `collaborative-editor.tsx`, described below), because
React's event system sits above ProseMirror's `view.dom` listener and would
run too late. The guard is the `[data-page-link]` attribute the click handler
checks for instead.

New interactive embeds should follow this pattern (schema-only node in
`packages/editor`, a `nodeViews` entry in `apps/web`) rather than inventing
another mechanism.

Two rules hold for this layer, both learned the hard way (docs/deviations.md 16–17):

- **the component that owns `useEditor` must hold no state.** Tiptap re-applies its
  options after every render of that component, which makes ProseMirror rebuild
  every plugin view; anything stateful belongs in `EditorChrome`.
- **suggestion menus render from the plugin state**, never from the suggestion
  renderer's `onStart`/`onExit`, because those do not survive a plugin-view rebuild.

A suggestion popup (`/`, `@`, `:`) is placed by `SuggestionPopup` with the same
`@floating-ui/dom` the block handle uses (issue #236): below the typed
character when the list fits, above it when that side has more room, and never
taller than the side it lands on, published as `--available-height` and read by
the list's `max-h`. That matters on a page shorter than the window, which has
nothing to scroll, and on a phone whose on-screen keyboard shrinks the visual
viewport (listened to separately, because the window is not resized). The
arrow keys move a highlight while the focus stays in the editor, so
`useActiveOptionInView` scrolls the list, and only the list, to keep the
highlighted option visible. A new suggestion menu uses both rather than a
fixed position of its own.

The `:` menu (issue #269) is the one whose trigger is also punctuation, so
which colon may open it is decided by one rule both the editor and the chat
field ask (`apps/web/src/lib/emoji-shortcode.ts`): before the colon nothing
that makes it part of a word, a time, an address or a notation, and after it
nothing or the start of a name (a letter, or `+1`/`-1`). The bare colon opens
the list at once with the popular symbols (issue #367: this browser's recent
picks, then the curated shortlist, `popularEmoji`); a `)` or a space after it
closes the list again. The plugin therefore runs with
`allowedPrefixes: null` and judges the prefix in `allow`, where it also reads
the schema: no list in a code block (`spec.code`) or under the `code` mark.
The chat field has no schema and reads Markdown fences and code spans off the
text before the caret instead. Two keys differ from the other menus, through
`SuggestionKeyboardState.intercept`: a closing `:` after a shortcode spelled
out in full (`:tada:`) inserts its emoji. Enter, as in the other menus,
belongs to the list while it is open and takes the highlighted entry, the
first unless an arrow key moved it; until #367 it was let through after a
single letter (`:D`), which the bare-colon list made inconsistent, so Escape
is now the way to a new line or a sent message after an emoticon. The data is
`emoji-catalog.ts`, the same as the palette's, one generated file per
interface language with GitHub's shortcodes as keywords, and it is only
requested once the list opens.

## Stable block identifiers

Every addressable block carries a `blockId` attribute (rendered as
`data-block-id`). `ADDRESSABLE_BLOCK_TYPES` lists them. A node that stands at
the top level of a document belongs on that list, whatever it is called
elsewhere: an image is a block here (`ExocortexImage.configure({ inline: false })`), and
while it was treated as inline it was a block nothing could name, so a section
ending in a picture could not be moved at all.

The `BlockId` extension:

- assigns an id to every newly created block,
- preserves ids while editing, during collaboration and during Markdown import,
- detects duplicates (copy/paste, concurrent edits, malformed import) and
  re-assigns the later occurrence,
- uses `keepOnSplit: false`, so splitting a paragraph produces a _new_ id instead of
  a duplicate,
- appends its assignment as an ordinary transaction, marked `preventUpdate` but
  **not** `addToHistory: false`.

That last point is a trap worth stating, because the obvious flag is the wrong
one (issue #91). Under Yjs, `addToHistory` does not mark one transaction:
`ySyncPlugin` reads it from the last transaction of a dispatch and applies it to
the whole document diff it then writes into the Yjs document, and the undo
manager skips what is marked. Since this plugin appends exactly when a block was
created, setting the flag erased the _user's_ change from the undo stack —
inserting a table, and deleting one, could not be undone at all, while typing,
which creates no block, could. Nothing in the type system or the tests catches
it; the guard is in `block-id.test.ts` plus the browser test in
`e2e/tests/editor.spec.ts`.

Identity is **never** derived from document offsets, Markdown line numbers or array
indexes.

Covered by `block-id.test.ts` (jsdom, 11 tests) including split, duplicate repair,
the undo history and an HTML round trip.

## Select all, one block at a time

`Strg+A` widens step by step, the way it does in Notion (`scoped-select-all.ts`,
issues #261 and #263). The first press selects the text of the text block the
caret is in: a paragraph, a heading, a list item's or a task's line, a toggle's
summary, a code block, also when it is empty. Every further press selects the
next block around it that holds more text: a list item together with the items
nested under it, a toggle with summary and content, a column, a callout, a
quote, a table cell or table header. Only when nothing narrower is left does
Tiptap's own `selectAll` take the page. Before #261 a code block gave the first
press to the page, so the next keystroke replaced it; before #263 a paragraph,
heading or list item did the same.

Three rules decide what a press does:

- A step counts as taken when the selection already covers the block's text,
  whoever selected it, so text selected with the mouse is a step done.
- A step that would select exactly what is selected already (a list item
  without nested items covers the same text as its line, a callout holding one
  paragraph the same as that paragraph) is passed over, so every press visibly
  widens.
- A closed toggle is passed over: it shows only its summary, and widening into
  the hidden content would select text nobody sees. The page step still takes
  it, as before.

The whole list is deliberately not a step (it is not one in Notion either), and
the steps are text selections, so typing, cutting, copying, pasting and the undo
history act on them through the editor's ordinary paths; copying a list item
with its nested items puts list markup on the clipboard. Mobile keyboards have
no `Strg+A`, so nothing changes there.

The extension is behaviour only and has no schema; it sits in the registry
(`scoped-select-all`) so every editor built from `buildEditorExtensions()` has
it, and it runs ahead of the core keymap by priority. An empty block covers no
text, so the plugin remembers that the last press set the selection; otherwise
the first press in an empty block would fall through to the page, and an empty
list item would keep selecting itself and its line in turn. Every text block is
a step without being listed; a new container with text of its own is added to
`SELECT_ALL_SCOPE_NODES`, and that is the whole change. Covered by
`scoped-select-all.test.ts` and, for the native selection, cutting, copying and
the Yjs undo, by the browser tests in `e2e/tests/editor.spec.ts`.

## Selecting with Shift and the arrow keys

`Shift+Pfeil` is the browser's own text selection, and stays that way wherever
the browser gets it right: inside a paragraph, across lists, quotes, callouts
and code blocks (issue #251). Two things used to take it away:

- The drag handle needs `@tiptap/extension-node-range`, whose keymap bound
  `Shift+ArrowUp/Down` unconditionally and turned any text selection into a
  selection of whole blocks, anchored at the start of the paragraph. The page
  editor uses `BlockNodeRange` (`apps/web/src/components/editor/node-range.ts`)
  instead, which only grows a block range that already exists and leaves every
  text selection to the browser. Do not add the bare `NodeRange` back.
- At an opaque block (image, file, formula, embed, divider) Chromium stops a
  growing selection for good or drops its anchor, Firefox cannot go down past an
  image, and a table entered from outside catches the head in a cell and loses
  the anchor in both. `ShiftArrowSelection` (`shift-arrow-selection.ts`, registry
  entry `shift-arrow-selection`, ahead of the table keymap by priority) takes
  over exactly those presses: at the edge of a paragraph (left/right) or on its
  first or last line (up/down, measured by `view.endOfTextblock`), when the way
  to the next text crosses an opaque block or a table that does not hold the
  anchor, the head jumps to that text and the block or the whole table becomes
  part of the selection. Every other press is untouched. Selecting between
  table cells stays the table's own cell selection.

Covered by `shift-arrow-selection.test.ts`, `node-range.test.ts` in the web app
and the browser test in `e2e/tests/editor.spec.ts`.

## Selecting blocks with a frame in the margin

Pressing the mouse in the empty space beside the text column and dragging
draws a frame (issue #270, `BlockMarquee` in
`apps/web/src/components/editor/block-marquee.ts`, page editor only). Every
block whose row the frame touches is marked while the button is held; on
release they become the editor's block selection, the same
`NodeRangeSelection` the drag handle and `Strg` with a mouse drag make, so
Delete and Backspace, copying and cutting, carrying them by a selected block's
handle, `Strg+Umschalt+Pfeil` and "Umwandeln" in the selection toolbar act on
them through their ordinary paths. The marquee adds no action of its own.

- **Where it starts.** In the page's scroll container
  (`.exocortex-page-scroll`), on the editor's own surface (the gutter the
  canvas reaches into) or on the blank page around it, left or right of the
  text column, between the top of the first block and the bottom of the last.
  A press on a block, a widget, a node view, anything clickable (the handle, a
  heading's disclosure, a link, a field) or the scroll bar is never taken, and
  neither is one with a modifier, a double click, a finger or a pen: on a touch
  screen the margin is where a page is scrolled. Below the last block a click
  still opens the line after it (#257).
- **A click stays a click.** The press is held back from the browser
  (`preventDefault` on `mousedown`, captured at the document), because a
  native drag there would select text across the page. Released without
  moving 4 px, it is given what it did before: on the editor's surface the
  caret goes to the line beside it and the editor takes the focus, on the page
  around it the focus leaves. A double click is not held back at all.
- **Which blocks.** The rows are text blocks, blocks without text (a picture,
  a divider, a database) and tables as a whole (`marqueeRows`); a row is
  touched when the frame overlaps it vertically (`touchedRowSpan`), so a frame
  drawn down the margin takes the lines beside it. The selection runs from the
  first touched row to the last at the level they share, as
  `NodeRangeSelection` resolves any range: two points of one list are two list
  items, a paragraph and a point below it are the paragraph and the whole list.
  A list point is always taken with its sub-points, the way its handle carries
  it, and the level is pinned on the selection (`depth`), because a range
  resolved again from ends that stand between list points would climb to the
  whole list the first time somebody else's change maps it.
- **What is shown.** While dragging, exactly that resolved selection is marked
  (`data-marquee-hit` beside the selection's class), so the preview is the
  result. The marks are decorations in the plugin's state, set by meta
  transactions; marking changes neither the document nor the selection, and
  collaboration sees nothing until the release sets the selection. An older
  block selection under the frame is not shown while it is drawn, and the
  block handle hides.
- **Escape** lets go of the frame and leaves the selection as it was; so does
  the window losing the focus. Held at the scroll container's top or bottom
  edge, the page scrolls along, faster the closer the pointer is, and the
  frame keeps its start on the page.

The block selection's look lives in `globals.css` and is the one look of a
block range wherever it comes from: a field in `accent-strong` laid in as an
inset shadow, so it covers a code block's well and stays under the text, and
spread half a block gap past the block so a run reads as one field (DESIGN.md,
"A block selection"). Covered by `block-marquee.test.ts` in the web app and
`e2e/tests/block-marquee.spec.ts`.

## Moving blocks: the drop line and the keyboard

A block dragged by its handle lands where a line says it will (issue #243).
`BlockDrop` (`block-drop.ts`, registry entry `block-move`, behaviour only)
takes every drop of whole blocks away from ProseMirror's `dropPoint`; dragging
selected text keeps the old behaviour.

- The pointer's height picks the gap between two _drop leaves_ (text blocks,
  opaque blocks, a whole table). Every position in that gap where the dragged
  content fits is a candidate level (`blockDropCandidates`): the end of a
  sub-list, the end of the item holding it, the end of the list, the page.
  Places inside the dragged blocks and in front of a list item's own text are
  never offered.
- A list item where only a block fits gets a list of its source's kind around
  it (`dropWrapType`): that is how an item becomes a sub-item, and why a
  numbered item stays numbered and a task stays a task.
- Between two items of a list, a block that is no item of it (a paragraph, a
  heading, a picture, an item of another kind of list) is offered the place at
  the list's own level as well (`split` on the candidate): the drop splits the
  list there with `splitListAt` (`list-split.ts`) and puts the block between
  the halves. Both halves keep the list's kind, every item keeps its
  sub-items, the first half keeps the list's block id, and a numbered second
  half starts again at one. Its line starts where the list starts. Between two
  sub-items the same happens one level in: the sub-list is split and the block
  stands inside the item that held it.
- The pointer's horizontal position picks the level: the block is carried
  sideways with the pointer, so the candidate whose text start is nearest to
  where the carried block's text would be wins, and a place that needs no new
  list beats one that does at the same indentation.
- The line (`.exocortex-drop-line`, the page tree's amber line) starts where
  the dropped block's text will start and runs to its container's right edge.
  Before that start it runs on faintly from the shallowest level the same gap
  offers, and the row the block will follow or sit under is tinted
  (`.exocortex-drop-anchor`), the way Notion shows the level.
  The carried blocks get `.exocortex-drag-source`. No candidate under the
  pointer means no line and no drop.
- The drop is one transaction: `deleteRange` on the source (so an emptied
  sub-list goes with its last item), then the insertion mapped through it.
  Block ids travel with the blocks, and `Strg+Z` takes it back in one step.

`MoveBlock` (`move-block.ts`, same registry entry) is the keyboard half:
`Mod-Shift-ArrowUp/Down` swaps the block the cursor is in with its neighbour.
`movableBlockAt` names the block a person would grab: the list item rather than
its paragraph, the table rather than a cell, a selected image itself. The
handle's menu offers the same two steps. A selection of several whole blocks
(a block range from the handle, `Strg` with a mouse drag or a frame in the
margin, previous section) moves as one run past its neighbour and stays
selected (`selectedBlockRun`, `moveRunTransaction`); a run stops at the edge of
its container instead of leaving it.

At the first or last place of a list, a quote or a callout the next press
takes the block out of it, to stand right before or after it (`edgeMove`):

- a sub-item becomes an item of the list one level out, before or after the
  item that held it, and a sub-list it empties goes with it;
- an item of an outermost list becomes ordinary blocks (`liftListItemOut` in
  `list-split.ts`): its text a paragraph, its sub-items a list right under it,
  and a task's tick is not kept;
- a block in a quote or callout leaves it, and the container stays;
- a block that is the only thing in its list, quote or callout takes the
  container along, so a lone bullet stays a bullet and a one-line quote stays
  a quote.

The other way round nothing enters: a neighbour that holds blocks (a list, a
quote, a callout, an item with sub-items) is passed as a whole, so a block is
only ever put inside a container on purpose, by dragging it there. Notion
passes its bullets one at a time because a Notion bullet is a block of its own;
here a list is one block, and stepping between its items would split it at
every press. Columns, table cells, toggles and the page stop the key at their
edge, and inside a list item nothing moves above the item's own text.

`liftListItemOut` turns an item anywhere in its list into blocks, splitting
the list around it; "Umwandeln in" in the handle's menu uses it for a list
item too (issue #284, next section).

In the web app the handle belongs to the block under the pointer, a nested
one included (`NESTED_TARGETS` in `handle-hover.ts`, docs/deviations.md 17,
issue #286): over a block's text it is that block, left of a block inside a
quote, callout, column or table cell it is the container, and a list item
never gives way to the item around it. Once the handle stands beside a block,
the strip from that block's line to the handle is the block's, so the pointer
can travel to the handle of a sub-item without the item above taking it. The
handle's
menu opens on release without movement, never on the press that may start a
drag (issue #268), and a drag closes it. Covered by `block-drop.test.ts`,
`move-block.test.ts`, `list-split.test.ts` and `e2e/tests/block-drag.spec.ts`.

## The handle's menu acts on its block

"Umwandeln in" and "Farbe" in the handle's menu change the block the handle
stands beside, wherever the caret is (issue #229). Both are written for the
selection (the catalog's `run` and the `textColor` mark), and opening the menu
moves no selection, so before #229 a conversion changed the block holding the
caret and a colour on a collapsed caret only set a stored mark nobody saw.

`runOnBlock` (`block-target.ts`) selects the block first and runs the ordinary
command on that; `blockContentSelection` says what "the block" is:

- a text block: all of its text;
- a block holding others (a list item with its sub-items, a quote, a callout,
  a toggle): from its first text block to its last, so a list toggle acts on
  the list the item stands in, the quote toggle lifts the whole quote, and a
  colour covers everything that moves with the block when it is dragged;
- a block without text (a picture, a divider): the block as a node selection.

Afterwards the caret stands collapsed at the end of what the block's text
became, so writing continues there and no selection raises the formatting
toolbar. Selecting changes no content, so `Strg+Z` takes the action back in
one step. In the web app `runOnTarget` finds the block again by its id first,
because the document may have moved since the handle picked it; the selection
toolbar passes no target and keeps working on the selection the person made.
Covered by `block-target.test.ts` and `e2e/tests/block-menu.spec.ts`.

A list item is the exception for "Umwandeln in" (issue #284). Selected as a
whole it spans its sub-items, so "Absatz" changed nothing (the text already
is a paragraph), a quote or a callout could not wrap the paragraph that has to
stay the item's first child, and a heading or a code block landed on the last
sub-item. `turnBlockInto` (`block-target.ts`, in the web app `turnTargetInto`)
takes the item out of its list first with `liftListItemOut`: its text becomes
a paragraph where it stood, its sub-items stay a list directly underneath, and
the items before and after stay lists of their own (a numbered second half
starts again at one, a task's tick is not kept). Then the entry runs on that
paragraph alone, so a heading, a quote or a callout holds the item's text and
the sub-items stay below it. A list entry of the item's own kind just takes it
out; one whose items are of another type (a task list from a bullet list, or
back) makes it an item of a list of that kind, sub-items still nested; bullet
and numbered keep changing the whole list the item stands in. The caret ends
after the item's text, and the lift and the conversion go back with one
`Strg+Z`. Which list an entry makes is its `makesList` in the catalog.

"Löschen" in the same menu leaves the caret where the block stood (issue #285).
It used to run `chain().focus().deleteRange()`: the focus is in the menu, so
`focus()` put back the selection from before the menu opened (where the caret
had last been, or the start of the page if it never was placed) and scrolled
that into view on the next frame. Deleting a heading halfway down a long page
sent the reader to the top, or a screen further down. `deleteBlockRange` in
`apps/web/src/components/editor/block-target.ts` deletes and puts the caret at
the start of the block that followed, which is on screen, so focusing scrolls
nothing. Covered by `apps/web/src/components/editor/block-target.test.ts` and
`e2e/tests/scroll-position.spec.ts`.

Opening the menu selects its block (issue #289). The click on the handle says
"this block", so `selectTarget` in `block-handle.tsx` sets the selection a
frame in the margin makes of one row (`blockSelectionAt` in `block-target.ts`):
a block without text (a picture, a formula, a PDF, a database, a divider) as a
`NodeSelection`, every other block as a `NodeRangeSelection` over exactly that
block with its depth pinned, so a list point stays one point when somebody
else's edit is mapped through it. The editor is not focused, the menu has the
focus; only the selection moves, so nothing enters the history, and the
actions still go through `runOnTarget` and collapse it as before. `Entf` and
the backspace key on the open menu close it and delete the block through
`useRemoveBlock` (`block-actions.tsx`), the item's own path, and neither
asks first (issue #365): choosing the block was the decision, the deletion is
one undo step, and `Strg+Z` restores the block with its content and block id.
Only the table toolbar's "Tabelle löschen" still asks (issue #91). `Escape`
closes only the menu: its `finalFocus` puts the focus back into the editor
without scrolling when the menu closed from the keyboard, the selection is
still standing, and the next `Entf` is ProseMirror's own deletion. `Strg+Z`
brings the block back either way. A pointer that closes the menu keeps the
default, since the click decides where the caret goes. Both selections wear
the one look of a block selection (`globals.css`, DESIGN.md "A block
selection"): `.ProseMirror-selectednode` on any block element gets the same
field as `.ProseMirror-selectednoderange`; inline nodes are `span`s and keep
their own wash. Covered by `block-target.test.ts` and
`e2e/tests/block-menu.spec.ts`.

## Done tasks, and sorting a list

A ticked task steps back (issue #253). Tiptap's task item carries
`data-checked` on its `<li>`, and `globals.css` gives the content of a
`data-checked='true'` item `text-muted-foreground` (5.6:1 on the page, 4.7:1
on a card) and strikes through the item's own paragraph only. Everything
nested under a done task is muted with it, but an open sub-task gets the full
ink back, because it is still work; the strike stays on the own line, since a
line-through on the container would run through every descendant and no
child could take it back. The state itself is the checkbox's, which a screen
reader announces; colour and strike are the second signal. No node view and
no attribute is involved, so the static rendering of a page (the share view,
a transclusion) looks the same.

"Liste sortieren" in the handle's menu (`list-sort.ts`, in the web app
`block-actions.tsx`) puts the items of one list into an order: "Alphabetisch"
(`Intl.Collator` in the reader's interface language, `numeric` and `base`, so
"Punkt 9" comes before "Punkt 10" and case does not matter), "Nach Zahl" (the
first number in the item's own text, a comma or a point as the decimal
separator, no thousands separators guessed), "Nach Datum" (`leadingDateOf`:
the first real day in the text, ISO `2026-12-09` or German `9.12.2026` and
`09.12.26`, a two-digit year below 70 being 20xx, with an optional `14:30`
behind it; slash dates are not guessed at, because `03/04/2026` means a
different month on either side of the Atlantic, and month names are not
read), and for a task list "Erledigte nach unten". Text, number and date each
come both ways round (issue #366, the `…Desc` orders: Z to A, the largest
number first, the newest date first), as two entries side by side in the
menu rather than a direction switch, so one click is still one sort. Items
without a key (no text, no number, no date) go last in either direction; every
sort is stable, so "done to the bottom" leaves both halves in the order they
had, and items with the same key keep theirs whichever way round.

- The handle's item sorts the list it stands in, a sub-item its sub-list; from
  the selection toolbar it is the innermost list around the caret
  (`sortableListAt`, `sortableListAtSelection`). The entry is only there for a
  list of two items or more, and "Erledigte nach unten" only for a task list
  (`listSortOrders`).
- Only that list's items move, each with everything nested under it; a
  sub-list keeps its own order. The items are the same nodes in a new order,
  so their block ids stay and a link to one still finds it. A numbered list
  keeps its `start`.
- It is one transaction (`sortListTransaction`), so `Strg+Z` takes it back in
  one step, and an order that would not change dispatches nothing. A caret
  inside an item travels with it.

It is an action and never a mode, on purpose. A list that re-sorts itself
when a box is ticked moves a line away under a collaborator's cursor, would
need a per-list setting stored beside the canonical Yjs state (ADR-004/005),
and would make every tick a structural change that undo has to reverse. A
person who wants the done tasks at the bottom again sorts again.

Agents have no tool of their own for it, and need none: sorting is
reordering a list's items, which `exo_page_section_write` or
`exo_page_patch` does by writing the list back in the new order. Everything
outside the list keeps its identifiers (ADR-055). A patch keeps the items' own
as well (issue #452), like the person's sort; a section write gives the
rewritten items new ones. Covered by
`packages/editor/src/list-sort.test.ts` and `e2e/tests/block-menu.spec.ts`.

## The hint in the empty line

„Schreibe etwas oder tippe „/“ für Befehle …“ is `LinePlaceholder`
(`line-placeholder.ts`, issue #227), added by the page editor with the hint in
the reader's language; it is not in the registry because a read-only editor
never shows it. It is a node decoration (`is-empty`, `data-placeholder`), drawn
by `globals.css` as `::before`, so it never reaches the Yjs state, the text,
the Markdown or the clipboard.

Where it stands, all of it in `linePlaceholderPosition`: in the paragraph the
caret is in, only while the caret is collapsed and the paragraph has no
content at all (a hard break, a formula or a mention count), and only while
the editor has the focus, except on a page that is nothing but one empty line.
Tiptap's `Placeholder` is deliberately not used: it keeps its decorations in a
state field and recomputes only the top-level blocks a transaction touched,
with a range one position short, so a top-level line the caret left kept its
hint. The decoration here is derived from the state on every update and keeps
nothing between transactions, so typing, `Enter`, a paste, an undo or a change
from another tab cannot leave one behind. Tiptap dispatches a transaction on
focus and blur, which is what redraws it when the focus moves. The look (muted
and italic) is DESIGN.md's Hint-Is-Not-Ink Rule. The list continuation below
swaps the text through the same class. Covered by `line-placeholder.test.ts`
and `e2e/tests/editor.spec.ts`.

## A list's marker says its depth

A nested list changes its marker with the depth (issue #250): bullets go disc,
circle, square, numbers 1., a., i., and then the round starts again. The depth
counts every list a point stands in, bullets, numbers and tasks alike, because
it is the indentation the reader sees; a task keeps its box at every depth.
Nothing is stored: it is CSS in `globals.css`, six levels spelled out (CSS
cannot count modulo, a deeper list keeps the sixth marker), and the same rules
cover the Markdown reader (`chat-markdown.tsx`, whose lists carry
`exocortex-list`), so the editor, a read-only view, a transclusion, the print,
the public link and a chat answer draw the same markers. The one place that
has to name a marker in text is the continuation preview below, and it takes
it from `listMarkerText` in `list-continuation.ts`, which holds the same table
(`LIST_MARKER_CYCLE`, `LIST_MARKER_STYLED_DEPTH`). A change to one is a change
to both. The PDF export (`latex-runner.ts`) is not covered: there LaTeX's own
defaults already change a bullet per level (•, –, ∗, ·), while Pandoc labels a
numbered list from Markdown with Arabic numerals at every level.

## Continuing a list across a block

An empty line below a list, with a picture, a quote or a table in between,
offers to continue the list (issue #240). `ListContinuation`
(`list-continuation.ts`, registry entry `list-continuation`, behaviour only)
answers two things from one function, `findListContinuation`:

- **The preview.** While the caret stands in such a line, a node decoration
  (`.exocortex-list-ghost`) indents it to where the new point's text will be,
  draws the point's marker pale and in parentheses in front of it (`(•)` or
  the next number of its level, `(3.)`; for a task an empty box with a dashed
  outline, issue #323, so the offer is told from a real point by its shape and
  not only by its colour) and replaces the placeholder with the `Tab` hint from
  `EditorWords.listContinuation`. It is a decoration only: nothing reaches the
  Yjs state, and the first character typed removes it, so the line stays a
  paragraph. The look lives in `globals.css` and uses the placeholder's token.
- **`Tab`.** Turns the line into the next point in one transaction (one undo
  step); the line keeps its block id and the caret stays in it. Everywhere the
  function says no, `Tab` returns false and keeps its old meaning: nesting a
  point, the next table cell, the code block.

The rules: the last list before the line counts, across at most
`LIST_CONTINUATION_MAX_GAP` (2) blocks, and a heading ends the connection.
Directly after the list the point goes to the level of the last point, into a
sub-list if the list ends in one; across a block it goes to the level of the
list beside that block, because a sub-point there would need an empty point
above it. A numbered list continues with its next number (`start`), a task list
with an unchecked task. An empty line inside a point below a picture (what
`Strg+Enter` and an inserted image leave) becomes the next point of the same
list, taking whatever follows it in the point along. Table cells are excluded.
`- ` and `1. ` still start a list of their own. Covered by
`list-continuation.test.ts` and `e2e/tests/editor.spec.ts`.

**`Backspace` in the empty line right below a list** (issue #302) removes the
line and puts the caret at the end of the list's last point, at whatever depth
it stands, in one transaction (`backspaceBelowListTransaction`). ProseMirror's
`joinBackward` instead wrapped the line into a new empty point, and the next
press joined that point into the one above as a second paragraph; both times
the line stood where the preview had already drawn its pale marker, so two
presses (three below a sub-list) changed nothing on screen. The rule holds below
every list, also in a table cell, and only for a line without content: text
below a list, an empty point of its own and a line below a picture keep the
keymap they had.

## A line after the last block

A page that does not end in an empty paragraph (a picture, a table, a code
block, a database, a PDF, a list, a heading, or a paragraph with text in it,
such as a link or a bare address) keeps a line below it to write in (issues
#257 and #303; before #303 a page ending in a paragraph with text only got a
caret behind its last character). `TrailingParagraph` (`trailing-paragraph.ts`, registry entry
`trailing-paragraph`, behaviour only) makes the paragraph there **on use and
never in advance**:

- **The line is drawn, not stored.** While `needsTrailingParagraph` holds, the
  editor carries `data-trailing-line`, and `globals.css` reserves one
  paragraph's worth of space below the last block (only while the page is
  being written). Tiptap's `TrailingNode` is deliberately not used: it would
  write an empty paragraph into the Yjs state whenever a page is opened, which
  is the write nobody made that once left a blank line behind on every visit
  (see `collaboration-connection.ts`). A gap cursor is not used either: it
  cannot stand after a code block or a callout, and the empty line below a list
  and a picture has to be a real paragraph for the list continuation above to
  be offered in it.
- **A click** on the editor's own surface below the last block appends one
  paragraph and puts the caret into it. A click on a block, its controls or a
  node view stays that block's, and a modifier key leaves the press to the
  browser.
- **Arrow down** does the same from the bottom of the page
  (`arrowDownLeavesPage`): from a selected picture or embed, from any cell of a
  table's last row, or from the last line of the text the page ends in, as long
  as nothing selectable follows. In a paragraph the page ends in, only from its
  end: on its last line arrow down first moves the caret to the end of that
  line, as it always did. It runs after the suggestion menus' keys and
  before the table's own arrow handling.

One transaction, one undo step. Once the page ends in an empty paragraph there
is nothing left to do, so a second click never makes a second empty line; a line
made and left empty stays, as one made with `Enter` would. Covered by
`trailing-paragraph.test.ts` (including that opening a page writes nothing to
the Yjs state) and `e2e/tests/editor.spec.ts`.

## Room past the end of the page

While the page's own editor is being written in, the last line can be
scrolled up to about the middle of the screen, and typing on it keeps it off
the bottom edge (issue #281, "scroll past end"). Nothing of it is stored, so
the Yjs state, the search projection and the export never see it:

- **The space is padding.** `globals.css` gives
  `.ProseMirror.exocortex-editor-canvas[contenteditable='true']` a
  `padding-block-end` of half the viewport less what already lies below the
  scroller's middle, and never less than the trailing line above. Because it
  is the editor's own surface, a click into it is a click below the last
  block: it opens the line `TrailingParagraph` draws, or, on a page already
  ending in an empty paragraph, puts the caret there. Screen only (`@media
screen`), so a printed page ends with its text; a page that is only read
  (no write access, archived, `/geteilt/<id>`) is not `contenteditable` and
  keeps its length, as with the trailing line; a transclusion's editor is not
  the canvas.
- **Following the caret is ProseMirror's.** `WritingRoom`
  (`apps/web/src/components/editor/writing-room.ts`, page editor only) sets
  `scrollThreshold` and `scrollMargin` at the bottom to `bottomRoom`: a quarter
  of the visible page (48 to 200 pixels), plus whatever part of the scroll
  container the visual viewport does not show. That second part is the
  on-screen keyboard: it shrinks only the visual viewport, so without it a
  line made with `Enter` was scrolled into view behind the keyboard. The value
  is a getter on the prop object, read each time ProseMirror scrolls, so no
  scroll code of our own is involved. The space past the end grows by the
  same covered part (`--keyboard-inset` on the editor, set on a resize of the
  visual viewport), because half a phone screen is less than the keyboard and
  the air above it together.

Covered by `writing-room.test.ts` and `e2e/tests/writing-room.spec.ts`
(desktop, print, an archived page, and a phone with a simulated keyboard).

## The caret's block, marked in the margin

While the page's own editor has the focus, a hairline in the left margin
stands beside the block the caret is in, as tall as that block (issue #238).
On a long page, or among nested lists and tables, it answers "where am I
writing" without reading. Nothing of it is stored and nothing in the text
moves:

- **Which block.** `activeTextblockPos` in
  `apps/web/src/components/editor/active-block-marker.ts`: the innermost text
  block holding a text caret. In a list that is the point being written, in a
  table the cell's paragraph, in a quote or callout the paragraph inside it. A
  node selection (a picture, a divider), a cell
  selection and Strg+A over the page mark nothing, because each already shows
  itself.
- **A code block's line** (issue #338). In a code block the line is only as
  tall as the line the caret is on, because a long block marked whole says
  nothing about where in it one is writing. A line is what a newline ends
  (`codeLineAt`), the same line its number counts (`code-line-numbers.ts`), so
  a line that wraps is marked over all its rows and the mark's top meets the
  row its number stands at. Its rows are measured with `coordsAtPos` from the
  line's first character to its last and widened to the block's line height,
  because a character's box is only as tall as the font; if the browser cannot
  say, the block is marked whole. The number of the caret's line is left as it
  is: the mark already names the line, and a number that changed colour would
  be a second signal for the same thing.
- **Only the caret's row, on request** (issue #370). The account preference
  `activeBlockMarkerSpan` is `block` (the default, the whole text block) or
  `line`: then the mark is the caret's own box (`coordsAtPos` at the head, on
  the side a selection lies), widened to the block's line height by the same
  `padToLineHeight` the code line uses, so it is one visual row of a wrapping
  paragraph. It is measured in the same frame as the block would be, after
  every transaction and every resize, so a keystroke that wraps a word onto
  the next row moves it with the caret. A code block keeps its logical line in
  both modes.
- **Where it is drawn.** One element (`.exocortex-active-block-marker`,
  `data-testid="active-block-marker"`) in the editor's positioned parent, the
  way the drop line is (`block-drop.ts`), and not a decoration on the block: a
  class there would have to make every kind of block a positioned box, and a
  paragraph's pseudo-elements already carry the line's hint and a list's
  markers. `globals.css` fixes `left` at the seam between a heading's
  disclosure lane and the block handle, the same distance from the text column
  however deep the block is nested; the plugin measures only `top` and
  `height`, once per frame, after a transaction, a focus change or a change of
  the editor's size (a `ResizeObserver`, for text that rewraps or a picture
  above that loaded).
- **When.** Only while the editor is editable and focused: it goes with the
  focus (a menu, the sidebar, another window) and is never there on a page
  that is only read or in print. It jumps from block to block; only appearing
  and going fade, over `duration-fast`. Once the fade is over, a hidden line
  is parked at the top with no height (`PARK_AFTER_MS`): an absolutely placed
  box lengthens the scroll area wherever it stands, and nothing measures it
  while it is hidden, so after a rewrap that shortened the page its old place
  kept the page as long as before, and the reader stood in empty space behind
  the end (issue #344).
- **Beside the other things in the margin** (issue #363). The floating bars
  over the text (`selection-toolbar.tsx`, `link-bubble.tsx`, `image-menu.tsx`,
  `table-toolbar.tsx`) carry `z-50`, the stage of every popover, so they stand
  over the line and over the block handle, whose wrapper the drag-handle plugin
  gives `z-index: 10`; all three are drawn into the same parent. The line steps
  back for the handle: `BlockHandle` reports where the handle stands
  (`noteMarkerHandle`, no transaction), and while that block is the caret's or
  one around it (`handleCoversCaret`: a list, a table, the code block whose
  line is marked) the line is hidden like a line without focus. The
  drag-handle plugin hides the handle on `keydown`, so the line is back with
  the first key; a lane of its own was the other option, and there is no room
  for one on a phone, where `shift()` pushes the handle onto the line.
- **Switched off** by the account preference `activeBlockMarker` (on by
  default; `/api/me/preferences`, `exo_me_preferences_set`, the editor group of
  the settings dialog, the palette). `ActiveBlockMarkerSync` in the editor
  chrome hands it and the span to the plugin as a meta transaction
  (`setActiveBlockMarker`), so a changed setting never rebuilds the editor.

It is deliberately unlike the other marks beside a block: an agent's change is
a wash with a tab above the block (ADR-065), a comment a wash with a count at
the right edge. The caret's mark has neither, only the caret's amber at half
strength (DESIGN.md, "The caret's mark"). Unit tests:
`active-block-marker.test.ts`; the browser: `e2e/tests/active-block-marker.spec.ts`.

## Spell check

The browser checks spelling; eXocortex only tells it whether to and in which
language the text is written (issue #294). No engine of our own and no text
to another service: what is underlined and what the context menu suggests is
the browser's dictionary.

- **Where.** The page's text (the `Spellcheck` extension in
  `editor/spellcheck.ts` sets `spellcheck` and `lang` on the editable element
  through ProseMirror's `attributes` prop), the page title
  (`document-title-input.tsx`) and the AI chat's input (`chat-composer.tsx`);
  both textareas spread `useSpellcheckAttributes()`.
- **The setting.** `spellcheck` (on by default) and `spellcheckLanguage`
  (`null` follows the interface language, otherwise a tag from
  `SPELLCHECK_LANGUAGES` in `packages/contracts/src/locale.ts`, with regions
  where spelling differs, de-CH or en-GB) on the account:
  `/api/me/preferences`, `exo_me_preferences_set`, the editor group of the
  settings dialog, and the palette for on and off. The editor is built with
  the setting as it stands (`Spellcheck.configure({ initial })`), so the
  element carries both attributes from its first frame; `SpellcheckSync`
  hands later changes to the running editor as a meta transaction, like the
  caret's mark. The two textareas may start in the interface language for
  the moment before the preferences arrive.
- **What the browser does with it.** Firefox picks the dictionary from
  `lang` when one is installed; Chrome and Edge check against the languages
  enabled in their own settings and largely ignore `lang`; Safari follows the
  operating system. The settings dialog and the feature entry say so.
- **Firefox (issue #364).** Three things in the browser decide more than the
  attributes, measured with a real Firefox: `layout.spellcheckDefault` at 0
  (its setting "Rechtschreibung während der Eingabe überprüfen" switched off)
  checks nothing, `spellcheck="true"` included, and the context menu's tick
  then lasts one page load, which is the "switch it on again and again" of the
  report; existing text in a field is underlined only once the field has been
  focused; and a `lang` without an installed dictionary falls back to another
  one (`de` reaches a `de-DE` dictionary by its prefix). None of it can be set
  from a page, so the settings dialog says it. Playwright's own Firefox ships
  with that preference at 0; the `firefox` project in
  `e2e/playwright.config.ts` sets it back to 1 and runs `spellcheck.spec.ts`,
  which records each field's attributes as it is inserted.
- **Not built.** A language per page: it would need a field on the document,
  a route and a tool for something `lang` only half decides in most browsers.

## Short codes that become symbols

Typing `(/)` turns into ✅ the moment the bracket closes, the way Jira does it
(issue #380). The list is `SYMBOL_SHORTCUTS` in
`packages/contracts/src/locale.ts`: Jira's `(/)`, `(x)`, `(i)`, `(?)`, `(+)`,
`(-)`, `(y)`, `(n)`, `(!)`, `(*)`, `(on)` and `(flag)`, lower case only. The
settings dialog, the MCP descriptions and the tests read it from there; the
feature entry names them in words.

- **An input rule, nothing else.** `SymbolShortcuts` in
  `editor/symbol-shortcuts.ts` reacts to typed text only, so a paste, an
  import, Markdown and every agent write keep the brackets, and nothing in the
  stored document or the API knows the feature exists. Tiptap's input rules
  already skip code blocks and inline code; the pattern adds that a code
  glued to a letter or digit stays (`f(x)`).
- **Taking it back.** Backspace right after is Tiptap's own `undoInputRule`.
  Strg + Z would be the collaborative history's, which groups keystrokes and
  would take the word typed before it too, so the extension claims `Mod-z`
  (priority 1001, above Collaboration's 1000) for exactly the one transaction
  after its own replacement, tracked by a plugin flag that any later change
  or caret move clears, and otherwise lets the key through.
- **The setting.** `symbolShortcuts` on the account, on by default: the codes
  are rare in prose, one key brings them back, and a shortcut nobody switched
  on is one nobody finds. The switch is for somebody who numbers with `(i)` or
  writes `(x)` as a variable: the editor group of the settings dialog, the
  palette, `exo_me_preferences_set`. The rule reads it on every match through
  `configure({ enabled })`, so a change needs no rebuild and no sync component.
- **Not in the AI chat.** Its input is a textarea whose text a model reads,
  and a model reads `(x)` as well as ❌; an input rule there would only add an
  undo path the textarea does not have. Nor in the page title, which is a
  name rather than prose.

## To the end of a long page and back

A page clearly longer than the screen gets two round buttons at the bottom
right of the document area, "Zum Seitenende" and "Zum Seitenanfang" (issue
#292, `page-jumps.tsx`). Editor chrome, like the outline: portalled into the
`data-outline-host` area, never into the document.

- **When.** `page-jumps-geometry.ts`: from a page of three screens on
  (`LONG_PAGE_SCREENS`, measured on the scroll container, the room past the
  end included), and each only towards an end more than a screen away, so
  neither flickers with every line scrolled.
- **Where.** `globals.css`, beside the outline's lane rule: above the phone's
  outline button and left of a pinned list, read from
  `data-outline-placement`, which `PageOutline` writes on the host. Where the
  margin cannot hold them (`jumpsFitBeside`) they step aside while the editor
  has focus, like the phone's outline button.
- **What a jump does.** It scrolls the container, and with a fine pointer on
  an editable page also puts the caret at the end (or the start) through
  `focus('end', { scrollIntoView: false })`: a selection, never a paragraph,
  so the line after the last block (#257) stays drawn only. A touch screen
  only scrolls, because a caret there opens the keyboard over the end the
  reader wanted; without a caret the scroll container (`tabIndex={-1}`) takes
  the focus.
- **Palette.** "Zum Seitenende springen" and "Zum Seitenanfang springen" while
  the page is long, contributed by the same component. Strg + Ende and
  Strg + Pos1 already do it inside the text, so there is no new shortcut.
- **No tool.** Pure navigation: nothing on the page changes and no route is
  behind it. An agent reaches a page's end through the map of `exo_page_read`
  (ADR-056).

The buttons are `FloatingJumpButton`, the chat's jump button (#242) moved out
of the panel so both look the same. Unit tests: `page-jumps-geometry.test.ts`;
the browser: `e2e/tests/page-jumps.spec.ts`.

## The reader's place across a change of width

A page that changes its width (`Document.layout` from the palette or the
properties dialog, a pinned outline taking its column, a resized window or
side bar) rewraps, and a long page gets hundreds of lines shorter or longer
while `scrollTop` stays the same number of pixels. The browser's scroll
anchoring does not step in: a width change on the anchor's ancestors is what
suppresses it. `ReadingPointKeeper`
(`apps/web/src/components/editor/reading-point.ts`, page editor only) keeps
the place itself (issue #344):

- **What the place is** (`readingPointOf`): at the end of the scroll range,
  the end; else the caret, while it is in view, at its height on the screen,
  focused or not (the palette and the dialog hold the focus while the width
  is chosen); else the first block reaching into the screen, with the share
  of its height already scrolled past. At the very top there is nothing to
  keep.
- **When it is taken:** in the frame after a scroll or a transaction, and
  only in the width the resize observer last reported. The document update
  that changes the width also dispatches transactions, and a frame measuring
  before the observer has run would keep the rewrapped page as the place.
- **When it is put back** (`readingPointShift`): when a `ResizeObserver` on
  the editor reports a width other than that one. The end is scrolled to; the
  caret and the block are scrolled by the difference. A place taken after the
  rewrap already (same width) moves nothing.

Unit tests: `reading-point.test.ts`; the browser, from the end of the page,
in the middle, with a caret and with the outline pinned:
`e2e/tests/page-width-switch.spec.ts`.

## The heading a jump landed on

A jump from the outline (`use-outline-tracking.ts`, `jump`) or a click on a
section link or a table of contents entry (`link-navigation.tsx`, the
`anchor` target) calls `flashJumpTarget(element, scroller)` from
`apps/web/src/components/editor/jump-target.ts` before it scrolls (issue
#290). The heading is lit and let go again; nothing is stored:

- **Drawn like the caret's mark.** One element (`.exocortex-jump-target`,
  `data-testid="jump-target"`, `aria-hidden`) in the editor's positioned
  parent, placed over the heading's box in that parent's coordinates, so it
  scrolls with the text, at `z-index: -1` under the text; the parent is
  `isolation: isolate` only while a field is in it, so the field cannot sink
  below the page. Never a class or a decoration on the heading: a jump
  is reading, and the editor's DOM observer must see no change it could parse.
  A second jump in the same editor replaces the field.
- **When it goes.** `data-state="fired"` at once; once no scroll event has
  arrived for 140 ms (or after 1.6 s whatever the reader does), it holds for
  520 ms and turns `settling`, which `globals.css` fades over
  `duration-settle` before the element is removed. With reduced motion the
  scroll is `auto`, the hold is 900 ms and the element simply goes.
- **No tool.** It is a picture of where the scroll arrived, in the reader's
  browser: no agent scrolls anybody's page, so there is nothing for the MCP
  catalogue to mirror (rule 11 covers capabilities, and this adds none).

Unit tests: `jump-target.test.ts`; the browser: the outline test in
`e2e/tests/page-outline.spec.ts` and the table of contents test in
`e2e/tests/editor.spec.ts`.

## Where a new code block goes

The catalog's "Codeblock" (slash menu, selection toolbar), `Mod-Alt-c` and a
fence typed at the start of a line (` ``` `, ` ```ts `, `~~~`) all
go through `placeCodeBlock` (`code-block-placement.ts`, issue #318), wired in
by overriding `setCodeBlock`, `toggleCodeBlock` and the input rule in
`code-block.ts`. Upstream ended every one of them in `setBlockType` on the
text block holding the caret. A list item's first paragraph cannot change
type, so Tiptap's `setNode` lifted it out of every list first (`clearNodes`):
the item's text went into the code, the list was split around it, a nested
sibling lost its indentation, and an item with sub-items changed nothing.
`Umschalt+Enter` for a fresh line under an item's text is still the same
paragraph, which is how "the text above came along". The fence never fired
in a list item or after a line break at all. The rule now, as Notion keeps it:

- **An empty line becomes the block.** An empty paragraph turns into it where
  it stands. An empty list item is replaced by it (`liftListItemOut`): the
  list splits around it, a numbered second half starts again at one, and
  sub-items the empty item held stay a list directly underneath. A sub-item
  is replaced inside its parent item, so the block keeps the indentation. An
  empty line after `Umschalt+Enter` leaves its paragraph together with its
  line break, and the block stands where the line stood: under the text, or
  between the two halves when the line was in the middle.
- **Text stays where it is.** With the caret on a list item's text, a new,
  empty block goes directly under that text, inside the same item and before
  its sub-items. A free text block (a paragraph, a heading, a second
  paragraph in an item) still turns into the block, text and all: nothing has
  to move for that.
- **A selection becomes code, and only the selection.** Inside one text block
  the selected text is cut out into the block; the text before stays, the
  text after follows the block as a block of its own. A selection of a list
  item's whole text replaces the item, which is also what "Umwandeln in" in
  the handle's menu does (issue #284). A selection over several blocks, and
  the command inside a code block (back to a paragraph), are upstream's.
- **Backspace in an empty code block inside a list item** makes it an empty
  line of that item again; upstream's `clearNodes` lifted it out of the list.

The change is planned on a transaction of its own and copied over only when
it worked, so it is one dispatch and `Strg+Z` takes it back in one step.
Covered by `code-block-placement.test.ts` and `e2e/tests/editor.spec.ts`.

### The language a new code block starts with

The code blocks of one page are mostly in one language, so each of the ways
above, when it names no language (the catalog entry behind the slash menu,
the toolbar and "Umwandeln in", `Mod-Alt-c`, a bare ` ``` `), starts the new
block with its neighbour's (`neighbourCodeLanguage` in
`code-block-language.ts`, issue #258): the nearest code block before it,
wherever it stands (list, callout, column), else the nearest one after it,
else none as before. ` ```sql ` keeps its own name, and the picker in the
block's corner changes it afterwards as always.

The page is read, nothing is remembered: there is no state to store or to
keep in step between two people on one page, and a reload gives the same
answer. A neighbour without a language counts as a choice, so the plain
output block right above wins over a shell block further up; "the block
above decides" is a rule a reader can predict. Inside a code block nothing
is looked up, because there the command turns the block back into a
paragraph and a language would make upstream's toggle miss it.

Only the editor's own commands do this. A Markdown fence without a language
from an agent, an import or a paste stays without one: that text said what
it meant. Covered by `code-block-language.test.ts`.

## Backspace and Delete next to a code block

ProseMirror's `joinBackward` and `joinForward` treat a code block like any
text block and join it with its neighbour (issue #319). A code block keeps its
lines as `\n` inside one text node, so the join turned them into line breaks
of the paragraph above (the schema's `linebreakReplacement`) and the block was
gone; after a list the code landed in the last point as raw newlines, after a
callout it moved into the callout, after a picture the picture was deleted,
and as the first block of the page Tiptap's `clearNodes` turned it into a
paragraph full of newlines. The other way round, the text below a code block
was pulled into the code. Removing the empty lines above a code block from its
first character broke the block the moment the last empty line was gone.

`code-block-edges.ts` answers both keys first, from the code block's own
keymap in `code-block.ts`. The rule: **a code block is never joined with a
neighbour by Backspace or Delete.** One key removes at most one empty line
between the block and its neighbour; otherwise the caret moves and nothing
changes type.

- Backspace in an empty line above a code block removes the line (also at the
  top of the page, where it used to do nothing).
- Backspace at the start of a code block with code in it: an empty line
  directly above goes and the block moves up; otherwise the caret goes to the
  end of the block above (the last point of a list, the text of a callout),
  or a block without text (a picture) is selected. As the first block of the
  page, or of a column or table cell, nothing happens.
- Backspace at the start of an empty code block makes it an empty paragraph
  where it stands, inside a list item too (#318), keeping its block id.
- Backspace at the start of the line below a code block: an empty line goes,
  text stays where it is; the caret goes to the end of the code.
- Delete at the end of the line above a code block (also the last point of a
  list above it): an empty line goes, text stays, the code is never pulled in.
- Delete at the end of a code block: an empty line below goes, a picture
  below is selected, anything else stays.

Every outcome is one transaction, so `Strg+Z` takes it back in one step. A
selection across the block's edge is still ProseMirror's ordinary deletion.
Covered by `code-block-edges.test.ts` and `e2e/tests/editor.spec.ts`.

## Code highlighting

A code block stores only its language's name (`language` attribute, the word
after a Markdown fence); the colours are decorations derived at render time,
so nothing about highlighting is ever written to the Yjs state (issue #317).

- **The plugin** (`code-highlight.ts`) replaces the one in
  `@tiptap/extension-code-block-lowlight`, which is no longer a dependency. It
  recomputes from node identity rather than from the shape of a transaction:
  an unchanged block is the same immutable node object, so a block whose text
  or language changed is a new object and is highlighted again, whatever the
  change was (typing, the bar's language picker with the caret elsewhere, an
  undo, a write from the collaboration server). Spans of unchanged blocks come
  from a `WeakMap` keyed by the node.
- **No guessing.** An empty language, `text`, or a name no grammar knows
  draws no colour at all. The upstream plugin called `highlightAuto` there,
  which coloured terminal output as Python. Automatic detection is not offered
  as an option either: on short snippets and on output it is wrong more often
  than right, and it would run every grammar on every keystroke.
- **Grammars** are registered one by one in `code-block.ts`. `bash` and
  `console` are our wrappers in `code-grammars.ts`: `bash` adds commands,
  options and paths to upstream's grammar (alias `shell`), `console` is a
  terminal session where a line starting with a prompt (`user@host:~$`,
  `host:~/scripts #`, `[me@box dir]$`, `$`, `#`) is a bash command and every
  other line is output, left plain. A block stored as `bash` (or `sh`,
  `shell`) that holds one unmistakable prompt (`looksLikeSession`: a host or
  path before the `$`/`#`, or a bare `$ `) is highlighted as `console`; its
  stored language is not touched. Most "Shell" blocks are pasted terminals,
  and read as a script their prompt's `#` opened a comment. `dotenv` and `env`
  are aliases of `ini`. Code renders with `translate="no"`, so a browser's page
  translation leaves it alone.
- **Colours** are the `--syntax-*` tokens (`tokens.css`, DESIGN.md §2 "Syntax"),
  mapped from highlight.js classes in `apps/web/src/app/globals.css`. The AI
  chat renders fenced code with the same registry through `highlightCode`.

A new language is an import and a line in `lowlight.register`, plus an entry in
`CODE_BLOCK_LANGUAGES` if the picker should offer it. Covered by
`code-block.test.ts` and `e2e/tests/editor.spec.ts`.

### Diagrams

A code block whose language is `mermaid` is drawn (issue #424, ADR-149). The
document holds the code block and nothing else, so Markdown, search, comments,
versions and every page tool see its text.

- `packages/editor/src/diagram.ts` turns the source into one SVG with Mermaid,
  without a DOM. The library is imported when the first diagram is drawn. A
  source above 20,000 characters is refused.
- The SVG is only ever the `src` of an `<img>`. Never put it into the page as
  markup: as an image it runs no script and loads nothing.
- `apps/web/src/components/diagram` holds the rest. `useDiagram` waits until
  the source stands still, keeps the last drawing that worked and complains
  after a second. `DiagramFigure` is the picture, its larger view and the
  button to the source. `diagramColors` reads the tokens as `#rrggbb`.
- In an editor `DiagramDecorations` puts the picture into the code block as a
  widget. The source is shown while the caret is in it, while there is no
  picture and after a click on the button; otherwise its text has no size.
- The chat, shared pages and work items draw through `ChatCodeBlock`.
- A PDF made by the render job shows the picture too, in light colours
  (`docs/render.md`).

Covered by `diagram.test.ts` and `e2e/tests/diagrams.spec.ts`.

### Interactive figures

A code block whose language is `figure` holds a definition: one JSON object
with a tree of elements, a flat state and formulas (issue #424, ADR-149).

- `packages/contracts/src/figure.ts` is the format. `FIGURE_CATALOG` names every
  element and property, `FIGURE_LIMITS` every bound. `checkFigure` answers with
  the figure or with one problem and its place. Nothing else decides whether a
  definition may be drawn: the renderer behind it never ends on an element
  that contains itself.
- Formulas are the database's language (ADR-041) without dates, computed by
  `formula-evaluate.ts` with the rules of the SQL half.
- `interactive-figure.tsx` draws it with `json-render` and our own components.
  A formula is its directive `$expr`. What a reader moves is React state.
- A page write that brings in a wrong figure warns (`figure-warnings.ts`).
  `exo_figure_check` carries the format for agents; its domain `figures` is
  offered when a task's words ask for it (`mentionsFigures`).

A figure is drawn in three places from the same check: here, in the PDF
(`apps/worker/src/processors/render/drawings.ts`) and in the chat of an MCP host
(`packages/mcp-tools/figure-app/view.ts`, ADR-154).

A new element: an entry in `FIGURE_CATALOG`, a component in `REGISTRY`, a shape
in the other two, a word in the description of `exo_figure_check`, and an example
on `/design-system`.

Covered by `figure.test.ts`, `formula-evaluate.test.ts`,
`e2e/tests/diagrams.spec.ts` and `e2e/tests/mcp-figure-view.spec.ts`.

## Tidying a code block

"Code aufräumen" (issue #324) is a button in the code block's bar and a
palette command while the selection stands in a code block. `tidyCode` in
`code-tidy.ts` holds the rule, `tidyCodeBlockAt` applies it to one block by
replacing only the stretch that differs, as one transaction; the bar ends the
collaborative history's capture before and after it, so `Strg + Z` takes back
exactly the tidying.

Only what cannot change the code's meaning in any language: `\r\n` becomes
`\n`, spaces and tabs at a line's end go, and blank lines at the start and
end of the block go. Indentation is never touched (a tab width is nowhere
stated, a Makefile needs its tabs, Python and YAML read it as structure, and
removing a shared indent changes a here-document or a multi-line string), and
empty lines between the code stay. Markdown keeps two or more spaces after
text (a hard break); a diff keeps every line as it is and loses only truly
empty edge lines, because a context line for an empty line is a single
space. A new language-specific step belongs here only if it is just as safe.

Agents have no tool of their own for it: the block's code is text they read
and write with `exo_page_block_read` and `exo_page_block_update` already, so
tidying it is an edit, not a capability. Covered by `code-tidy.test.ts` and
`e2e/tests/editor.spec.ts`.

## Line numbers in a code block

Pale numbers in a code block's left margin (issue #321), drawn by the editor
and never part of the text.

- **How.** `code-line-numbers.ts` puts a widget decoration at the start of
  every line (`codeLineStarts`: offset 0 and after each `\n`, so a trailing
  newline has its empty last line numbered). Being at the line's start, a
  number stands at the first row of a line that wraps and at no other. The
  widget is an empty `contenteditable=false` span; CSS draws the figure from
  `data-line`, positions it absolutely into the block's left padding and
  widens that padding by the block's `--code-line-digits` (a node decoration
  on the `pre`). Rebuilt like the highlighting, from node identity.
- **Never content.** Not in the document, so not in the clipboard
  (ProseMirror serialises the slice, and the span has no text a native
  selection could take), not in Markdown, PDF or the Yjs state.
- **The setting is the person's, not the block's.** `codeLineNumbers` on the
  account: `off`, `hover` (default) or `always`, through
  `/api/me/preferences`, `exo_me_preferences_set`, the editor group of the
  settings dialog and the palette (the two modes that are not current).
  `CodeLineNumbersSync` hands it to the editor as a meta transaction, on a
  page the reader writes on and on one they only read; the plugin writes
  `data-code-line-numbers` on the editor element and the stylesheet reads it.
  Whether one reads code with numbers is a habit, the same on every page; a
  switch per block would ask every writer to decide for every reader.
- **The margin never moves the code.** In `hover` and `always` the padding is
  reserved, and `hover` only fades the numbers in while the pointer rests on
  the block. `off` hands the margin back and builds no widgets. Printing
  keeps the numbers for `always` only.
- **Not built.** Numbers in the AI chat's fenced code and the public
  Markdown reader: both render outside the editor, and a chat answer's code
  is short.

## Markdown

- import: `parseMarkdown(markdown)` → ProseMirror JSON (markdown-it token walker)
- export: `serializeMarkdown(document, options)` → deterministic Markdown
- Yjs bridge: `markdownToYjsState`, `yjsStateToMarkdown`, `materializeYjsState`

Supported: YAML frontmatter (unknown keys preserved), headings, emphasis, inline
code, fenced code with language, blockquotes, bullet/ordered lists, task lists,
tables, images, links, wiki links (`[[Seite]]` and `[[Seite|Label]]`), horizontal
rules, hard breaks, callouts, optional block ids, the inline styling marks
(`==hervorgehoben==`, `++unterstrichen++`, `^hoch^`, `~tief~`), mentions
(`@[[Seite]]`, `@[Person]`, `@(2026-08-04)`), mathematics (`$inline$` and `$$block$$`)
and the container blocks below.

### An image's size, caption and frame

An image carries three attributes beside `src`, `alt` and `title` (issue #291,
`packages/editor/src/image.ts`): `size` (`small`, `medium`, `large`, or `null`
for the picture's own size, never wider than the column), `caption` (one line
of plain text, or `null`) and `border` (a hairline frame). In Markdown they
follow the image directly as one attribute block, `key=value` pairs as in
Pandoc's attribute syntax, and a picture with none of them is written exactly
as before:

```markdown
![Plan](/api/attachments/<id>/download){size=small border=true caption="Abb. 1: \"Plan\""} ^blockid
```

The block is read by an inline rule (`imageAttributesRule` in
`markdown/inline-rules.ts`) only directly behind an image, so the caption is
taken verbatim and an asterisk or `[[` in it stays a character; a brace
anywhere else is text. Unknown keys are skipped, an unterminated quote is no
block at all. The caption goes into the search projection; the render worker
(`captionImages` in `apps/worker/src/processors/render/prepare.ts`) prints it
in italics under the picture and drops size and frame, which GFM cannot say.

The node draws a `figure.exocortex-image[data-image]` with `data-size`,
`data-border`, the `img` (which keeps `data-zoomable` for the lightbox) and a
`figcaption`; the figure is the block, so it carries the block id and the
selection, and pasted HTML is read back from it. `ReadingMarkdown` draws the
same figure on a shared page. In the editor the menu at a selected picture
(`apps/web/src/components/editor/image-menu.tsx`) writes all three through
`updateImageAt`, attribute steps that keep the node selection; `Tab` on a
selected picture goes into it, `Escape` back. Agents write the notation
above, through `exo_page_write` or, for one picture, `exo_page_block_update`.

The menu also edits the stock `alt` (issue #368), through the same
`updateImageAt` and `normalizeImageAlt` (one line, at most 1000 characters).
The empty string is a value of its own: the picture only decorates, and the
`img` is drawn with `alt=""`. A picture whose `alt` is `null` (pasted HTML
without one) is drawn the same way rather than without the attribute, which
would have a screen reader spell out its address. A file dropped or pasted
starts with its file name, one uploaded from the slash menu with none. In Markdown the text alternative is the image's label, `[`, `]` and
`\` escaped by the serializer, and the parser reads the label as text (the
way markdown-it renders `alt`), so `![](…)` round-trips as decoration.

### Container syntax

Blocks CommonMark has no notation for use a generic directive
(`packages/editor/src/markdown/container-rule.ts`):

```markdown
:::toggle Zusammenfassung
Inhalt
:::

::::columns
:::column
links
:::
:::column
rechts
:::
::::

:::toc
:::

:::page Andere Seite
:::

:::transclusion Projektseite^k3h9s0p2m1qa
:::

:::video /api/attachments/abc/download Aufzeichnung.mp4
:::

:::embed https://www.youtube-nocookie.com/embed/xyz
:::
```

Names in use: `toggle`, `columns`, `column`, `toc`, `breadcrumb`, `page`,
`database-embed`, `saved-query`, `transclusion`, `file`, `video`, `audio`,
`pdf`, `embed`, `bookmark`. A unit claims a name through the
`containers` field of its Markdown adapter and returns how many nodes it opened;
the importer closes exactly those at the matching `:::`. An unknown name is ignored
rather than dropped, so its content survives as plain blocks.

`:::transclusion` (issue #78, ADR-045) addresses its source by **title**, like
`:::page` and `[[Titel]]`, so an exported file carries no internal document
ids and an import binds the title back through `bindPageLinkIdentities`. What
follows the `^` is a block identifier and _is_ written, because it is the
address of the part and nothing else names it; a caret that is not followed by
a valid block identifier stays part of the title. An export may also be asked to
put the source's text in place of the reference
(`?transclusions=text`, `DocumentMarkdownService.applyTransclusions`), which is
what a file that leaves this deployment needs.

Callout syntax (Obsidian-compatible, issue #306):

```markdown
> [!warning] ⚠️ Optionale Überschrift
> Inhalt der Box
```

The keyword between `[!` and `]` is the frame colour, the emoji at the start of
the line the symbol, the rest the heading. Export writes the keyword other
tools colour the same way where there is one (`note` for the plain frame,
`info` blue, `success` green, `warning` yellow, `danger` red) and the colour's
own name otherwise (`gray`, `brown`, `orange`, `purple`, `pink`), and it always
writes the symbol. Import also reads a header without a symbol, which is how
every callout before #306 was written: the keyword then supplies the symbol too
(`warning` the warning sign, `note` the memo). GitHub's alerts (`[!NOTE]`,
`[!TIP]`, `[!IMPORTANT]`, `[!CAUTION]`), Obsidian's further types and aliases,
its fold marker (`[!note]-`) and its metadata (`[!note|wide]`) are read as well;
an unknown keyword is the plain frame with the light bulb. The table is
`CALLOUT_KEYWORDS` in `packages/editor/src/callout.ts`.

Block ids are written only with `{ includeBlockIds: true }`, as an Obsidian-style
`^id` suffix. Raw HTML is not accepted on import: HTML is never canonical and
accepting it would create an XSS surface.

Round-trip guarantees are covered by the fixtures in
`packages/editor/src/fixtures.ts`; the round-trip test iterates all of them
automatically. Exact whitespace is not preserved; semantic content is. The two
deliberate exceptions (text colour, non-default background) are in
`docs/deviations.md`.

### The table of contents is a marker

`:::toc` and `:::` are the whole block (issue #228). Its entries are derived
from the page's headings wherever it is drawn and never stored or exported:
a written-out list would be a second copy of every heading that goes stale the
moment one is renamed (ADR-007). `readOutline` reads them from an editor
document and `readOutlineFromJson` from JSON, both in
`packages/editor/src/table-of-contents.ts`; they leave out empty headings and
count the indentation over the levels the page really uses, as the floating
outline does. Each entry links to its heading's block id, so a renamed heading
keeps its link.

Where it is drawn:

- **Editor**, also read-only: the plain-DOM node view redraws on every
  transaction that changed the document. It has to listen for them itself,
  because ProseMirror asks a node view to update only when its own node
  changed, and a heading edited elsewhere leaves this node untouched.
- **Public link**: `pruneForReading` keeps the node, and `ReadingMarkdown`
  draws it from the headings it renders, which get positional anchors
  (`abschnitt-1`, …) since that Markdown carries no block ids.
- **PDF**: Pandoc's own table of contents, see `docs/render.md`.
- **Markdown export and agents**: the marker as it is; the plain text for the
  search index leaves it out, since the headings are indexed already.

## Adding a new block node

The `callout` node is the reference implementation. To add, for example, a
`toggle` node:

1. **Create the node** in `packages/editor/src/toggle.ts`:
   ```ts
   export const Toggle = Node.create({
     name: 'toggle',
     group: 'block',
     content: 'block+',
     addAttributes() {
       return { open: { default: false } };
     },
     parseHTML() {
       return [{ tag: 'details[data-toggle]' }];
     },
     renderHTML({ HTMLAttributes }) {
       return ['details', mergeAttributes(HTMLAttributes, { 'data-toggle': '' }), 0];
     },
   });
   ```
2. **Add a Markdown adapter** — a `blocks.toggle` serializer and, if the syntax is
   not already produced by markdown-it, a token handler.
3. **Register it** in `EXOCORTEX_EDITOR_EXTENSIONS` with the schema version it is
   introduced in.
4. **Make it addressable** by adding `'toggle'` to `ADDRESSABLE_BLOCK_TYPES`.
5. **Add a catalog entry** so it appears in the slash menu, the turn-into menu and
   the block menu (`block-catalog.ts`, or next to the node like `toggleBlocks`).
6. **Style it** in `apps/web/src/app/globals.css` under `.exocortex-editor`.
7. **Add a fixture** to `packages/editor/src/fixtures.ts` — the round-trip test
   iterates every fixture automatically.
8. Run `pnpm --filter @exocortex/editor test`.

The real `toggle` unit is `packages/editor/src/toggle.ts`; `columns.ts` is the
reference for a node with its own commands, `table-of-contents.ts` for one with a
plain-DOM node view. A plain-DOM node view never writes a sentence of its own:
it reads `this.options.words` (German by default), the node's name goes into
`WORDED_NODE_NAMES` in `extensions.ts`, and the text is a field of
`EditorWords` that `useEditorWords` in `apps/web` fills from `editor.nodeViews`
(docs/i18n.md).

## Page references and their identity

Three notations point at another page: the `pageLink` block, `mention` with
`kind: 'page'`, and the `link` **mark** carrying a `wiki:` address, which is
what `[[Titel]]` in running text becomes. All three store the **identity** of
the target (`documentId` / `id`) next to the **title** they display, and all
three write only the title to Markdown. `[[Titel]]` is therefore an interchange
format, not the storage format: an exported file still contains no internal
identifiers, and renaming a page no longer breaks the references to it
(issue #14 for the block, issue #24 for the mark).

The three pure operations that keep those two halves in step live in
`packages/editor/src/page-link-identity.ts`:

| Function                 | Used by                                        | Does                                                                                                                                                                                                                                                       |
| ------------------------ | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolvePageLinkTitles`  | Markdown export                                | rewrites every stored title from its identity, so a file says what the target is called _now_. For a mark it rewrites the address, and the visible text only when that text still _was_ the address — `[[Ziel\|siehe dort]]` is a wording the author chose |
| `bindPageLinkIdentities` | Markdown import, `POST /documents/:id/content` | maps a title back onto a page of the workspace                                                                                                                                                                                                             |
| `resolvePageLinkTarget`  | the `pageLink` node view                       | decides what a reference resolves to, identity first, title as the fallback, `unresolved` when neither answers                                                                                                                                             |

An unresolved reference is visible in both notations: the block says so on its
own card, a `[[Titel]]` in prose is marked by a ProseMirror decoration
(`apps/web/src/components/editor/wiki-link-markers.tsx`) rather than a stored
attribute — whether the other page exists is a fact about the workspace, not
about this document, and it has to change without this document being edited.

All three take the lookup as an argument, because only the application may talk
to the database; `apps/api/src/documents/page-link-identity.service.ts` supplies
it from one read of the workspace. A reference that resolves to nothing is
never dropped — it is shown as unresolved and offers to create the page.

### A pasted address becomes a reference

"Link kopieren" in the page's menu (and `Strg + K`) puts the page's address on
the clipboard, and pasting an address of this deployment into a page writes a
reference instead of a bare URL (issue #276). `parseDocumentAddress` in
`packages/contracts/src/document-address.ts` decides whether a pasted text is
one of our page addresses (`/arbeitsbereich/<ws>/seite|projekt/<id>`,
`/geteilt/<id>`, an optional `#blockId`; an absolute URL only on this origin),
and `PageAddressPaste` in `apps/web/src/components/editor/page-address-paste.ts`
asks the API for the page as the reader, through the page view's cache entry,
before it writes anything. `linkForPastedAddress` makes the choice:

- a page of this workspace becomes a `wiki:` mark with the page's identity and
  its title as the words, the same thing the `[[` menu writes;
- a section or block link stays an address (`#blockId` on the same page, the
  page's workspace path otherwise), because a reference names a page, never a
  place on it;
- a page of another workspace keeps the address it came through, because a
  reference resolves within one workspace.

Text that was selected keeps its words and becomes the link. A page the reader
cannot open (or one in the trash) is written as the address itself, linked, so
its title never reaches the editor. The lookup is asynchronous; the place it
belongs is kept in plugin state and mapped through every transaction in
between, and a collaborator's sync that replaces the whole stretch falls back
to the caret. Inside code the paste is left alone.

### A pasted web address shows its page's title

Any other single `http(s)` address pasted onto nothing selected is handled by
`WebAddressPaste` (`apps/web/src/components/editor/web-address-paste.ts`,
issue #322), priority 1050: after `PageAddressPaste`, ahead of the link
extension. It writes the address at once, linked, exactly as the link
extension would, then asks `POST /api/workspaces/:x/research/link-title` for
the page's title. The browser never talks to the pasted host: the API reads
it with `readLinkTitle` (`packages/ai/src/link-title.ts`), one GET through
`createGuardedFetch` with `allowHttp`, every redirect through the guard again,
only the head, five seconds for everything, no AI switch for a person (a run
of the built-in AI asking the same route follows `ai.webResearchEnabled` and
its fetch budget, issue #425).

When the title arrives the link's words are replaced, but only while the
stretch is still the address, linked to itself (`stillAsPasted`); typing into
it, re-linking it or a collaborator replacing it means somebody decided. The
replacement is a step of its own in the collaborative history: the Yjs undo
manager merges changes within 500 ms, so `stopUndoCapturing` ends the step
before and after it (that is why `apps/web` depends on `@tiptap/y-tiptap`
directly, the same copy the collaboration extension uses). `Strg + Z` then
takes the title back and leaves the bare address. The link's menu offers
"Titel als Text" or "Adresse als Text" for any web link later
(`link-bubble.tsx`).

## Document migrations

`EXOCORTEX_SCHEMA_VERSION` is stored on every `DocumentContent` and
`DocumentSnapshot` row. It is at **8**: version 2 added the full block set,
version 3 the database embed, version 4 the page link's identity, version 5 the
link mark's, version 6 the callout's symbol, heading and colour, version 7 took
databases out of table cells, version 8 gave the image its size, caption and
frame (an identity migration like 2 and 3: the defaults are how every picture
already looked).

`SCHEMA_V2_MIGRATION` and `SCHEMA_V3_MIGRATION` are identity migrations — those
steps were purely additive. They exist because `migrateDocument` requires
exactly one migration per version step, which keeps the upgrade path explicit
instead of silently permissive. `SCHEMA_V4_MIGRATION`
(`packages/editor/src/schema-v4.ts`) is the first one that actually rewrites
nodes: it gives every `pageLink` an explicit `documentId: null`, so "no identity
recorded" is one case instead of two. `SCHEMA_V5_MIGRATION`
(`packages/editor/src/schema-v5.ts`) does the same for the `link` **mark**,
which is what `[[Titel]]` in running text is (issue #24) — the notation people
actually type, and the one #14 left behind. Neither can invent an identity —
that needs a workspace and a database — so old references keep resolving through
their title until someone edits them or the document passes the Markdown
boundary, where `bindPageLinkIdentities` binds them.

`SCHEMA_V6_MIGRATION` (`packages/editor/src/schema-v6.ts`, issue #306) is the
first that changes what a stored node _is_, and the first applied to the
canonical state rather than only to derived JSON. A callout's `variant`
becomes the `emoji` and `color` it stood for; a heading stays as it was and
none is invented. It runs in three places:

- `migrateCalloutsInYjsDoc` (`callout-yjs.ts`) sets and removes the attributes
  on the stored Yjs elements in one transaction, so the page keeps its history
  and nothing is rebuilt from Markdown. The collaboration server calls it in
  `afterLoadDocument` for every page it opens (an open page is its to write,
  ADR-016), and `pnpm --filter @exocortex/api documents:migrate`
  for every stored page at once, after a deploy; both are idempotent, so the
  two meeting on an open page store a migrated page whichever writes last.
  Both reach it through `migrateYjsDoc` (`yjs-migrations.ts`), which runs
  every Yjs migration in version order.
- `currentContentOfState` (`migrations.ts`) derives a stored state and runs
  `migrateDocument` on it. Restoring a snapshot from an older schema goes
  through it and is applied as an edit like any other restore (before #306
  such a snapshot was put back byte for byte); the snapshot comparison derives
  both sides through it, so a migration does not show as a change.
- `resolveCallout` reads the old attribute wherever a callout is drawn or
  written out. `variant` stays in the schema, read only, for exactly that: a
  state a migration has not reached yet (a snapshot restored byte for byte, a
  browser that has not reloaded) still shows its symbol and colour.

`SCHEMA_V7_MIGRATION` (`schema-v7.ts`, issue #312) is the second of that
kind. A database standing in a table cell (`databaseEmbed`, at any depth)
becomes a `pageLink` to the same database: its `title`, its `documentId` (or
none, for an embed never bound, which then resolves by title) and its block
identifier, so a comment or transclusion aimed at it finds the link.
`migrateTableCellBlocksInYjsDoc` (`table-cell-yjs.ts`) puts the new element at
the old one's index and deletes the old one in one transaction; everything
else in the cell and the page stays the same Yjs item. It runs where schema 6
runs: `afterLoadDocument` and `documents:migrate` through `migrateYjsDoc`, and
`currentContentOfState` for a snapshot. When it arrived (2026-11-28) no page
of this deployment had one.

To add one:

1. bump `EXOCORTEX_SCHEMA_VERSION` in `packages/editor/src/contract.ts`,
2. add a `DocumentMigration` (`fromVersion`, `toVersion`, `description`, `migrate`)
   to the `migrations` array of the extension that changed,
3. call `migrateDocument(json, storedVersion)` where stored content is read
   (`currentContentOfState` does both steps for a stored Yjs state),
4. if the change alters stored nodes rather than adding defaults, migrate the
   canonical state too, the way `callout-yjs.ts` does, and add the step to
   `migrateYjsDoc` in `yjs-migrations.ts` so the collaboration server and
   `documents:migrate` both run it.

`migrateDocument` refuses to downgrade a document written by a newer build, and
requires exactly one migration per version step, so the path is deterministic.

## Server-side use

`getExocortexSchema()` builds the ProseMirror schema without a DOM, which is what
makes headless materialization and Markdown import possible in the worker and the
API. `validateProseMirrorDocument()` rejects invalid JSON before it can become
canonical Yjs state.
