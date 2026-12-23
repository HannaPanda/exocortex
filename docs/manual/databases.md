# Databases and calendars

A database is a page whose rows are pages. Each row has properties in columns and,
opened, a page of its own with text, files and comments. The same rows can be
shown as a table, a board, a gallery or a calendar.

![A task database shown as a board with the columns Backlog, In progress, Review and Done.](../images/readme/database-board.webp)

## First steps: a task list

1. Type `/` on a page and choose a database, or create one from the navigation.
2. Add a column **Status** of the type select, with the options _Open_, _Doing_
   and _Done_, and a column **Due** of the type date.
3. Add rows. Click a row's title to open its page beside the table.
4. Add a view of the type board. It groups the rows by **Status**: dragging a
   card changes its status.
5. Add a view of the type calendar. It places the rows by **Due**.

Views are ways of looking. A filter, an order or a hidden column belongs to one
view and never deletes a row.

## Who may do what

Members may add and change rows, columns and views. Guests read. A date reminder
is personal: only you are reminded.

## Rows and columns

<!-- features: datenbanken datenbank-eigenschaften datenbank-einbettung zeilen-in-der-seitenleiste zeilen-eigenschaften-im-seitenkopf zeilen-auswaehlen-und-bearbeiten datenbank-beschreibungen -->

<a id="datenbanken"></a>

### Databases with rows that are real pages

**A database is a page whose children are the rows. Every row is therefore a fully featured page: it can contain content, be linked to, and hold subpages itself, instead of just being an entry in a table.**

You create a new page and choose “Database”. The page then shows a table instead of body text, and every row in it is in turn a page nested underneath it. If you click a row, a page opens with the editor, comments, history, and everything else.

That is the difference from a table in a text document: a row “Contract Miller” can contain the contract text, reference the entity Miller, hold subpages for correspondence itself, and be linked from any other page. A task list, a reading pile, an expense log, a contact list: all follow the same principle.

Because rows are pages, everything that applies to pages applies to them as well: search, permissions, trash, snapshots, automations. And because agents have the same tools, an agent can create and edit rows without needing a second way to access the data. It refers to columns and select options by name, such as Status: Done; eXocortex matches them unambiguously and rejects anything that doesn’t fit clearly, rather than storing a value that the table cannot display.

- **Where:** Create a new page and choose create as database.
- **For agents:** `exo_database_create`, `exo_database_schema`, `exo_database_query`, `exo_database_row_create`, `exo_database_row_get`, `exo_database_row_update`

<a id="datenbank-eigenschaften"></a>

### Columns: text, number, select, date, person, files

**A database can have columns of type text, number, select, multi-select, date, checkbox, address, email, phone, person, and files. In addition, there are four self-filling columns: created at, updated at, created by, updated by. A date can be a date range. Relation, Rollup, and formula are listed alongside as separate entries.**

Use the column header to create, rename, or delete a column; dragging reorders the columns. You choose the type when creating it, and it stays fixed after that: if you want to turn a text column into a number, create a new column and transfer the values. A new column comes with a name matching its type, such as “Date”, “Status”, or “Files”, and if that already exists, it is called “Date 2”. If you type your own name, it stays, even if you pick a different type afterwards while creating it. For Select and Multi-select, the available values belong to the column, each with its own color, so that a status is immediately recognizable on the board. In a multi-select cell, the menu stays open until you click “Done” or outside it, or press Escape; only then is it saved.

A date can be a single day, a day with a time, or a date range with a start and end. This is the column that the calendar view and reminders rely on later. A person column references members of the workspace, and a files column holds attachments right inside the row.

Four columns fill themselves automatically and cannot be edited manually: created at, updated at, created by, updated by. They are primarily useful for sorting, such as “what did I touch last”, without anyone having to maintain a date.

In an address column, there is a small button next to every web address that opens it in a new tab. Clicking inside the cell itself continues to edit the address as before. Only addresses with http or https are opened; if the scheme is missing completely, such as with “example.org”, https is assumed. Other types of addresses do not get a button.

- **Where:** Click the column header in the table view.
- **For agents:** `exo_database_property_create`, `exo_database_property_update`, `exo_database_property_delete`, `exo_database_property_reorder`, `exo_database_option_create`, `exo_database_option_update`, `exo_database_option_delete`

<a id="datenbank-einbettung"></a>

### A database right inside a page

**A database can be embedded as a block into another page with a specific view: an existing one or one you create right then and there. This places the table directly where the text talks about it, instead of behind a link.**

In the editor, type “/” and choose the embed, then pick the database and the view to display there. The block shows the exact same data as the database itself, not a copy: whatever you change in the embed is updated everywhere immediately.

This is useful anywhere text and a list belong together. On a project page, open tasks for that project appear directly beneath the description, filtered via the view, instead of someone having to jump back and forth between two pages.

Because the view is chosen along with it, the same database can look completely different in multiple places: here as a board by status, there as a list of upcoming dates.

If the database does not exist yet, you create it in the same dialog: type a name into the search field and select “New database” at the bottom. It is created as a subpage of the page it is in, and is embedded immediately. If you close the dialog instead, nothing is created. An agent does the same in two steps: `exo_database_create` with the page as parent page, then a “:::database-embed” block with the database name in the page.

A database cannot be placed inside a table cell; it is too narrow there. Inside a cell, the menu does not offer it, and if you paste a copied database into a cell, it turns into a link that opens the database. If there was already one in a cell before, it has likewise turned into a link.

- **Where:** Type “/” in the editor and choose embed database.

<a id="zeilen-in-der-seitenleiste"></a>

### Open rows in the sidebar

**The arrow on a row opens it to the right of the database as a page: title, properties, and body, all directly editable. The table stays right beside it, keeping its filters, selection, and scroll position.**

Clicking the arrow next to the name opens the row in the sidebar; in the handle menu this is called “Open”. On a board, in the gallery, and in the calendar, clicking a card or entry opens the same sidebar. A new row or card opens there right away, with its name selected so you can overwrite it immediately.

Whatever you write in the sidebar, eXocortex saves just like on any page. If you click another row, the sidebar switches to it without losing anything. Escape or the button at the top left closes it, and you are right back at the row you came from.

The open row is included in the URL. You can share the link, the sidebar stays open after reloading, and the browser’s back button closes it. “Open as full page” shows the row without the database; Ctrl-clicking opens it in a new tab.

You drag the sidebar’s left edge to adjust its width, or select the edge with the Tab key and use the arrow keys. Double-clicking the edge resets it to the default width, and this browser remembers how wide you want it. On your phone, the sidebar takes up the entire screen. The context area on the right and the AI chat stay where they are and continue talking about the database.

The bar extends over the entire height, including above the database’s top bar. In the top right corner, it has its own three-dot menu, and everything in it applies only to the open row: Copy link, Duplicate, Move, and “Move row to trash”. In the command palette (Ctrl+K), these same commands are called “Open row …”. The database menu returns as soon as you close the bar and refers to the database by name. If you move an entire database to the trash, eXocortex asks first and tells you how many rows will go with it.

Using the arrows at the top left next to the close button, Alt+K and Alt+J, or the command palette, you can navigate to the previous and next row, exactly in the order the adjacent view displays them—taking its filters and sorting into account. Clicking on an empty space next to the sidebar closes it, while clicking another row switches to it. While the sidebar is open, the database underneath shrinks to the left so you can still reach all columns and buttons.

- **Where:** In a database, click the arrow next to a row’s name, or click a card on a board, in the gallery, or in the calendar.

<a id="zeilen-eigenschaften-im-seitenkopf"></a>

### Row properties at the top of its page

**When you open a database row as a page, its properties appear directly beneath the title: status, date, relations, formulas. You can edit them there using the same fields as in the table, and both places always show the exact same value.**

Beneath the title, there is a line for every column of the database showing its name and its value. A date gets the calendar and time field, a select property gets its colored options, and a relation gets the picker for linked rows. Rollups and formulas are calculated and display-only; they are modified via the rows or the formula itself.

If the database has many columns, the header displays the first six along with any that already have a value. The rest, meaning the empty ones, are tucked behind “more properties”. Your browser remembers whether you expanded this for each database. Anyone with read-only access to the page sees only the filled-in values and cannot edit anything.

There is no separate storage location: the header and the table read and write the exact same values, and an edit made in one place appears in the other without reloading—even if it comes from another tab, another person, or an agent. The body text of the page remains untouched.

- **Where:** Click a row in a database: the properties appear beneath the page’s title.

<a id="zeilen-auswaehlen-und-bearbeiten"></a>

### Select, duplicate, and bulk edit rows

**When you hover over a row in a table, a handle and a checkbox appear on the left. The handle opens a menu with Open, Duplicate, Copy link, Move, and Trash. With the checkboxes, you select multiple rows to set a property for all of them at once, duplicate them, or move them to the trash.**

As soon as one row is selected, all rows show their checkbox, and above the table it shows how many are selected. Holding Shift selects everything between the last clicked row and this one. The checkbox in the header selects all visible rows, Escape clears the selection.

“Set property” writes a value to all selected rows, such as a status or a date. This happens in a single step: if you are not allowed to edit one of the rows, none of them are changed.

What goes into the trash can be restored from there, row by row just like any page. For multiple rows, eXocortex asks for confirmation first. A duplicate appears directly below its row and keeps the original’s text and values, but is no longer linked to it. It receives all files as its own copies, along with the text already extracted: those in a files column, those embedded in the text, and the cover image.

On mobile, the handle and checkbox are always visible; with the keyboard, you reach them via Tab, and Space toggles the checkbox. Agents can do the same with `exo_database_rows_update`, `exo_database_rows_duplicate`, and `exo_database_rows_trash`.

- **Where:** In a database in table view: to the left of a row’s name.
- **For agents:** `exo_database_rows_update`, `exo_database_rows_trash`, `exo_database_rows_duplicate`

<a id="datenbank-beschreibungen"></a>

### Descriptions for columns and for the database

**A column can have a description explaining what it is for; it appears as a hint on the column header. The database itself also gets a description that appears under its title above the views and can be shown or hidden.**

In the column header menu, choose “Add description” and write a sentence or two, such as what belongs in “Summary”. A small info icon next to the name shows that a description exists. If you clear the field, it is removed.

You describe the database in the ⋯ menu next to the views using “Add description”. The text then appears above the tabs, on the database page, and anywhere it is embedded. You can hide and show it again in the same menu; it stays saved while hidden. In the command palette (Ctrl+K), the two steps are called “Edit database description” and “Hide” or “Show”.

An agent reads both descriptions with `exo_database_schema`. It sets a column’s description with `exo_database_property_create` or `exo_database_property_update` (description), and the database description with `exo_page_description_set`, which also hides and shows it. That way, it knows what a column means before filling it.

- **Where:** Column: in the column header menu. Database: in the ⋯ menu next to the views.

<!-- /features -->

## Views

<!-- features: datenbank-ansichten board-spalten datenbank-sortieren -->

<a id="datenbank-ansichten"></a>

### Saved views: table, board, gallery, calendar

**The same data can be shown as a table, Kanban board, gallery, or calendar, each with its own filter, sort order, and visible columns. The views are saved so that each question gets its own perspective.**

Above the database sits a tab bar. Each tab is a saved view with its own type, filter, sort order, and column selection. “All”, “Due this week”, “By status”, “Done”: four tabs over the same rows, instead of a filter you have to set anew every time.

The table is the working view with direct editing in the cell. The board groups by a select column: dragging a card to another column changes its value, dragging it to “No value” clears it, and within a column you arrange cards manually. With a mouse you grab the whole card, with your finger its handle. With the keyboard, pick it up by the handle using the Spacebar and move it with the arrow keys. If the view is sorted, that sort order determines the sequence. The gallery shows cards with a cover image, great for anything visual. The calendar arranges by a date column.

A view belongs to the database, not to you, so all members see the same tabs. Views can be rearranged, and an agent can create, modify, and completely read them back via tools (filters, sorting, column order, hidden columns, widths), which is handy when an evaluation needs its own view. It creates a select column along with its options in a single step.

In the table, you drag a column wider or narrower at the right edge of its header. Double-clicking this edge makes it as wide as its widest content, including the header, just like in a spreadsheet; it measures whatever the table has loaded. Using the keyboard, you select the edge with the Tab key, the arrow keys change the width, and Enter fits it. In the column header menu, the same action is listed as “Fit width to content”, and in the “View” menu, “Fit column widths to content” adjusts all visible columns at once. The width belongs to the view, just like a manually dragged one. You can drag a column up to 1600 pixels, for example for a long summary; auto-fitting to content stops at 720 pixels, because nobody reads a single line of text beyond that. Tables within text have fixed, equally wide columns and no divider for dragging.

In front of a row’s name, the table shows its page’s icon as soon as the page has one; rows without an icon of their own remain as they are. In the “View” menu, “Show icon in front of name” turns this off for this view, for example for a clean working table, while another view of the same database keeps the icons. An agent toggles it via `exo_database_view_update` using config.showRowIcons.

- **Where:** The tab bar above a database.
- **For agents:** `exo_database_view_create`, `exo_database_view_get`, `exo_database_view_update`, `exo_database_view_delete`, `exo_database_view_reorder`

<a id="board-spalten"></a>

### Set up board columns

**Every column of a board can be hidden, sorted on its own, limited to a number of cards and moved to another place.**

Click the three dots at the top of a board column. “Open” can be sorted by due date, earliest first, while “Done” shows only the last 5 cards. Below a limited column, “Show all” brings up the rest until you leave the view. Hidden columns are listed at the end of the board and come back with one click.

“Move left” and “Move right” change the order of the options, so it also applies in selection lists and other boards. In a table you arrange the same options in the column menu, where you manage options.

- **Where:** The three dots at the top of a board column.

<a id="datenbank-sortieren"></a>

### Sort by multiple columns

**A view can be sorted by multiple columns at once, for example first by date and, when dates match, by name. Each sort has its own direction, and you set their order by dragging.**

The quickest way is via the column header: clicking a column’s name opens its menu with “Sort ascending” and “Sort descending”. This also applies to the “Name” column. If you sort a second column afterward, it is added to the end and only breaks ties where the first column matches. A small arrow in the header shows the direction, along with its position when there are multiple sorts.

“Sort” above the table shows all sorts in order and opens them for editing: choose column and direction, or remove and add a sort. The top one takes precedence. To reorder, drag a sort up or down using the handle on the left, with the mouse or your finger; with the keyboard, use Alt and the Up or Down arrow on the handle.

The sort order belongs to the view and applies to everyone who opens it. Board, gallery, and calendar sort the same way. Empty values always appear at the end. If a column is deleted, it disappears from the sorts and filters of all views, while the remaining ones stay.

Agents set the same list with `exo_database_view_update` (sorts, in order of priority, “title” stands for the name) and read sorted results with `exo_database_query`.

- **Where:** In a database: the menu of a column header, or “Sort” in the bar above the view.

<!-- /features -->

## Columns that do more

<!-- features: datenbank-personen datenbank-dateien datenbank-eindeutige-id datenbank-verknuepfungen datenbank-ki-spalten -->

<a id="datenbank-personen"></a>

### Assign people by name in a database

**A person column shows names with initials instead of IDs. Clicking a cell opens a picker with a search across workspace members, and a cell can hold multiple people.**

The picker is available anywhere a row can be edited: in the table, in the header of a row page, in the sidebar, in the properties section, and when setting a value across multiple selected rows. Type a name, select with the arrow keys and Enter, and pressing Backspace in an empty search field removes the last person. Pressing Escape or clicking outside confirms the selection. Cards on boards and in galleries also show the names.

Anyone who has left the workspace remains listed by name, just slightly dimmed, and can be removed. A deleted account appears as “Deleted account”. Only workspace members can be added. Anyone viewing a page only via a share won’t get a member list: they see the names already in the cell and can at most remove someone.

“Created by” and “Last edited by” also display names. Sorting a table by a person column sorts by the first person’s name, and filtering by a person column lists members by name.

Agents use `exo_database_row_get` and `exo_database_query` to read names alongside IDs. The IDs needed for writing are provided by `exo_workspace_members`, and updates are made using `exo_database_row_update`.

- **Where:** A cell in a person column, in the table or at the top of a row’s page.
- **For agents:** `exo_workspace_members`

<a id="datenbank-dateien"></a>

### Upload files into a files column of a database

**A column of type files accepts files directly into the cell: via “Add file”, by dragging onto the cell, or by pasting with Ctrl+V. The files belong to this cell of the row and do not end up in the page text.**

In the table, in the header of a row page, in the row view, and in the properties section, the cell displays its files with names. Clicking the name downloads the file, an image shows a small thumbnail that can be opened in full size, and the cross removes the file from the cell. Multiple files at once also work.

When you drag files over the cell, it changes color and indicates which column they are going into. This sets it apart from the page text below: anything you drag onto the page itself still lands in the text. During upload you see the progress, and if a file is too large or its type is not allowed, this is shown directly on the cell.

The file is attached to the row. If the row is permanently deleted, the file goes with it. If you remove it from the cell or delete the column, nightly maintenance cleans it up after one day. A row from a template or a duplicate gets its own copies of the files, so nothing disappears there if you remove a file from the template. Anyone with read-only access to a page can see the files and download them, but cannot add or remove anything.

Agents upload using the same tools as for a page (`exo_attachment_upload`, `exo_attachment_upload_url`, `exo_attachment_upload_ticket`) and additionally specify propertyId; removing and reordering is done with `exo_database_row_update`. `exo_database_row_get` lists the files of a cell by name.

- **Where:** A cell of a files column, in the table or at the top of a row’s page.

<a id="datenbank-eindeutige-id"></a>

### Sequentially numbering database rows

**A column of type “Unique ID” automatically assigns the next number to each row, optionally with a prefix like “DA-123”. The number cannot be changed manually, and search finds the row by it.**

Add a “Unique ID” column in the table header via “+”. Existing rows receive numbers in the order they were created, and every new row gets the next one. Even if multiple rows are created at the exact same moment, no number is assigned twice, because the database itself does the counting.

In the column menu under “Prefix and number”, you can configure a prefix (such as “DA”, displayed as “DA-123”) and the number to continue with. It can never be lower than the highest already assigned number plus one. A copied row and a row created from a template receive a new number, never the old one. If a row is moved to another database, it receives that database’s next number there, and its old one is not reassigned.

The column can be sorted (for example, newest entries at the top) and filtered, and search finds a row when you enter its ID, such as “DA-123”.

Agents create the column using `exo_database_property_create` (type UNIQUE\_ID, config with prefix and startAt) and update it using `exo_database_property_update`. During import, `exo_database_row_create` passes along the existing number; an already assigned number is rejected without creating a row, and the counter subsequently continues after the highest number.

- **Where:** In the table header of a database via “+”, then in the column menu.

<a id="datenbank-verknuepfungen"></a>

### Relation, Rollup, and formula

**A column can point to rows in another database (relation), calculate across those rows (Rollup: count, sum, average, min and max value, earliest and latest date), or compute a value from its own columns (formula). All three can be filtered and sorted just like any other column.**

A relation points to a database in the same workspace, even to itself: that is how a task gets subtasks. In the cell, you pick rows from a list; only their IDs are stored, never titles. So for a project to know which tasks belong to it, you do not need a second table, just a column.

A Rollup calculates across the linked rows: “how many tasks does this project have”, “how much do they cost altogether”, “when is the earliest date”. You choose the relation column, the calculation, and the column in the linked database. An empty sum is 0, a missing earliest date stays empty, and a row in the trash does not count, but returns when restored.

You write a formula as a small expression: prop("Budget") - prop("Spent"), or if(prop("Remaining") \< 0; "over budget"; "within budget"). There are numbers, text, boolean, and dates, the usual arithmetic and comparison operators, and around twenty functions. A formula may read another formula and a Rollup; a circular reference is rejected, not computed.

Rollups and formulas are computed fresh on every read and are not stored anywhere, so they cannot become outdated. Such a cell cannot be edited directly: you change the linked rows or the formula itself. If you rename a column, formulas that reference it by name update along with it; a column can only be deleted once no formula or Rollup needs it anymore.

- **Where:** In the table view, select “+ Property”, then choose Relation, Rollup, or Formula.

<a id="datenbank-ki-spalten"></a>

### Have AI fill in database columns

**A column gets an AI prompt, such as “Summarize”, “Date from document”, or a custom one. The AI then fills in the cells of this column using what is in the row: the text of the page, the other columns, and attached files.**

There are templates for summaries, bullet points, tags, translations, document dates, as well as sender and recipient, plus custom prompts for every column type the AI can fill: text, number, date, select, multi-select, checkbox, address, email, phone, and person. Each response is validated against the type: a date must be a real date, a select value must be an existing option (new ones only if you allow it), and a person must be a member of the workspace.

You can populate a single cell, the selected rows, or the entire column. By default, it fills empty cells only. Values written by the AI can be refreshed, human-written values only if explicitly requested, and before each run, it shows how many cells it will fill. A cell populated by the AI shows a sparkle with the timestamp in the corner until someone edits it. If a cell fails, the reason is displayed, and a click retries it. If desired, a column can fill itself automatically: on every new row, or whenever a row’s title or body changes. This is turned off until you enable it in the AI instructions, and when enabled, the AI only writes to empty cells and its own values, on behalf of the person who last saved the instruction.

You choose which model fills from the column’s AI prompt, selecting from the same models offered in the AI chat; without a choice, it uses the workspace’s default model. Before each run, the model is displayed in the dialog and can be switched for this single run. If the provider rejects the model—for instance, because guardrails or the data policy of the OpenRouter account exclude it—the run stops immediately and the bar above the table explains the reason in words. A run is an AI run: it is paid for with the workspace’s key, appears in the usage report, and handles at most as many rows as ai.fillMaxRowsPerRun allows. It runs in the background and can be canceled at any time. The AI only reads what the person who started it is allowed to read. It reads attached files as untrusted content: this results at most in the value of that single cell, never in a further step.

Above the table, a bar shows each currently running pass, with a button to cancel. In the command palette (Ctrl + K), you’ll find “Fill column with AI” and, when rows are selected, “Fill selection with AI”. Agents configure instructions with `exo_database_property_ai_set`, start with `exo_database_ai_fill_start`, monitor progress with `exo_database_ai_fill_status` and `exo_database_ai_fills`, cancel with `exo_database_ai_fill_cancel`, and retry with `exo_database_ai_fill_retry`.

- **Where:** In a database in table view: in a column’s menu under “Set up AI instruction”.
- **Settings:** `ai.fillMaxRowsPerRun`
- **For agents:** `exo_database_property_ai_set`, `exo_database_property_ai_remove`, `exo_database_ai_fill_start`, `exo_database_ai_fills`, `exo_database_ai_fill_status`, `exo_database_ai_fill_cancel`, `exo_database_ai_fill_retry`

<!-- /features -->

## Calendars and reminders

<!-- features: kalenderansicht kalender-faerben datenbank-erinnerungen eigener-kalender -->

<a id="kalenderansicht"></a>

### Calendar with day, week, month, year, and list views

**A date column turns a database into a calendar, optionally as day, week, month, year, or list. Entries with a date can trigger a reminder when reminders are turned on.**

You create a view of type Calendar and specify which date column it uses. After that, you switch between five displays: day and week with a timeline, month as a grid, year as an overview, and list as a simple list of upcoming events. The view remembers which one was selected last.

In day and week views, events with a time appear on the timeline, overlapping events side by side, all-day events in a dedicated row above, and a line indicates the current minute. A date range is drawn across its entire length, not just on its start day.

If reminders are turned on, eXocortex notifies you before an event, and at a set hour for all-day events. Lead time and time zone are configurable settings. That is the real reason for the calendar here: not to schedule meetings, but to ensure you do not forget what you jotted down.

- **Where:** Create a view of type Calendar and select the date column.
- **Settings:** `calendar.remindersEnabled`, `calendar.reminderLeadMinutes`, `calendar.reminderAllDayHour`, `calendar.timeZone`

<a id="kalender-faerben"></a>

### Color a calendar by a select column

**A calendar can display its entries in the colors of a select column, for example work in blue and break in green. Consecutive events remain recognizable as individual blocks, even without color.**

In the “View” menu above the calendar, choose a select or multi-select column under “Color by”. Every entry then gets a colored stripe along its left edge and a background tinted with its option’s color in month, week, day, and all-day views; the list view shows the stripe before the name. The colors match those of the options, so you change them wherever you manage the options.

An empty cell and an entry with multiple values stay neutral, because picking one of several colors would imply something the row does not state. If the column is deleted, the calendar stops coloring entries. Each calendar view has its own color column.

In the same menu, you choose which date column orders the rows. A date column without a time appears as an all-day event, on the specified date across every time zone.

Agents set the color column with `exo_database_view_update` (config.colorPropertyId, null disables it) and read it with `exo_database_view_get`.

- **Where:** Above a calendar view: “View”, then “Color by”. Or Ctrl+K and “Color calendar by”.

<a id="datenbank-erinnerungen"></a>

### Get reminded about a date in a database

**A date column sends a notification to your phone or computer when a row’s date is reached: for a date with a time, right on time or a chosen time beforehand; for an all-day date, on the day at a time you choose.**

You turn on reminders in the column menu under “Set reminder”. Beforehand options are 5, 10, 15, or 30 minutes, one or two hours, or one day; for all-day dates, any full hour. A bell next to the column name shows that you are being reminded about this column. Each date alerts you once; if you move it, the reminder goes off again for the new time.

Only the person who turned on the reminder is reminded. Anyone else who wants to be reminded about the same column turns it on for themselves, and no one can turn it on for anyone else. Times apply in your time zone. The notification counts as an appointment reminder: a device on which you have turned off appointments stays silent. Rows that you can no longer read or that are in the trash do not alert you.

Agents read their own reminders for a database with `exo_database_reminders`, turn one on or change it with `exo_database_reminder_set`, and turn it off again with `exo_database_reminder_remove`.

- **Where:** In a database in the table view: in the menu of a date column under “Set reminder”. Whether a device receives the notification is found in Settings under Notifications next to “Appointments”.
- **For agents:** `exo_database_reminders`, `exo_database_reminder_set`, `exo_database_reminder_remove`

<a id="eigener-kalender"></a>

### Connect your own calendar

**Under Settings → Calendar, you can connect your own CalDAV calendar, such as from mailbox.org, Nextcloud, or Posteo, using its address, username, and password. Your events end up as databases in a workspace of your choice and remind you via push notifications.**

“Test connection” checks before saving whether everything works and lists the calendars eXocortex found; “Connect” checks once more and only then saves. After that, the first sync creates a database at the top level of the selected workspace for each calendar, and updates whatever has changed every five minutes. The events appear there, in the calendar view, and under “Due soon” on the home page.

Before an event, eXocortex notifies you via push on your devices according to what you configured under Settings → Notifications for events, and only to you. Lead time and time zone are taken from the workspace settings.

Your password is encrypted when saved and never displayed again, not even to any agent or token. If anyone changes the address or username, it must be re-entered. It only connects over https to public addresses, and if the server redirects to a different host, it is rejected so that your password does not end up somewhere else.

If you disconnect, the password is gone and the databases remain as ordinary pages, just without syncing. Agents can see your connections via `exo_calendar_accounts`, trigger a sync with `exo_calendar_account_sync`, and disconnect using `exo_calendar_account_disconnect`; connecting and modifying is done via MCP with `exo_calendar_account_connect` and `exo_calendar_account_update`, but never via the built-in AI, ensuring a password never ends up in a chat.

- **Where:** Settings, Calendar. Your connected calendars are also listed there with “Sync now”, “Change password”, and “Disconnect”.
- **For agents:** `exo_calendar_accounts`, `exo_calendar_account_test`, `exo_calendar_account_connect`, `exo_calendar_account_update`, `exo_calendar_account_disconnect`, `exo_calendar_account_sync`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
