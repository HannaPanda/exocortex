# ADR-151: the client asks the person, where one is sitting

- Status: accepted
- Date: 2026-12-22

## Context

A call that nothing undoes is not run at once (`WriteConfirmationGate`). Its
first call says what would happen, and the same call again runs it. The one who
repeats it is the model. No person has to see it.

MCP revision 2026-07-28 (ADR-150) lets a server answer a call with a question. The
client shows it, and sends the call again with the answer. The spike of issue
#412 found two things that decide how to use it:

- `claude -p`, which nobody sits at, says it can ask and then answers `cancel`
  by itself.
- The answer comes from the client, and a client can invent one.

## Decision

**A switch per credential, off by default.** It is on the token, and on the
consent for a client connected over OAuth. The stdio bin has the variable
`EXOCORTEX_ASK_PERSON`. Without the switch everything stays as it was, so no
unattended agent loses the ability to delete.

**The switch is the person's, at the browser only.** A client that could turn it
would turn it off and go on (`ask_person_browser_only`).

**Asked only when this very call says its client can show a form.** Otherwise the
repeat decides, as before.

**A no ends the call.** `decline` and `cancel` both do. Falling back to the repeat
would let the model overrule a person who pressed Escape. The model is told not to
try again by itself. If it does, the person is asked again.

**One answer to one question.** The question is bound to tool, arguments and
account, holds for five minutes and is used up by its first answer. What travels
through the client is a random name; what was asked stays here. After a restart
of the API an open question is unknown, and nothing runs.

**The question shows what would happen**, in the words the first call used so far,
with the arguments below. There is nothing to fill in, and we never ask for a
password or a key this way.

**It is no authorization.** Rights, token scopes and page confinement are checked
by the API as on every call. What only a person may decide stays in the browser
(ADR-068, ADR-070, ADR-141).

## Consequences

- Which calls are asked about is the gate's own list: the irreversible ones, or
  every write with `mcp.writeConfirmationRequired`.
- The two dispatchers of the compact endpoint reach nothing irreversible. What
  they carry keeps the repeat.
- A person who switches it on for a client that cannot ask is not asked. The
  settings say which kind of program can.
