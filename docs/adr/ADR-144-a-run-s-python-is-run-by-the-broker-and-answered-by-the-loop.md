# ADR-144: A run's Python is run by the broker and answered by the loop

- Status: accepted
- Date: 2026-12-22
- Issue: #209
- Builds on: ADR-030 (foreign text), ADR-060 (tool offer), ADR-071 (profiles),
  ADR-081 (the container broker), ADR-141 (a tool the loop answers itself)

## Context

A model calculates by guessing the next digit. For a cost comparison or a
column of measurements that is not good enough: the built-in AI has to be able
to write a small program, run it, read the output, correct it and run it again.

What runs is code nobody reviewed, written by something that may just have read
a hostile web page. The API may not run it (rule 6), and "in a container" is
not by itself an answer.

## What was there

`exocortex-sandbox` (ADR-081) already is the one process with the Docker
socket. It takes a profile, an image and a script and chooses every flag
itself. The worker cannot reach Docker. A dropped connection kills the
container. That is the right owner; what a LaTeX build is allowed is too much
for a program (3 GB, 512 processes, `exec` on the scratch mount) and an image
named by a setting is one choice too many.

## Decision

1. **A third profile, `code`, in which the caller chooses nothing.** The
   request is `{"profile":"code"}`; any further field is refused. The broker
   names the image (`CODE_IMAGE`, `python:3.14-alpine` pinned by digest) and
   the command. The program and its data come on stdin.
2. **Tighter than a build:** no network, nobody, no capabilities, no new
   privileges, read-only root, one `noexec` tmpfs of 64 MB, 512 MB of memory
   without swap, one processor, 64 processes, no IPC namespace, no copy of the
   output in Docker's logs, 30 seconds, 256 KB of output. Two at a time,
   counted apart from the builds, so neither can hold up the other. The limits
   belong to the broker and hold for a compromised worker as well.
3. **Only the standard library.** No package can be installed, because there
   is no network and nothing to write to. NumPy and Pandas would have meant an
   image of our own to build and keep patched; when a task needs them, that is
   a new decision with a new digest.
4. **`exo_code_execute` is answered by the worker's loop**, not by a route. The
   API never runs a program, a route would only hand it back to the worker,
   and the budget (`ai.codeMaxExecutionsPerRun`) belongs to a run, which only
   the loop knows. `ai` only: an external agent has its own interpreter, and
   ours would lend this host's processor to every token.
5. **Every program starts empty.** There is no scratch space between two calls
   of a run: the container and its tmpfs are gone when the program ends, so
   there is nothing to clean up, nothing with a lifetime and nothing one run
   could find of another's. A second program carries what it needs with it.
6. **No new right.** The tool is not mutating and stays available in every
   write mode and after foreign text, because the container reaches nothing
   that could be changed. Its output is the model's own: with no network and
   no file, it cannot contain anything the run did not put in, so it closes no
   writing. A run that has read foreign text gets the output fenced as foreign
   text, and what that text has closed stays closed.
7. **Off until somebody switches it on** (`ai.codeExecutionEnabled`, per
   workspace, a workspace can only tighten). Off, the tool does not exist for a
   run. An agent profile that lists its domains has to name `code`; profiles
   written before it do not have it.
8. **Offered from the start where it is on**, as its own domain and without a
   question to the router: a task seldom says that it needs a calculation, and
   one tool is cheap.
9. **The record holds how, never what:** interpreter, exit code, the limit that
   ended it, duration, length of the program (`execution` on the run's
   `tool_call` row, shown by the run inspector). The program itself stands
   where every tool call stands, in the conversation's own messages.

## What a container does not promise

Container and host share a kernel. A kernel flaw reachable through the default
seccomp profile, without capabilities and without a network, would lead out.
gVisor or a microVM would close that; neither is installed here, and gVisor
needs a second Docker runtime on a host that also runs everything else. For a
deployment whose accounts are invited people the present boundary is
accepted, and the switch is off by default. Opening registration, or letting
strangers' text start runs, is the point at which this has to be decided again.

## Alternatives

- **WebAssembly in the worker** (Pyodide): no container, but the program would
  run inside the process that holds the service token secret.
- **A route plus a queue**, as for a rendered page: more parts, a table of
  programs nobody asked to keep, and no gain, since only a run uses it.
- **The browser runs it:** a run also happens without one (automations, work
  items, Telegram).

## Tests

`packages/sandbox/src/broker.test.ts` (flags, the refused request),
`apps/worker/src/code-execution.integration.test.ts` (the real image: network,
files, secrets, rights, memory, output, processes, time, several at once),
`tool-runner.test.ts` (switch, profile, write modes, foreign text), and the
security lab's sandbox check refuses a code request that names an image.
