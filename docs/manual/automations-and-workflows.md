# Automations and workflows

An automation is one rule: when this happens, do that. A workflow is a drawing of
several steps with branches, agents and approvals. Both work while nobody is
there.

## First steps: a weekly page by mail

1. Press `Ctrl + K`, type "automations" and open them.
2. Create a rule with the trigger _by the clock_, a page, a day and a time.
3. Choose the action that mails the page to you, and switch the rule on.
4. Look at the runs below the rule. Each says what it did, or why it did not.

## Who may do what

Automations are created and switched on by the workspace's owner, because they
act and may cost money without anybody watching. Admins draft and publish
workflows, the owner switches them on. Both functions are off until switched on
(`automations.enabled`, `workflows.enabled`).

An automation never fires on what it did itself, and a chain ends after three
steps.

## Automations

<!-- features: automationen zeitplaene automation-ki automation-mail automation-webhook automation-fehlermeldung -->

<a id="automationen"></a>

### Rules that react to changes

**A rule fires when a page is created, edited, moved, moved to trash, or deleted, or when a database row changes—optionally across the entire workspace, under a specific page, or in a database. A rule never triggers itself, and a chain stops after three links.**

A rule consists of a trigger, a scope, and an action. Triggers are: page created, page updated, page content updated, page moved, page moved to trash, page deleted, database row updated. The scope is the entire workspace, everything under a specific page, or a specific database.

Triggers fire from the application’s change log, not from an incidental side call. That is why a rule fires even when the change came from an agent, an import, or another automation, and it is not lost if something restarts in the meantime.

Two safeguards are built in: a rule never triggers itself through its own action, and a chain of rules triggering one another ends after three links. A rule that fails too many times in a row is disabled. The list of runs shows the trigger, outcome, and errors for every run, and you can trigger a rule manually to test it out.

- **Where:** Automations in the workspace.
- **Settings:** `automations.enabled`, `automations.maxConsecutiveFailures`
- **For agents:** `exo_automation_create`, `exo_automation_update`, `exo_automation_delete`, `exo_automation_list`, `exo_automation_runs`, `exo_automation_trigger`

<a id="zeitplaene"></a>

### Automations by the clock

**A rule can listen to the clock instead of a change: once, daily, weekly, monthly, or based on a cron expression. If the installation was paused, it catches up once instead of running for every missed appointment.**

As a trigger, choose "Schedule" and then the type: once at a specific time, daily, weekly on specific days, monthly, or flexibly via a cron expression. That way, the same machinery becomes a weekly review on Friday evening or a daily summary of your inbox.

Because the clock does not specify a page, a scheduled rule must indicate which page it works on. The schedule is also exclusive: a rule listens either to changes or to the clock, not both, otherwise it would no longer be clear what it actually reacted to.

If the installation was paused for a while, it catches up once and not for every missed appointment. After a weekend without power, you receive one daily summary, not three. Each run records whether it came from the clock, a change, or manually.

- **Where:** When creating an automation as the "Schedule" trigger.

<a id="automation-ki"></a>

### An automation that lets AI write

**As an action, a rule can set a model on the changed page, for example for a summary or a check. The result is stored as a comment or subpage and never overwrites existing content.**

You give the rule an instruction, and with every trigger it runs on the affected page. Typical uses are: attaching a summary to a long page, checking a new row in a task tracker for completeness, or extracting action items from meeting notes.

The result lands as a comment or subpage, never in the page text itself. That is the key boundary here: an automation allowed to overwrite your text is an automation that will eventually overwrite your text while you are not looking.

The same rules apply to the run as in chat, including budget, time limit, and the block on external text. What a run cost is listed in the usage overview, and how long runs are kept is configurable.

- **Where:** When creating an automation as the "AI run" action.
- **Settings:** `automations.runRetentionDays`

<a id="automation-mail"></a>

### An automation that sends you a page

**As an action, a rule can send you a page by email, for example your inbox every morning at seven or your weekly review on Sunday evening. It sends it to you and to no one else: a recipient address cannot be entered.**

Combined with the "Schedule" trigger, this turns into a daily overview, a weekly review, or a one-time "send this to me on Friday". It requires no additional setup: the clock and the delivery mechanism are already there.

The email goes to the verified address of the account that owns the rule. This is intentional and not a stripped-down version: an automation allowed to write to arbitrary addresses is a way to exfiltrate content from your workspace, and agents are allowed to write rules.

The body contains the page itself, truncated for long pages and with a link below. The subject is customizable, otherwise the email uses the rule’s name. The run log shows that the email was queued, and for an account without a verified address, it states the reason there.

- **Where:** When creating an automation as the "Email to yourself" action.

<a id="automation-webhook"></a>

### An automation that knocks elsewhere

**As an action, a rule can call a webhook and trigger another service. The destination host must be allowlisted beforehand, otherwise the call is rejected.**

The action sends a message to an address of your choice, containing the event and the affected page. This lets you connect eXocortex to anything that has an address: a notification via Telegram, an entry in another system, or a script on another machine.

The destination host must be on an allowlist, which starts out empty. Without an entry, every call is rejected, and deliberately so: an automation allowed to phone out anywhere is the shortest path to exfiltrating content from a workspace.

A call has a timeout, and its outcome is recorded in the rule’s run list. If the target service fails permanently, the rule shuts down after several failures instead of retrying every few seconds.

- **Where:** When creating an automation as the "Webhook" action.
- **Settings:** `automations.webhookAllowedHosts`, `automations.webhookTimeoutSeconds`

<a id="automation-fehlermeldung"></a>

### Mail when an automation stops running

**If one of your automations shuts down after repeated errors, you receive exactly one email. If a scheduled run fails, eXocortex notifies you on the first failure, not on every subsequent one.**

A disabled rule does nothing more until someone turns it back on, and it tells no one either. That is why, the moment it shuts down, an email is sent to the person who owns it: with the rule’s name, when it happened, a sentence explaining the reason, and a link to automations where the history is kept and where you can turn it back on.

A scheduled run usually runs when no one is watching. If it fails, an email arrives on the first failure in a series and tells you how many more failures the rule will tolerate. Failures in between appear only in the history; the next email is the one about it being disabled. Runs triggered by a change or manually by you do not notify you by email.

The email never contains the error message itself, only which step failed. The message may contain text from a third-party server or a model, and that belongs in the history, behind your login. Background errors you cannot fix, such as a hanging queue, are not sent by email either: those go to monitoring.

This is turned on by default. You can turn it off under Settings → Notifications, the "Failed automations" entry.

- **Where:** Settings, Notifications, by email.
- **Settings:** `automations.maxConsecutiveFailures`, `notifications.digestTimeZone`

<!-- /features -->

## Workflows

<!-- features: agenten-workflows workflow-editor workflow-laeufe workflow-agentenschritte workflow-freigaben workflows-von-agenten-entwerfen -->

<a id="agenten-workflows"></a>

### Store agent workflows as versioned graphs

**A workflow uses a graph to describe how agent work connects: what triggers it, which tasks the built-in AI receives, when to branch, work in parallel, merge, or ask a human. Drafts can be validated and published as an immutable version.**

A graph consists of nodes and edges. Triggers are “manual”, a schedule (once, daily, weekly, monthly, or as a cron expression), or a change to pages. An agent step specifies a goal, context pages, agent profile, write mode, budget, and the fields its result must provide. A condition branches based on one of these fields, the response to an approval, or an initial value, without asking a model; “Parallel” opens multiple branches, “Join” waits for all branches or the first one; an approval asks a human; an end completes the run.

Validation reports every issue alongside the node or edge involved: an edge leading nowhere, an exit the node does not have, a cycle, a merge whose branches are mutually exclusive, a condition on a field that no one provides, or a profile and page that do not belong to this workspace. A draft may be saved in an incomplete state, but only a complete one can be published.

Publishing freezes the draft as the next version. A run always reads the version it started with, even if the draft is modified or republished afterwards; the database does not allow modifying a version at all. Runs and every attempt of each node are saved state, from which what can run next can be determined after every restart.

Workspace admins write drafts, including via an agent (see “Having agents draft workflows”); only the owner may enable them, and a version is only created by publishing in the browser, never via a tool. Agents read workflows, versions, and runs using the `exo_workflow` tools and validate graphs. How a run executes is described in “Running workflows”; what an agent step does, in “Agent steps in workflows”; how approvals, merging, and ending work, in “Approvals and branching in workflows”; workflows are built and tracked in the editor (see “Building workflows in the editor and tracking runs”).

- **Where:** In the workspace under “Workflows” (also via Ctrl + K and from “Jobs”), via the `exo_workflow` tools, and through the API at /api/workflows.
- **For agents:** `exo_workflow_list`, `exo_workflow_get`, `exo_workflow_validate`, `exo_workflow_delete`, `exo_workflow_versions`, `exo_workflow_version_get`, `exo_workflow_runs`, `exo_workflow_run_get`

<a id="workflow-editor"></a>

### Build workflows in the editor and track runs

**A workflow is created in the browser as a graph: add nodes from the palette, connect them, and configure them on the right, without JSON. Validation shows every issue on the affected node, a test run only suggests by default, and a run can be tracked step by step on its graph.**

The palette organizes nodes by triggers, work, and control. Clicking appends the new node after the selected one and connects it, while dragging places it on an empty spot. Where an output leads can also be chosen on the right for each output, so everything works via keyboard too: reach nodes with Tab, select with Enter, move with the arrow keys, delete with Delete; Ctrl + S saves.

High-impact settings are visible directly on the node: an agent shows the write mode that actually applies, and right next to it the profile and budget as constrained together by profile, workspace, and run, not just how the node names them. The workflow’s limits appear alongside the values specified by the workspace.

Saving stores the draft, publishing creates an immutable version, and enabling happens in a separate step that previews what will then run automatically. If someone else has saved in the meantime, the editor lets you know instead of overwriting anything. A test run takes the published version on the real runtime, starting from any trigger, and its agents only suggest by default; if you want them to write directly, you must choose so explicitly and will see a warning.

The run view shows its version along with the path taken: what is finished, what is waiting, what failed or was retried, each with an icon and word, not just color. For each node, you find its attempts with duration, error, the job and AI run behind it, and the structured result, plus costs compared to the budget and the run history. Whatever a run is still doing updates every few seconds.

- **Where:** In the workspace under “Workflows”, via Ctrl + K (“Open workflows”, “New workflow”), and via the link on the “Jobs” page.

<a id="workflow-laeufe"></a>

### Run workflows, even across restarts

**A published workflow runs manually, on a schedule, or when a page changes. Every step is saved before the next one begins, so a run survives a restart or a crashed worker, and no step takes effect twice.**

A run progresses node by node through the version it started with. Conditions, Parallel, Join, and End are executed by the run itself, agent steps are handed over as tasks to the built-in AI (see “Agent steps in workflows”), and approvals as questions to a human (see “Approvals and branches in workflows”). A step waiting for something does not occupy a worker: the run is set to “waiting” and resumes as soon as it is ready.

Every attempt of a node is leased before it runs, and only the lease holder may record its result. If a job arrives twice, the step still runs only once. If a worker dies mid-step, a check every minute recovers it: a step that is safe to retry runs again, while all others are ended as interrupted. A transient error is retried at most three times with exponential backoff, and every attempt appears in the history.

Limits stop a run: at most as many steps, as many concurrently, as long in total, and as much cost as permitted by the settings under “Workflows”. A workflow can tighten any limit, never loosen it, and a run adopts the stricter value at launch. The master switch “Workflows enabled” is off by default and also pauses running runs at the next step.

A workflow never triggers from a change it made itself, and a chain of automations and workflows ends after three links. An automatically triggered run acts on behalf of the person who turned the workflow on. The run history records which node ran, waited, failed, or was skipped at what time, and which edge was taken; page contents are not included. Admins may start and cancel runs via `exo_workflow_run_start` and `exo_workflow_run_cancel`; the built-in AI may only read runs.

- **Where:** In the workflow editor via “Test run” and the “Runs” tab, via `exo_workflow_run_start`, `exo_workflow_run_cancel`, and `exo_workflow_run_get`, or through the API at /api/workflows/…/runs; the limits can be found in the settings under “Workflows”.
- **Settings:** `workflows.enabled`, `workflows.maxNodeExecutions`, `workflows.maxParallelBranches`, `workflows.maxLifetimeSeconds`, `workflows.budgetMicroUsdPerRun`
- **For agents:** `exo_workflow_run_start`, `exo_workflow_run_cancel`

<a id="workflow-agentenschritte"></a>

### Agent steps in workflows: Tasks with verified results

**An agent step passes its goal as a regular task to the built-in AI and waits until the task returns. It delivers its result in fixed fields that are verified before a condition branches based on them.**

When a run reaches an agent step, eXocortex creates a task on behalf of the person the run is working for and starts the built-in AI on it. All rules of a task apply: the agent profile, the stricter write mode, the allowed tools, suggestions for review, questions, status updates, and subtasks. The step may only specify a profile if the published version specifies that exact profile.

The fields required by the step are listed on the task. The AI enters them as a structured result, and each entry is validated: an unknown field, an incorrect type, or a value outside the allowed selection is rejected immediately, and the task can only be submitted once all mandatory fields are present. Before the workflow proceeds, it checks the values once more against its graph. In the goal, values from earlier steps can be used as placeholders.

It continues once the task is finished or, if the step is configured that way, already upon submission for review. If a suggestion is still awaiting approval or the profile requires human approval, the workflow waits as well. If the task fails, is cancelled or deleted, or stalls without anything actively working on it, the step ends with a clear message.

Waiting does not occupy a worker: the step wakes up as soon as the task changes, and a minute-by-minute check catches anything that might get lost. Whatever the task and its subtasks cost counts against the run’s budget; parallel steps reserve their share beforehand so that together they do not spend more than the run allows.

- **Where:** In the workflow editor as an “Agent” node; the created job is listed under “Jobs” with a note indicating which workflow step it came from.

<a id="workflow-freigaben"></a>

### Approvals and branches in workflows

**A workflow can pause at a point and ask a human whether to continue. The question lands in “Waiting on you”, the run waits without a worker, even for days, and resumes with your answer on the “approved” or “rejected” branch.**

An approval step has a title, a question, and optionally a person it is addressed to; without a person, anyone permitted to manage tasks in the workspace can see it. The step defines whether a note is required with the answer: never, optional, or always. The response is then available as the “approved” and “note” fields, for a condition or as placeholders in the goal of a subsequent agent step.

Only a human can respond to an approval. An agent connected via MCP and the built-in AI receive a refusal, even if they act using your account, because otherwise the approval would be a mere formality. Each response counts exactly once: anyone who arrives too late sees that a decision has already been made, and a duplicate wake-up notification will not resume the run twice.

A condition decides without a model, based on a field from an agent step, an approval, or an initial value of the run, such as the event that triggered it. “Join” either waits for all branches or proceeds on the first one; in the latter case, a failed alternate branch does not cause the run to fail.

An end immediately terminates the run with its result—successful, failed, or cancelled—and with a summary, if it has one. Anything still running on other branches is cancelled. If a run ends before anyone has responded, its pending approval in “Waiting on you” is marked as obsolete.

- **Where:** In “Waiting on you” for the response; in the workflow editor as “Approval”, “Condition”, “Merge”, and “End” nodes, and via the `exo_workflow` tools.

<a id="workflows-von-agenten-entwerfen"></a>

### Having agents draft workflows

**An agent like Hermes or the built-in assistant can create, validate, fix, and duplicate a workflow as a draft, such as “review my open ideas every Sunday and suggest five next tasks”. You decide when to publish and enable it in the editor, and the draft shows who wrote it.**

An agent describes the graph using the same nodes as the editor. Validation responds with fixed error codes and names the node, edge, or position in the graph so the agent can fix it itself; the tool description includes a complete small sample graph.

Whatever an agent writes remains a draft. The interface rejects publishing and enabling for any agent, even with admin access. In the editor, a notice above such a draft indicates which agent or whether the assistant wrote it, and exactly the state you are currently looking at gets published: if the agent has kept writing in the meantime, publishing is rejected instead of capturing an unreviewed state. Every version remembers who wrote its graph.

The assistant cannot assign an agent step a more permissive agent profile than it currently has itself; a step without a profile counts as the workspace’s default profile. If it operates only in suggest or read-only mode, it cannot write drafts at all.

- **Where:** Via the tools `exo_workflow_create`, `exo_workflow_update`, `exo_workflow_validate`, and `exo_workflow_duplicate`, in chat with the assistant, and afterwards in the workspace under “Workflows”. Duplicating is also available in the editor under “More actions”, “Save as copy”.
- **For agents:** `exo_workflow_create`, `exo_workflow_update`, `exo_workflow_duplicate`

<!-- /features -->

## Testing agents

<!-- features: evals -->

<a id="evals"></a>

### Replay and compare agent tasks as evals

**A real task for the built-in AI is saved as an eval case, complete with checks for what must hold true afterward. An eval run replays it across multiple models, reasoning levels, or providers, and compares results, duration, costs, and tool calls side by side.**

A case records: the exact wording of the task, where it starts, under which agent profile, with which tool scopes and limits, and what must be true afterward. Checks exist as hard invariants (such as “changes nothing”), which fail an attempt no matter what, and as criteria: whether the answer contains something or not, whether a pattern appears at most so many times, whether a tool was (not) called, whether costs, duration, and failed calls stay below a limit, or whether a page contains specific text afterward. Anything that cannot be decided automatically becomes a manual check that a human answers during review.

An eval never quietly writes to real pages. How it acts is explicitly set by each case: “Read only” operates on real pages and may not change anything; “Suggest” may propose changes that are rejected at the end and never applied; “Dedicated pages” copies the case’s pages into a sandbox where the run may write and which it cannot leave. The sandbox is deleted as soon as its final state is saved, and automations do not react to it.

Every attempt is a regular run of the built-in AI, so you can inspect it in the run inspector. Recorded are the outcome, violated invariants, runtime, input, output, and cache tokens, costs (with your own key or without), tool calls and failed calls, serving providers along with fallbacks, context size, and follow-up questions to humans. The raw data remains intact even if the case is modified later: each attempt knows the exact state it was measured against.

Cases sharing the same set name (such as “regression”) can be exported to a file, versioned in a repository, and imported again. In the run inspector, “Save as eval case” turns a real run into a case. Agents achieve the same via the `exo_eval` tools; the built-in AI may only read evals, as it should not write, run, or evaluate its own test.

A case with its own pages can also provide a history: earlier messages that start the trial’s conversation, including a tool response with external content. This allows you to test what the AI says when a block is tied to the history. You define the history via the `exo_eval` tools or a suite file, and in the browser you can see it on the case.

- **Where:** In the workspace under “Evals” (also via Ctrl + K), and in the run inspector via “Save as eval case”.
- **For agents:** `exo_eval_case_list`, `exo_eval_case_get`, `exo_eval_case_create`, `exo_eval_case_update`, `exo_eval_case_delete`, `exo_eval_case_from_run`, `exo_eval_suite_export`, `exo_eval_suite_import`, `exo_eval_run_start`, `exo_eval_run_list`, `exo_eval_run_get`, `exo_eval_compare`, `exo_eval_attempt_get`, `exo_eval_run_cancel`, `exo_eval_run_delete`, `exo_eval_attempt_review`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
