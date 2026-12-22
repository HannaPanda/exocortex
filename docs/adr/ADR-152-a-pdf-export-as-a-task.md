# ADR-152: a PDF export as a task, kept nowhere but on its own row

- Status: accepted, as an experiment
- Date: 2026-12-22

## Context

A PDF export takes seconds to a minute. `exo_render_start` answers at once, and
from then on the model has to ask `exo_render_status` until the file is there.
Each question costs a turn.

The tasks extension of MCP (`io.modelcontextprotocol/tasks`) moves the asking to
the client. A call may answer with a handle; the client polls `tasks/get` and hands
the finished result to the model. The TypeScript SDK marks it as experimental.

## Decision

**One tool, `exo_render_start`.** LaTeX builds of a project follow only if this
proves itself.

**The export's row is the state.** The handle is `render:<id of the export>`. There
is no task table, no second scheduler and no memory in the process, so a handle
stays good over a restart and from another connection.

**Every question is the ordinary REST call as the caller.** `tasks/get` reads the
export, `tasks/cancel` cancels it, and the rights are asked each time. A task of
somebody else, a deleted one and an invented one all read "Unknown task".

**A handle only where this very call declares the extension.** Claude Code leaves
it out where it cannot follow one up, and a handle sent anyway fails there. All
other clients get the answer they always got, and so does a call that finds the
PDF already built.

**A failed build is a completed task with an error as its result.** The extension
reserves `failed` for a protocol error.

**A cancel that comes too late is acknowledged.** Cancelling is a wish; the next
`tasks/get` says what became of it.

## Consequences

- A tool call is counted once, when it starts. Asking for its state is not a call.
- Nothing is announced on `subscriptions/listen`. A filter naming `taskIds` is
  acknowledged without them, and refused from a client that declared no tasks.
- The compact endpoint does not list `exo_render_start`. A call carried by
  `exo_tool_act` answers as before.
- The built-in AI is not a client of MCP and keeps `exo_render_status`.
