# Database views

Notion-style typed databases: a `Document` with `type: 'COLLECTION'`, typed
`DatabaseProperty` columns, saved `DatabaseView`s (Table/Board/Gallery/Calendar)
and rows that are ordinary `Document`s (`type: 'PAGE'`) underneath it. Read
`docs/adr/ADR-011-database-rows-are-documents.md` first — this document is the
"how to extend" recipe, the ADR is the "why".

Rows being documents does not make them pages of the hierarchy. The sidebar,
the move menu, the editor's `@` menu and link markers, and `exo_page_tree` ask
the tree with `rows: 'count'`, so a database appears there once, with its row
count, and its rows live in its views (issue #221: unfolding ten thousand rows
took 18 s and 1.6 GB). A row that has sub-pages of its own is the exception:
it stays under its database, with them, so no sub-page drops out of the tree.
Opening a row unfolds nothing; the path above the page says where it lives.

What else still has to find a row by name asks for it rather than holding the
whole list: the link markers resolve a `[[Titel]]` the tree does not know
through `GET /api/workspaces/:id/documents/resolve` (the same cache entry the
page-link block uses), the `@` menu asks the search once two letters are
typed, and the palette searches anyway. Only the page pickers, opened on
demand, still read the full tree. Realtime events about a row the tree does
not show move its database's count in the cached tree instead of refetching
it (`apps/web/src/components/shell/tree-row-events.ts`).

## The pieces

| Layer        | File                                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema       | `packages/database/prisma/schema.prisma` — `DatabaseProperty`, `DatabasePropertyOption`, `DatabaseView`, `DocumentPropertyValue`                                                                                                                    |
| Query engine | `packages/database/src/database-query.ts` — compiles a validated filter/sort tree to parameterized SQL                                                                                                                                              |
| Contracts    | `packages/contracts/src/database-views.ts` — property/view/filter/row schemas                                                                                                                                                                       |
| API          | `apps/api/src/databases/` — `database-properties.*`, `database-views.*`, `database-rows.*` (service + controller each)                                                                                                                              |
| Frontend     | `apps/web/src/components/database/` — `database-shell.tsx` dispatches to `table-view.tsx` / `board-view.tsx` / `gallery-view.tsx` / `calendar-view.tsx`, all reading rows through `use-database-query`-style hooks in `lib/api/database-queries.ts` |

All four view types share one query path (`POST /api/documents/:id/rows/query`
→ `queryDatabaseRows`); they differ only in how they lay the same rows out.

## Adding a new property type

1. Add the value to `DatabasePropertyType` in `schema.prisma` and run a
   migration (additive: a new enum value never needs a destructive
   migration).
2. Add it to `databasePropertyTypeSchema` in
   `packages/contracts/src/database-views.ts`, and to
   `IMPLEMENTED_PROPERTY_TYPES` once the type is ready to accept writes.
   Leaving it out of that list reserves the enum value without offering it to
   anybody, which is how `RELATION`/`ROLLUP`/`FORMULA` waited for issue #76.
   If its whole meaning is in `config`, add it to `CONFIGURED_PROPERTY_TYPES`
   too, so it cannot be created half-finished.
3. Map it to a `document_property_value` column in
   `packages/database/src/database-derived.ts`'s `columnForType` (query side)
   and in `apps/api/src/databases/database-rows.service.ts`'s `toColumnData`
   /`storedToResponseValue` (write/read side). A genuinely new storage shape
   needs a new typed column on `DocumentPropertyValue`, not a JSONB
   catch-all — see ADR-011 for why.
4. Add a cell editor under `apps/web/src/components/database/` (next to
   `text-cells.tsx`, `option-cells.tsx`, `date-cell.tsx`, `relation-cell.tsx`)
   and register it in `PropertyCell`'s switch in `cells.tsx`. Add a compact,
   non-interactive rendering branch to `PropertyValueDisplay` in `cells.tsx` for Board/Gallery
   card summaries — these are two different rendering modes on purpose: a
   table cell is a form control, a card summary is read-only text, and a
   `<input type="date" readOnly>` still shows browser date-picker chrome that
   a plain formatted string does not.
5. Add its name under `propertyTypes` in the German `database` message
   namespace (`packages/i18n/src/messages/de/database.json`, read by
   `usePropertyTypeLabel` in `apps/web/src/components/database/property-types.ts`),
   the name a new column of that type is offered under
   `addProperty.defaultNames` (read by `useDefaultPropertyName`; the typecheck
   fails while one is missing), and, if it should be filterable, its operators
   in `operatorsForType` with their words under `filters`.

### A new column's offered name (issue #259)

The "+" popover in the table header fills the name field with a name for the
chosen type ("Datum", "Status", "Dateien") from `addProperty.defaultNames`,
in the reader's language. It remembers which name it filled in: while the
field still holds that, or is empty, choosing another type swaps it; a name a
person typed is never replaced. The offer is made unique against every column
of the database, hidden ones included, by `uniquePropertyName`: trimmed and
case-insensitively, counting on from 2 ("Datum 2") through
`addProperty.numberedName`.

This is deliberately the browser's alone. `name` is required on
`POST …/properties` and `exo_database_property_create`, and an agent always
knows what it is naming, so there is no server-side default to keep in step.

## Dates: point in time or span

A `DATE` property answers in one of two shapes, and which one is decided by the
property's `config`, never by the individual row. `parseDatePropertyConfig`
(contracts) reads the bag with defaults, so a property created before the field
existed keeps behaving exactly as it did.

| `config` field | Effect                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `includeTime`  | The value carries a time of day. Editors switch from `DatePicker` to `DateTimePicker` (day plus `TimeInput`), and rendering shows the time on the reader's clock.                                        |
| `isRange`      | The value is a span. **This changes the response shape** of every value of that property: `false` returns the bare ISO string, `true` returns `{ start, end, allDay }` (`databaseDateRangeValueSchema`). |
| `timeZone`     | IANA zone the wall-clock parts were authored in. Stored instants are always UTC; a written date and time without `Z` or an offset is read in this zone (#255).                                           |

Storage is three columns on `DocumentPropertyValue`: `dateValue` (the instant,
and the start of a span), `dateEndValue` (exclusive end, null = no stated end,
which is _not_ a zero-length span) and `dateAllDay` (per value, because one
calendar holds birthdays and 14:00 meetings).

Two rules that are easy to get wrong:

- **Writes always accept the bare ISO string**, in both modes, so every existing
  writer (MCP catalogue, Hermes, the morning briefing) keeps working. The span
  object is accepted only where `isRange` is true; sending it to a non-range
  property is rejected rather than silently truncated.
- **Turning `isRange` off is refused** while rows still carry an end
  (`database_property_date_range_in_use`, 409). Clearing those ends first is the
  caller's decision.

- **A written time names its zone**, or the column does (issue #255). A
  string with `Z` or an offset is that instant; a bare day (`2026-11-26`) is UTC
  midnight. A date and time with neither (`2026-11-26T12:00:00`) is read in the
  column's `config.timeZone` when it has one (`instantFromIsoInput` in
  `packages/contracts/src/zoned-time.ts`, tested over both transition nights),
  and otherwise stays what `Date` makes of it on a UTC host, which is UTC. The
  MCP tool descriptions say so, because an importer that sends noon without a
  zone otherwise lands an hour off for every reader in Berlin.

### Showing a date (issue #255)

Every stored instant stays UTC, on the wire and in SQL: filters, sorting,
formulas and rollups compute in UTC (ADR-041), and `data` on the MCP surface
is the ISO string the API answered. Only the rendering is the reader's:

- a time is shown in the reader's zone (issue #328): the one the account
  chose (`User.timeZone`), the device's otherwise. The server renders in the
  zone of the `exocortex.tz` cookie, which `TimeZoneSync` keeps on that
  answer, and next-intl hands the same zone to the client. Client code that
  asks a `Date` for its day or hour goes through `apps/web/src/lib/wall-clock.ts`
  (`toWallClock`, `fromWallClock`), because `Date` only knows the device's
  zone: the date cell's input, the calendar's grid and "today", the day
  headings of the history and the activity. Shown on the
  reader's clock: the interface language's, or the 24- or 12-hour clock the
  account chose (`User.timeFormat`, `?einstellungen=language`,
  `exo_me_preferences_set`). `useFormatter` from `apps/web/src/lib/formatter.ts`
  adds that clock to every option set with a time; next-intl's own is refused
  by lint. Time is entered with `TimeInput`, never the browser's time field,
  which follows the operating system rather than the interface.
- a whole day never moves: a DATE without a time, an all-day span, and a
  rollup or formula that provably yields one (`derivedDateIsWholeDay`: a
  whole-day column, its earliest or latest, `dateAdd` of one, an `if` of two)
  are formatted in UTC. A whole-day derived value is answered as `YYYY-MM-DD`
  rather than the midnight instant, so no client can read it in the wrong
  zone.
- `exo_database_query` writes a whole day as the day in its table text and a
  time as the UTC instant; the server knows no reader's zone to say more.

An all-day value is a _floating_ calendar date stored as UTC midnight. Read it
off the ISO string; converting it into the viewer's zone shifts every birthday a
day for anyone west of Greenwich. A timed value is a real instant and belongs in
the day the _viewer_ sees it in. `dayKeyOf` in
`apps/web/src/components/database/calendar/entries.ts` is the one place that
decision lives.

Which of the two a value is follows the column first (issue #408): a value of a
DATE column with `includeTime: false` is all-day whatever shape it arrives in,
a bare string as much as a range with `allDay: false`, because such a column is
written as UTC midnight of the day. `readCalendarDate` takes the column's
`includeTime`; reading such a value as an instant put a due date at 01:00 in
Berlin and on the previous day west of Greenwich.

### The five calendar modes

A CALENDAR view draws one of five projections of the same rows, chosen with
`config.calendarMode` (`LIST`, `DAY`, `WEEK`, `MONTH`, `YEAR`, default `MONTH`).
They are modes rather than view types on purpose: all five read one
`datePropertyId` and one saved filter set, and differ only in the window they
ask for and how they lay the answer out. The field lives on the view, not in the
browser, so the choice survives a reload on another device and an agent reaches
it through `exo_database_view_update` like any other view setting (ADR-025).

The files are all under `apps/web/src/components/database/calendar/`:

| File                 | Responsibility                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `range.ts`           | The window per mode, the step of the arrows, the period label. Pure, local-time date arithmetic; the one file with a test for every mode. |
| `entries.ts`         | Rows to `CalendarEntry`s and the day bucket each covers, including the all-day rule above.                                                |
| `layout.ts`          | Overlapping appointments side by side on a time axis: wall-clock minutes, greedy column packing per overlap cluster.                      |
| `time-grid-view.tsx` | Day and week. One column per day, all-day entries in a band above the axis, a line on the current minute.                                 |
| `month-view.tsx`     | The six-week grid, three entries per cell, the rest behind "+N weitere" into the day view.                                                |
| `year-view.tsx`      | Twelve mini grids; a day carries how busy it was, because a title is unreadable at that size.                                             |
| `agenda-view.tsx`    | The list: only the days of the month that have something on them.                                                                         |

### Colour and separation of the entries

Every entry drawn as a box (month cells, the all-day band, the time axis) has a
two-pixel stripe on its left edge, and on the time axis a gap under it, so two
blocks that meet at 14:08 read as two (issue #408). Without a colour column the
box keeps the `accent` fill it always had and the stripe is `border-strong`.

`config.colorPropertyId` names a SELECT or MULTI_SELECT column whose option
colour fills the entries: the option token (`--option-*`, issue #334) is the
stripe at full strength and a third of it the fill over the page, which keeps
`--foreground` on top above 4.5:1; the time inside a coloured box is the
foreground too, since the muted grey falls below that on a fill. The list
draws only the stripe in front of the title. An empty cell, an option that is
gone and several chosen options are all neutral (`entryColor` in
`entries.ts`), because one of several colours would say something the row does
not. The classes are written out per colour in `entry-link.tsx`, never
interpolated, so Tailwind emits them.

The setting has the same three ways in as everything else on a view: the
"Ansicht" menu over a calendar (`calendar-options-menu.tsx`, which also moves
the date column), "Kalender färben nach" in `Strg + K`, and
`exo_database_view_update`. The update refuses an id that is not a choice
column of the same database (`validation_failed`, the candidates in
`details.candidates`), and deleting the column clears it in the transaction
that deletes it (`configWithoutColorProperty`), the way sorts and filters lose
a deleted column. The browser reads a stale id as "no colour" all the same
(`calendarColorProperty`), so nothing breaks between the two.

Two consequences worth knowing before changing any of it:

- **The window is a server-side filter, not a client-side one.** The view asks
  through `useDatabaseCalendarRows`, which sends the mode's window as an
  `overlaps` condition _alongside_ the view's saved filters and follows the
  cursor to the end (up to ten pages). A calendar cannot page: a year view that
  showed the first hundred rows and stopped would be wrong rather than
  incomplete, because the reader cannot tell which day lost its entries. When
  the page cap is hit, the view says so instead of truncating silently.
- **Inline filters narrow a saved view, they never replace it.**
  `resolveFiltersAndSorts` in `database-rows.service.ts` nests both groups under
  one `and`. The other way round, a client that named a view could read the rows
  the view was set up to hide.

### "Demnächst fällig" on the start page

The workspace overview (`WorkspaceOverviewService.loadUpcoming`, issue #353)
reads every CALENDAR view's `datePropertyId` and lists the rows whose span has
not ended and starts within `OVERVIEW_UPCOMING_DAYS` (7), at most
`OVERVIEW_UPCOMING_LIMIT` (8), soonest first. It is a look across all calendars,
so a view's saved filters do not apply there; a row two calendars plot on two
columns appears once, at its earlier date. An all-day value is read as a UTC
calendar date in the browser (`components/shell/upcoming-day.ts`), like
everywhere else. The account preference `overviewUpcoming` (default on,
`exo_me_preferences_set`) hides it, and the API then skips the query. The
start page's own arrangement (`overviewLayout`, issue #375) reads the hidden
state of this block from the same preference, so hiding it there and here is
one switch.

### A view pinned to the start page (issue #432)

A person can pin one view of a database to the start page of its workspace,
from the view's ⋯ menu ("An Startseite anheften", offered read-only too,
since the box is the reader's own), from the palette on the database's page,
or from the start page's arranging mode. The box is an `overview_pin` row
holding the database and the view id and nothing else. On the start page it
is drawn by the same `DatabaseShell` the database's page uses, with
`pinnedViewId`: that one view without its tabs and description, no default
view made on the side, and a view that is gone said rather than replaced by
the first. Cards move, a row opens in the side panel (the start page has its
own `RowPeekProvider`) and a row is created in place, under the reader's own
access, which `useDocument` decides exactly as on the page. The box loads
when it comes near the screen. Everything else about pinned boxes is in
`docs/mcp.md` under "The start page and its pinned boxes".

### Reminders on a date column (issue #372)

A person can ask to be reminded of the dates in one DATE column: a
`database_date_reminder` row for that person and column, set in the column's
menu ("Erinnerung einrichten", `components/database/date-reminder.tsx`) or with
`exo_database_reminder_set`, read with `exo_database_reminders`, removed with
`exo_database_reminder_remove` (`PATCH`/`DELETE
/api/documents/:id/properties/:propertyId/reminder`, `GET
/api/documents/:id/date-reminders`). Every route acts on the caller's own row;
none names another person, so nobody receives a push they did not switch on.
Reading the database is enough to switch one on. A recipient from a PERSON
column was left out deliberately: it would make one person's setting ring
somebody else's phone, and the push preference lives on that other person's
device. The minute sweep of the calendar reminders sends them (see
`docs/background-jobs.md`, "remind").

### The `overlaps` filter operator

`overlaps` takes `value: [fromIso, toIso]` and matches every row whose span
intersects the half-open window `[from, to)`. It is the query behind a calendar
view and the only condition that reads two columns of one property, so it
compiles to an `EXISTS` subquery rather than the scalar `valueSubquery` the other
operators use. A value with no end counts as a point in time, so the operator
works on both kinds of DATE property. Served by the
`(propertyId, dateValue, dateEndValue)` index.

### Sorting

A view's `sorts` is a list in priority order: the first rule decides, the next
one only breaks its ties, and `document."orderKey"` breaks whatever is left, so
equal keys never swap places between two reads. Every rule sorts empty values
last in both directions. `propertyId` is a property of this database or the
reserved `DATABASE_TITLE_COLUMN_KEY` (`'title'`, the same key `columnWidths`
uses), which sorts by the row document's own title (issue #296). It cannot
collide with a property id, which `idSchema` keeps at eight characters or more.

Deleting a column takes it out of every view's sorts and filters in the same
transaction (`dropPropertyFromViews` in `database-properties.service.ts`, using
`sortsWithoutProperty`/`filtersWithoutProperty` from contracts): the query
engine refuses a rule naming a property the database does not have, and that
refusal is what keeps a rule from reaching into another database, so a rule left
behind would stop the view from rendering. A filter group the deletion leaves
empty goes with it.

In the browser the sort bar (`filter-sort-bar.tsx`) shows the rules as chips in
their order, and one popover (`sort-editor.tsx`) edits all of them: column,
direction, removal, and the priority by dragging a rule's grip (pointer events,
so touch works too) or with Alt+↑/↓ on it. A table's column menu (and the
menu on the name column) sorts by that column: an existing rule for it changes
direction in place and keeps its priority, a new one goes last, so "by date,
then by name" is two clicks in that order. The pure list operations live in
`sort-rules.ts`. The writes go through `useUpdateDatabaseViewSorts`, which puts
the new list into the views cache before the request is queued and runs the
writes of one view one after another, so several Alt+↑ presses in a row each
start from the list the previous one left and the last one is what is stored.
The dragged row follows the pointer by a transform and the list keeps its DOM
order until the drop: moving the captured grip's node would end the drag.

## Adding a new view type

1. Add it to `DatabaseViewType` in `schema.prisma` (migration) and
   `databaseViewTypeSchema` in contracts.
2. Add a renderer in `apps/web/src/components/database/`, taking the same
   props shape the other four use (`workspaceId`, `documentId`, `view`,
   `properties`, `readOnly`) and reading rows via `useDatabaseRows(documentId, view.id)`. **One query answers at
   most 500 rows** (`DATABASE_ROWS_PAGE_MAX`; the MCP tool stays at 100), so a view holds the loaded pages and
   ends with `<MoreRows query={…}>`, which loads the next page (100 rows first, then 500 each) before the reader
   reaches the end and says so while rows are missing (issue #447). A view whose
   shape is wrong until it is complete reads everything: a board through
   `useAllDatabaseRows` (on its own up to 2000 rows, then by a button), a calendar
   by narrowing the query to its window (`useDatabaseCalendarRows`). No view may
   stop at the first hundred without a word. And no code
   invalidates a database's rows itself: `refreshDatabaseRows`
   (`lib/api/database-rows-refresh.ts`) reads at once after a single change and
   gathers the rest, half a second per request the view takes, because a change
   to several rows is one event per row and the API answers 300 requests a
   minute.
3. Wire it into `database-shell.tsx`'s per-type dispatch and into
   `view-tabs.tsx`'s `VIEW_TYPE_LABELS`/`VIEW_TYPE_ICONS`/`VIEW_TYPES` so the
   "+" menu can create one.
4. If the view needs extra per-view configuration (Calendar's
   `datePropertyId`, `calendarMode` and `colorPropertyId`, Gallery's `coverPropertyId`), add it to
   `databaseViewConfigSchema` in contracts — it is a free-form JSON column on
   `DatabaseView`, validated at the contract boundary, no migration needed
   for a new config field.

## Table density and column layout

Four fields in `view.config` describe how a TABLE view lays itself out, all
edited through the "Ansicht" popover (`view-options-menu.tsx`) or the resize
handles in the header, all read through
`apps/web/src/components/database/table-columns.ts`:

| Field               | Meaning                                                                                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `columnWidths`      | Width per property id in CSS pixels, plus the reserved key `title` for the row-title column (a row's title lives on the `Document`, so it has no property id). Missing key means `DATABASE_COLUMN_DEFAULT_WIDTH`. |
| `rowHeight`         | `short`/`medium`/`tall` = 1/3/6 lines per cell. A clamp, never a data limit: the full value is always reachable in the cell overlay and in the row's page header (also in the side panel).                        |
| `visibleProperties` | Which columns are shown, and in which order. A property **missing** from the list counts as visible, so a newly created property appears without the view having to be updated.                                   |
| `showRowIcons`      | Whether the name column draws a row page's own icon in front of its title (issue #348). Default `true`; a row without an icon of its own shows none, never the default page icon. Also a palette command.         |

Each `visibleProperties` entry is `{ propertyId, visible, orderKey }`, and
`orderKey` is compared as a plain string. The browser always rewrites the
whole list with fixed-width position keys (`"0000"`, `"0001"`, ...).
`exo_database_view_update` takes the list in display order and fills those
same keys itself when an entry leaves `orderKey` out, and
`exo_database_view_get` reads a view back in the shape the update takes,
with its columns in display order by the rule above (issue #340).

A column's width is dragged at the divider on the right edge of its header,
and fitted to its content by a double-click on that divider, Enter on it, or
"Breite an Inhalt anpassen" in the column menu (issue #277). The fit is
`column-fit.ts`: every header and body cell carries `data-column-key`, each
cell's content is laid out once more at `max-content` inside the cell (so a
wrapping title counts as one line, a list of chips as one row), the cell's
padding and a visible AI mark (`data-cell-mark`) are added, and the widest
result is clamped to `DATABASE_COLUMN_MIN_WIDTH`..`DATABASE_COLUMN_FIT_MAX_WIDTH`
(80..720) and stored in `columnWidths` like a dragged width. It measures the rows the
table has loaded, the view's first page, and not rows it never fetched. Note
that the double-click differs from the panel dividers (`ResizeHandle`), where
it resets to the default width: a column follows the spreadsheet convention.
"Spaltenbreiten an Inhalt anpassen" in the "Ansicht" popover fits every
visible column at once (issue #333): the popover finds its own table through
`findViewTable` (the table carries `data-table-view`, the database shell
`data-database-frame`) and writes one map through `fitColumnWidths`; hidden
columns keep their widths. It is a one-off, like the double-click: a column
does not keep following its content afterwards.
A dragged or stored width may go up to `DATABASE_COLUMN_MAX_WIDTH` (1600,
raised from 720 in issue #341 for long text columns); a fit stops at 720 on
purpose, because it measures one unbroken line and fitting every column at
once would otherwise turn each text column into a 1600 px strip.
Agents set the same field through `exo_database_view_update`, whose
description says so; the measuring needs a rendered table and is a gesture,
not a capability of its own.

Widths are written optimistically (`useUpdateDatabaseViewColumnWidths`, issue
#333): the new map goes into the views cache before the request leaves, and
the dragged width only counts while the view still has the map it was dragged
over. Clearing the dragged width on release instead drew the stored, old
width until the write and the read after it had returned, which was the
column jumping back after a drag.

Moving a column one step is in the column header menu ("Nach links" / "Nach
rechts"), and it writes to one of two places, which is the part worth knowing:
a view that already has a `visibleProperties` list of its own is rewritten in
place, and a view that has none follows the database's property order, so the
property itself moves through `POST /api/documents/:id/properties/:id/reorder`.
Picking the wrong one would not look like a failure -- the click would simply
do nothing -- so `hasOwnColumnOrder()` decides, not the reader. The view tabs
move the same way through their context menu, which is `reorder` on the view.

Two related rules follow from `rowHeight` being a clamp:

- A cell never truncates without a way out. Text-ish cells
  (`ExpandableTextCell` in `text-cells.tsx`) are a button that opens the complete
  value in an overlay anchored to the cell, and a row's page header, in the
  side panel or on the row's own page, stacks every property of one row at
  full width.
- The table's own scrollport is the `div` in `table-view.tsx`, not the `Table`
  primitive's container (which is switched to `overflow-visible` through
  `containerClassName`). A sticky `thead` only sticks against the box that
  actually scrolls.

The grid is drawn by the cells themselves, as a right and a bottom border on
every cell except the trailing one (issue #305). The table stays
`border-separate`, because with `border-collapse` a shared border belongs to
whichever cell wins it, and under the pinned title column that is often the
cell scrolling away. Every line is a real border, never a 1px background box:
a browser rounds a border's width to whole device pixels but only a box's
edges, so at 150 % zoom a line drawn as a box came out twice as thick as its
neighbours. The pinned title cell is opaque in every state, hover and an open
cell menu included, with the row's tint mixed into the page colour, because
the columns scroll underneath it.

## Opening a URL cell (issue #348)

A URL cell (`UrlCell` in `text-cells.tsx`) is the ordinary text cell plus a
small button beside it that opens the value in a new tab, as an
`OutboundLink` with `target="_blank"` and `rel="noopener noreferrer"` (an
address of this installation stays in the same tab, issue #381). The value stays the
editing button, so a click into the cell edits, in the table, in a row's page
header and in the side panel alike. Which values get a button is
`openableUrl` (`url-cell.ts`): http and https only, a bare host such as
`example.org/x` read as https, every other scheme (`javascript:`, `data:`,
`file:`, `mailto:` ...) no button at all. The value is free text an agent may
have written, so the check is on the click target, not on what is stored.

## Describing a column and the database (issue #341)

A column carries an optional `description` on `database_property` (plain
text, trimmed, at most `DATABASE_PROPERTY_DESCRIPTION_MAX` characters; an
empty one is stored as `NULL`). The header shows a small info mark beside
the name, the description as a `Tooltip` composed onto the same button as
the column menu's trigger (hover and focus show it, a click still opens the
menu), and again as the first line of the menu, which is where a touch
screen reads it; "Beschreibung hinzufügen/bearbeiten" in the menu edits it.
Agents set it with `description` on `exo_database_property_create`,
`exo_database_property_update` and the columns of `exo_database_create`, and
read it in `exo_database_schema`.

The database itself carries `Document.description` and `descriptionHidden`,
the same two fields every page has (issue #451, ADR-148). The shell draws the text above the view tabs, on the database's own
page and in every embed, whenever one is written and not hidden; a database
nobody described shows nothing, not a placeholder. The ⋯ menu beside the
tabs is therefore shown to every writer now, not only with two views: it
carries "Beschreibung hinzufügen/bearbeiten" (an inline textarea, saved on
blur or Ctrl+Enter, Esc cancels) and, once there is text, "ausblenden" or
"anzeigen". The palette offers the same two on the database's page
(`database-edit-description`, `database-toggle-description`). Agents read
it in `exo_database_schema` and write both fields with
`exo_page_description_set`.

## A row's page header

A row opened as a page shows its values under its title (issue #254,
`row-properties-header.tsx`, mounted in `document-view.tsx` for a `PAGE` whose
parent is a `COLLECTION`, or whose parent a share hides; `rowCollectionIdOf`
decides, and for a shared page the row read's `row: null` is what says it is
no row). It is the second place a row is edited, beside the table cell, and
the side panel shows this same header (see "A row beside its database"
below). Like the cell it is not a copy:

- **One read, one write.** The header reads `GET /api/documents/:id/row`, which
  answers the row _and_ the columns of its database (`DocumentRowResponse.properties`,
  in the database's order), and writes `PATCH /api/documents/:id/values`, the
  same route the table writes. Nothing goes into the page's Yjs state. The
  columns ride along with the row because a page can be shared on its own
  (ADR-044): the reader may read the row and not its database, and a value
  without its column's name, type and options cannot be read (`docs/sharing.md`).
- **One editor per type.** Every value is the table's `PropertyCell`, at the
  `tall` clamp: dates with `DatePicker`/`TimeInput` (#255), selections with
  their badges, relations with their picker, rollups and formulas read-only
  through `ReadonlyCell` (ADR-041), files with `FilesCell` (see "Files in a
  FILES cell" below), people with `PersonCell` (see "People in a PERSON
  cell" below).
- **Folding.** `layoutRowHeader` (`row-header-layout.ts`, unit-tested) decides
  what shows before "N weitere Eigenschaften": up to eight columns are shown
  whole to an editor; past that the first six and every filled one, at most
  twelve, always in the database's order; a reader without write access sees
  only filled values, because an empty field they cannot fill says nothing. A
  fold that would hide one line shows it instead. Whether it is unfolded is
  remembered per database in the browser (`exocortex.rowHeader.expanded.<id>`).
  Notion's per-column "hide when empty" is deliberately not a schema setting
  here: it would be one decision for every reader of the database, and the
  rule above already folds exactly the empty tail.
- **Live.** `useDatabaseRealtime` (`apps/web/src/components/shell/database-realtime.ts`)
  answers `database.row.updated`, `database.property.changed` and
  `database.view.changed` by invalidating the database's rows, its columns or
  views and every cached single row, so an edit in the table reaches an open
  row page and the other way round, across tabs, members and agents. The row
  queries are invalidated across the board rather than by id because a rollup
  on one row is computed from rows of another database.

The context panel's "Eigenschaften" tab reads the same answer, so it too shows
the values on a page shared on its own.

## Acting on rows: the handle and the selection

A table row starts with a checkbox and a handle (issue #244), the table's
counterpart of a block's six dots in the editor. Both wait for the pointer:
hidden until the row is hovered or one of them has focus, shown on every row
while any row is selected, and always on a coarse pointer, where nothing
hovers. They sit inside the pinned title cell rather than in a column of their
own, so the grid lines of #305 and the pinned cell's tint are unchanged.

- **The handle's menu** (`row-handle.tsx`): open in the side panel, open as a page,
  copy link, and for a writer duplicate, move and into the trash. It does not
  drag: a table's order is its view's sort and rows have no manual order to
  drag into. "Verschieben" is `RowMoveDialog`, a search over the workspace
  that ends in `useGuardedMove`, the same move the palette makes, share
  warning included; the row stops being a row of this database when it lands
  elsewhere, and its stored values stay behind unread.
- **The selection** (`row-selection.ts`, unit-tested; `use-row-actions.tsx`
  holds it): a click on a checkbox flips that row and makes it the anchor,
  Shift with a click gives every row between the anchor and this one the same
  state, the header checkbox takes every row shown, and Escape lets go unless
  a field, a menu or a dialog takes the key. A click in any other cell still
  edits the cell. Only rows still shown count, so a row another tab put in the
  trash drops out of the selection by itself; switching to another view starts
  empty.
- **The bar** (`row-selection-bar.tsx`) replaces nothing: it appears above the
  table while rows are selected. "Eigenschaft setzen" opens the column's own
  `PropertyCell` in a dialog, seeded with the value the rows share, and every
  change goes to all selected rows at once; computed columns and FILES are not
  offered, because a file belongs to the row it was uploaded onto (ADR-098).
  "In den Papierkorb" asks first when more than one row goes.
- **Three batch routes, each one request.** `PATCH /api/documents/:id/rows/values`
  (`updateMany` in `DatabaseRowsService`), `POST .../rows/trash` and
  `POST .../rows/duplicate` (`DatabaseRowActionsService`), at most
  `DATABASE_ROW_BATCH_MAX` (100) rows; the browser sends a larger selection as
  several requests, one after another, and "select all" means the rows loaded so
  far, which its label says (issue #447). Every row is checked before any changes:
  that it is a live row of this database (`database_rows_not_found` names the
  ones that are not) and that the caller may edit it -- for a copy, read it and
  create in the database -- each on its own access context, because a share can
  reach one row and not its neighbour (ADR-044). Values are written in one
  transaction with one `database.row.updated` outbox event per row, so a rule
  reacts to a row as before. The trash is `DocumentsService.archive` per row,
  so each row comes back on its own, from the trash like any page; there is
  no undo of its own. A copy is made like a page from a template (ADR-039):
  from the canonical Yjs state with new block ids, title, icon, cover and the
  stored values, placed directly after its row. The files of its FILES cells
  are copies of its own (see "Files in a FILES cell"); pictures and files in
  its text stay the source row's.
- **Live.** Rows are pages, so a row created, duplicated, archived, restored
  or moved elsewhere arrives as a `document.*` event naming its parent, and
  `useDatabaseRealtime` invalidates that parent's rows. Before #244 a table
  learnt about such a row only on its own next fetch.
- **The palette** (`palette/row-selection-commands.tsx`), on the full-page
  database only: "Alle Zeilen auswählen", and while rows are selected
  "Eigenschaft für N Zeilen setzen → Spalte", duplicate, trash and "Auswahl
  aufheben".
- **Board, gallery, calendar.** A board card's existing menu also duplicates,
  copies the link and puts the card in the trash. Selecting several cards is
  the table's: a gallery card is one link from edge to edge and a calendar
  entry is a small chip, so neither has room for a checkbox that would not
  fight the click that opens the row. Their rows are selected in a table view
  of the same database.

## Moving the cards of a board

A card is dragged into another column, up and down its own, or onto "Ohne
Wert" (issue #433). There is no board endpoint: a new column is
`PATCH /api/documents/:id/values`, a new place among the cards is
`POST /api/documents/:id/move` with the database as `parentId` and the
neighbour as `afterSiblingId` or `beforeSiblingId` (ADR-011), and the second
is only sent when the new value alone does not put the card there. An agent
does the same with `exo_database_row_update` and `exo_page_move`.

- **The rules** are pure functions in `board-cards.ts`, unit-tested: which slot
  is under the pointer, what an arrow key does, which move a slot stands for.
  A view with sorts has no order to drag into, so only the column changes
  there, the target column is tinted instead of a line drawn, and dropping a
  card elsewhere in its own column says why nothing moved.
- **The gesture** is `use-card-drag.ts`, on pointer events like the sort
  editor. A mouse takes the whole card, a finger only its grip, so swiping
  over cards still scrolls. The card stays in the DOM until it is let go; a
  copy follows the pointer and the page tree's amber line marks the place.
  Near an edge the board, or the box around it, scrolls. Escape, or letting go
  away from the board, changes nothing.
- **Without dragging.** The grip is a button: Space or Enter takes the card,
  the arrows move the mark, Space or Enter drops it, Escape or leaving the
  grip gives it back, each step announced in a live region. The card's menu
  keeps "Verschieben nach …" and adds "Nach oben" and "Nach unten".
- **At once, and back** (`use-board-moves.ts`). Moves on their way are laid
  over the loaded rows instead of written into the query cache, because the
  realtime event of the first request makes the board read its rows before
  the second is through. A refused move leaves the overlay, so the card goes
  back, and the reason stands above the board. When the new value was stored
  and only the place refused, the card stays in its new column and the board
  says so. A move carries the column it was made in, so a view switched while
  it waits does not redirect it.

A reader without write access gets no grip and cannot drag. The board on the
start page (issue #432) is the same component and behaves the same.

## The columns of a board

A view's `config.boardColumns` (issue #453) holds what each column of a board
is set to, keyed by option id, or by `__no_value__` for the cards without a
value: `hidden`, `limit` (the most cards shown at first) and `sort`
(`{ propertyId, direction }`, "title" included). A missing key means the
defaults. A write replaces the whole map; the API refuses a key that is no
option of a choice column and a sort by a column whose values have no order,
and names what would do. Deleting an option or a column takes what named it
out of every view.

- **Applied in the browser** (`board-layout.ts`, pure and unit-tested), over
  the rows the board has loaded anyway. A column's own order beats the view's
  inside that column, puts empty values last in both directions as the server
  does, and orders a choice by the order of its options.
- **A limit hides, it does not drop.** The header says "5 von 23" and a button
  shows the rest until the view is left. The limit steps
  back while it would hide a card just moved or created, so that one never
  vanishes; "Weniger anzeigen" puts it back.
- **A hidden column** is listed at the end of the board with its count, and
  stays a target of "Verschieben nach …".
- **The order of the columns is the order of the options**, not a setting of
  the view, so it is the same in every list: `PATCH .../options/:optionId` with
  `afterOptionId` (`null` for the first place), from the column's menu, from
  "Optionen verwalten" and from `exo_database_option_update`. The cards without
  a value always stand last.
- **Height.** The columns are one grid row, as tall as the board or as its
  longest column, whichever is more.

## A row beside its database: the side panel

Issue #239, Notion's "side peek". The arrow beside a row's name, "Öffnen" in
the handle menu, a click on a board card, a gallery card or a calendar entry,
and every row made by "Neue Zeile" or "Neue Karte" open the row in a panel
over the right-hand part of the page area (`row-peek-panel.tsx`). A click with
Strg, Cmd, Shift or the middle button still goes to the row's own page
(`RowPeekLink`); the title link in a table row also stays a link to the page.

- **The panel is the page.** Its content is `PageSurface`
  (`components/shell/page-surface.tsx`), the same component `DocumentView`
  renders for every page: title, the row's page header, the overview and the
  collaborative editor. Nothing is a second implementation. It reports into a
  `DocumentSessionProvider` of its own, so the header's presence, save and
  connection state keep describing the page underneath, and the panel shows
  its own save indicator. Its title does not answer the palette's "Seite
  umbenennen", which stays with the page the address names.
- **The open row is the address.** `?p=<rowId>` (`row-peek-address.ts`,
  unit-tested), written with `window.history.pushState`/`replaceState`, which
  Next.js folds into `useSearchParams` without a server round trip. Opening
  pushes a step, switching rows replaces it, closing goes back when the panel
  pushed that step and replaces otherwise; so Back closes the panel, a reload
  or a shared link opens the same row, and `?p=` naming the page itself is
  ignored. `RowPeekProvider` sits in `DocumentView`, so an embedded database
  opens its rows beside the page it is embedded in.
- **The table is not touched.** The panel lies over the table rather than
  pushing it aside, and nothing about the table depends on the address, so its
  filters, sort, selection (#244) and scroll position stay as they were through
  opening, switching and closing. Since issue #332 the page under it gets the
  panel's width as room on its right: the panel writes `--row-peek-inset` onto
  the area it lies over (a `ResizeObserver`, straight into the DOM, so nothing
  underneath re-renders, not even while the width is dragged) and
  `DocumentView`'s content wrapper reads it as `padding-right`. A wide table
  then scrolls its last columns out from under the panel, and the toolbar's
  buttons stay reachable. On a phone the room is zero. Its width is `clamp(26rem, 48%, 44rem)` of
  the page, capped at the whole of it, which is what a phone gets. The
  context panel and the AI chat stay beside it and keep speaking about the page
  the address names.
- **Switching keeps the text.** Each row is its own Yjs document; switching
  tears the old connection down the way leaving a page does, after the edits
  went to the socket and the browser's offline copy. A title being typed is
  committed by blurring it before the panel closes on Escape.
- **Keyboard.** Opening moves the focus into the panel; a new row's title is
  focused and selected once, so the first keystroke names it. Escape closes the
  panel unless a menu, popover or dialog is open or a field outside the panel
  has the focus; while the panel is open the table's own Escape (letting go of
  the selection) waits for the next press. Closing returns the focus to the
  opener of the row shown last. The palette offers "Seitenleiste schließen"
  and "Offene Zeile als ganze Seite öffnen" while the panel is open
  (`palette/row-peek-commands.tsx`).
- **Its own menu, over the whole height (issue #330).** The panel lies over
  the whole `DocumentView`, the top bar included, so the three dots at the
  top right while a row is open are the row's (`row-peek-menu.tsx`): its
  page properties, the dialog of the whole page (issue #456), copy
  link, duplicate (the copy then opens in the panel), move and "Zeile in den
  Papierkorb", through the same batch row routes as the table's handle menu.
  Before this the panel started below the top bar and the database's menu
  stood beside it; "In den Papierkorb" there took the database and every row
  while the reader meant the row they had open. The palette offers the same
  ones as "Offene Zeile …" (`useRowPeekRowCommands`), and the page's own
  commands and menu name the database (`archiveDatabase`, the menu's label).
  Trashing a database anywhere in the browser (top bar, palette, tree) asks
  first and says how many rows go along (`shell/archive-confirm.tsx`); any
  other page still goes without a question, one click back from the trash.
- **Stepping and closing beside it (issue #332).** Every mounted view
  reports its row ids in the order it shows them through `useRowPeekOrder`
  (table and gallery as listed, the board column by column, the calendar day
  by day with a long entry once); the provider keeps them in a small store
  (`row-peek-order.ts`, unit-tested) and steps through the first list that
  holds the open row. That is the view's own filter and sort, and like the
  view it ends at the rows it has loaded. Two arrows beside the close button,
  Alt+K and Alt+J (read from `event.code`, because Option turns J into "∆" on
  a Mac; no collision with the editor, the browsers' menu keys or the tree's
  Alt+arrows), and the palette's "Vorige/Nächste Zeile in der Seitenleiste
  öffnen", offered only where there is a neighbour. Stepping replaces the
  history step like any switch. A primary pointerdown on free space inside
  the document view closes the panel; links, buttons, fields, text being
  written, table rows and every row trigger are not free space, and nothing
  closes while a menu, listbox or dialog is open.
- **Live.** A row renamed in the panel reaches the table beside it at once,
  and `useDatabaseRealtime` now also answers `document.updated` by invalidating
  the parent's rows, so a rename elsewhere reaches an open table too.
- **No MCP counterpart.** The panel is a way of looking at a page, not a
  capability: an agent reads and writes the same row with `exo_page_read`,
  `exo_database_row_get` and the page and row writes it already has.

## Inline embed

A database can also appear as a live view inside another page (Notion's
"linked database view"), via the slash menu's "Datenbank einbetten" or the
`databaseEmbed` node (`packages/editor/src/database-embed.ts`). It renders the
same `DatabaseShell` the full-page view uses — filters, sorting, inline cell
edits and adding a row all work the same, and the view tabs stay in sync with
the pinned `viewId` node attribute, persisted in the page's Yjs state. See
`docs/editor-extensions.md` for why this is the one node whose interactive
rendering lives in `apps/web` (`database-embed-node-view.tsx`) instead of as
plain DOM in `packages/editor`.

An embedded database breaks out of the page's reading measure: the rule for
`.exocortex-page :is(.exocortex-database-embed)` in `globals.css` widens it to
the scroll container's width (`100cqi`, a container query on
`.exocortex-page-scroll`) on every page layout. A table at 68ch is unusable,
and forcing the whole page to `full` just for one embed would stretch the prose
around it. See `Document.layout` in `docs/architecture.md` for the page widths
themselves.

The picker is also where a new database comes from (issue #226): "Neue
Datenbank" in its footer creates a `COLLECTION` as a child of the page being
edited, named after whatever is in the search field ("Unbenannte Datenbank"
when it is empty), and answers with it exactly as if it had been picked.
Nothing is created before that click, so dismissing the dialog has no effect,
and while the request runs the dialog cannot be dismissed, so a database never
appears without the embed it was made for. A refused create (a share that
reaches only this page, say) is said inside the dialog and embeds nothing.

An agent does the same in two calls: `exo_database_create` with the page as
`parentId`, then a write carrying `:::database-embed <Titel>` followed by a
line `:::`. The Markdown import binds that title to a database of the
workspace (`bindPageLinkIdentities` with its `databaseLookup`, answered by
`PageIdentityIndex.databaseFor`), never to an ordinary page that happens to
share the name; the export writes the title the database carries now.

## Entities: a database whose rows are things in the world

The entity layer (issue #47) adds no model. An entity is a row in an ordinary
database — one `Document` with `type: 'COLLECTION'`, its rows `PAGE`s
underneath ([ADR-011](adr/ADR-011-database-rows-are-documents.md)) — and that is
the whole point: a row already has a title, a body, references, a place in the
tree and a view a person can sort, filter and prune. A typed `Entity` table
would have needed all of that built again.

Two columns are read by machinery and are therefore matched **by name**, never
by id (`ENTITY_PROPERTY_NAMES` in `@exocortex/contracts`):

| Column    | Type     | What reads it                                                                    |
| --------- | -------- | -------------------------------------------------------------------------------- |
| `Typ`     | `SELECT` | Mapped to the closed `EntityType` vocabulary by option label; unknown → `other`. |
| `Aliasse` | `TEXT`   | Comma-, semicolon- or newline-separated spellings the matcher answers to.        |

By name, because a person may delete and re-add a column in the browser and an
id stored in the settings would quietly stop matching. Everything else on the
database is free: add a `Betreiber` column, a board view by type, whatever the
list needs. `POST /api/entities/database` creates one with the two columns and
writes `entities.databaseId`; after that it is an ordinary database.

**What is not a row** is the edge from an entity to a page that talks about it.
That is `entity_mention`, a typed table written by the materialization pass, for
the same reason `memory_fact` is one: the schema is fixed, no person edits it,
and the entity profile reads it on the hot path of every recall. The matcher
lives in `packages/editor/src/entity-matching.ts` so the API and the worker
cannot disagree about which names exist.

**Relations between entities are ordinary references.** Writing `[[Server 2]]` on
the Orielle page is how somebody already says "runs on", and the reference index
(issue #33) already resolves it. `GET /api/entities/:id` reads the relations off
that index rather than off a `RELATION` column, and that is still true now that
the column exists: a `[[…]]` in prose and a relation column answer different
questions, and an entity profile is built from what people wrote, not from a
schema somebody has to maintain.

**New names are proposed, never created.** A phrase that looks like a name,
appears at least twice on a page and on at least `entities.candidateThreshold`
separate pages becomes an `entity_candidate`. Confirming one is a call
(`exo_entity_candidate_confirm`); dismissing it is recorded, so it does not come
back the next time somebody saves a page carrying it. No model is asked at any
point: counting is deterministic, free, and gives the same answer tomorrow.

## Linked and computed columns

Three property types do not hold a value of their own (issue #76, ADR-041).

**RELATION** stores a list of row ids in `jsonValue`, the same shape
`MULTI_SELECT`, `PERSON` and `FILES` use, which is why `contains`,
`not_contains`, `is_empty` and `is_not_empty` work on it with no new operator.
Its `config` is `{ targetCollectionId, allowMultiple }`. The target has to be a
database in the same workspace — a self-relation is allowed, and is how a task
gets sub-tasks. Every id written is checked to be a live row of that database,
because a dangling link is invisible in the table and only surfaces later as a
rollup that quietly counts wrong.

Values are ids and never titles. A client that shows names fetched them through
an authorized read of the target database, so somebody who may not open it sees
the bare id rather than a name nobody showed them.

**ROLLUP** aggregates over a relation. Its `config` is
`{ relationPropertyId, targetPropertyId, aggregate }`, with nine aggregates:
`count` (needs no target), `count_unique`, `count_not_empty`, `sum`, `average`,
`min`, `max`, `earliest`, `latest`. An empty `sum` is `0`; every other
aggregate over no rows is empty, because "no earliest date" is not a date. An
archived linked row drops out of the aggregate but keeps its link, so restoring
it brings its contribution back.

A rollup's target must be a plain column — not another rollup, not a formula,
not a relation. That rule is what bounds how much schema computing a cell
needs: its own database plus one hop, which is all `loadDatabaseScope` loads.

**FORMULA** carries `{ expression }` in the language of
`packages/contracts/src/database-formula.ts`:

|            |                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Columns    | `prop("Name")`, by column name or by column id                                                                                           |
| Types      | number, text, boolean, date                                                                                                              |
| Operators  | `+ - * / %`, `== != < <= > >=`, `and`, `or`, unary `-`                                                                                   |
| Precedence | `or` < `and` < `== !=` < comparison < `+ -` < `* / %` < unary                                                                            |
| Functions  | `if not and or empty format concat length upper lower contains abs floor ceil round pow min max now dateAdd dateDiffDays year month day` |
| Separators | `;` and `,` both work                                                                                                                    |

A formula may read another formula and a rollup of the same database; a cycle
is refused, at a depth of at most `MAX_DERIVED_DEPTH`. Division is compiled
with `NULLIF`, so dividing by zero is an empty cell rather than a failed query.
An unchecked checkbox reads as `false`, not as unknown.

**All three are computed in SQL on every read**, never stored (ADR-041). The
compiled expression is used in the `SELECT`, in a `WHERE` that filters on the
column and in the `ORDER BY` that sorts by it, which is the reason a computed
column can be filtered and sorted at all. Writing to a rollup or a formula is
refused; the way to change one is to change the linked rows or the expression.

**A configuration that cannot be computed is refused when it is written.**
Creating, changing or deleting a property re-compiles every derived column of
the database first, so deleting a column a formula reads fails with
`database_property_in_use` rather than leaving a table that will not render.
The refusal carries the problem as a code, not a sentence:
`details.formula` holds `{ code, args, propertyId, propertyName }` (codes in
`FORMULA_ERROR_CODES`, `packages/contracts/src/database-formula.ts`), and
`details.reason` the bare code for an agent. The property editor words it in
the reader's language and checks the syntax locally while the formula is
typed.
Renaming is the one case that gets help instead of a refusal: the formulas of
that database are rewritten through the tokenizer in the same transaction, so
`prop("Preis")` follows the column it names — and a string literal that merely
happens to read `"Preis"` is left alone.

## Files in a FILES cell

Issue #245, [ADR-098](adr/ADR-098-a-cell-file-hangs-on-its-row.md). A FILES
value is a list of attachment ids; `FilesCell`
(`apps/web/src/components/database/files-cell.tsx`) is the one editor for it,
in the table, a row's page header (on its page and in the side panel) and the
properties panel, because all three render `PropertyCell` and pass it the row.

- **The upload names the cell.** The ordinary upload route
  (`POST /api/workspaces/:id/attachments`) takes a `propertyId` form field
  beside `documentId` (the row); the URL upload and the upload ticket take it
  in their bodies. `CellFilesService` (`apps/api/src/attachments`) checks that
  the column is a FILES column of the row's database and that the caller may
  edit the row, the upload stores the file on the row's page with
  `Attachment.propertyId` set, and `appendPropertyFile` appends it to the value
  under a transaction-scoped advisory lock, with the `database.row.updated`
  outbox row and realtime event a value write carries. The browser never writes
  the list after an upload, so two files dropped at once cannot race.
- **Writing the list.** `PATCH /api/documents/:id/values` still takes the whole
  list, which is how a file is removed or the order changed. Ids are kept once,
  and an id the cell does not already hold must be a file on this row
  (`database_files_foreign` otherwise); ids it holds may stay even if they hang
  elsewhere, which only a value written before issue #316 does.
- **A copied row copies its files.** A row made from a template or duplicated
  gets an `Attachment` of its own for each file of a FILES cell
  (`CellFileCopyService`, issue #316): on the new row, with the same
  `propertyId`, the object and its preview copied inside the bucket
  (`ObjectStorage.copyObject`), and extracted text, page starts, correction
  and screening carried over, so no PDF goes through the extraction engine
  again; one still being read is read again for its copy. The uploader stays
  the source's, so the copy is trusted for the same reader (ADR-096). Both
  answers carry `copiedFiles` with the new ids. Emptying the source's cell
  then leaves the copy's alone.
- **Reading the names.** Every row answer (`rows/query`, `/row`, a value write)
  carries `files`: id, name, type and size of each file its FILES values name,
  once. An id without an entry is a file that is gone; the cell says so and
  offers to remove it. Board and gallery print the names, and the gallery's
  cover is the first picture among the cover column's files.
- **Who cleans up.** Deleting the row for good deletes its files with it, like
  any page's. A file whose column no longer names it -- removed from the cell,
  left by a deleted column, or uploaded by a request whose value write failed --
  is collected by `collect-orphaned-covers` one day later
  (`findUnreferencedPropertyFiles`); a file only on the page, without the mark,
  is never collected.
- **The target is said out loud.** Drag, drop and paste are native listeners on
  the cell, so a table embedded in a page stops the event before the editor
  puts the file into the page's text; while files are dragged over it, the cell
  is outlined and names its column. Without the right to edit, the cell only
  shows and downloads.

## People in a PERSON cell

Issue #314. A PERSON value is a list of user ids, and one column is always a
list, as Notion's "Personen" is: the schema has no single-person setting and
none was added. `PersonCell` (`apps/web/src/components/database/person-cell.tsx`,
pure helpers in `person-values.ts`) is the one editor, in the table, a row's
page header (on its page and in the side panel), the properties panel and the
dialog that sets a value for several selected rows (#244). It also draws who
created or last changed a row, read-only.

- **Names come from the row.** Every row answer carries `people`: id, name and
  `member` for each account its PERSON, CREATED_BY and UPDATED_BY values name,
  once. The name is read from the account, so somebody who left the workspace
  stays named (`member: false`, drawn quieter with a hint); an id without an
  entry is a deleted account and reads "Gelöschtes Konto". Board and gallery
  cards print the names from the same field.
- **The picker asks the member list once.** `GET /api/workspaces/:id/members`
  answers names and user ids only, sorted by name, to a member of the
  workspace (`useWorkspacePeople`, cached for five minutes per workspace). The
  browser asks only when the workspace is one of the reader's own, so a guest
  holding a share is never offered a list: they see the names already in the
  cell, can take somebody out, and add nobody. The picker is Base UI's
  combobox rendered inline in a popover, with chips: arrows and Enter pick,
  Backspace in the empty search takes out the last person, Escape or a click
  outside commits. It keeps a draft while open and writes once when it closes,
  so a refetch does not close it and one decision is one write.
  A MULTI_SELECT cell keeps the same contract (issue #454): neither is keyed on
  its value in `cells.tsx`, because a remount would close the open menu.
- **Only members are added.** `PATCH .../values` (and the batch route) refuse
  an id the cell does not already hold unless it is a member of the
  workspace (`database_person_not_member`); an id it holds may stay. That keeps
  the names `people` hands out to accounts a member could have picked anyway.
  The AI fill already chose among members only (`coerceAiFillAnswer`) and goes
  through the same check.
- **Sorting and filtering.** A sort on a PERSON column orders by the name of
  its first person, and one on CREATED_BY or UPDATED_BY by that account's name
  (`sortKeyFor` in `packages/database/src/database-query.ts`); a deleted
  account sorts with the empty values. The filter bar offers the members by
  name for `contains`/`not_contains` and names the person on the chip; the
  stored condition is still the user id.

## Numbering rows: UNIQUE_ID

Issue #339. A UNIQUE_ID column gives every row of its database the next
number, shown with an optional prefix as "DA-123" (`formatUniqueId` in
`packages/contracts/src/database-views.ts`). The number is stored in
`numberValue`, so sorting, the numeric filter operators and a formula's
`prop()` treat it as a number; the prefix is the column's whole `config`.

- **The database hands the numbers out.** The trigger
  `document_assign_unique_ids` (migration `20261202000000_database_unique_id`)
  fires when a `PAGE` is inserted under a database or its `parentId` changes,
  and for each UNIQUE_ID column the row holds no value of yet it advances
  `database_property.nextUniqueId` with an UPDATE and stores the old value.
  That UPDATE holds the column's row, so it is the lock every number is given
  under: rows created at the same moment never share one, whichever path
  created them (row create, duplicate, template, move).
- **Adding the column numbers the rows already there**, in creation order
  from `startAt` (default 1), inside the transaction that creates it, with the
  database row locked `FOR UPDATE` so a row created meanwhile waits on its
  foreign key and then finds the column (`numberExistingRows` in
  `apps/api/src/databases/unique-ids.ts`).
- **The counter never goes back.** `config.startAt` on a create or update is
  an instruction, not stored: the counter becomes the larger of it and the
  highest number given plus one. The response carries the counter as
  `nextNumber`. Deleted and trashed rows keep their numbers, so a number is
  never given twice.
- **Read-only, except for an import.** `PATCH …/values` and the batch route
  refuse a UNIQUE_ID value (`database_unique_id_read_only`). Creating a row
  may name one (a number or "DA-123"), which replaces the number the trigger
  just gave; a number another row holds is refused
  (`database_unique_id_taken`) before the row is created, and again under the
  counter's lock. The counter then moves behind it.
- **Copies get a new number.** Duplicating a row and using a template copy
  every value except UNIQUE_ID ones; the trigger has numbered the copy.
- **Moving a row** into another database gives it that database's next
  number; the number it had in the old one stays on the row (a value of a
  column it no longer belongs to) and is not reused, so moving it back brings
  the old number back.
- **Search.** `keywordMatchSql` in `packages/database/src/search.ts` reads a
  query shaped like an id ("DA-123", "da 123", or a bare "123" for a column
  without prefix) and also matches the row holding it, ranked first. The
  number is not in the page text, so the full-text half alone cannot find it.

## Columns the AI fills

Issue #237, [ADR-099](adr/ADR-099-an-ai-column-is-a-stored-value-a-batch-is-a-run.md).
A writable column (Text, Number, Select, Multi-select, Date, Checkbox, URL,
E-mail, Phone, Person; `AI_FILLABLE_PROPERTY_TYPES`) can carry an AI
instruction, and its cells are then filled by a model from what each row holds.
The value is an ordinary stored value, never a formula (ADR-041).

- **The instruction.** `database_property_ai`, one row per column, written with
  `PATCH /api/documents/:id/properties/:propertyId/ai` (and removed with
  `DELETE`) by whoever may change the columns. A preset (`summary`,
  `key_points`, `tags`, `translate`, `document_date`, `sender`, `recipient`)
  or `custom` with the person's own words; which presets fit which type is
  `AI_FILL_PRESET_TYPES`, and `aiFillConfigProblems` is the one check the API
  refuses with and the browser warns with. `allowNewOptions` (selects only),
  the three sources (`useContent`, `useProperties`, `useAttachments`) and
  `autoFill` (`off` by default), and `model` (issue #331): a registry slug,
  checked against the enabled models through `AiModelResolverService.resolve`,
  or null for the workspace's default. Every property answer carries it as `ai`.
- **A batch.** `POST /api/documents/:id/ai-fills` with `propertyId`, optional
  `rowIds` (absent: the whole column, in the database's order, skipping rows
  the requester may not change) and `mode` (`empty_only`, `replace_ai`,
  `replace_all`); `model` overrides the column's for this batch only, and the
  answer names the model it fills with (`model`), a dry run included, so the
  dialog shows it before anything starts; an unknown or disabled model is
  refused by name rather than swapped. `dryRun` only counts. `AiFillService` writes the `ai_run`
  (kind FILL), its `database_ai_fill_run` and one `database_ai_fill_cell` per
  row in one transaction and queues `database-ai-fill`; at most
  `ai.fillMaxRowsPerRun` cells, and the answer says how many rows were left
  out and why. `GET /api/documents/:id/ai-fills`, `GET /api/ai-fills/:id`,
  `POST /api/ai-fills/:id/cancel` and `/retry` are the rest of the loop.
- **One cell.** The worker asks `AiFillWorkerService` for the cell's material
  (title, other values as text, the page's Markdown up to 20 000 characters,
  up to ten files with their text, members for a Person column), calls the
  model once without tools, and posts the answer back.
  `coerceAiFillAnswer` (`packages/contracts/src/database-ai-fill.ts`) turns it
  into the column's value or a code; `writeAiValue` on `DatabaseRowsService`
  writes it like any value, with `aiRunId` set. The mode is checked again
  before the model is asked and when the answer arrives, so a value typed in
  the meantime is kept. That check reads the stored value's own `aiRunId`, never
  the row's `aiCells`, which say `pending` while this batch holds the cell
  (before #331 every "fill again" of a filled cell skipped itself that way).
- **Refusals.** A provider that will serve the model to nobody
  (`ai_no_eligible_provider`: the OpenRouter account's guardrails or data
  policy, read from its message by `isAccountRestriction`) stops the batch at
  once, like a refused key: the cells left are `failed` with `model_refused`
  (or `key_refused`), and the run carries the chat run's diagnosis
  (`noEligibleProvider`, `keyRefused`, `keyUnreadable` in `errorDetailKey` and
  `errorDetailArgs`, ADR-059). Every batch answer carries it as `diagnosis` and
  as `errorDetail`, rendered in the requester's language, which is what the
  strip above the table and `exo_database_ai_fill_status` show.
- **Marks.** `document_property_value.aiRunId` is cleared by every other
  write. Every row answer carries `aiCells` (`aiCellsOfRows` in
  `apps/api/src/databases/ai-fill/ai-cells.ts`): `pending`, `failed` with its
  code, `empty`, or `filled` with the time, for the table to draw.
- **Filling itself.** `autoFill` `on_create` fills a new row's cell,
  `on_change` also renews it when the row's title or text changes (never on a
  value write). The outbox dispatcher queues a debounced `auto` job per row;
  the worker asks `POST /api/documents/:id/ai-fills/auto`, answered only to its
  own service token, as the account that wrote the instruction last
  (`updatedById`), and `AiFillService.startAutomatic` starts a batch of that
  row in `replace_ai` with origin `automatic`, so a person's value is never
  overwritten and the author's rights bound what is read and written. Not an
  automation rule: ADR-099 says why.
- **In the browser.** `apps/web/src/components/database/ai-fill.tsx`, with the cell mark in
  `ai-cell-mark.tsx` and the model field in `ai-fill-model.tsx`.
  `useAiFillControls` holds the two dialogs the column menu, a cell, the
  selection bar and the palette all open: the instruction (preset, own words,
  sources, new options, automatic filling; `aiFillConfigProblems` disables
  saving, the model offered from the chat's own menu, `modelMenu`) and the
  confirmation before a batch, whose count is a `dryRun` of the same request in
  the chosen mode and model. `AiCellMark` draws a cell's mark in its
  corner (AI value with time, pending, failed with the reason, nothing found)
  and offers an empty cell of a configured column on hover; pressing it fills
  that one cell in `replace_ai`, so it never overwrites a person's value. The
  button spins from the press until the cell's mark moves on, and says in its
  tooltip why when the request started nothing or was refused.
  `AiFillProgress` (`ai-fill-progress.tsx`) is the strip above the table for
  every batch still working, with its model and cancel, and for the newest batch
  that ended in the last half hour with failed or cancelled cells, with its
  model, its `errorDetail` and its retry;
  `database.ai_fill.changed` invalidates it and the rows, and it polls every
  five seconds while a batch is open in case an event is missed.
  The palette offers "fill column" and, with a selection, "fill selection"
  (`row-selection-commands.tsx`).

## Naming columns and choices (issue #383)

A row write and a query request may name a column by its id or its name and a
SELECT or MULTI_SELECT value by option id or label
([ADR-116](adr/ADR-116-a-choice-is-named-by-id-or-label-and-stored-as-an-id.md)).
`apps/api/src/databases/value-resolution.ts` resolves them before anything is
stored or compiled, with the one rule in
`packages/contracts/src/database-value-resolution.ts`: exact id first, then a
name that matches exactly one candidate after normalizing case and whitespace;
anything else is refused with the candidates (`database_property_unknown`,
`database_property_ambiguous`, `database_option_unknown`,
`database_option_ambiguous`). `values` may also be an object,
`{ "Status": "Erledigt", "Genre": ["Action"] }`.

Compatibility: the stored model is unchanged and every id-based client keeps
working, because an id always wins. Answers keep the ids in `values`; a row
additionally carries `options` (id, column, label) for the options its choice
values name, which a client may ignore. A saved view keeps storing ids, so
renaming a column or an option never breaks one. Deleting an option clears the
cells that chose it.

Before this, a label written into a choice cell was stored as text and shown
as an empty cell. `pnpm db:repair-choice-values` finds such cells (dry run by
default, counts only), and `--apply` turns the ones that read as exactly one
option's label into its id; `--workspace` and `--exclude-workspace` narrow it,
`--list` names the cells by id. Nothing it cannot resolve is changed.

## Known limitations (deliberate, not bugs)

- **Sorts sent alongside a `viewId` are ignored.** When a request to
  `rows/query` includes a `viewId`, the API takes the sorts from that saved
  view and drops request-level `sorts`: a view's order is the order. Inline
  `filters` narrow the view instead (see the calendar section above). Query
  without a `viewId` for a one-off order.
- **A row's property type cannot be changed once created.**
  `updateDatabasePropertyRequestSchema` only allows renaming and `config`
  changes. Changing what a column _means_ (TEXT → NUMBER, say) is
  delete-and-recreate; there is no coercion path for existing values.
- **Pagination degrades to offset-based once a view sorts or filters.** See
  ADR-011's consequences section.
- **A database embed's Markdown round-trip keeps the database, not the view.**
  Markdown is interchange-only (ADR-007) and never carries internal ids, so
  the `:::database-embed` container carries only the database's title. Since
  issue #226 the import binds that title back to a database of the workspace
  (the newest live one of that name), the way `[[Titel]]` binds to a page
  (issue #14); a title no database carries leaves the embed unpicked. The
  pinned `viewId` is not written at all, so a re-imported embed shows the
  database's first view, and a whole-page append onto a page that already
  holds an embed is still refused (`document_content_lossy`) for that reason.
