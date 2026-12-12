# ADR-117: a message to a member is a bounded push with the sender named

- Status: accepted
- Date: 2026-12-12

## Context

`exo_push_send` reaches only one's own devices (ADR-048), on purpose: an
account that can make a stranger's phone buzz is an abuse channel. People who
work together still had no way to give each other a short nudge; the only
workaround was a comment on a page the other person wrote, which stays there
as clutter and only works when such a page exists (issue #394).

## Decision

**A message is an occasion of its own, push only.** `MEMBER_MESSAGE` is a
`NotificationKind` with one pair, `PUSH`, stored on the device and on by
default (ADR-052). Its migration gives it to every existing device, unlike
`AI_RUN`: a message somebody sent on purpose is what a device is registered
for. A device without it gets no job; the sender hears `queued: false`.

**Only somebody one works with.** A recipient shares a workspace with the
sender (agent memory areas excluded, ADR-019) or is linked to them by a live
`USER` page share in either direction (ADR-044). Everybody else, oneself, a
disabled account and an unknown id are the same `not_found`, so the route
answers nothing about who has an account. `GET /api/me/messages/recipients`
lists who qualifies.

**The sender is always named.** The title is `"<name> schreibt: <title>"`,
rendered in the recipient's language (ADR-062); the sender cannot write a
notification that reads like a system notice.

**A link only where the recipient may go.** The sender must reach the page
(otherwise `not_found`, so ids cannot be probed); the recipient must reach it
by membership or a share, and it must not be in the trash. Otherwise the link
is dropped, the message still goes, and the answer says `linkIncluded: false`.
A share-only recipient gets the shared view's address.

**Bounded by length and by an hour.** Title 80, body 300 characters. Receipts
in `member_message` (sender, recipient, time, never the text) are counted over
a rolling hour under an advisory lock on the sender: 10 per pair, 30 per
sender, 30 per recipient (`MEMBER_MESSAGE_LIMITS`), then `rate_limited`.
Receipts older than a day are deleted by the sender's next send. A receipt is
written even when no device listens, because the limits are about how often
somebody writes.

**Not on the built-in AI's surface.** `exo_member_message_send` is MCP only
(`SURFACE_EXEMPT`): the built-in AI reads pages other people wrote, ADR-030
locks its writes only after fenced foreign text, and a sentence on a shared
page must not be able to make it write to a third person. Listing recipients
is a read and on both surfaces. The route is a `write` by request class, so
`read_only` and `propose` credentials cannot send (ADR-070).

## Consequences

- A person sends from the palette or the member list; an agent sends with the
  person's own token. Both are visibly the person.
- No history of messages exists anywhere in the deployment. That is the point:
  this is a tap on the shoulder, not a chat.
