# ADR-105: A page address in a chat message is a page, resolved as the reader

- Status: accepted
- Date: 2026-11-28
- Relates to: ADR-015 (the open page's text), ADR-043 (pinned sources),
  ADR-092 (a shared page as the chat's page), ADR-033 (web fetching),
  issue #276

## Context

"Link kopieren" puts a page's address on the clipboard, and the quickest way
to point the built-in AI at a page is to paste that address into the chat.
Until now the run saw a URL like any other. It had no way to know that
`https://exocortex.app/arbeitsbereich/<ws>/seite/<id>` is a page it can
read with `exo_page_read`, and the one tool that takes a URL, `exo_web_fetch`,
would have fetched the deployment's login screen from the outside. An
external agent handed the same address was in the same position.

Pinning (ADR-043) is the other way to hand a run a page, but it is a
deliberate second step, it lasts for the whole conversation, and it is the
person's act: no tool writes the list. Turning a pasted address into a pin
would make a sentence in a message change the conversation's standing
context.

## Decision

1. **Recognised by one function.** `findDocumentAddresses` in
   `packages/contracts/src/document-address.ts` reads the workspace and
   project paths and `/geteilt/<id>` out of prose, an absolute URL only on
   this deployment's origin (`APP_URL`), an optional `#blockId`, each page
   once, at most eight. The editor's paste (issue #276) and
   `exo_page_resolve_link` use the same parser.
2. **Named in the system prompt, never embedded.** The worker reads the
   person's six latest messages of the active transcript and resolves every
   address the way the open page is resolved (`resolveOpenPageReach`): a page
   of the run's workspace, or one reached through a live share of this
   person (ADR-092). Such a page is named in a section of its own,
   `linked_pages` ("Seiten aus den Nachrichten"), with its title, path,
   type, documentId, the grant it is reached through and, for a block
   address, the block id; the text stays where it is, and the run reads it
   with `exo_page_read` like any other page. Nothing is stored, nothing is
   pinned, and the section is rebuilt on every run, so a withdrawn share
   takes the page out of the next prompt.
3. **What cannot be read is said without saying why.** A page that is gone
   and a page the person may not open get the same line, so the prompt tells
   nobody which. A page of another workspace the person belongs to is named
   as such, without its title, because the person knows it and the run
   cannot reach it from here (ADR-092). Every line says an address is not a
   web page, so the run does not try `exo_web_fetch`.
4. **The same answer for agents.** `exo_page_resolve_link` takes an
   `address` and answers through `GET /api/documents/:id`, the route the page
   view uses, so a page the caller may not open answers exactly as a missing
   one does. A client that was not told the deployment's address reads the
   path of whatever origin it was handed; the lookup runs as the caller, so a
   wrong guess finds nothing.

## Consequences

- Pasting a link is enough to point the AI at a page; pinning stays the way
  to keep a page in every turn and to embed its text.
- The addresses in a message cost one or two queries each when a run
  starts, bounded by the eight-page limit.
- An address older than the six latest messages is no longer named; the run
  still has it in the transcript, and an earlier answer usually carries its
  documentId.
