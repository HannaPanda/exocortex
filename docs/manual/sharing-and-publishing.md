# Sharing and publishing

A page can go out in three ways: to somebody with an account, to anybody with a
link, or as a PDF.

## First steps

1. Open the page's menu at the top right and choose **Share…**.
2. Decide for whom: a person with an account, who may read or also write, or a
   link that anybody can read.
3. Decide how far: this page alone, or everything below it too.
4. Set an end date where you know one.
5. Withdraw it in the same place. It works at once, in open tabs too.

**Take care with whole branches.** Whoever may see a branch also sees the page
you move into it tomorrow. The move warns you first.

## Who may do what

Sharing takes an admin or owner. Making a PDF or building a LaTeX project takes a
member. PDF templates are kept by admins.

## Sharing

<!-- features: seiten-teilen unterseiten-einer-freigabe freigaben-uebersicht von-mir-geteilt mit-mir-geteilt-in-der-seitenleiste -->

<a id="seiten-teilen"></a>

### Share a page externally

**A page can be shared individually: as a link that anyone who has it can open, or with a specific account for reading or editing. Optionally just the page or everything below it, optionally time-limited, revocable at any time. The “Share” dialog shows which shares a page has.**

In the page menu, you find “Share…”. There you first decide on the scope: just this page, or including everything nested beneath it. Then you have two paths. “To an account” gives the page to someone who already has an account here to view or edit; the person does not need to become a member of any workspace and sees nothing else from it. “Create link” produces an address where the page can be read without logging in. The address is then listed with a copy button in the dialog and under “Shares” in the account menu for as long as the link is valid. Anyone who is an admin in the workspace can view it; everyone else sees only its first characters. For links created before 2026-09-24, the address is not stored: there, the row offers to generate a new link with the same scope.

A link is always read-only. Writing via an address that someone can pass around does not exist here—not as a setting, but not at all. A share to an account can write, because behind it stands a signed-in person who appears in the page history like anyone else.

Revocation takes effect immediately, even for someone who has the page open right now: the connection is re-checked and dropped. It will not take back what has already been read, which is why eXocortex asks once more when creating a link. A share “with everything below” is tied to the structure, not a list: a page you move within the shared area stays shared, and one you move out is no longer shared.

The reverse case is the dangerous one, which is why eXocortex announces it: moving a page into an already shared area shares it along. When filing it, a warning appears before the move takes place, and a page that is shared from higher up bears the “Shared” badge at the top, even if nothing was configured on the page itself.

Whoever receives a page learns about it by email: when it is shared, when what is permitted, how far it extends, or how long it is valid changes later on, and when you revoke the share. The email states who shared it, which page it is about, and what is allowed with it, along with a link directly there. The revocation email only mentions the title and leads to the list of what remains shared, since the page itself is now closed. No email is sent for a link (it belongs to no one) or when moving a page into a shared area, otherwise tidying up would result in a hundred emails.

Can edit means: the person can change everything on the page, even with “This page only”. They can upload, insert, or drag in images and files, remove the page’s attachments regardless of who uploaded them, and set, change, or have AI generate the cover image (paid for by their own workspace). Actions that extend beyond the page require “This page and everything below”: creating subpages, importing underneath it, and uploading files into a database row’s file column, because each row is its own page. They cannot access files on other pages through the share.

- **Where:** Page menu top right, “Share…”
- **For agents:** `exo_share_create`, `exo_share_list`, `exo_share_update`, `exo_share_revoke`, `exo_share_inherited`

<a id="unterseiten-einer-freigabe"></a>

### Expand subpages of a share

**If someone shared a page with all its subpages with you, you can expand it in the sidebar like a page tree and reach any subpage in two clicks. Links and mentions pointing to these subpages stay within the shared view.**

Under “Shared with me”, a share with subpages displays an arrow. Clicking it reveals the pages underneath, and clicking one of them opens it under /geteilt. When you open a shared page, the sidebar automatically expands the path leading there. A share for just a single page has no arrow, because there is nothing beneath it for you.

The tree always starts at the shared page. Whatever lies above it or next to it is not part of the share and appears nowhere, not even as a title. A page link, a mention, or a heading link to a page within the share takes you further within the shared view; a link to a page outside it merely shows that it is not accessible to you.

Whether a page belongs to the share is checked against the page hierarchy on every request. If someone moves a subpage out of the shared branch, it immediately becomes inaccessible to you. If someone revokes the share, it and its tree disappear from your sidebar, even while open. Via MCP, `exo_page_tree` reads the same branch using the workspace ID and the shared page as parentId.

- **Where:** The sidebar, “Shared with me” section: the arrow next to a share with subpages. On a shared page, the entire sidebar.

<a id="freigaben-uebersicht"></a>

### What is shared, and what has been given to me

**Two lists: all shares of a workspace in one place, for tidying up, and the pages that others have shared with you. The latter appear in no navigation, because you are not a member of that workspace.**

In workspace settings, “Open shares” leads to the list of what has been granted outward from here: which page, to whom or as a link, read-only or writing, how far, until when. Revoked shares remain listed instead of disappearing, because “that was open until March” is part of the answer. Without this list, “what of ours is actually public” is a question nobody can answer after a year.

In the account menu at the top right, “Shares”, on the “Shared with me” tab, shows the opposite direction: pages someone has given you across workspaces. They do not appear in any page tree because you are not a member there; therefore, the same pages are also listed in the sidebar under “Shared with me”. Such a page opens without the navigation of the external workspace: you see the page and, if the section was included, what sits beneath it, but nothing else.

What you reach via a share, you cannot pass on. A shared page has no “Share” button: who may pass it on is a question for the workspace it comes from.

- **Where:** Account menu at the top right, “Shares”, “Shared with me” tab; in settings on the left under Workspace, On dedicated page, “Shares”.
- **For agents:** `exo_shared_with_me`, `exo_share_workspace_list`

<a id="von-mir-geteilt"></a>

### Everything I have shared, in one place

**A list of all shares you granted yourself, across all workspaces. If you know you shared something, but no longer which page it was, you will find it here and can revoke it with a click and a confirmation.**

In the account menu at top right, “Shares” leads to a page with two tabs. “Shared by me” is the first: each row lists the page, the workspace it belongs to, who it went to or whether it is a public link, whether viewing or editing is allowed, how far it reaches, and until when. Once there are six or more shares, a filter field for page title, workspace, and address appears above.

Initially, only shares currently active are shown. Revoked and expired ones are brought up by the “Show ended” toggle, because “that was open until March” is part of the answer. “Revoke” asks for confirmation first and explains the effect: a public link is gone forever, while a share to an account can be granted again in the page’s share dialog.

The list shows only what you shared yourself, and only from workspaces where you are still a member. What others shared in a workspace is found in its overview under “Open shares”. Only admins in the respective workspace can revoke; if you no longer hold that role there, the row remains and explains that, instead of showing a button that would fail.

- **Where:** Account menu at top right, “Shares”, “Shared by me” tab.
- **For agents:** `exo_share_mine`

<a id="mit-mir-geteilt-in-der-seitenleiste"></a>

### Pages shared with me in the sidebar

**Pages that others have shared with you appear in the sidebar under “Shared with me”, along with the name of the person who shared them and the workspace they come from. This helps you find them without having to open the account menu first.**

In each of your workspaces, below the page tree, after search and the knowledge map, you will find the “Shared with me” section. Each entry displays the shared page and, below it, who shared it and from which workspace. Clicking it opens the page under /geteilt. If nothing has been shared with you, the section is omitted entirely so it does not sit empty in every sidebar.

On a shared page itself, you are not inside any of your workspaces, so the sidebar there shows the list of pages shared with you instead of a page tree, followed by your own workspaces. From there, you can switch to the next share or back to your own workspace with a single click. In the command palette (Ctrl+K), “Open shared with me” leads to the same pages.

What is shown is the page that was shared, and for a share with subpages, the pages beneath it—never the pages above it and never their titles. If someone revokes a share, the entry disappears immediately from your sidebar, even if it is currently open. Pages in the other workspace’s trash do not appear in the sidebar, only in the full list under “Shares”.

- **Where:** The sidebar, “Shared with me” section below the page tree; on a shared page, the entire sidebar. In the command palette, “Open shared with me”.

<!-- /features -->

## PDF

<!-- features: pdf-veroeffentlichen render-vorlagen -->

<a id="pdf-veroeffentlichen"></a>

### Having a page typeset as a PDF

**A page passes through Pandoc and xelatex and returns as a typeset PDF attached to the page as an ordinary attachment. If the page changes, the PDF indicates that it is outdated; if nothing changes, invoking it again costs nothing.**

Trigger publication via the page menu, typesetting runs in the background on the server, and you get a PDF that looks like a book rather than a screen printout: proper paragraph breaks, hyphenation, headers, table of contents, and formulas typeset directly rather than rendered as images. Toggles appear expanded in the PDF, columns are stacked vertically, and images retain their size and border. An embedded database, file, or web page is referenced as a single line displaying its name.

The finished PDF is attached to the page as an ordinary attachment. That means: downloadable, deletable, visible in the history, searchable just like any other file. An agent can read it too, which is how it checks whether its output truly looks the way it should.

A checksum is computed from the content, serving two purposes at once: cache and outdated indicator. If you change nothing, calling it a second time costs nothing and returns the same file. If you change the page, the PDF shows that it no longer matches the text. A run can be tracked, cancelled, and examined via its log in case of errors.

If you have a program such as Claude Code build a PDF, it tells you there by itself as soon as the file is ready. The program has to support MCP tasks for this; otherwise it asks for the status as before.

- **Where:** In the page menu under “Publish as PDF”.
- **Settings:** `render.enabled`, `render.image`, `render.timeoutSeconds`
- **For agents:** `exo_render_start`, `exo_render_status`, `exo_render_artifact`, `exo_render_jobs`, `exo_render_log`, `exo_render_cancel`, `exo_render_delete`

<a id="render-vorlagen"></a>

### Custom layouts for the PDF

**What the PDF looks like is defined in a template that can be created and edited: font, margins, headers, title page. This allows a letter to look different from a report, without anything on the page itself being different.**

A template provides the typesetting instructions for the PDF: font family and size, page margins, headers and footers, title page, numbering, hyphenation language. When publishing, you choose which one to use; nothing changes on the page itself.

You create as many as you have kinds of documents. A letter with an address field, a report with a cover sheet and table of contents, a flyer with nothing at all: the same page, three results. Templates can be edited and deleted, and agents can manage them using tools.

The fonts must be available in the typesetting container. That is why this deployment uses a custom image with the desired fonts; otherwise xelatex falls back to a substitute font, and the result looks different from what the template specifies.

- **Where:** Administration, Settings, Publishing section.
- **For agents:** `exo_render_template_create`, `exo_render_template_read`, `exo_render_template_update`, `exo_render_template_delete`, `exo_render_template_list`

<!-- /features -->

## LaTeX projects

<!-- features: projekte projekt-bauen synctex projekt-archive -->

<a id="projekte"></a>

### LaTeX projects with a real file tree

**A project is a page whose content is not body text, but a file tree: .tex, .bib, images, subfolders. It is edited in the browser, collaboratively and in real time just like a normal page.**

For a thesis, a book, or an article with a bibliography, a single page is not enough: you need multiple .tex files, a .bib, figures, and subfolders. A project is exactly that, and it still sits in the tree like any other page, with the same permissions and the same search.

The file tree is on the left, the source code with syntax highlighting on the right, and next to it the compiled PDF. Editing happens collaboratively and in real time, just like on a normal page, because the same mechanism powers it underneath. You can create, rename, move, and delete files, and upload images or other assets alongside them.

Agents can edit the same tree, including targeted changes to specific spots in a file. An external change takes the same path as typing in the browser, so it appears immediately in the open editor and not just in the database.

- **Where:** Create a new page and choose create as project.
- **For agents:** `exo_project_create`, `exo_project_read`, `exo_project_update`, `exo_project_list`, `exo_project_list_files`, `exo_project_read_file`, `exo_project_write_file`, `exo_project_patch_file`, `exo_project_move_file`, `exo_project_delete_file`, `exo_project_add_asset`

<a id="projekt-bauen"></a>

### Build with latexmk, including error list

**Building runs with latexmk in a container on the server, without needing anything installed locally. Errors and warnings come back as a list instead of a desert of logs, and a build can be cancelled.**

Clicking “Build” sends the project to latexmk in a container on the server. Nothing needs to be installed on your machine, not even the two gigabytes of TeX Live, and it works just the same on someone else’s machine.

What comes back is the PDF and a list of errors and warnings with file and line, all clickable. That is the practical difference from a terminal: instead of searching two thousand lines of log output for the one missing brace, you click the error and land right at the spot.

The full log is still available in case the list is not enough. A build can be cancelled, older builds remain accessible along with their results, and all of this is also available as a tool, allowing an agent to build, read the error, fix it, and build again.

- **Where:** The “Build” button in the project view.
- **For agents:** `exo_project_build`, `exo_project_build_status`, `exo_project_builds`, `exo_project_build_log`, `exo_project_build_artifacts`, `exo_project_build_diagnostics`, `exo_project_build_cancel`, `exo_project_build_delete`

<a id="synctex"></a>

### Jump from source code into the PDF and back

**A click in the source code jumps to the matching spot in the PDF, a click in the PDF back into the source code. In a long document, that is the difference between searching and finding.**

Double-clicking in the source code scrolls the PDF to the spot corresponding to that line and highlights it briefly. Double-clicking in the PDF opens the associated file at the right line, even if the paragraph comes from an included file you did not even remember existed.

The mapping comes from the map recorded during the typesetting run. Both directions are also available as tools, so an agent can ask where a source code line ends up in the PDF or which line lies behind a spot in the PDF.

The PDF is displayed in the built-in viewer based on pdf.js. Embedding a third-party viewer is forbidden by the security policy of this deployment, and for good reason: this way the PDF stays in the same page and not in a foreign frame.

- **Where:** Double-click in the editor or in the PDF of the project view.
- **For agents:** `exo_project_build_position_of`, `exo_project_build_source_at`

<a id="projekt-archive"></a>

### Importing and exporting a project as a ZIP

**An entire project goes out as a ZIP and comes back in as a ZIP, for moving or as a handoff to someone without access. Existing files are only overwritten if you explicitly request it.**

Exporting packs the entire file tree into a ZIP, with folders and attachments. That is the way out: sending it to a publisher’s editorial team, moving to another system, or simply taking a copy in hand that works without eXocortex.

Importing goes back in the same direction and accepts a ZIP from elsewhere, such as a university template. The files are brought in all at once, not individually, so an abort does not leave half a project behind.

Existing files are left untouched unless you explicitly request overwriting. The bytes travel as a normal attachment, so there is no second transfer channel alongside the one that is already there for files anyway.

- **Where:** The menu of the project view.
- **For agents:** `exo_project_export`, `exo_project_import`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
