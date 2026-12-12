# ADR-121: a granted subtree is read from the tree at every write

- Status: accepted
- Date: 2026-12-12
- Extends: ADR-118 (scoped autonomy), ADR-044 (a `SUBTREE` share is resolved
  against the hierarchy), ADR-094 (a run is taken back block by block)
- Issue: #397

## Context

ADR-118 lets a person grant a work item up to twenty pages that its runs may
write by themselves after reading foreign text. A research job often needs
more than the pages that exist: "collect what the vendors say about X, one
page per vendor, under my page about X". With single pages the run had to
propose every new page, and a person had to apply it before the run could
write into it.

## Decision

**A grant may name subtrees beside pages.** `WorkItem.autonomousSubtreeIds`
(at most `MAX_AUTONOMOUS_SUBTREES` = 5) is written by the same request as the
pages (`PUT /api/work-items/:id/autonomy` with `pageIds` and `subtreeIds`), by
the same person at the browser, under the same checks: an ordinary page of the
item's workspace the granting person may edit. The request is the whole grant;
leaving `subtreeIds` out withdraws them. A run snapshots the subtrees it
starts with on `AiRun.autonomousSubtreeIds`, exactly as it does the pages.

**Under a root, a run may change text and create ordinary pages, nothing
else.** The four content writes of ADR-118 are allowed on the root and on
every page under it. `exo_page_create` (`AUTONOMOUS_CREATE_TOOLS`) is allowed
with a `parentId` in the subtree, through its two routes
(`POST /api/workspaces/:id/documents` for an ordinary page,
`POST /api/workspaces/:id/import/markdown`), which `autonomousCreateParent`
recognises from the path and the body: anything but an ordinary page, or a
page at the top of the workspace, is not a creation the grant covers. Moving
a page into or out of the subtree, renaming, archiving and deleting stay
proposals, as does creating a database, a project, a page from a template or
a page extracted from another.

**The tree is asked at every call, never a stored list.** Whether a page lies
under a granted root is `loadAncestorChain` at the moment of the write, in the
tool loop and again in `TokenScopeGuard`, the way a `SUBTREE` share is
resolved (ADR-044). A page moved out of the subtree is outside it from the
next call on; a page a person moves in is inside. The page's own permission
check still runs, because the write goes through the ordinary route.

**New pages are counted per run, by the API.** `AiRun.autonomousPagesCreated`
is reserved by one conditional update before the guard lets a creation
through (`MAX_AUTONOMOUS_NEW_PAGES_PER_RUN` = 10), so two calls in parallel
cannot both take the last one; a creation that fails afterwards still spent
it. The loop keeps its own count to refuse early with `new_page_limit`; the
API refuses with `autonomy_new_page_limit`. The pages a run created are in its
agent journal and go to the trash when the run is taken back (ADR-094).

**A single page is not a subtree.** A page granted on its own still allows
its text only: no page is created beside or under it. Granting a branch is a
different decision, and it has its own list.

## Consequences

- The work item's detail answers `autonomy.subtrees` and
  `autonomy.newPagesPerRun`; `exo_work_item_get` names both. The run inspector
  shows the subtrees a run held and how many pages it created.
- The guard asks the hierarchy once for a scoped write under a subtree: a
  recursive query bounded at 64 levels, only for proposing runs and only on
  the content and creation routes.
- A subtree grows by the run's own pages, so its reach after a run is larger
  than before it. That is the point, and why the list is short and each new
  page is in the journal.
