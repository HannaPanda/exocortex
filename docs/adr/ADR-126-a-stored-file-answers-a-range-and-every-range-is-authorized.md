# ADR-126: A stored file answers a range, every range is authorized, and a saved file comes from the storage

Status: accepted
Date: 2026-12-14
Issue: #272 (step 4)
Extends ADR-044 and ADR-113.

## Context

Since ADR-113 a video of several GB can be uploaded, and the editor has had
a video block from the start: `<video src="/api/attachments/<id>/download">`.
But the download route ignored `Range` and always sent the whole file. A
player can then only play from the beginning and seek only into what has
already arrived; an MP4 or WebM whose index sits at the end of the file
cannot even start before the whole film has been read. Stefan wants to hand
a private film of 4 to 5 GB to a few named people, so that is the case that
matters, not a corner of it.

The question of who may watch was already answered: a file takes the
access of the page it hangs on (`findAttachmentContext`, ADR-044), so a page
shared with a person shares its files with them, and nobody else reaches
them. What was missing was a way to watch.

## Decision

1. **Every route that serves a stored file answers one byte range.**
   `GET /api/attachments/:id/download` (and the anonymous file route of a
   share link) reads `Range`, asks the storage for exactly those bytes
   (`ObjectStorage.getObject` with `range`) and answers 206 with
   `Content-Range`, or 416 with `Content-Range: bytes */<size>` for a range
   past the end. Every answer carries `Accept-Ranges: bytes`. Several ranges
   in one header, another unit, an unreadable header and any `If-Range` are
   answered with the whole file, which RFC 9110 allows: no file answer
   carries a validator, so no `If-Range` can match one. One pure function
   decides (`resolveByteRange`), one helper sends (`sendStoredFile`).
2. **Every range is authorized afresh.** A player makes many requests for
   one film, and each runs the same `findAttachmentContext` and
   `canDownloadAttachment` as the first. A grant withdrawn while somebody is
   watching ends the film at the next request the player makes, not when
   the tab is closed. A request already streaming finishes its range.
3. **Handing a film to a person is the page share.** No second kind of
   grant: the video lies on a page, the page is shared with an account
   (`USER`, read, `PAGE_ONLY` is enough), and the recipient watches it
   under `/geteilt/<id>` with their own session. A public link plays it too,
   but a link is what "without becoming public" excludes, so it is not the
   way to hand a private film on.
4. **The bytes pass the API as a stream.** A range is piped from the storage
   to the client with backpressure and dropped when the client hangs up
   (Fastify destroys the storage stream), so a film costs no memory and an
   abandoned seek no further traffic.
5. **Saving a file comes straight from the storage, through a short-lived
   signed address.** `GET /api/attachments/:id/download?direct=1` runs the
   same access check and answers 302 to a storage address signed for five
   minutes (`ATTACHMENT_DIRECT_URL_TTL_SECONDS`); `GET
/api/attachments/:id/download-url` answers the same address as JSON, and
   `exo_attachment_download_url` hands it to an agent (MCP only, like the
   download ticket: the built-in AI has no disk, and an address in its answer
   would be kept in the conversation). The browser's save links (a file block,
   a PDF's "Herunterladen", a file cell) use the redirect; playing and the
   PDF viewer keep the plain address. The signature carries the type the
   application read from the file, `attachment` with the file's name, and
   `Cache-Control: private, no-store`; the redirect and the JSON answer are
   `no-store` themselves. The address is never logged; the log line says
   which file was handed to whom.
6. **What a withdrawn grant leaves behind is bounded by those five minutes.**
   A withdrawn grant, a revoked token or a page moved out of reach gets no
   new address, because issuing one is the access check. An address issued
   before can still start a download until it expires, and the storage
   checks the expiry only when a request starts, so a download begun in time
   runs to its end. That is why the player does not use these addresses: a
   film is many requests over a long time, and through the API each of them
   is checked (decision 2); a download is one request.

## Consequences

- A video plays at once and seeks to any point, for its owner, for the
  members of its workspace and for anybody the page is shared with.
- A watched film's bytes travel through this server on their way from the
  storage. That is the price of decision 2: a signed storage address would
  keep working after the grant is withdrawn, for as long as it is valid, and
  one valid long enough for a film would keep working for as long as the
  film. A saved file does not: it comes from the storage directly.
- The storage's address and bucket name reach the browser in the redirect,
  as they already did in a large upload's part addresses (ADR-113). The web's
  Content Security Policy needs no change for it: a download is a
  navigation, which `connect-src` and `media-src` do not govern.
- The accepted video formats were MP4 and WebM, read from the file's first
  bytes, and a QuickTime file (`.mov`) was refused at upload. Since
  2026-12-14 (issue #403) QuickTime is accepted too, recognised by the major
  brand `qt  ` in its `ftyp` box, and served by the same routes under
  `video/quicktime`. Nothing is converted: where the browser cannot decode
  the codec inside (HEVC in a browser without a decoder for it), the video
  block says so and offers the download (`video-playback.ts` in
  `packages/editor`).
