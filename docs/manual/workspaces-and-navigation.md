# Workspaces, the page tree and the start page

A workspace holds pages, files and the people who may see them. Inside it, pages
hang below pages as deep as you like. Where a page hangs is part of what it says.

## First steps

1. Choose a workspace at the top of the navigation, or create one there with
   **New workspace**.
2. Create pages and drag them onto each other in the tree. A page takes its
   sub-pages with it.
3. Mark the pages you need daily as favourites. They stand at the top of the
   navigation, whichever workspace they belong to.
4. The logo opens the start page. Arrange its blocks with
   **Customize start page**.

## Who may do what

| Role   | May                                                                                           |
| ------ | --------------------------------------------------------------------------------------------- |
| Guest  | read                                                                                          |
| Member | read, write and create pages, upload files, comment, save searches, hand out work items       |
| Admin  | also invite and remove members, change workspace settings, share pages, delete pages for good |
| Owner  | also hold the workspace's AI keys, connect external tools, switch on automations, delete it   |

Nobody is a member by accident: every member was invited. Taking somebody out
takes effect in their open tabs too.

## Workspaces

<!-- features: arbeitsbereiche arbeitsbereiche-sortieren -->

<a id="arbeitsbereiche"></a>

### Multiple workspaces

**Pages live in workspaces that have separate memberships and separate permissions. The switcher at the top left shows all workspaces you belong to.**

A workspace is the boundary where permissions apply: anyone who is a member sees everything inside it; anyone who is not sees nothing. That is why you separate here by audience, not by topic. One workspace for yourself, one for a shared project, one for agent memory.

The switcher at the top left lists all workspaces you are a member of, in your own order. Search, navigation, and capture always refer to the workspace you are currently in.

Many settings can be overridden per workspace, such as which model responds or whether automations are allowed to run. A page can also be moved to another workspace, along with everything nested under it, in case it turns out later that it belonged to a different audience.

- **Where:** The switcher at the top left of the navigation.
- **For agents:** `exo_list_workspaces`, `exo_workspace_overview`, `exo_workspace_rename`

<a id="arbeitsbereiche-sortieren"></a>

### Reorder workspaces

**You decide the order in which your workspaces appear in the switcher. The first one opens when you launch eXocortex.**

In the switcher at the top left, under the list, you will find “Change order”. There, you can move each workspace up or down using the arrows; every change applies immediately. A testing area can thus move to the end, while the workspace you work with the most opens at startup.

The order belongs to you alone. Other members of the same workspace see their own list, and nothing you move here changes anything for them. A workspace you newly join is placed at the end.

- **Where:** The switcher at the top left, then “Change order”.
- **For agents:** `exo_workspace_reorder`

<!-- /features -->

## The page tree

<!-- features: seitenbaum seite-verschieben pfad-nachbarseiten ablage-vorschlag favoriten papierkorb tab-titel -->

<a id="seitenbaum"></a>

### Nested pages and drag-and-drop moving

**Pages can nest arbitrarily deep, and where a page sits is part of its meaning. A page can be dragged with the mouse to a different spot, along with everything beneath it, and even into another workspace.**

There are no folders alongside pages: a page is both at once, text and container. "Vacation 2026" can contain a packing list and sit under "Trips" itself. Because of this, filing already answers half the question of what a page is about, and you save yourself categories nobody maintains.

In the navigation, you expand a page using the arrow. The button next to the plus above the tree collapses everything again, leaving only the path to the open page visible. With the keyboard, Shift and Right Arrow expands a page including everything beneath it, Shift and Left Arrow collapses it again, and the asterisk opens all pages on the same level. Dragging moves things: dropping onto a page nests it underneath, dropping between two pages places it right there. Everything beneath the dragged page moves along with it, and references to it remain intact because a reference points to the page itself, not to its path.

Ctrl+B hides the navigation when you need room to write, and brings it back. On a phone, it sits as an overlay on top of the page instead of next to it.

A database appears in the tree as a single entry with the number of its rows next to it, even if it has thousands. You can find its rows in its table, via search, or with Ctrl+K. When you open a row, the tree does not expand anything; where it is located is shown by the breadcrumb path above the page. If a row has its own subpages, it appears along with them under its database so that no subpage gets lost.

- **Where:** The navigation on the left, using the mouse.
- **For agents:** `exo_page_tree`, `exo_page_move`

<a id="seite-verschieben"></a>

### Move page via the page menu

**In the three-dot menu at the top right of a page, you’ll find “Move page …”. It opens a quick search across all locations where the page fits: suggestions, pages in this workspace, and those in other workspaces. The page stays open afterward, and you simply continue writing.**

At the very top are up to three suggestions, derived from the pages already in a location. Below that are the top level and the pages in this workspace, followed by every other workspace where you have write access. Typing searches in both the title and the path, so “projekte arch” finds “Architecture” under “Projects”. A title that matches exactly comes first, and if more places match than the list shows, their number is below it.

The page itself and everything beneath it do not appear as targets, since a page cannot be placed under itself. A database is a target too: the page becomes a row there, and eXocortex asks beforehand. You can also find individual rows by typing their title. Only projects are left out, as they hold files. If the destination is in a shared area, eXocortex asks beforehand because the page will then be shared as well. Another workspace always prompts for confirmation: its members will see the page along with all subpages afterward.

You can reach the same search via Ctrl+K under “Move page” and then “Search destination …”. Agents move pages using `exo_page_move` and ask for suitable locations using `exo_page_suggest_parent`.

- **Where:** The three-dot menu at the top right of the open page, or Ctrl+K and “Move page”.

<a id="pfad-nachbarseiten"></a>

### Jump to sibling pages via the breadcrumb path

**The small arrow between two parts of the path above the page opens the pages on that level. This lets you jump to a sibling page without opening the navigation first.**

Above every page is its path, such as “Workspace › Projects › eXocortex › Architecture”. Clicking a name takes you to that page as before. The arrow after it opens a menu with all the pages beneath it; the page currently on your path is marked with a checkmark. The arrow right after the workspace shows the top level, while the last one shows the neighbors of the open page.

Using the keyboard, you can reach the arrows with Tab, open them with Enter or Space, and navigate with the arrow keys; typing jumps to the matching title. If a level has more than twelve pages, a search field appears at the top and the list scrolls. On mobile, the arrows are large enough for your finger.

Under a database, only rows with their own subpages appear, just like in the page tree. Below them, an entry with the total number of rows leads to the table itself. The same list for the open page is available in Ctrl+K as “Open page on the same level”.

- **Where:** The path at the top of every page, and Ctrl+K.

<a id="ablage-vorschlag"></a>

### Suggested location for a page

**Instead of guessing where a new page belongs, you ask for a suggestion: eXocortex searches the tree and recommends suitable parent pages along with what is already there. This also acts as a safeguard against the most common mistake: filing a page one level too high.**

The suggestion comes from what is already there: title and text are compared with the pages of the workspace and their descriptions. You get several candidates with their path, their description and the pages already lying there. If a database fits, it is named too; before moving, you are told that the page becomes a row there.

You use it in two ways: when creating a new page, and via the menu of an existing page if you suspect it is misplaced. The second case is more common, as misplacement usually only becomes obvious in hindsight. Moving the page afterwards is done normally, by dragging or through the page menu.

The mistake this is built to prevent is always the same: the page ends up directly under the top-level section, even though the sub-section where it belongs has long existed beneath it. The same safeguard is built in for agents: `exo_page_create` warns if a page is created one level too high.

- **Where:** In the page menu under “Suggest location”.
- **For agents:** `exo_page_suggest_parent`

<a id="favoriten"></a>

### Favorites

**Turn pages you need often into favorites. They will appear right at the top of the left sidebar, in a single list across all your workspaces and in your own custom order.**

In the page menu in the top right (the three dots), you will find “Add to favorites”, and on a page that is already a favorite, “Remove from favorites”. The same works in the command palette (Ctrl+K) when the page is open. Favorites belong to you alone: nobody else sees them, not even in the same workspace.

The “Favorites” section appears at the top of the left sidebar, above the page tree, and only when you have at least one favorite. It shows your favorites from every workspace; if a page is located in a workspace other than the one you are currently in, its name is shown underneath. Hovering over an entry lets you move it up or down using the arrows, or remove it with the star icon. In the command palette, “Open favorite” opens any of these pages.

Pages that someone has shared with you can also be favorites. If the share is revoked, the entry quietly disappears from the list; pages in the trash do not appear there either. If access is restored, the favorite returns as well.

- **Where:** Page menu in the top right: “Add to favorites”; the favorites themselves at the top of the left sidebar; in the command palette under “Open favorite”.
- **For agents:** `exo_favorites`, `exo_favorite_add`, `exo_favorite_remove`, `exo_favorite_reorder`

<a id="papierkorb"></a>

### Trash

**A page or a file is moved to the trash instead of disappearing right away, and can be restored from there. Files disappear after the configured retention period, pages only when someone permanently deletes them or a retention period is set for them.**

“Move to trash” removes a page from navigation, along with everything nested under it. This is intentional: no editable page should remain beneath a page in the trash. If you only want to get rid of that one page, move the subpages somewhere else first.

The trash at the bottom of the navigation displays its contents as a tree, indented just as the pages were structured. That lets you see what was moved along with it, and restore an entire branch with a single click.

Permanent deletion is a separate step with its own confirmation prompt, and that is when content, version history, comments, and attachments truly vanish; this is the only operation here that no snapshot can recover from. “Select all” selects the entire trash at once. Deletion happens in a single call, or in batches of one hundred for more than one hundred top-level pages, and each batch succeeds entirely or not at all, so that an interruption halfway through does not leave half a page behind.

You delete an individual file from its block’s menu using “Move file to trash”. After that, no page displays it anymore. In the trash, it appears under “Files”, along with the page it belonged to and the person who deleted it. When restored, it returns with its extracted text: to its former spot, into its database column, or at the end of the page. Until it is permanently gone, it counts toward your storage space.

- **Where:** The trash at the bottom of the navigation. You delete a file using the handle to the left of its block.
- **For agents:** `exo_page_archive`, `exo_page_restore`, `exo_page_trash`, `exo_page_delete`, `exo_attachment_delete`, `exo_attachment_trash`, `exo_attachment_restore`, `exo_attachment_purge`

<a id="tab-titel"></a>

### The browser tab shows the name of the open page

**Each tab is named after what is open inside it, for example “Travel planning · eXocortex”. This helps you find the right one among many open eXocortex tabs.**

This applies to pages, databases, LaTeX projects, jobs, and workflows. If a page has an emoji as an icon, it appears at the front of the tab. A page without a title is called “Untitled page” there.

If someone else or the AI renames the page, the tab updates immediately without reloading. A page you are not allowed to read does not show a name in the tab.

While a page is still loading, the tab briefly shows only the screen type, such as “Page · eXocortex”. The name only appears once the page data arrives, and only those who are allowed to read it will receive it. Bookmarks and browser history also adopt the name, making it easy to find a page there later.

- **Where:** Your browser’s tab bar.

<!-- /features -->

## The start page

<!-- features: startseite-anpassen startseite-anheften startseite-chats-und-faelliges -->

<a id="startseite-anpassen"></a>

### Customize home page

**Customize a workspace’s home page yourself: move, hide, widen or narrow sections, and choose the page width. With one click, everything resets to the default.**

At the top right of the home page, “Customize home page” opens edit mode. Each section then has a drag handle, arrows to move it forward or backward with a mouse or keyboard, four widths (one-third, half, two-thirds, or full row), and an eye icon to hide or show it. If a section is alone in its row, it widens so no gap remains.

You choose the page width just like on a page: narrow, wide, or full width. Everything saves immediately and applies to you across every workspace; other members keep their own layout. On mobile, sections are always stacked vertically, in your chosen order.

“Reset to default” restores the original layout and shows “Due soon” again. Agents read and change the same layout using `exo_me_preferences` and `exo_me_preferences_set` (overviewLayout).

- **Where:** Workspace home page, “Customize home page” button at the top right, or Ctrl + K and “Customize home page”.

<a id="startseite-anheften"></a>

### Pin custom boxes to the home page

**Pin a database view, a saved search, a page, or a section to a workspace’s home page. That way, your board or list is right in front of you as soon as you open it.**

In a view’s menu (the three dots next to the tabs) or in a page menu, choose “Pin to home page”. On the home page, you can also do this in edit mode via “Pin box”: select a database and its view, a saved search, or a page—and optionally a section within it. The box appears at the bottom and can be moved, resized wider or narrower, and hidden just like the fixed sections.

A pinned view works just like it does on its page. You can move cards, open a row in the sidebar, and create new rows. “Open” takes you to the full page. A box loads its content only when you scroll to it, so a slow box won’t hold up the others.

The box only remembers what it points to, reading its content on each visit using your permissions. If the target is deleted, in the trash, or no longer readable for you, it says “No longer available” with a button to remove it. Pinned boxes belong to you and only to this workspace. Agents read and modify them with `exo_overview_layout`, `exo_overview_pin`, `exo_overview_unpin`, and `exo_overview_arrange`.

- **Where:** Menu of a view or page, “Pin to home page”; on the home page via “Customize home page” and then “Pin box”; or Ctrl + K.
- **For agents:** `exo_overview_layout`, `exo_overview_pin`, `exo_overview_unpin`, `exo_overview_arrange`

<a id="startseite-chats-und-faelliges"></a>

### Home: recent AI chats and “Due soon”

**Under “Continue”, the workspace home shows your recent AI chats; clicking one reopens the chat in the context panel. Next to it, “Due soon” lists items from calendar views whose date falls within the next seven days or is still ongoing.**

A chat conducted on a page opens on that page; one without a page opens directly on the home page. “All chats” takes you to the full list at /chats.

“Due soon” looks into every calendar view in the workspace and takes the date column by which it orders its entries; filters from individual views do not apply here. If nothing is coming up, the section does not appear at all. You can hide and show it for yourself via “Hide”, under Settings, Appearance, or with Ctrl + K.

If your account does not have a device registered for push notifications yet, it explains underneath how to get reminders for events from a connected calendar. Agents read the same information via `exo_workspace_overview` and `exo_chat_list`, and disable the section with `exo_me_preferences_set` (overviewUpcoming).

- **Where:** Workspace home page. The toggle is located under Settings, Appearance, and in the command palette.

<!-- /features -->

## Descriptions, overviews and templates

<!-- features: seitenbeschreibung uebersichtsseiten vorlagen -->

<a id="seitenbeschreibung"></a>

### A description for every page

**A page can say what it is for, for example “This is where I collect recipes”. The text stands pale under the title and appears in the page tree when you hover over the name.**

Hover over the head of a page and click “Add description”. Clicking the text opens it for editing again. The command palette (Ctrl+K) has “Add description”, “Edit”, “Hide” and “Show”. Empty the field and the description is gone.

Search reads the description too, and so does “Suggest a fitting place”. An empty page with a matching description is therefore suggested before anything lies under it. A publicly shared page does not show its description.

An agent reads it with `exo_page_read` and `exo_page_tree` and sets it with `exo_page_description_set`, for a database too. A new inbox already comes with a description you can change.

- **Where:** Under the title of a page, in the page tree and in the command palette.
- **For agents:** `exo_page_description_set`

<a id="uebersichtsseiten"></a>

### Overview pages that write themselves

**A page can be designated as an overview: a text appears above it, generated from the summaries of its subpages and updated when changes occur. The page body remains untouched; the derived text sits alongside it.**

This is intended for pages that serve primarily as entry points to other pages: a topic area with thirty subpages that really needs an introductory paragraph explaining what lies below. That paragraph is exactly what the overview writes, and it rewrites it whenever something changes underneath.

It is built not from the full text of the subpages, but from a single summary per page. This keeps the call small and ensures that an edited subpage only requires its own summary to be regenerated. Two checksums also determine whether anything changed at all; if everything is the same, a call costs nothing.

The text sits above the page body, not inside it. What you wrote on the page yourself is never overwritten, and you can turn off the overview at any time. If no model is reachable, the page simply displays the list of its subpages instead of staying blank.

- **Where:** In the page menu under “Maintain as overview”.
- **Settings:** `overview.enabled`, `overview.modelSlug`, `overview.generateCovers`
- **For agents:** `exo_page_set_overview`, `exo_page_overview_read`, `exo_page_overview_refresh`

<a id="vorlagen"></a>

### Page templates

**A page you need repeatedly in the same form becomes a template. When creating a page, you select it, and the copy gets the content, icon, cover image, and a patterned title, for example with today’s date. The copy retains no link to the template.**

A template is not a separate kind of object, but an ordinary page with a marker on it. You write it just like any other page—with the editor, search, links, and permissions—and then designate it as a template. Typical use cases are meeting notes, weekly reviews, and project files with the same five headings every time.

When creating a page, you choose the template, and its content, icon, and cover image are copied. Images and files are given to the new page as their own copies: so they remain even if you delete the template. The title follows a pattern into which dates are inserted, for example “Weekly Review CW 38” or “Minutes 2026-09-19”, so you don’t have to type the same thing every time.

The copy is then completely on its own. There is no back-link, so modifying a template never alters anything you already created, and your changes in the copy never find their way back into the template. Database properties are only carried over if the template and the copy live in the same database, because a column elsewhere simply has no meaning.

The built-in AI does not modify a template itself, but presents you with a suggested change instead. Turning a page into a template, changing the title pattern, or removing the designation is done only by you, in the browser or using your own access via MCP. The AI can still create a new page from a template.

- **Where:** Manage templates in the workspace, use them when creating a page.
- **For agents:** `exo_template_create`, `exo_template_update`, `exo_template_delete`, `exo_template_list`, `exo_template_use`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
