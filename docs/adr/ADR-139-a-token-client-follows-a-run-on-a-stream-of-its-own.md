# ADR-139: A token client follows a run on a stream of its own

Status: accepted
Date: 2026-12-20
Issue: #435 (run events for token clients)
Builds on ADR-008, ADR-029, ADR-087, ADR-108, ADR-138.

## Context

The browser hears a run of the built-in AI word for word over `/realtime`, the
Socket.IO channel of ADR-008. Its handshake takes a session cookie and nothing
else. The Android app signs in with a token (ADR-138), so until now it could
only poll `GET /api/ai/runs/:id`.

Two ways were on the table:

- **A bearer token in the `/realtime` handshake.** The app would hold one
  socket for every workspace, subscribe to rooms and filter the run it waits
  for. The gateway's authorization (rooms, page watchers, the recheck sweep)
  would have to learn a second kind of credential, and a phone that changes
  networks reconnects a socket that carries every event of the workspace.
- **A server-sent event stream per run.** A run has a beginning and an end,
  `ai.run.progress` already numbers its deltas (`sequence`), and SSE has a
  reconnect with `Last-Event-ID` built in.

## Decision

1. **`GET /api/ai/runs/:runId/events` answers `text/event-stream`.** It is an
   ordinary REST route behind `SessionGuard` and `TokenScopeGuard`: a read,
   so an app token (`exoa_`), an `exo_` token with `read` and a browser session
   all reach it, and a service token is refused. `/realtime` is unchanged.

2. **The same envelopes, for one run.** `data:` carries exactly what the
   socket delivers (`applicationEventSchema`) for `ai.run.progress`,
   `ai.run.phase`, `ai.run.tool_call`, `ai.run.reasoning`,
   `ai.run.completed` and `ai.run.failed`, filtered to the run. The stream
   ends after `completed` or `failed`; a run that already ended answers with
   that one event, built from its row, and ends.

3. **Access is the run's gate, asked again.** `requireRunReader` decides when
   the stream opens, so a run that belongs to the person who asked answers
   everybody else `not_found` before anything is written (ADR-108). The same
   privacy split as the socket applies to every event (`splitRunEvent`), and
   reasoning goes only to the person it names (ADR-087). The check runs again
   in the request's own context, so a confined token stays confined: at once
   for a revocation that names the account, every 30 seconds otherwise.

4. **One credential's revocation ends the streams opened with it.** The
   revocation channel (ADR-029) carries `credentialId` for an app
   (`app:<deviceId>`, ADR-138), and now for an `exo_` token
   (`api_token_revoked`, `token:<id>`) and a browser session
   (`session_ended`, `session:<id>`, from Better Auth's session delete hook).
   A stream with that credential ends with `ai.run.stream_closed`
   (`credential_revoked`); the person's other connections stay. The MCP
   streams follow the same rule, so revoking one token no longer closes the
   streams of another. The browser's socket carries no credential id and is
   not touched. A stream also ends when its credential expires (an app's
   access token after 15 minutes: refresh, reconnect).

5. **Resuming is served from memory, never from storage.** Every API process
   keeps the `ai.run.progress` events of the runs in flight in a bounded log
   (`RunDeltaLog`): dropped when the run ends, after 15 minutes of silence,
   and oldest first past one million characters per run or 24 million in
   all. A stream replays the log after the client's `Last-Event-ID` and then
   follows the bus, writing each sequence at most once. Where the log no
   longer holds a delta (a restart, a long absence), an `ai.run.gap` names
   the missing sequences before the next delta; the client then shows
   `resultText` from `GET /api/ai/runs/:id`, and `ai.run.completed` carries the
   final answer whole either way. Reasoning is never held (ADR-087).

6. **An end nobody announced still arrives.** A cancellation is never
   published by the worker, and a bus message can be lost, so every five
   seconds the open streams' runs are read in one query and an ended run's
   end is written from its row.

## Consequences

- The app shows an answer as it is written, and a dropped connection costs
  it nothing while the API keeps running.
- The API holds the live text of every run in flight in memory, whether or
  not anybody streams it, because a stream may open after its first deltas
  (the message that starts a run answers before the stream connects). The
  text is the same the worker already keeps in `resultText`; nothing new is
  written anywhere.
- A stream is an open connection on the API: at most ten per account, a
  heartbeat comment every 25 seconds under nginx's 300 seconds, an hour at
  most, and closed when the client stops reading.
- Signing out in a browser, or revoking a token, now also publishes on the
  revocation channel. Every listener already ignores a credential it did not
  open a connection with.
