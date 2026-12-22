# ADR-150: a protocol without sessions, beside the one with them

- Status: accepted
- Date: 2026-12-22

## Context

MCP revision 2026-07-28 removes the handshake, the `Mcp-Session-Id` header and
the `GET` stream. Every request says for itself which version it speaks. The
spike of issue #412 decided to serve it in our own dispatcher and found the hard
part: three things here were kept under the session id, and Claude Code sends
nothing in its place.

- the journal of agent writes and its bulk revert (ADR-022)
- the notice that a client's tool list is old (ADR-122)
- the subscriptions (ADR-035)

## Decision

**Both eras on the same URLs, one dispatcher.** A request that names its version
in `_meta` or in the header, or asks for a method only the new revision has, is
served statelessly. Everything else is served exactly as before. What a method
does is the same function for both, so confirmation, journal, counting and tool
search cannot differ.

**A working session is kept here when the client names none.** Everything one
credential does, as one client name and version, on one endpoint, belongs
together until it was quiet for 30 minutes, and for 12 hours at most. The id
lives in Redis. Without Redis every call is a session of its own.

This is coarser than the header was. Two windows of the same client with the
same credential, working at the same time, share one session, and taking it back
takes back both. The page in the admin area names every write before that. Giving
each window its own token keeps them apart.

We did not ask the model to carry a handle as a tool argument, which is what the
specification suggests for state across calls. It would be one more argument on
every writing tool, and a model that forgets it would lose the grouping silently.

**The tool list is remembered per client, not per session.** A stream may stay
open longer than a session lasts. Two windows of one client share this memory
too: the second one may miss the notice. For that case the list is good for one
hour (`ttlMs`), then the client asks again.

**A subscription is its own stream and leaves nothing behind.**
`subscriptions/listen` names what it wants to hear. Each message is authorized
when it is written, as in ADR-035, and a revocation closes the stream.

**A stream this server ends is dropped, not finished.** The specification lets a
server answer the request to say that a subscription ended in order, and
recommends it for a shutdown. A client reads that as "nothing more to come". Our
restarts and revocations mean the opposite: come back and be asked again.

**Everything is `cacheScope: private`.** Every list depends on whose token asked.
A page has `ttlMs: 0`.

## Consequences

- The older revisions stay for clients that do not ask for the new one. Nothing
  changes for them.
- The official client is a development dependency of `apps/api` and `apps/mcp`.
  The same tests run it in both modes, over HTTP and over stdio.
- Elicitation (#445) and tasks (#446) can build on this. Neither is announced
  today.
- Client ID metadata documents, the new way to register an OAuth client, are not
  part of this. Dynamic registration stays.
