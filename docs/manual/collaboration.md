# Working together

People and agents write on the same pages. This chapter is about seeing who
changed what, talking about a passage, taking something back, and handing work
over.

## First steps

1. Select words and click the speech bubble to comment on them. The person whose page it is hears about it.
2. Open the page history to see every earlier version, who made it, and to
   bring one back. The present version is saved first.
3. Hand over work with a work item: a goal, when it counts as done, and who
   does it, a person, an agent or the built-in AI.
4. Look at **Waiting for you**. Whatever needs an answer from you stands there,
   and only there.

## Who may do what

Members comment, write and create work items. A comment is edited only by who
wrote it. Bringing back an old version of a whole page takes an admin or owner.
Proposed changes and approvals are decided by a person, never by an agent.

## Seeing each other

<!-- features: echtzeit agenten-aenderungen-sehen kommentare -->

<a id="echtzeit"></a>

### Who is currently reading along, and where

**People who have the same page open appear in the top right, and their cursors are visible in the text. If the connection drops, you keep writing, and the changes merge when you reconnect.**

Small circles above the editor show everyone who has the same page open. In the text, you see their cursor in their color along with their name, as well as their selection when they highlight something. That way you know whether someone is currently working on the same paragraph before you get in each other’s way.

Typing happens simultaneously, with no locks and no conflict copies. If the connection drops, you continue writing in the browser; upon reconnecting, both versions are merged. A subtle notice tells you when the connection is lost, so you never have to guess.

Presence runs over a different connection than the text itself. That is why an outage on one side does not bring down the other: you can keep writing even if nobody’s circle is currently visible.

- **Where:** The circles in the top right above the editor.

<a id="agenten-aenderungen-sehen"></a>

### See what an agent just changed

**When an agent writes to a page you have open, the paragraphs it changed briefly light up, and a small badge names it: “Changed by Claude Code”. This way, no text shifts beneath you without you knowing why.**

Exactly the block that changed is highlighted: an updated list item, not the whole list. After a few seconds, the highlight fades away. None of this is saved, and nothing is locked: you can keep writing anywhere, even in the highlighted paragraph.

If you are currently writing in the paragraph the agent is modifying, the highlight becomes more prominent: “Changed at the same time by …”. Your text is not lost—both changes are merged—but the sentence might read differently from how you left it.

If a targeted change fails because the paragraph is now gone, that spot shows “Change by … not applied”. The agent provides its own name; the built-in AI is called “eXocortex AI”. If someone changes the page directly via the API, their name appears there instead.

- **Where:** In any open page, as soon as an agent writes to it.

<a id="kommentare"></a>

### Comments on a passage of text

**A comment is attached to the selected passage and moves with it as the text above grows. A conversation can be marked as resolved rather than being deleted.**

You highlight a passage of text, click the speech bubble icon in the selection bar, and start writing. The passage remains highlighted in color; clicking it opens the thread. Replies appear below it, turning a comment into a conversation rather than five separate notes. Web addresses in comments are clickable; an eXocortex page opens in the same tab, while everything else opens in a new one.

The anchor is attached to the text itself, not to a line number. If someone writes three paragraphs above it, the comment stays on its sentence. If the sentence is deleted, the comment is kept as unanchored rather than disappearing silently.

Resolved means resolved, not gone: a finished thread disappears from the text, but remains readable in the list in the right context panel (Ctrl+Period). Agents can write, read, and resolve comments, which is the standard way for an automation to leave its results without modifying the text.

- **Where:** Select text, then click the speech bubble icon; list in the right context panel.
- **For agents:** `exo_comment_create`, `exo_comment_list`, `exo_comment_update`, `exo_comment_resolve`, `exo_comment_delete`

<!-- /features -->

## Versions

<!-- features: seitenverlauf versionsvergleich verlauf agenten-journal -->

<a id="seitenverlauf"></a>

### Page history with preview

**A large window shows all previous versions of a page: when, by whom, whether a person, an agent, or the AI assistant. One click shows the version as the page looked back then, or what has changed since, and another restores it.**

On the right, versions are listed by day, newest first. Changes made close together appear as a single entry: a typing session, a series of writes by an agent. The arrow next to it expands the individual versions; none are lost. A series of writes represents the page before the series—the version you usually want to restore. While typing, eXocortex saves the page at most every ten minutes, and only as long as someone is actively writing.

On the left, you see the selected version as a read-only preview, exactly as the page looked at the time. The “Changes” toggle shows instead what has changed since then, block by block; from there, you can also restore individual blocks.

“Restore this version” asks for confirmation once and backs up the current version first. Afterwards, “Undo” appears at the bottom, and anyone who currently has the page open sees the change immediately. Agents have the same capabilities as tools: read the history, read a version as Markdown, compare, and restore.

- **Where:** In the menu at the top right of every page (“Page history”), with Ctrl + K “Open page history”, and in the “Activity” tab.
- **For agents:** `exo_page_history`, `exo_page_snapshot_read`

<a id="versionsvergleich"></a>

### Seeing what changed

**Two versions of a page can be placed side by side: what was added, what was removed, what was rewritten, word for word. You can bring back individual blocks without resetting the whole page.**

In the "Activity" tab, the list is grouped by day, and clicking a saved version opens the comparison. It compares against the current content of the page or against a second version. The result reads from top to bottom just like the page itself: unchanged blocks are collapsed, while changed ones show the old and new text with the individual words highlighted.

Comparison happens block by block, using the persistent identifier each block carries. That is why a moved paragraph says "moved" rather than "deleted and rewritten". The unit is the top-level block: if an item in a list changes, the list counts as changed, and the word-level diff shows which item it was.

You can restore individual blocks directly from the comparison. The old version decides: if the block was present there, it is written back into the page, if necessary in its old place among the neighbors that still exist; if it was not there, it is removed from the page. Everything else on the page stays as it is, including anything created after the snapshot. A new snapshot is taken beforehand, so restoring itself can also be undone.

- **Where:** The "Activity" tab in the right context panel: clicking a version compares it; the adjacent menu offers Compare and Restore.
- **For agents:** `exo_page_snapshot_diff`, `exo_page_restore_blocks`

<a id="verlauf"></a>

### Restoring versions

**A snapshot is created before every external write operation and at regular intervals while typing. The activity panel lists them with timestamp and author, and a single click restores one of them.**

Two things trigger a snapshot: any write operation that does not originate from the editor—meaning any access by an agent or an automation—and an editor writing session, which is backed up at intervals. The first case is the crucial one, because that is where something changes the page while you are not looking.

In the right context panel, you will find the "Activity" tab with the list: when, by whom, and why. One click restores that version, and because restoring is itself a change, a new snapshot is created in the process. So you can even roll back a rollback.

How long snapshots are kept is configurable, in three tiers: all of them for 30 days, then one per day for up to a year, then one per week after that. Saved versions are always kept. This keeps the database small without a page’s history disappearing all at once; cleanup thins out at most 200 snapshots per night.

- **Where:** The "Activity" tab in the right context panel.
- **Settings:** `activity.editSessionSnapshotsEnabled`, `activity.editSessionSnapshotIntervalMinutes`, `activity.snapshotRetentionFullDays`, `activity.snapshotRetentionDailyDays`, `activity.snapshotRetentionDryRun`
- **For agents:** `exo_page_activity`, `exo_page_snapshots`, `exo_page_restore_snapshot`

<a id="agenten-journal"></a>

### What an agent changed in a session

**Write operations by an agent are bundled into a session and recorded in the journal, each with the snapshot from before the change. This lets you review what a run touched and selectively roll back individual pages.**

When connecting, an agent registers a session ID and passes it along with every subsequent call. Everything written during this session is linked to it: “these eight pages were touched by Claude Code early today” is one question with one answer, instead of eight individual entries in eight page histories. You can search the list under Administration, Agents by client, session, or account, and filter it to sessions that actually wrote.

Each entry shows the page, timestamp, tool, and the snapshot from before the change. It does not show what was written: the journal references the previous version instead of copying content, so it does not become a second, unprotected repository for your texts.

You can revert an entire session there with "Revert": every page is restored to its snapshot from before the session, and the current state is backed up beforehand, so the step itself is reversible. Any page that someone else has edited since then remains untouched and is listed along with the reason, so an incomplete revert never looks like a full one. You roll back individual pages as usual via their snapshots. Agents can list sessions, but cannot revert them themselves.

- **Where:** Administration, Agents section.
- **Settings:** `agents.journalRetentionDays`
- **For agents:** `exo_agent_session_list`, `exo_agent_session_get`

<!-- /features -->

## Handing over work

<!-- features: auftraege wartet-auf-dich teilauftraege arbeitsstaende agentenprofile -->

<a id="auftraege"></a>

### Work items: Hand over work to humans, agents, and AI

**A work item records what needs to be done: objective, acceptance criteria, context pages, who is working on it, and the outcome. It persists even if an AI run fails, can wait for a person, and get a second attempt later.**

A work item can be worked on by a person, an agent account like Claude Code or Hermes, or the built-in AI. This works in all directions: you hand work to an agent, an agent hands a follow-up question back to you as a work item, or two agents pass work between each other.

The status is an intentional decision and not a mere reflection of the last run: created, in progress, blocked, awaiting feedback, ready for review, done, failed, or cancelled. Anyone who is blocked or waiting notes down what they are waiting for.

“Start AI run” hands the work item to the built-in AI in a separate conversation. The AI records its outcome on the work item, each run appears with its status and costs, and a budget prevents further runs from costing more than intended.

Every change is recorded in the history, along with the name of the person or agent who made it, and for an agent also its client application. Work items can be broken down into subtasks.

Agents work with `exo_work_item_list`, `exo_work_item_get`, `exo_work_item_create`, `exo_work_item_update`, `exo_work_item_note`, `exo_work_item_start_run`, and `exo_work_item_delete`.

- **Where:** Sidebar under “Work items”, or Ctrl + K and “Open work items” or “New work item”.
- **For agents:** `exo_work_item_list`, `exo_work_item_get`, `exo_work_item_create`, `exo_work_item_update`, `exo_work_item_note`, `exo_work_item_start_run`, `exo_work_item_delete`

<a id="wartet-auf-dich"></a>

### Waiting for you: everything that currently needs your input

**A workspace-wide list of everything that cannot proceed without you: decisions, shares, results to review, blocked tasks, failed AI runs, and questions from agents. You reply right there, and the work picks up with your answer at the exact spot where it stopped.**

Entries are created automatically: if a task switches to “ready for review”, “blocked”, or “waiting for input”, it appears here, and once it leaves that status, it disappears again. If the last AI run of an open task fails, eXocortex asks whether you want another try or want to give up.

Agents ask explicitly, for instance “MCP connection global or per workspace?” with the answers presented as buttons. If the built-in AI needs your decision in the middle of a task, it pauses instead of guessing: the task waits, the run finishes, and no one has to stay in the chat. When you answer, minutes or days later, it continues in the same chat with your answer and the recorded state of the work.

Nothing appears here just because it happened. Completed entries remain traceable under “Done”, showing who chose what and when. If a task is canceled or deleted, its open entries become obsolete.

As long as something is waiting, the header at the top right shows a hand icon with the count. Open entries for a task are also displayed at the top of its page.

Agents work with `exo_attention_list`, `exo_attention_get`, `exo_attention_request`, `exo_attention_resolve`, and `exo_attention_withdraw`.

For a share, it says precisely what is supposed to happen and which pages are affected. If one of those pages changes before you answer, your reply will no longer approve anything, and the agent asks again with the updated state. A question can also run in the background without pausing the task; the card will then let you know that work continues.

A workflow can also ask here whether it may proceed. The card names the workflow, and your answer resumes its run on the chosen branch. An approval, whether requested by a workflow or by an agent, is granted only by you yourself, in the browser or via an approval button in Telegram: no agent, no token, and not the built-in AI either, even if you write “yes” to it in chat or Telegram. Ordinary questions, on the other hand, it can answer on your behalf.

- **Where:** The hand icon at the top right of the header, the account menu under “Waiting for you”, or Ctrl + K and “Waiting for you”.
- **For agents:** `exo_attention_list`, `exo_attention_get`, `exo_attention_request`, `exo_attention_resolve`, `exo_attention_withdraw`

<a id="teilauftraege"></a>

### Subtasks: Divide work and delegate it to AI, agents, or humans

**A large task can be broken down into parts that are each their own task: with their own run, budget, profile, and result. What comes back is the result of each part in words, not the entire log, and a waiting AI continues working as soon as all parts are back.**

You can delegate a part to the built-in AI, to an agent account, or to a person. If the AI gets it, its run starts immediately if desired. Parts that only read or suggest changes run concurrently; parts that write directly run one after another.

A task’s budget applies to everything delegated under it. A part receives at most what is left over, and may never write more freely than the task itself. An AI can assign a part a role that permits less than its own, but never one that permits more.

A part is back as soon as it is up for review or completed. If the AI is waiting for its parts, its run ends; once all are back, it resumes in the same chat with their results. A task is only done when no parts remain open.

Agents work with `exo_work_item_delegate`, `exo_work_item_child_results`, and `exo_work_item_await_children`.

- **Where:** On a task’s page under “Subtasks” via “Delegate part”.
- **For agents:** `exo_work_item_delegate`, `exo_work_item_child_results`, `exo_work_item_await_children`

<a id="arbeitsstaende"></a>

### Work checkpoints: resume an interrupted task right where it left off

**A work item remembers how far the work has progressed: what is done, what is still missing, what assumptions and insights exist, and which pages have been created. If an AI run aborts because a provider fails to respond, the quota is exhausted, or the run waits for an answer, the next run picks up right there, even with a different model.**

The checkpoint is mainly recorded by the AI itself, after each major step and before it stops. eXocortex adds to it automatically if the work is waiting for an inquiry or a run ends without completion: in that case, the last status is saved along with the reason for the interruption.

“Start AI run” resumes from the latest checkpoint by default. The new run receives the checkpoint instead of the old chat history, plus all decisions made since then, and a note indicating which pages have changed in the meantime. In the same dialog, you can select a different model or start completely from scratch.

On the work item’s page, the current checkpoint is displayed with its plan, assumptions, insights, and pages; earlier checkpoints can be expanded. Each checkpoint also appears in the history.

A checkpoint is not a memory: it belongs to a task and is done when the task is done. Anything meant to last belongs in the agents’ memory.

Agents work with `exo_work_item_checkpoint` and `exo_work_item_checkpoints`; `exo_work_item_start_run` accepts fromCheckpoint and modelSlug.

- **Where:** On the page of a work item under “Checkpoint”, and in the “Start AI run” dialog.
- **For agents:** `exo_work_item_checkpoint`, `exo_work_item_checkpoints`

<a id="agentenprofile"></a>

### Agent profiles: Roles for the AI on tasks

**An agent profile determines what role the built-in AI works in on a task: what it is told, which model it prefers, which tools it can use, whether it writes, suggests, or only reads, and how much a run and a task are allowed to cost.**

A profile only restricts. Each limit is compared with the workspace setting and the task setting; the stricter one applies. The AI continues to act with your permissions, never with more.

A task specifies its profile, subtasks inherit the profile of their parent task, and a task without its own uses the workspace’s default profile. Only a human or a write token can choose the profile, never the AI itself.

Profile, model, and provider are three separate things: the profile is the role, the model is a preference that gets skipped if it is no longer enabled, and the provider comes from provider routing, which a profile can only refine.

With “A human completes”, a run cannot mark its task as done, but can only submit it for approval. “Keep runs in this workspace” ensures that the run cannot reach any other workspace.

Each run remembers which version of the profile it worked with, and every change to the profile is recorded with the person and fields in its history. Workspace admins can create and edit them; agents read profiles using `exo_agent_profile_list` and `exo_agent_profile_get`.

An automation can hand off work: the “Create task” action turns the modified page into a task with the rule’s target and the selected profile; if desired, the AI starts right away.

- **Where:** Under Tasks via “Manage profiles”, on the task under “AI settings”, or Ctrl + K and “Open agent profiles”.
- **For agents:** `exo_agent_profile_list`, `exo_agent_profile_get`, `exo_agent_profile_create`, `exo_agent_profile_update`, `exo_agent_profile_duplicate`, `exo_agent_profile_delete`

<!-- /features -->

## Letting an agent change pages

<!-- features: aenderungsvorschlaege selbststaendig-schreiben -->

<a id="aenderungsvorschlaege"></a>

### Change proposals: agents propose, you decide

**Instead of editing pages directly, an agent or the built-in AI can propose changes. You see every change as a diff against the page, apply them one by one or all at once, and reject the rest with a reason.**

A proposal gathers changes to one or more pages: a block, a section, a passage of text, the entire page, or a new page. None of it appears on a page until you accept it.

Changes are applied against the state they were proposed on. If a page has changed since then, the change is no longer written, but marked as outdated so nothing ever lands on an unreviewed state. A snapshot is created before every acceptance.

The AI’s writing mode (settings, or per task under “AI settings”) determines whether it writes directly, only suggests, or only reads. For external agents, there is the token scope “Read and suggest”. Both are enforced on the server, not just as a request to the model.

If a proposal belongs to a task, submitting it moves the task into review and shows it under “Waiting for you”. Once all changes are decided, the AI continues working based on your decision.

Agents work with `exo_changeset_propose`, `exo_changeset_submit`, `exo_changeset_get`, and `exo_changeset_list`. Only you yourself, signed in via the browser, can accept and reject: no agent, no token, and not the built-in AI.

You can decide directly on the approval card, in chat, under “Waiting on you”, and on the task: “Accept” accepts everything, “Reject” rejects everything, and “View” expands the changes along with their diff right in the card. If you uncheck items there, the buttons apply only to your selection, and the card then shows the status, such as “2 of 3 accepted”. A note is sent to the agent along with your decision. An approval without a decision no longer lingers: it is done as soon as all changes have been decided on.

If a page has changed since the suggestion was made, the card tells you before you click. You can then return the suggestion as outdated, and the agent suggests changes anew based on the current state if it is waiting for that.

If the AI suggests something in the chat, the chat waits for your decision. As soon as all changes have been decided on, it appears as your next message, with a small line above it showing what was accepted and what was rejected, and the AI continues with that. If you instead keep writing at the bottom of the chat, the suggestion remains open and can still be decided, but does not start another run.

- **Where:** On the approval card in chat, under “Waiting on you” and on the task, in the sidebar under “Suggestions”, or Ctrl + K and “Open suggested changes”.
- **Settings:** `ai.writeMode`
- **For agents:** `exo_changeset_propose`, `exo_changeset_submit`, `exo_changeset_remove_change`, `exo_changeset_discard`, `exo_changeset_get`, `exo_changeset_list`

<a id="selbststaendig-schreiben"></a>

### Autonomous writing: the AI can update specific pages on its own after web research

**On a task, you approve pages or entire sections with subpages whose text the built-in AI may modify on its own, even after reading websites or third-party documents. Within a section, it may also create new subpages. This allows a task like “research the latest models and update my page on this” to finish without asking back. Everything else the AI only proposes, and no external text can expand the approval.**

Without approval, Strict applies: as soon as a run has read external content, it no longer writes anything on its own and submits changes only as suggestions. With approval, it may change the text on the approved pages, with a snapshot before each change so that every modification can be undone.

Renaming, moving, deleting, sharing/approvals, settings, keys, automations, messages to others, and anything going outward remain blocked or are presented as suggestions. The server verifies this on every write operation, not the model.

Only a human in the browser can grant approval, and only for pages they are allowed to edit themselves. Agents and tokens can read the approval, but cannot change it. An empty list switches back to Strict, and an active run notices this on its next write attempt.

In the Run Inspector, “Authority” shows which pages a run was permitted to write to; the timeline shows when it read external content and which write attempts were accepted or rejected. Agents read the approval with `exo_work_item_get` and inspect the run with `exo_ai_run_inspect`.

If you share a section with subpages, the AI may edit the text of any page underneath it and create new regular pages beneath it, at most ten per run. Whether a page belongs to the section is checked in the page tree on every write: if you move a page out, it is no longer part of it starting with the next write attempt. The AI is not allowed to move, rename, or delete pages, even within the section. It will also not autonomously edit pages in a shared section that affect future AI runs: AI rules, templates, and rule pages of an agent profile. There, it will present you with a suggestion.

If the run previously read a webpage, a file, or another untrusted source, a second check inspects the change before each write in the approval: a separate, small model call without tools that only asks whether the change fulfills the task and does not follow untrusted instructions. It only writes if there is a clear yes. In case of doubt, an error, or no answer, the change becomes a suggestion that you accept or reject using the approval card, and the run continues. The setting “Second check during autonomous writing” controls this: have it checked (default), always suggest, or write without a check; a workspace can only make it stricter. In the Run Inspector, you can see what the check decided for each change.

- **Where:** On a work item page under “AI settings” at “Autonomous writing”.
- **Settings:** `ai.untrustedContentPolicy`, `ai.writeMode`, `ai.autonomyReview`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
