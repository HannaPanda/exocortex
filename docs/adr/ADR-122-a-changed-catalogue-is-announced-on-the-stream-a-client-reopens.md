# ADR-122: A changed tool catalogue is announced on the stream a client reopens

Status: accepted
Date: 2026-12-13
Issue: #391
Extends ADR-035 (MCP subscriptions ride a channel per transport) and replaces
two of its statements: the narrow surfaces now open a stream too, and
`tools.listChanged` is true over HTTP. `resources.listChanged` stays false for
ADR-035's reason.

## Context

After #383 reworded the database tools and widened their schemas, ChatGPT
went on offering the old descriptions and the old `minLength: 8` column ids
until the operator pressed "Refresh tools" in its connector settings. The
server was not at fault: `tools/list` on `/api/mcp` and `/api/mcp/compact`
answered the new catalogue the moment the deploy was done. A client reads
`tools/list` once per connection and keeps it, and nothing on the wire told it
that what it kept was old: every surface announced
`capabilities.tools.listChanged: false`, and the narrow surfaces refused the
`GET` stream with 405, so there was neither a promise nor a channel.

The specification's answer is `notifications/tools/list_changed`, sent on a
channel the server can write on unasked, to a client that was told at the
handshake to expect it. The difficulty is when. The catalogue is code, so it
changes only with a deploy, and a deploy restarts the API, which drops every
stream. The process that could say "this changed" is therefore never the one
that answered the client's `tools/list`. And the official SDK, which Claude
Code uses over HTTP, reconnects a dropped stream only twice, after one and one
and a half seconds, while the API needs about five to boot: in the nginx log a
Claude Code stream after a deploy ends in two 502s and is not seen again.

The built-in assistant had no such problem and needs no change. It has no
handshake: the worker sends the current tool definitions with every request,
and a run that started before a deploy finished on the old worker (run
`fxhoeftdj7z9q2e7mbkhraiv`, 00:49:00 to 00:49:52 UTC on 2026-12-12, before the
restart at 00:50:56; the retest at 01:05 quoted the new descriptions).

## Decision

**Every catalogue has a fingerprint.** `toolListFingerprint` is a SHA-256
prefix over exactly what `tools/list` answers (names, descriptions, schemas,
annotations), so a reworded sentence is a new catalogue without anybody
raising a version number. The handler carries it as `toolListFingerprint`, and
`initialize` names it in `serverInfo.version` as semver build metadata
(`0.1.0+tools.<fingerprint>`), which lets a person compare what two
connections were handed.

**The API remembers which catalogue each connection last listed.** Every
successful `tools/list` over HTTP writes the fingerprint to Redis under the
account and the `Mcp-Session-Id` (30 days). Redis rather than memory, because
the question is asked by the process after the restart. A failed write or
read is logged and treated as unknown.

**A reopened stream starts with the notification when the list is stale.**
`GET` with `Accept: text/event-stream` opens the session stream on every
surface, the narrow ones included; it compares the recorded fingerprint with
the one this connection's `tools/list` would answer now and, when they differ,
writes `notifications/tools/list_changed` first. An unknown connection hears
nothing, because the notification is a claim that the list changed.

**The stream asks the client to wait past a restart.** A session stream opens
with `retry: 10000`, so the SDK's two reconnection attempts land after ten and
twenty seconds instead of inside the boot.

**Only a transport that can deliver announces it.** `toolsListChanged` is an
option of the dispatcher; the HTTP endpoint sets it, the stdio bin does not.
The bin's catalogue is the code it was started with, so a new catalogue
arrives only with a new process, which lists afresh anyway.

## Consequences

- A client that keeps a stream open and honours the notification (the
  official SDK does once the capability is announced) refetches the list
  within about ten seconds of a deploy that changed it, and not after a
  deploy that did not.
- A client that never opens the stream, or ignores the notification, is not
  reached. ChatGPT is one: it probed `GET /api/mcp/compact` once in two weeks
  of logs and otherwise only POSTs. Its documented way back is "Refresh tools"
  in the connector settings, or removing and adding the connector. This is a
  limit of the client, recorded in `docs/mcp.md`, not something the server
  can do more about without leaving the specification.
- Ending sessions after a deploy (answering an old `Mcp-Session-Id` with 404,
  which the specification lets a server do and which makes a client
  re-initialize) was considered and not done: the session id is also the
  write journal's grouping (ADR-022), and a client that handles the 404 badly
  would lose its connection in the middle of a conversation for a catalogue
  that may not even have changed.
- Answering a POST as an event stream so a notification could precede the
  response was not done either: the specification wants such messages to
  relate to the request, and a POST-only client is exactly the kind that might
  not expect a stream.
- The narrow surfaces now hold streams like the full one, inside the same
  limit of eight per account.
