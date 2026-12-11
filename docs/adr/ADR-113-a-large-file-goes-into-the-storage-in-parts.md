# ADR-113: a large file goes into the storage in parts, past the API

- Status: accepted
- Date: 2026-12-10

## Context

An upload went through the API whole: `@fastify/multipart` buffers the file,
`AttachmentsService.upload` holds it as a `Buffer`, and `MAX_UPLOAD_BYTES`
(25 MB) is what keeps that from taking the host. Stefan's Notion import
(issue #272) brings PDFs by the thousand and videos of 4 to 5 GB, and
`attachment.byteSize` was a 32-bit integer, so nothing above 2 GiB could even
be recorded. Johanna's decisions on the issue: a limit per file as a setting
(10 GB proposed), a limit per workspace later.

## Decision

**The bytes go from the client to the storage, in parts, through pre-signed
addresses.** `POST /api/workspaces/:id/large-uploads` checks the size against
`attachments.maxUploadBytes` (deployment scope, 10 GiB by default) and the
target like every upload, starts an S3 multipart upload under a key built
server-side, and answers with a `partsUrl` carrying a 256-bit secret. `GET
<partsUrl><n>` answers, as plain text, an address valid for an hour to PUT
part `n` to. Part size is at least 16 MiB and grows so a file never needs more
than 10,000 parts. The API never holds a byte.

**The secret only adds parts.** It is hashed (domain-separated) on the
`attachment_large_upload` row, and signing re-checks the account and the
`exo_` token that started the upload the way an upload ticket's redeem does
(ADR-064), so an agent's script needs no bearer token. Reading, completing and
cancelling take the starter's own credential.

**Completing asks the storage, never the client, which parts exist.** Every
part but the last must have exactly the agreed size and all of them together
the announced size, or the upload ends as `size_mismatch`: the limit was
checked against that number. The type is then read from the first 512 KiB
(as far as `detectMimeType` ever looks), and only then does an attachment row
exist (`AttachmentsService.registerStoredObject`), so a page never points at a
file that is not there. A refused type deletes the object.

**What follows reads no more than before.** Text extraction keeps its own
limits (`ai.pdfMaxBytes`, `ai.officeMaxBytes`, at most 50 and 100 MB) and
checks them before reading a byte; a preview is only made for a picture small
enough for the ordinary upload; screening reads the text, not the file;
downloads stream. So a file of several GB costs memory nowhere.

**An upload that nobody finishes is cleaned up.** Each signed part moves
`expiresAt` a day on; the daily `prune-upload-tickets` sweep aborts expired
uploads in the storage and also aborts unfinished multipart uploads no open
row knows about once they are two days old. No bucket lifecycle rule: the
sweep is visible in the code and works on any S3 backend.

**`byteSize` is a double.** A `BigInt` column would arrive as a JS `bigint`,
which no JSON answer or log line can carry; a double is exact for whole
numbers up to 2^53.

The browser takes this way above 20 MB (`LARGE_UPLOAD_THRESHOLD_BYTES`),
sends three parts at a time with progress, retries a failed part with a fresh
address, and remembers an unfinished upload in `localStorage`, so dropping the
same file onto the same place again sends only the missing parts. The
storage's CORS rule for that is written by the API at start
(`ensureUploadCors`), and the web's CSP names the storage's origin in
`connect-src`. Agents start and complete through MCP
(`exo_attachment_large_upload_start`, `_complete`); `_get`, `_list` and
`_abort` are on the built-in AI's surface too.

## Consequences

- The storage's address and bucket name are visible to the browser, as they
  already were in the five-minute download addresses.
- A file above 5 GB cannot be copied by `copyObject` (S3's single-copy
  limit), which only a duplicated database row with such a file in a cell
  would try.
- The limit per workspace came with step 1c as the setting
  `attachments.workspaceStorageLimitBytes` (ADR-023 scopes, 0 for none),
  checked at the start against the announced size and again before the
  parts are joined (`docs/admin.md`, "Storage limit per workspace").
  Streaming with range requests and sharing a single file are still open
  (issue #272, step 4).
